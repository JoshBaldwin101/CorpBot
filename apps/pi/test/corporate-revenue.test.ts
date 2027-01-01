import { afterEach, describe, expect, it } from "vitest";
import { executePrefix, executeSlash, formatWorkReply, parsePrefix } from "../src/bot/execute.js";
import { treasuryId } from "../src/domains/companies.js";
import { SELF_EMPLOYMENT_NAME } from "../src/domains/economy.js";
import type { SqliteDatabase } from "../src/db/connection.js";
import { GUILD_A, USER_A, USER_B, person, primeWork, tempApp, walletBalance } from "./helpers.js";

const apps: { close(): void }[] = [];
afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

function open(award = 10) {
  const app = tempApp();
  apps.push(app);
  primeWork(app.services, GUILD_A, award, 0);
  return app;
}

function found(app: ReturnType<typeof open>, name = "Northline") {
  return app.services.companies.create({
    guildId: GUILD_A,
    founder: person(USER_A, "ada"),
    name,
    idempotencyKey: `found-${name}`,
  });
}

function balanceOf(sqlite: SqliteDatabase, guildId: string, accountId: string): number {
  const row = sqlite.prepare("SELECT balance FROM accounts WHERE guild_id = ? AND id = ?").get(guildId, accountId) as
    | { balance: number }
    | undefined;
  return row?.balance ?? 0;
}

function remembered(sqlite: SqliteDatabase, userId = USER_A): string | null | undefined {
  const row = sqlite.prepare("SELECT company_id FROM work_employers WHERE guild_id = ? AND user_id = ?").get(GUILD_A, userId) as
    | { company_id: string | null }
    | undefined;
  return row ? row.company_id : undefined;
}

describe("corporate work revenue", () => {
  it("mints a wage only for self employment", () => {
    const app = open();
    const company = found(app);
    const result = app.services.economy.work({
      guildId: GUILD_A,
      person: person(USER_A, "ada"),
      idempotencyKey: "self",
      employer: "self",
    });
    expect(result.award).toBe(10);
    expect(result.corporateRevenue).toBe(0);
    expect(result.employerCompanyId).toBeNull();
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(10);
    expect(balanceOf(app.sqlite, GUILD_A, treasuryId(company.companyId))).toBe(0);
    expect(balanceOf(app.sqlite, GUILD_A, "sys_issue")).toBe(-10);
    expect(remembered(app.sqlite)).toBeNull();
    const books = app.services.economy.reconcile(GUILD_A);
    expect(books.entrySum).toBe(0);
    expect(books.balanceSum).toBe(0);
  });

  it("pays the employee the same wage and adds the rounded bonus to the treasury", () => {
    const app = open();
    app.services.universe.updateSettings(GUILD_A, USER_A, { corporateRevenueRateBps: 1000 });
    const company = found(app);
    const employed = app.services.economy.work({
      guildId: GUILD_A,
      person: person(USER_A, "ada"),
      idempotencyKey: "employed",
      employer: company.companyId,
    });
    const alone = app.services.economy.work({
      guildId: GUILD_A,
      person: person(USER_B, "bea"),
      idempotencyKey: "alone",
      employer: SELF_EMPLOYMENT_NAME,
    });
    expect(employed.award).toBe(alone.award);
    expect(employed.corporateRevenue).toBe(1);
    expect(employed.employerName).toBe("Northline");
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(10);
    expect(balanceOf(app.sqlite, GUILD_A, treasuryId(company.companyId))).toBe(1);
    expect(balanceOf(app.sqlite, GUILD_A, "sys_issue")).toBe(-21);
    expect(app.services.economy.history(GUILD_A, USER_A, 5)[0]?.label).toBe("Wage at Northline");
    const books = app.services.economy.reconcile(GUILD_A);
    expect(books.entrySum).toBe(0);
    expect(books.balanceSum).toBe(0);
    expect(app.services.companies.detail(GUILD_A, company.companyId, USER_A).corporateEfficiency).toBe(1);
  });

  it("remembers the last employer, including a return to self employment", () => {
    const app = open();
    app.services.universe.updateSettings(GUILD_A, USER_A, { corporateRevenueRateBps: 1000 });
    const company = found(app);
    app.services.economy.work({
      guildId: GUILD_A,
      person: person(USER_A, "ada"),
      idempotencyKey: "choose",
      employer: company.companyId,
    });
    const repeated = app.services.economy.work({
      guildId: GUILD_A,
      person: person(USER_A, "ada"),
      idempotencyKey: "repeat",
    });
    expect(repeated.employerCompanyId).toBe(company.companyId);
    expect(repeated.corporateRevenue).toBe(1);
    expect(balanceOf(app.sqlite, GUILD_A, treasuryId(company.companyId))).toBe(2);

    app.services.economy.work({
      guildId: GUILD_A,
      person: person(USER_A, "ada"),
      idempotencyKey: "leave-it",
      employer: "self",
    });
    const after = app.services.economy.work({
      guildId: GUILD_A,
      person: person(USER_A, "ada"),
      idempotencyKey: "after-self",
    });
    expect(after.employerCompanyId).toBeNull();
    expect(after.corporateRevenue).toBe(0);
    expect(balanceOf(app.sqlite, GUILD_A, treasuryId(company.companyId))).toBe(2);
    expect(remembered(app.sqlite)).toBeNull();
    expect(app.services.economy.history(GUILD_A, USER_A, 5)[0]?.label).toBe("Wage");
  });

  it("rejects a corporation the member does not belong to, including a shareholder and a dissolved one", () => {
    const app = open();
    app.services.universe.updateSettings(GUILD_A, USER_A, { corporateRevenueRateBps: 1000 });
    const company = found(app);
    app.services.economy.work({
      guildId: GUILD_A,
      person: person(USER_B, "bea"),
      idempotencyKey: "bea-self",
      employer: "self",
    });
    const shareClass = app.sqlite
      .prepare("SELECT id FROM company_share_classes WHERE guild_id = ? AND company_id = ?")
      .get(GUILD_A, company.companyId) as { id: string };
    app.sqlite
      .prepare(
        `INSERT INTO share_holdings (
          guild_id, id, company_id, share_class_id, holder_type, holder_user_id, holder_company_id, shares
        ) VALUES (?, 'h-outsider', ?, ?, 'user', ?, NULL, 1)`,
      )
      .run(GUILD_A, company.companyId, shareClass.id, USER_B);

    expect(() =>
      app.services.economy.work({
        guildId: GUILD_A,
        person: person(USER_B, "bea"),
        idempotencyKey: "shareholder",
        employer: company.companyId,
      }),
    ).toThrow(/yourself or for a corporation/);
    expect(walletBalance(app.sqlite, GUILD_A, USER_B)).toBe(10);
    expect(balanceOf(app.sqlite, GUILD_A, treasuryId(company.companyId))).toBe(0);
    expect(remembered(app.sqlite, USER_B)).toBeNull();

    const outsider = person("200000000000000099", "cam");
    expect(() =>
      app.services.economy.work({
        guildId: GUILD_A,
        person: outsider,
        idempotencyKey: "outsider",
        employer: company.companyId,
      }),
    ).toThrow(/yourself or for a corporation/);
    expect(walletBalance(app.sqlite, GUILD_A, outsider.userId)).toBe(0);

    app.sqlite.prepare("UPDATE companies SET status = 'dissolved' WHERE guild_id = ? AND id = ?").run(GUILD_A, company.companyId);
    expect(() =>
      app.services.economy.work({
        guildId: GUILD_A,
        person: person(USER_A, "ada"),
        idempotencyKey: "dissolved",
        employer: company.companyId,
      }),
    ).toThrow(/yourself or for a corporation/);
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(0);
    expect(balanceOf(app.sqlite, GUILD_A, "sys_issue")).toBe(-10);
  });

  it("falls back to self employment when the remembered corporation is no longer available", () => {
    const app = open();
    app.services.universe.updateSettings(GUILD_A, USER_A, { corporateRevenueRateBps: 1000 });
    const company = found(app);
    app.services.companies.join({
      guildId: GUILD_A,
      person: person(USER_B, "bea"),
      company: company.companyId,
      idempotencyKey: "bea-joins",
    });
    const worked = app.services.economy.work({
      guildId: GUILD_A,
      person: person(USER_B, "bea"),
      idempotencyKey: "bea-works",
      employer: company.companyId,
    });
    expect(worked.corporateRevenue).toBe(1);
    app.services.companies.leave({
      guildId: GUILD_A,
      person: person(USER_B, "bea"),
      company: company.companyId,
      idempotencyKey: "bea-leaves",
    });
    const fallen = app.services.economy.work({
      guildId: GUILD_A,
      person: person(USER_B, "bea"),
      idempotencyKey: "bea-again",
    });
    expect(fallen.employerCompanyId).toBeNull();
    expect(fallen.corporateRevenue).toBe(0);
    expect(balanceOf(app.sqlite, GUILD_A, treasuryId(company.companyId))).toBe(1);
    expect(remembered(app.sqlite, USER_B)).toBeNull();
  });

  it("pays a smaller bonus once the roster passes a quarter of the member cap", () => {
    const app = open(100);
    app.services.universe.updateSettings(GUILD_A, USER_A, { corporateRevenueRateBps: 1000, memberCap: 20 });
    const company = found(app);
    for (let index = 0; index < 9; index += 1) {
      const userId = `3100000000000000${String(index).padStart(2, "0")}`;
      app.services.companies.join({
        guildId: GUILD_A,
        person: person(userId, `member${index}`),
        company: company.companyId,
        idempotencyKey: `join-${index}`,
      });
      if (index === 3) {
        const atFive = app.services.economy.work({
          guildId: GUILD_A,
          person: person(USER_A, "ada"),
          idempotencyKey: "at-five",
          employer: company.companyId,
        });
        expect(atFive.corporateRevenue).toBe(10);
      }
    }
    const atTen = app.services.economy.work({
      guildId: GUILD_A,
      person: person(USER_A, "ada"),
      idempotencyKey: "at-ten",
      employer: company.companyId,
    });
    expect(atTen.corporateRevenue).toBe(4);
    expect(atTen.corporateRevenue).toBeLessThan(10);
    expect(formatWorkReply(atTen, 1000)).toBe(
      "Worked for Northline. Generated 4 CR in corporate revenue. Earned 100 CR. Your balance is 200 CR.",
    );
    expect(balanceOf(app.sqlite, GUILD_A, treasuryId(company.companyId))).toBe(14);
    expect(app.services.companies.detail(GUILD_A, company.companyId, USER_A).memberCount).toBe(10);
  });

  it("credits nothing when the rate is zero or the bonus rounds away", () => {
    const app = open();
    const company = found(app);
    const zeroRate = app.services.economy.work({
      guildId: GUILD_A,
      person: person(USER_A, "ada"),
      idempotencyKey: "zero-rate",
      employer: company.companyId,
    });
    expect(zeroRate.corporateRevenue).toBe(0);
    expect(zeroRate.employerName).toBe("Northline");
    expect(balanceOf(app.sqlite, GUILD_A, treasuryId(company.companyId))).toBe(0);
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(10);

    app.services.universe.updateSettings(GUILD_A, USER_A, { corporateRevenueRateBps: 100, workMin: 1, workMax: 1 });
    const rounded = app.services.economy.work({
      guildId: GUILD_A,
      person: person(USER_A, "ada"),
      idempotencyKey: "rounded-away",
      employer: company.companyId,
    });
    expect(rounded.award).toBe(1);
    expect(rounded.corporateRevenue).toBe(0);
    expect(balanceOf(app.sqlite, GUILD_A, treasuryId(company.companyId))).toBe(0);
  });

  it("replays one wage and does not change employer during a cooldown", () => {
    const app = open();
    app.services.universe.updateSettings(GUILD_A, USER_A, { corporateRevenueRateBps: 1000, workCooldownSeconds: 3600 });
    const company = found(app);
    const now = new Date("2026-06-01T00:00:00.000Z");
    const first = app.services.economy.work({
      guildId: GUILD_A,
      person: person(USER_A, "ada"),
      idempotencyKey: "once",
      employer: company.companyId,
      now,
    });
    const replay = app.services.economy.work({
      guildId: GUILD_A,
      person: person(USER_A, "ada"),
      idempotencyKey: "once",
      employer: company.companyId,
      now,
    });
    expect(replay.transactionId).toBe(first.transactionId);
    expect(replay.corporateRevenue).toBe(1);
    expect(balanceOf(app.sqlite, GUILD_A, treasuryId(company.companyId))).toBe(1);
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(10);

    expect(() =>
      app.services.economy.work({
        guildId: GUILD_A,
        person: person(USER_A, "ada"),
        idempotencyKey: "too-soon",
        employer: "self",
        now: new Date(now.getTime() + 1000),
      }),
    ).toThrow(/available again/);
    expect(remembered(app.sqlite)).toBe(company.companyId);
    expect(() =>
      app.services.economy.work({
        guildId: GUILD_A,
        person: person(USER_A, "ada"),
        idempotencyKey: "not-eligible",
        employer: "missing",
        now: new Date(now.getTime() + 1000),
      }),
    ).toThrow(/yourself or for a corporation/);
    expect(remembered(app.sqlite)).toBe(company.companyId);
    expect(balanceOf(app.sqlite, GUILD_A, treasuryId(company.companyId))).toBe(1);
  });

  it("keeps paying an existing corporation when new corporations are turned off", () => {
    const app = open();
    const company = found(app);
    app.services.universe.updateSettings(GUILD_A, USER_A, { corporateRevenueRateBps: 1000, companiesEnabled: false });
    const result = app.services.economy.work({
      guildId: GUILD_A,
      person: person(USER_A, "ada"),
      idempotencyKey: "still",
      employer: company.companyId,
    });
    expect(result.corporateRevenue).toBe(1);
  });

  it("describes the employer in /work and corporate efficiency in /corporation info", () => {
    const app = open();
    app.services.universe.updateSettings(GUILD_A, USER_A, { corporateRevenueRateBps: 1000 });
    const company = found(app);
    const call = {
      guildId: GUILD_A,
      user: person(USER_A, "ada"),
      origin: "https://corpbot.app",
      options: { employer: company.companyId },
    };
    expect(parsePrefix("!work Northline")).toBeNull();
    expect(parsePrefix("!w Northline")).toBeNull();
    expect(executeSlash(app.services, { ...call, name: "work", idempotencyKey: "slash" })).toBe(
      "Worked for Northline. Generated 1 CR in corporate revenue. Earned 10 CR. Your balance is 10 CR.",
    );
    const remembered = { ...call, idempotencyKey: "remembered", options: {} };
    const repeated = executeSlash(app.services, { ...remembered, name: "work" });
    expect(repeated).toBe("Worked for Northline. Generated 1 CR in corporate revenue. Earned 10 CR. Your balance is 20 CR.");
    expect(executeSlash(app.services, { ...remembered, name: "w" })).toBe("That command is now /work.");
    expect(
      executePrefix(app.services, {
        guildId: call.guildId,
        user: call.user,
        origin: call.origin,
        idempotencyKey: "remembered",
        invocation: parsePrefix("!work")!,
      }),
    ).toBe(repeated);
    expect(
      executePrefix(app.services, {
        guildId: call.guildId,
        user: call.user,
        origin: call.origin,
        idempotencyKey: "remembered",
        invocation: parsePrefix("!w")!,
      }),
    ).toBe(repeated);
    app.services.universe.updateSettings(GUILD_A, USER_A, { corporateRevenueRateBps: 100, workMin: 1, workMax: 1 });
    expect(
      executeSlash(app.services, {
        ...call,
        name: "work",
        idempotencyKey: "tiny",
        options: { employer: company.companyId },
      }),
    ).toBe("Worked for Northline. Generated 0 CR in corporate revenue. Earned 1 CR. Your balance is 21 CR.");
    expect(
      executeSlash(app.services, {
        ...call,
        name: "work",
        idempotencyKey: "alone",
        options: { employer: "self" },
      }),
    ).toBe("Worked independently. Earned 1 CR. Your balance is 22 CR.");
    expect(
      executePrefix(app.services, {
        guildId: call.guildId,
        user: call.user,
        origin: call.origin,
        idempotencyKey: "repeat-self",
        invocation: parsePrefix("!w")!,
      }),
    ).toBe("Worked independently. Earned 1 CR. Your balance is 23 CR.");
    const info = executeSlash(app.services, {
      ...call,
      name: "corporation",
      subcommand: "info",
      idempotencyKey: "info",
      options: { corporation: company.companyId },
    });
    expect(info).toContain("Corporate efficiency 100.00%.");
  });

  it("omits corporate revenue when the rate is zero and keeps the currency and cooldown text", () => {
    const app = open();
    const company = found(app);
    const call = {
      guildId: GUILD_A,
      user: person(USER_A, "ada"),
      origin: "https://corpbot.app",
      options: { employer: company.companyId },
    };
    expect(executeSlash(app.services, { ...call, name: "work", idempotencyKey: "zero" })).toBe(
      "Worked for Northline. Earned 10 CR. Your balance is 10 CR.",
    );
    const now = Date.parse("2026-06-01T00:00:00.000Z");
    const nextEligibleAt = new Date(now + 60_000).toISOString();
    const paid = {
      award: 63,
      balance: 630,
      currencySymbol: "$MH",
      nextEligibleAt,
      corporateRevenue: 25,
    };
    expect(formatWorkReply({ ...paid, employerName: "Josh Corp" }, 1000, now)).toBe(
      "Worked for Josh Corp. Generated 25 $MH in corporate revenue. Earned 63 $MH. Your balance is 630 $MH. Next wage 1m 0s.",
    );
    expect(formatWorkReply({ ...paid, employerName: null, corporateRevenue: 0 }, 1000, now)).toBe(
      "Worked independently. Earned 63 $MH. Your balance is 630 $MH. Next wage 1m 0s.",
    );
    expect(formatWorkReply({ ...paid, employerName: "Josh Corp", corporateRevenue: 0 }, 0, now)).toBe(
      "Worked for Josh Corp. Earned 63 $MH. Your balance is 630 $MH. Next wage 1m 0s.",
    );
  });
});
