import { overviewHistorySchema, overviewSchema } from "@corpbot/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildServer } from "../src/api/server.js";
import { postBalanced } from "../src/domains/ledger.js";
import { payloadHash } from "../src/ids.js";
import { walletId } from "../src/domains/universe.js";
import { AppError } from "../src/errors.js";
import { GUILD_A, GUILD_B, USER_A, USER_B, person, primeWork, tempApp, walletBalance } from "./helpers.js";

const USER_C = "200000000000000003";
const YESTERDAY = new Date("2026-11-16T12:00:00.000Z");
const TODAY = new Date("2026-11-17T15:00:00.000Z");
const AS_OF = new Date("2026-11-17T18:00:00.000Z");
const apps: { close(): void }[] = [];

afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

function open() {
  const app = tempApp();
  apps.push(app);
  return app;
}

function sessionFor(app: ReturnType<typeof open>, guilds: { id: string; name: string; owner?: boolean; permissions?: string }[] = []) {
  return app.services.sessions.create({
    tokenHash: "ab".repeat(32),
    userId: USER_A,
    username: "ada",
    globalName: "Ada",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    guilds: guilds.map((guild) => ({
      id: guild.id,
      name: guild.name,
      icon: null,
      owner: guild.owner ?? false,
      permissions: guild.permissions ?? "0",
    })),
  });
}

function shareClassId(app: ReturnType<typeof open>, companyId: string): string {
  const row = app.sqlite.prepare("SELECT id FROM company_share_classes WHERE guild_id = ? AND company_id = ?").get(GUILD_A, companyId) as {
    id: string;
  };
  return row.id;
}

function giveUserShares(app: ReturnType<typeof open>, companyId: string, userId: string, shares: number, id: string) {
  app.sqlite
    .prepare(
      `INSERT INTO share_holdings (
        guild_id, id, company_id, share_class_id, holder_type, holder_user_id, holder_company_id, shares
      ) VALUES (?, ?, ?, ?, 'user', ?, NULL, ?)`,
    )
    .run(GUILD_A, id, companyId, shareClassId(app, companyId), userId, shares);
}

describe("personal overview", () => {
  it("separates an opening balance from wages and a payment received inside the day", () => {
    const app = open();
    primeWork(app.services, GUILD_A, 25, 0);
    app.services.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: "open", now: YESTERDAY });
    app.services.universe.updateSettings(GUILD_A, USER_A, { workMin: 10, workMax: 10 });
    app.services.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: "wage", now: TODAY });
    app.services.economy.work({ guildId: GUILD_B, person: person(USER_B, "bea"), idempotencyKey: "ignored" });
    primeWork(app.services, GUILD_A, 10, 0);
    app.services.economy.work({ guildId: GUILD_A, person: person(USER_B, "bea"), idempotencyKey: "bea", now: TODAY });
    app.services.economy.transfer({
      guildId: GUILD_A,
      from: person(USER_B, "bea"),
      to: person(USER_A, "ada"),
      amount: 5,
      idempotencyKey: "pay",
      now: new Date("2026-11-17T15:05:00.000Z"),
    });

    const series = app.services.economy.walletSeries(GUILD_A, USER_A, "1D", AS_OF);
    expect(series.opening).toBe(25);
    expect(series.closing).toBe(40);
    expect(series.change).toBe(15);
    expect(series.changePercent).toBe(60);
    expect(series.coverage).toBe("complete");
    expect(series.breakdown).toEqual([
      { key: "wages", label: "Wages earned", amount: 10 },
      { key: "received", label: "Payments received", amount: 5 },
    ]);
    expect(series.breakdown.reduce((sum, row) => sum + row.amount, 0)).toBe(series.change);
    expect(new Set(series.points.map((point) => point.value))).toEqual(new Set([25, 35, 40]));
    expect(walletBalance(app.sqlite, GUILD_B, USER_A)).toBe(0);
  });

  it("shows the first wage without a percentage when the day opens at zero", () => {
    const app = open();
    primeWork(app.services, GUILD_A, 25, 0);
    app.services.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: "first", now: TODAY });
    const series = app.services.economy.walletSeries(GUILD_A, USER_A, "1D", AS_OF);
    expect(series.opening).toBe(0);
    expect(series.closing).toBe(25);
    expect(series.change).toBe(25);
    expect(series.changePercent).toBeNull();
    expect(series.breakdown).toEqual([{ key: "wages", label: "Wages earned", amount: 25 }]);
  });

  it("draws a flat line and a zero change when nothing posts in the period", () => {
    const app = open();
    primeWork(app.services, GUILD_A, 25, 0);
    app.services.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: "yesterday", now: YESTERDAY });
    const series = app.services.economy.walletSeries(GUILD_A, USER_A, "1D", AS_OF);
    expect(series.opening).toBe(25);
    expect(series.closing).toBe(25);
    expect(series.change).toBe(0);
    expect(series.changePercent).toBe(0);
    expect(series.breakdown).toEqual([]);
    expect(series.points.length).toBeGreaterThan(1);
    expect(series.points.every((point) => point.value === 25)).toBe(true);
  });

  it("keeps two guilds with the same player separate", () => {
    const app = open();
    primeWork(app.services, GUILD_A, 100, 0);
    primeWork(app.services, GUILD_B, 900, 0);
    app.services.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: "a", now: TODAY });
    app.services.economy.work({ guildId: GUILD_B, person: person(USER_A, "ada"), idempotencyKey: "b", now: TODAY });
    expect(app.services.economy.walletSeries(GUILD_A, USER_A, "1D", AS_OF).closing).toBe(100);
    expect(app.services.economy.walletSeries(GUILD_B, USER_A, "1D", AS_OF).closing).toBe(900);
  });

  it("attributes sends, deposits, company payments, and unknown movements", () => {
    const app = open();
    primeWork(app.services, GUILD_A, 100, 0);
    const today = TODAY;
    app.services.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: "wage", now: today });
    app.services.economy.work({ guildId: GUILD_A, person: person(USER_B, "bea"), idempotencyKey: "bea", now: today });
    app.services.economy.transfer({
      guildId: GUILD_A,
      from: person(USER_A, "ada"),
      to: person(USER_B, "bea"),
      amount: 20,
      idempotencyKey: "sent",
      now: today,
    });
    const company = app.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_A, "ada"),
      name: "Acme",
      idempotencyKey: "acme",
    });
    app.services.companies.deposit({
      guildId: GUILD_A,
      person: person(USER_A, "ada"),
      company: company.companyId,
      amount: 30,
      idempotencyKey: "deposit",
      now: today,
    });
    app.services.companies.pay({
      guildId: GUILD_A,
      actor: person(USER_A, "ada"),
      recipient: person(USER_B, "bea"),
      company: company.companyId,
      amount: 15,
      idempotencyKey: "payroll",
      now: today,
    });
    postBalanced(app.sqlite, {
      guildId: GUILD_A,
      idempotencyKey: "mystery",
      payloadHash: payloadHash({ op: "mystery" }),
      actorUserId: USER_A,
      operationType: "mystery",
      createdAt: today.toISOString(),
      context: {},
      entries: [
        { accountId: walletId(USER_A), delta: 7 },
        { accountId: "sys_issue", delta: -7 },
      ],
      result: { ok: true },
    });

    const ada = app.services.economy.walletSeries(GUILD_A, USER_A, "1D", AS_OF);
    expect(ada.breakdown).toEqual([
      { key: "wages", label: "Wages earned", amount: 100 },
      { key: "sent", label: "Payments sent", amount: -20 },
      { key: "deposits", label: "Deposits to corporations", amount: -30 },
      { key: "other", label: "Other activity", amount: 7 },
    ]);
    expect(ada.change).toBe(57);
    expect(ada.breakdown.reduce((sum, row) => sum + row.amount, 0)).toBe(ada.change);
    const bea = app.services.economy.walletSeries(GUILD_B, USER_B, "1D", AS_OF);
    expect(bea.closing).toBe(0);
    expect(app.services.economy.walletSeries(GUILD_A, USER_B, "1D", AS_OF).breakdown).toEqual([
      { key: "wages", label: "Wages earned", amount: 100 },
      { key: "received", label: "Payments received", amount: 20 },
      { key: "company_payments", label: "Payments from corporations", amount: 15 },
    ]);
  });

  it("excludes treasury cash and lists a founder once", () => {
    const app = open();
    primeWork(app.services, GUILD_A, 600, 0);
    app.services.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: "wage", now: TODAY });
    const company = app.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_A, "ada"),
      name: "Acme",
      idempotencyKey: "acme",
    });
    app.services.companies.deposit({
      guildId: GUILD_A,
      person: person(USER_A, "ada"),
      company: company.name,
      amount: 500,
      idempotencyKey: "deposit",
      now: TODAY,
    });
    const session = sessionFor(app, [{ id: GUILD_A, name: "Alpha", owner: true }]);
    const overview = app.services.overview(session, GUILD_A);
    expect(overview.balance).toBe(100);
    expect(overview.basis).toBe("cash");
    expect(overview.currencyName).toBe("Credits");
    expect(overview.currencySymbol).toBe("CR");
    expect(overview.moneyUnit).toBe("custom");
    expect(overview.availableCash).toBeNull();
    expect(overview.corporations).toEqual({
      status: "ok",
      total: 1,
      items: [{ companyId: company.companyId, name: "Acme", isCeo: true, shares: 1000, issuedShares: 1000 }],
    });
    expect(overviewSchema.safeParse(overview).success).toBe(true);
    const history = app.services.overviewHistory(session, GUILD_A, "1D", AS_OF);
    expect(history.closing).toBe(100);
    expect(overviewHistorySchema.safeParse(history).success).toBe(true);
  });

  it("includes a shareless CEO and a non-member shareholder, but not a member without shares", () => {
    const app = open();
    primeWork(app.services, GUILD_A, 1, 0);
    app.services.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: "a", now: TODAY });
    app.services.economy.work({ guildId: GUILD_A, person: person(USER_B, "bea"), idempotencyKey: "b", now: TODAY });
    app.services.economy.work({ guildId: GUILD_A, person: person(USER_C, "cam"), idempotencyKey: "c", now: TODAY });
    const company = app.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_A, "ada"),
      name: "Acme",
      idempotencyKey: "acme",
    });
    app.sqlite.prepare("UPDATE share_holdings SET shares = 0 WHERE guild_id = ? AND company_id = ? AND holder_user_id = ?").run(
      GUILD_A,
      company.companyId,
      USER_A,
    );
    giveUserShares(app, company.companyId, USER_B, 100, "h-bea");
    app.services.companies.join({ guildId: GUILD_A, person: person(USER_C, "cam"), company: company.companyId, idempotencyKey: "join" });

    expect(app.services.companies.listForViewer(GUILD_A, USER_A).items).toEqual([
      { companyId: company.companyId, name: "Acme", isCeo: true, shares: 0, issuedShares: 1000 },
    ]);
    expect(app.services.companies.listForViewer(GUILD_A, USER_B).items).toEqual([
      { companyId: company.companyId, name: "Acme", isCeo: false, shares: 100, issuedShares: 1000 },
    ]);
    expect(app.services.companies.listForViewer(GUILD_A, USER_C).items).toEqual([]);
  });

  it("does not treat shares owned by a corporation as the CEO's personal stake", () => {
    const app = open();
    primeWork(app.services, GUILD_A, 1, 0);
    const acme = app.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_A, "ada"),
      name: "Acme",
      idempotencyKey: "acme",
    });
    const beta = app.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_B, "bea"),
      name: "Beta",
      idempotencyKey: "beta",
    });
    app.sqlite
      .prepare(
        `INSERT INTO share_holdings (
          guild_id, id, company_id, share_class_id, holder_type, holder_user_id, holder_company_id, shares
        ) VALUES (?, 'h-corp', ?, ?, 'company', NULL, ?, 10)`,
      )
      .run(GUILD_A, beta.companyId, shareClassId(app, beta.companyId), acme.companyId);
    expect(app.services.companies.listForViewer(GUILD_A, USER_A).items.map((item) => item.name)).toEqual(["Acme"]);
  });

  it("sorts CEOs first, then ownership, then name, and caps the returned rows", () => {
    const app = open();
    primeWork(app.services, GUILD_A, 1, 0);
    const zed = app.services.companies.create({ guildId: GUILD_A, founder: person(USER_A, "ada"), name: "Zed", idempotencyKey: "zed" });
    const alpha = app.services.companies.create({ guildId: GUILD_A, founder: person(USER_B, "bea"), name: "Alpha", idempotencyKey: "alpha" });
    const bravo = app.services.companies.create({ guildId: GUILD_A, founder: person(USER_B, "bea"), name: "Bravo", idempotencyKey: "bravo" });
    const middle = app.services.companies.create({ guildId: GUILD_A, founder: person(USER_B, "bea"), name: "Middle", idempotencyKey: "middle" });
    app.sqlite.prepare("UPDATE share_holdings SET shares = 0 WHERE guild_id = ? AND company_id = ?").run(GUILD_A, zed.companyId);
    app.services.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: "member", now: TODAY });
    giveUserShares(app, alpha.companyId, USER_A, 10, "h-alpha");
    giveUserShares(app, bravo.companyId, USER_A, 10, "h-bravo");
    giveUserShares(app, middle.companyId, USER_A, 50, "h-middle");
    expect(app.services.companies.listForViewer(GUILD_A, USER_A).items.map((item) => item.name)).toEqual(["Zed", "Middle", "Alpha", "Bravo"]);

    app.sqlite.prepare("UPDATE company_share_classes SET issued = 0 WHERE guild_id = ? AND company_id = ?").run(GUILD_A, alpha.companyId);
    const issued = app.services.companies.listForViewer(GUILD_A, USER_A).items.find((item) => item.name === "Alpha");
    expect(issued?.issuedShares).toBe(0);

    for (let index = 0; index < 51; index += 1) {
      app.services.companies.create({
        guildId: GUILD_A,
        founder: person(USER_A, "ada"),
        name: `Extra ${index.toString().padStart(2, "0")}`,
        idempotencyKey: `extra-${index}`,
      });
    }
    const capped = app.services.companies.listForViewer(GUILD_A, USER_A);
    expect(capped.total).toBe(55);
    expect(capped.items).toHaveLength(50);
  });

  it("keeps a custom currency unit instead of calling it dollars", () => {
    const app = open();
    primeWork(app.services, GUILD_A, 5, 0);
    app.services.universe.updateSettings(GUILD_A, USER_A, { currencyName: "Gold", currencySymbol: "GP" });
    const session = sessionFor(app, [{ id: GUILD_A, name: "Alpha", owner: true }]);
    expect(app.services.overview(session, GUILD_A).moneyUnit).toBe("custom");
    expect(app.services.overviewHistory(session, GUILD_A, "ALL", AS_OF).moneyUnit).toBe("custom");
  });

  it("still lists owned corporations after new ones are disabled", () => {
    const app = open();
    primeWork(app.services, GUILD_A, 1, 0);
    app.services.companies.create({ guildId: GUILD_A, founder: person(USER_A, "ada"), name: "Acme", idempotencyKey: "acme" });
    app.services.universe.updateSettings(GUILD_A, USER_A, { companiesEnabled: false });
    const session = sessionFor(app, [{ id: GUILD_A, name: "Alpha", owner: true }]);
    const overview = app.services.overview(session, GUILD_A);
    expect(overview.features.companiesEnabled).toBe(false);
    expect(overview.corporations.status === "ok" && overview.corporations.items).toHaveLength(1);
  });

  it("does not create a wallet while reading history", () => {
    const app = open();
    primeWork(app.services, GUILD_A, 5, 0);
    const before = (app.sqlite.prepare("SELECT COUNT(*) AS count FROM accounts").get() as { count: number }).count;
    const series = app.services.economy.walletSeries(GUILD_A, USER_A, "1D", AS_OF);
    const after = (app.sqlite.prepare("SELECT COUNT(*) AS count FROM accounts").get() as { count: number }).count;
    expect(after).toBe(before);
    expect(series.closing).toBe(0);
    expect(series.coverage).toBe("complete");
    expect(series.change).toBe(0);
  });

  it("reports a data defect instead of a fabricated series when the ledger and balance disagree", () => {
    const app = open();
    primeWork(app.services, GUILD_A, 25, 0);
    app.services.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: "wage", now: TODAY });
    app.sqlite.prepare("UPDATE accounts SET balance = balance + 1 WHERE guild_id = ? AND id = ?").run(GUILD_A, walletId(USER_A));
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const series = app.services.economy.walletSeries(GUILD_A, USER_A, "1D", AS_OF);
    expect(series.coverage).toBe("none");
    expect(series.opening).toBeNull();
    expect(series.closing).toBeNull();
    expect(series.change).toBeNull();
    expect(series.breakdown).toEqual([]);
    expect(series.points).toEqual([]);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it("bounds plotted points without changing the opening, closing, or change", () => {
    const app = open();
    primeWork(app.services, GUILD_A, 0, 0);
    app.services.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: "zero", now: TODAY });
    app.sqlite.exec("BEGIN IMMEDIATE");
    try {
      for (let index = 0; index < 420; index += 1) {
        postBalanced(app.sqlite, {
          guildId: GUILD_A,
          idempotencyKey: `point-${index}`,
          payloadHash: payloadHash({ index }),
          actorUserId: USER_A,
          operationType: "work",
          createdAt: "2026-11-17T12:00:00.000Z",
          context: {},
          entries: [
            { accountId: walletId(USER_A), delta: 1 },
            { accountId: "sys_issue", delta: -1 },
          ],
          result: { index },
        });
      }
      app.sqlite.exec("COMMIT");
    } catch (error) {
      app.sqlite.exec("ROLLBACK");
      throw error;
    }
    const series = app.services.economy.walletSeries(GUILD_A, USER_A, "1D", AS_OF);
    expect(series.opening).toBe(0);
    expect(series.closing).toBe(420);
    expect(series.change).toBe(420);
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(420);
    expect(series.points.length).toBeLessThanOrEqual(400);
    expect(series.points[0]?.value).toBe(0);
    expect(series.points[series.points.length - 1]?.value).toBe(420);
  });

  it("rejects a history read for a guild outside the session and an unknown range", async () => {
    const app = open();
    primeWork(app.services, GUILD_A, 9, 0);
    app.services.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: "wage" });
    const server = buildServer({
      services: app.services,
      sqlite: app.sqlite,
      internalToken: "pi-test-token",
      resolveAdmin: async () => false,
    });
    const created = await server.inject({
      method: "POST",
      url: "/v1/sessions",
      headers: { authorization: "Bearer pi-test-token" },
      payload: {
        tokenHash: "cd".repeat(32),
        userId: USER_A,
        username: "ada",
        globalName: "Ada",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        guilds: [{ id: GUILD_A, name: "Alpha", icon: null, owner: false, permissions: "0" }],
      },
    });
    expect(created.statusCode).toBe(200);
    const headers = { authorization: "Bearer pi-test-token", "x-session-hash": "cd".repeat(32) };
    expect((await server.inject({ method: "GET", url: `/v1/guilds/${GUILD_B}/overview/history?range=1D`, headers })).statusCode).toBe(403);
    expect((await server.inject({ method: "GET", url: `/v1/guilds/${GUILD_A}/overview/history?range=2D`, headers })).statusCode).toBe(422);
    const history = await server.inject({ method: "GET", url: `/v1/guilds/${GUILD_A}/overview/history?range=1D`, headers });
    expect(history.statusCode).toBe(200);
    expect(history.json().closing).toBe(9);
    await server.close();
  });

  it("does not read history for a guild the bot has left", () => {
    const app = open();
    const session = sessionFor(app, [{ id: GUILD_B, name: "Beta" }]);
    expect(() => app.services.overviewHistory(session, GUILD_B, "1D")).toThrow(AppError);
  });
});
