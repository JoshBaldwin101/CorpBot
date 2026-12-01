import { afterEach, describe, expect, it } from "vitest";
import { AppError } from "../src/errors.js";
import { withImmediate } from "../src/db/tx.js";
import { walletId } from "../src/domains/universe.js";
import { GUILD_A, GUILD_B, USER_A, USER_B, person, primeWork, tempApp, walletBalance } from "./helpers.js";

const apps: { close(): void }[] = [];

afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

function open() {
  const app = tempApp();
  apps.push(app);
  return app;
}

describe("guild isolation and work", () => {
  it("keeps two guilds with the same user completely separate", () => {
    const { services, sqlite } = open();
    primeWork(services, GUILD_A, 10, 0);
    primeWork(services, GUILD_B, 21, 90);
    services.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: "a1" });
    services.economy.work({ guildId: GUILD_B, person: person(USER_A, "ada"), idempotencyKey: "b1" });
    expect(walletBalance(sqlite, GUILD_A, USER_A)).toBe(10);
    expect(walletBalance(sqlite, GUILD_B, USER_A)).toBe(21);
    expect(services.universe.getSettings(GUILD_A).workCooldownSeconds).toBe(0);
    expect(services.universe.getSettings(GUILD_B).workCooldownSeconds).toBe(90);
    const created = services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_A, "ada"),
      name: "Acme",
      idempotencyKey: "co-a",
    });
    expect(() =>
      services.companies.join({ guildId: GUILD_B, person: person(USER_A, "ada"), company: created.companyId, idempotencyKey: "join-b" }),
    ).toThrow(AppError);
    expect(services.companies.list(GUILD_B, USER_A)).toHaveLength(0);
  });

  it("rejects a cross-guild company membership and a cross-guild ledger account", () => {
    const { services, sqlite } = open();
    primeWork(services, GUILD_A, 5, 0);
    primeWork(services, GUILD_B, 5, 0);
    services.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: "wa" });
    services.economy.work({ guildId: GUILD_B, person: person(USER_B, "bea"), idempotencyKey: "wb" });
    const company = services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_A, "ada"),
      name: "Acme",
      idempotencyKey: "co",
    });
    expect(() =>
      sqlite
        .prepare(
          `INSERT INTO company_memberships (guild_id, id, company_id, user_id, status, joined_at)
           VALUES (?, 'm-cross', ?, ?, 'active', ?)`,
        )
        .run(GUILD_B, company.companyId, USER_B, new Date().toISOString()),
    ).toThrow(/FOREIGN KEY/);
    expect(() =>
      sqlite
        .prepare("INSERT INTO ledger_entries (guild_id, id, transaction_id, account_id, delta) VALUES (?, 'e-cross', 'missing', ?, 1)")
        .run(GUILD_B, walletId(USER_A)),
    ).toThrow(/FOREIGN KEY/);
  });

  it("pays an integer inside the inclusive range and honors a zero cooldown", () => {
    const { services, sqlite } = open();
    primeWork(services, GUILD_A, 10, 0);
    services.universe.updateSettings(GUILD_A, USER_A, { workMin: 10, workMax: 12 });
    for (let index = 0; index < 20; index += 1) {
      const result = services.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: `range-${index}` });
      expect(result.award).toBeGreaterThanOrEqual(10);
      expect(result.award).toBeLessThanOrEqual(12);
    }
    expect(walletBalance(sqlite, GUILD_A, USER_A)).toBeGreaterThanOrEqual(200);
  });

  it("blocks a second work until cooldown and still replays the original award", () => {
    const { services, sqlite } = open();
    primeWork(services, GUILD_A, 15, 3600);
    const now = new Date("2026-01-01T00:00:00.000Z");
    const first = services.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: "once", now });
    expect(first.award).toBe(15);
    expect(() =>
      services.economy.work({
        guildId: GUILD_A,
        person: person(USER_A, "ada"),
        idempotencyKey: "twice",
        now: new Date(now.getTime() + 1000),
      }),
    ).toThrow(/available again/);
    const replay = services.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: "once", now });
    expect(replay.award).toBe(15);
    expect(walletBalance(sqlite, GUILD_A, USER_A)).toBe(15);
    expect(() => services.economy.work({ guildId: GUILD_A, person: person(USER_B, "bea"), idempotencyKey: "once" })).toThrow(/already used for something else/);
    expect(walletBalance(sqlite, GUILD_A, USER_B)).toBe(0);
  });
});

describe("ledger safety", () => {
  it("rolls back a failed payment and a thrown write", () => {
    const { services, sqlite } = open();
    primeWork(services, GUILD_A, 10, 0);
    services.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: "seed" });
    expect(() =>
      services.economy.transfer({
        guildId: GUILD_A,
        from: person(USER_A, "ada"),
        to: person(USER_B, "bea"),
        amount: 11,
        idempotencyKey: "too-much",
      }),
    ).toThrow(/too low/);
    expect(walletBalance(sqlite, GUILD_A, USER_A)).toBe(10);
    expect(walletBalance(sqlite, GUILD_A, USER_B)).toBe(0);
    expect(() =>
      withImmediate(sqlite, () => {
        sqlite.prepare("UPDATE accounts SET balance = balance + 5 WHERE guild_id = ? AND id = ?").run(GUILD_A, walletId(USER_A));
        throw new Error("boom");
      }),
    ).toThrow(/boom/);
    expect(walletBalance(sqlite, GUILD_A, USER_A)).toBe(10);
    expect(() => sqlite.prepare("UPDATE ledger_transactions SET operation_type = 'tamper' WHERE guild_id = ?").run(GUILD_A)).toThrow(/append-only/);
  });

  it("reconciles every posting to zero, including explicit issuance", () => {
    const { services, sqlite } = open();
    primeWork(services, GUILD_A, 10, 0);
    services.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: "w" });
    services.economy.transfer({
      guildId: GUILD_A,
      from: person(USER_A, "ada"),
      to: person(USER_B, "bea"),
      amount: 4,
      idempotencyKey: "t",
    });
    const books = services.economy.reconcile(GUILD_A);
    expect(books.entrySum).toBe(0);
    expect(books.balanceSum).toBe(0);
    const issuance = sqlite.prepare("SELECT balance FROM accounts WHERE guild_id = ? AND id = 'sys_issue'").get(GUILD_A) as {
      balance: number;
    };
    expect(issuance.balance).toBe(-10);
  });

  it("does not let a reinstall reset balances or settings", () => {
    const { services, sqlite } = open();
    primeWork(services, GUILD_A, 8, 0);
    services.universe.updateSettings(GUILD_A, USER_A, { currencySymbol: "CX" });
    services.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: "w" });
    services.universe.markRemoved(GUILD_A);
    services.universe.ensureUniverse(GUILD_A, "Server again");
    expect(services.universe.getGuild(GUILD_A)?.status).toBe("active");
    expect(services.universe.getSettings(GUILD_A).currencySymbol).toBe("CX");
    expect(walletBalance(sqlite, GUILD_A, USER_A)).toBe(8);
  });
});

describe("companies", () => {
  it("founds one company atomically and does not duplicate a retry", () => {
    const { services, sqlite } = open();
    services.universe.ensureUniverse(GUILD_A, "A");
    const first = services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_A, "ada"),
      name: "  Acme  Holdings ",
      idempotencyKey: "found",
    });
    const second = services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_A, "ada"),
      name: "Acme Holdings",
      idempotencyKey: "found",
    });
    expect(second.companyId).toBe(first.companyId);
    expect(first.founderShares).toBe(1000);
    expect(first.issuedShares).toBe(1000);
    expect(first.treasury).toBe(0);
    expect(first.ceoUserId).toBe(USER_A);
    const count = sqlite.prepare("SELECT COUNT(*) AS count FROM companies WHERE guild_id = ?").get(GUILD_A) as { count: number };
    expect(count.count).toBe(1);
    const detail = services.companies.detail(GUILD_A, first.companyId, USER_A);
    expect(detail.isCeo).toBe(true);
    expect(detail.memberCount).toBe(1);
    expect(detail.holdings[0]?.shares).toBe(1000);
  });

  it("lets one person join two companies, blocks the CEO from leaving, and guards the treasury", () => {
    const { services, sqlite } = open();
    primeWork(services, GUILD_A, 30, 0);
    services.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: "wage" });
    const east = services.companies.create({ guildId: GUILD_A, founder: person(USER_A, "ada"), name: "East", idempotencyKey: "e" });
    const west = services.companies.create({ guildId: GUILD_A, founder: person(USER_B, "bea"), name: "West", idempotencyKey: "w" });
    services.companies.join({ guildId: GUILD_A, person: person(USER_A, "ada"), company: "West", idempotencyKey: "j1" });
    services.companies.join({ guildId: GUILD_A, person: person(USER_B, "bea"), company: "East", idempotencyKey: "j2" });
    expect(services.companies.list(GUILD_A, USER_A).filter((company) => company.joined)).toHaveLength(2);
    expect(() => services.companies.leave({ guildId: GUILD_A, person: person(USER_A, "ada"), company: "East", idempotencyKey: "leave-ceo" })).toThrow(/chief executive/);
    services.companies.deposit({ guildId: GUILD_A, person: person(USER_A, "ada"), company: "East", amount: 12, idempotencyKey: "dep" });
    expect(() =>
      services.companies.pay({
        guildId: GUILD_A,
        actor: person(USER_B, "bea"),
        recipient: person(USER_B, "bea"),
        company: "East",
        amount: 5,
        idempotencyKey: "nope",
      }),
    ).toThrow(/chief executive/);
    expect(() =>
      services.companies.pay({
        guildId: GUILD_A,
        actor: person(USER_A, "ada"),
        recipient: person(USER_B, "bea"),
        company: east.name,
        amount: 100,
        idempotencyKey: "short",
      }),
    ).toThrow(/too low/);
    const paid = services.companies.pay({
      guildId: GUILD_A,
      actor: person(USER_A, "ada"),
      recipient: person(USER_B, "bea"),
      company: "East",
      amount: 5,
      idempotencyKey: "paid",
    }) as { treasuryBalance: number };
    expect(paid.treasuryBalance).toBe(7);
    expect(walletBalance(sqlite, GUILD_A, USER_B)).toBe(5);
    services.companies.leave({ guildId: GUILD_A, person: person(USER_B, "bea"), company: "East", idempotencyKey: "left" });
    services.companies.join({ guildId: GUILD_A, person: person(USER_B, "bea"), company: "East", idempotencyKey: "rejoin" });
    const active = sqlite
      .prepare("SELECT COUNT(*) AS count FROM company_memberships WHERE guild_id = ? AND company_id = ? AND user_id = ? AND status = 'active'")
      .get(GUILD_A, east.companyId, USER_B) as { count: number };
    const history = sqlite
      .prepare("SELECT COUNT(*) AS count FROM company_memberships WHERE guild_id = ? AND company_id = ? AND user_id = ?")
      .get(GUILD_A, east.companyId, USER_B) as { count: number };
    expect(active.count).toBe(1);
    expect(history.count).toBe(2);
    expect(west.name).toBe("West");
    services.universe.updateSettings(GUILD_A, USER_A, { companiesEnabled: false });
    expect(() => services.companies.create({ guildId: GUILD_A, founder: person(USER_A, "ada"), name: "North", idempotencyKey: "north" })).toThrow(/turned off/);
    expect(services.companies.list(GUILD_A, USER_A)).toHaveLength(2);
    expect(() =>
      sqlite
        .prepare(
          `INSERT INTO share_holdings (
            guild_id, id, company_id, share_class_id, holder_type, holder_user_id, holder_company_id, shares
          ) SELECT guild_id, 'self-own', id, (SELECT id FROM company_share_classes WHERE company_id = companies.id), 'company', NULL, id, 1
            FROM companies WHERE guild_id = ? AND id = ?`,
        )
        .run(GUILD_A, east.companyId),
    ).toThrow(/CHECK/);
  });
});
