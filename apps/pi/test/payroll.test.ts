import { afterEach, describe, expect, it } from "vitest";
import { treasuryId } from "../src/domains/companies.js";
import { GUILD_A, USER_A, USER_B, person, primeWork, tempApp, walletBalance } from "./helpers.js";

const USER_C = "200000000000000003";
const apps: { close(): void }[] = [];

afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

function open() {
  const app = tempApp();
  apps.push(app);
  return app;
}

function found(app: ReturnType<typeof open>, deposit: number, name = "Payroll Co") {
  if (deposit > 0) {
    primeWork(app.services, GUILD_A, deposit, 0);
    app.services.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: `fund-${name}` });
  } else {
    primeWork(app.services, GUILD_A, 0, 0);
  }
  return app.services.companies.create({
    guildId: GUILD_A,
    founder: person(USER_A, "ada"),
    name,
    deposit,
    idempotencyKey: `found-${name}`,
  });
}

function hire(app: ReturnType<typeof open>, userId: string, username: string, company: string) {
  app.services.companies.join({ guildId: GUILD_A, person: person(userId, username), company, idempotencyKey: `join-${username}` });
}

function treasury(app: ReturnType<typeof open>, companyId: string): number {
  const row = app.sqlite.prepare("SELECT balance FROM accounts WHERE guild_id = ? AND id = ?").get(GUILD_A, treasuryId(companyId)) as {
    balance: number;
  };
  return row.balance;
}

function rewind(app: ReturnType<typeof open>, period = "2000-01-01") {
  app.sqlite.prepare("UPDATE payroll_cursors SET last_period = ? WHERE guild_id = ?").run(period, GUILD_A);
}

describe("wages", () => {
  it("starts at zero, changes immediately for the chief executive, and stays hidden from everyone else", () => {
    const app = open();
    const company = found(app, 0);
    hire(app, USER_B, "bea", company.name);
    const ceo = app.services.companies.detail(GUILD_A, company.companyId, USER_A);
    expect(ceo.members.map((member) => member.wage)).toEqual([0, 0]);
    expect(app.services.companies.detail(GUILD_A, company.companyId, USER_B).members.every((member) => member.wage === null)).toBe(true);
    expect(() =>
      app.services.companies.setWage({ guildId: GUILD_A, actorUserId: USER_B, companyId: company.companyId, userId: USER_A, wage: 5 }),
    ).toThrow(/chief executive/);
    expect(
      app.services.companies.setWage({ guildId: GUILD_A, actorUserId: USER_A, companyId: company.companyId, userId: USER_B, wage: 12 }),
    ).toEqual({ companyId: company.companyId, userId: USER_B, wage: 12 });
    expect(app.services.companies.detail(GUILD_A, company.companyId, USER_A).members.find((member) => member.userId === USER_B)?.wage).toBe(12);
    app.services.companies.leave({ guildId: GUILD_A, person: person(USER_B, "bea"), company: company.name, idempotencyKey: "leave-bea" });
    expect(() =>
      app.services.companies.setWage({ guildId: GUILD_A, actorUserId: USER_A, companyId: company.companyId, userId: USER_B, wage: 4 }),
    ).toThrow(/not in this corporation/);
    expect(() => app.services.universe.updateSettings(GUILD_A, USER_A, { payCycle: "weekly" })).toThrow(/daily pay cycle/);
  });
});

describe("payroll", () => {
  it("pays current wages from the treasury and leaves the surplus", () => {
    const app = open();
    const company = found(app, 50);
    hire(app, USER_B, "bea", company.name);
    hire(app, USER_C, "cy", company.name);
    app.services.companies.setWage({ guildId: GUILD_A, actorUserId: USER_A, companyId: company.companyId, userId: USER_B, wage: 30 });
    app.services.companies.setWage({ guildId: GUILD_A, actorUserId: USER_A, companyId: company.companyId, userId: USER_C, wage: 10 });
    app.services.payroll.sweep(new Date("2000-01-02T00:00:00.000Z"));
    expect(walletBalance(app.sqlite, GUILD_A, USER_B)).toBe(0);
    rewind(app);
    app.services.payroll.sweep(new Date("2000-01-02T00:00:00.000Z"));
    expect(walletBalance(app.sqlite, GUILD_A, USER_B)).toBe(30);
    expect(walletBalance(app.sqlite, GUILD_A, USER_C)).toBe(10);
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(0);
    expect(treasury(app, company.companyId)).toBe(10);
    expect(app.services.economy.history(GUILD_A, USER_B)).toEqual([
      expect.objectContaining({ label: "Payroll from Payroll Co", delta: 30 }),
    ]);
    expect(app.services.economy.reconcile(GUILD_A).entrySum).toBe(0);
    app.services.payroll.sweep(new Date("2000-01-02T12:00:00.000Z"));
    expect(walletBalance(app.sqlite, GUILD_A, USER_B)).toBe(30);
    expect(treasury(app, company.companyId)).toBe(10);
  });

  it("divides a short treasury in proportion to wages and forfeits the rest", () => {
    const app = open();
    const company = found(app, 20, "Short Co");
    hire(app, USER_B, "bea", company.name);
    hire(app, USER_C, "cy", company.name);
    app.services.companies.setWage({ guildId: GUILD_A, actorUserId: USER_A, companyId: company.companyId, userId: USER_B, wage: 30 });
    app.services.companies.setWage({ guildId: GUILD_A, actorUserId: USER_A, companyId: company.companyId, userId: USER_C, wage: 10 });
    rewind(app);
    app.services.payroll.sweep(new Date("2000-01-02T00:00:00.000Z"));
    expect(walletBalance(app.sqlite, GUILD_A, USER_B)).toBe(15);
    expect(walletBalance(app.sqlite, GUILD_A, USER_C)).toBe(5);
    expect(treasury(app, company.companyId)).toBe(0);
    const run = app.sqlite
      .prepare("SELECT total_owed, total_paid FROM payroll_runs WHERE guild_id = ? AND company_id = ? AND period = ?")
      .get(GUILD_A, company.companyId, "2000-01-02") as { total_owed: number; total_paid: number };
    expect(run).toEqual({ total_owed: 40, total_paid: 20 });
    app.services.companies.setWage({ guildId: GUILD_A, actorUserId: USER_A, companyId: company.companyId, userId: USER_B, wage: 80 });
    app.sqlite.prepare("UPDATE accounts SET balance = 90 WHERE guild_id = ? AND id = ?").run(GUILD_A, treasuryId(company.companyId));
    app.services.payroll.sweep(new Date("2000-01-05T00:00:00.000Z"));
    expect(walletBalance(app.sqlite, GUILD_A, USER_B)).toBe(15 + 80);
    expect(walletBalance(app.sqlite, GUILD_A, USER_C)).toBe(5 + 10);
    expect(
      app.sqlite.prepare("SELECT period FROM payroll_runs WHERE guild_id = ? AND company_id = ? ORDER BY period").all(GUILD_A, company.companyId),
    ).toEqual([{ period: "2000-01-02" }, { period: "2000-01-05" }]);
  });

  it("records an empty treasury as a closed day and does not pay anyone", () => {
    const app = open();
    const company = found(app, 0, "Empty Co");
    hire(app, USER_B, "bea", company.name);
    app.services.companies.setWage({ guildId: GUILD_A, actorUserId: USER_A, companyId: company.companyId, userId: USER_B, wage: 10 });
    rewind(app);
    app.services.payroll.sweep(new Date("2000-01-02T00:00:00.000Z"));
    expect(walletBalance(app.sqlite, GUILD_A, USER_B)).toBe(0);
    expect(treasury(app, company.companyId)).toBe(0);
    const line = app.sqlite
      .prepare("SELECT wage, paid FROM payroll_lines WHERE guild_id = ? AND user_id = ?")
      .get(GUILD_A, USER_B) as { wage: number; paid: number };
    expect(line).toEqual({ wage: 10, paid: 0 });
    const posted = app.sqlite.prepare("SELECT COUNT(*) AS count FROM ledger_transactions WHERE guild_id = ? AND operation_type = 'payroll'").get(GUILD_A) as {
      count: number;
    };
    expect(posted.count).toBe(0);
  });

  it("does not pay a member who has left", () => {
    const app = open();
    const company = found(app, 25, "Left Co");
    hire(app, USER_B, "bea", company.name);
    app.services.companies.setWage({ guildId: GUILD_A, actorUserId: USER_A, companyId: company.companyId, userId: USER_B, wage: 25 });
    app.services.companies.leave({ guildId: GUILD_A, person: person(USER_B, "bea"), company: company.name, idempotencyKey: "leave-bea" });
    rewind(app);
    app.services.payroll.sweep(new Date("2000-01-02T00:00:00.000Z"));
    expect(walletBalance(app.sqlite, GUILD_A, USER_B)).toBe(0);
    expect(treasury(app, company.companyId)).toBe(25);
  });
});
