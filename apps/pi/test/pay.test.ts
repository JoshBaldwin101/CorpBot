import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { MessageFlags, type Client } from "discord.js";
import { wireBot } from "../src/bot/client.js";
import { commandDefinitions } from "../src/bot/definitions.js";
import { executeCommand, helpText, type SlashCall } from "../src/bot/execute.js";
import { parsePayIntentId, payConfirmRow } from "../src/bot/preview.js";
import { literalDiscordText } from "../src/discord-text.js";
import { treasuryId } from "../src/domains/companies.js";
import { PAY_FROM_WALLET_NAME, PAY_FROM_WALLET_VALUE } from "../src/domains/payments.js";
import { walletId } from "../src/domains/universe.js";
import type { SqliteDatabase } from "../src/db/connection.js";
import { GUILD_A, GUILD_B, USER_A, USER_B, eligibleLookup, person, primeWork, tempApp, walletBalance } from "./helpers.js";

const apps: { close(): void }[] = [];
afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

const ALEX = { userId: USER_B, username: "alex_user", globalName: "Alex" };
const OUTSIDER = "200000000000000003";

function open() {
  const app = tempApp();
  apps.push(app);
  primeWork(app.services, GUILD_A, 145, 0);
  primeWork(app.services, GUILD_B, 145, 0);
  app.services.universe.updateSettings(GUILD_A, USER_A, { currencyName: "Dollars", currencySymbol: "$" });
  app.services.universe.updateSettings(GUILD_B, USER_A, { currencyName: "Dollars", currencySymbol: "$" });
  app.services.economy.work({ guildId: GUILD_A, person: person(USER_A, "Josh"), idempotencyKey: "wage-josh" });
  return app;
}

function payCall(options: SlashCall["options"], idempotencyKey: string): SlashCall {
  return {
    name: "pay",
    guildId: GUILD_A,
    user: person(USER_A, "Josh"),
    options,
    idempotencyKey,
    origin: "https://corpbot.test",
  };
}

function treasuryBalance(sqlite: SqliteDatabase, guildId: string, companyId: string): number {
  const row = sqlite.prepare("SELECT balance FROM accounts WHERE guild_id = ? AND id = ?").get(guildId, treasuryId(companyId)) as
    | { balance: number }
    | undefined;
  return row?.balance ?? 0;
}

function ledger(sqlite: SqliteDatabase, guildId: string, idempotencyKey: string) {
  return sqlite
    .prepare(
      "SELECT id, operation_type, actor_user_id, context_json, result_json FROM ledger_transactions WHERE guild_id = ? AND idempotency_key = ?",
    )
    .get(guildId, idempotencyKey) as
    | { id: string; operation_type: string; actor_user_id: string; context_json: string; result_json: string }
    | undefined;
}

function entries(sqlite: SqliteDatabase, guildId: string, transactionId: string) {
  return sqlite
    .prepare("SELECT account_id, delta FROM ledger_entries WHERE guild_id = ? AND transaction_id = ? ORDER BY delta")
    .all(guildId, transactionId) as { account_id: string; delta: number }[];
}

function walletPosts(sqlite: SqliteDatabase, guildId: string, operationType: string): number {
  const row = sqlite
    .prepare(
      `SELECT COUNT(*) AS count
       FROM ledger_entries e
       JOIN ledger_transactions t ON t.guild_id = e.guild_id AND t.id = e.transaction_id
       JOIN accounts a ON a.guild_id = e.guild_id AND a.id = e.account_id
       WHERE e.guild_id = ? AND a.kind = 'user_wallet' AND t.operation_type = ?`,
    )
    .get(guildId, operationType) as { count: number };
  return row.count;
}

describe("direct payments", () => {
  it("confirms a wallet payment in private, then posts a public receipt that mentions both people", () => {
    const app = open();
    const reply = executeCommand(app.services, payCall({ amount: 25, user: ALEX }, "ix:person"));
    expect(reply.ephemeral).toBe(true);
    expect(reply.confirmIntentId).toBeTruthy();
    expect(reply.content).toBe(`Pay $25.00 from <@${USER_A}> to <@${USER_B}>?`);
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(145);
    expect(walletBalance(app.sqlite, GUILD_A, USER_B)).toBe(0);

    const confirmed = app.services.payments.confirm({ guildId: GUILD_A, userId: USER_A, intentId: reply.confirmIntentId ?? "" });
    expect(confirmed.announced).toBe(true);
    expect(confirmed.mentions).toEqual([USER_A, USER_B]);
    expect(confirmed.content).toBe(`<@${USER_A}> paid <@${USER_B}> $25.00.`);
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(120);
    expect(walletBalance(app.sqlite, GUILD_A, USER_B)).toBe(25);

    const row = ledger(app.sqlite, GUILD_A, `pay-intent:${reply.confirmIntentId}`);
    expect(row?.operation_type).toBe("transfer");
    expect(row?.actor_user_id).toBe(USER_A);
    const context = JSON.parse(row?.context_json ?? "{}") as { sourceAccountId: string; destinationAccountId: string; memo?: string };
    expect(context.sourceAccountId).toBe(walletId(USER_A));
    expect(context.destinationAccountId).toBe(walletId(USER_B));
    expect(context.memo).toBeUndefined();
    expect(entries(app.sqlite, GUILD_A, row?.id ?? "")).toEqual([
      { account_id: walletId(USER_A), delta: -25 },
      { account_id: walletId(USER_B), delta: 25 },
    ]);

    const replay = executeCommand(app.services, payCall({ amount: 25, user: ALEX }, "ix:person"));
    expect(replay.ephemeral).toBe(true);
    expect(replay.confirmIntentId).toBeUndefined();
    expect(replay.content).toBe(confirmed.content);
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(120);
    expect(walletBalance(app.sqlite, GUILD_A, USER_B)).toBe(25);
    const again = app.services.payments.confirm({ guildId: GUILD_A, userId: USER_A, intentId: reply.confirmIntentId ?? "" });
    expect(again.announced).toBe(false);
    expect(again.content).toBe(confirmed.content);
  });

  it("treats My Account as an omitted from and pays the caller's wallet", () => {
    const app = open();
    const harbor = app.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_A, "Josh"),
      name: "Harbor",
      idempotencyKey: "harbor",
    });
    const selected = executeCommand(
      app.services,
      payCall({ amount: 25, from: PAY_FROM_WALLET_VALUE, user: ALEX }, "ix:wallet-choice"),
    );
    expect(selected.ephemeral).toBe(true);
    expect(selected.content).toBe(`Pay $25.00 from <@${USER_A}> to <@${USER_B}>?`);
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(145);
    const selectedReceipt = app.services.payments.confirm({
      guildId: GUILD_A,
      userId: USER_A,
      intentId: selected.confirmIntentId ?? "",
    });
    expect(selectedReceipt.content).toBe(`<@${USER_A}> paid <@${USER_B}> $25.00.`);
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(120);
    expect(treasuryBalance(app.sqlite, GUILD_A, harbor.companyId)).toBe(0);

    const typed = executeCommand(app.services, payCall({ amount: 10, from: PAY_FROM_WALLET_NAME, user: ALEX }, "ix:wallet-label"));
    expect(typed.ephemeral).toBe(true);
    expect(typed.content).toBe(`Pay $10.00 from <@${USER_A}> to <@${USER_B}>?`);
    const typedReceipt = app.services.payments.confirm({ guildId: GUILD_A, userId: USER_A, intentId: typed.confirmIntentId ?? "" });
    expect(typedReceipt.content).toBe(`<@${USER_A}> paid <@${USER_B}> $10.00.`);
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(110);
    expect(treasuryBalance(app.sqlite, GUILD_A, harbor.companyId)).toBe(0);
  });

  it("stores a memo literally and escapes mentions and markdown in the receipt", () => {
    const app = open();
    const memo = `<@${USER_B}> **note** @everyone`;
    const reply = executeCommand(app.services, payCall({ amount: 25, user: ALEX, memo }, "ix:memo"));
    expect(reply.ephemeral).toBe(true);
    expect(reply.content).toBe(`Pay $25.00 from <@${USER_A}> to <@${USER_B}>? Memo: ${literalDiscordText(memo)}.`);
    const confirmed = app.services.payments.confirm({ guildId: GUILD_A, userId: USER_A, intentId: reply.confirmIntentId ?? "" });
    expect(confirmed.content).toBe(
      `<@${USER_A}> paid <@${USER_B}> $25.00. Memo: ${literalDiscordText(memo)}.`,
    );
    expect(literalDiscordText(memo)).toBe("\\<@" + USER_B + "\\> \\*\\*note\\*\\* @\u200beveryone");
    const context = JSON.parse(ledger(app.sqlite, GUILD_A, `pay-intent:${reply.confirmIntentId}`)?.context_json ?? "{}") as { memo: string };
    expect(context.memo).toBe(memo);
  });

  it("confirms a payment into a corporation, including one the payer does not belong to and their own", () => {
    const app = open();
    const harbor = app.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_B, "bea"),
      name: "Harbor",
      idempotencyKey: "harbor",
    });
    const own = app.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_A, "Josh"),
      name: "Northwind",
      idempotencyKey: "north",
    });
    const reply = executeCommand(app.services, payCall({ amount: 25, corporation: harbor.companyId }, "ix:corp"));
    expect(reply.ephemeral).toBe(true);
    expect(reply.content).toBe(`Pay $25.00 from <@${USER_A}> to Harbor?`);
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(145);
    expect(treasuryBalance(app.sqlite, GUILD_A, harbor.companyId)).toBe(0);
    const confirmed = app.services.payments.confirm({ guildId: GUILD_A, userId: USER_A, intentId: reply.confirmIntentId ?? "" });
    expect(confirmed.mentions).toEqual([USER_A]);
    expect(confirmed.content).toBe(`<@${USER_A}> paid Harbor $25.00.`);
    expect(confirmed.content).not.toContain("Your balance");
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(120);
    expect(treasuryBalance(app.sqlite, GUILD_A, harbor.companyId)).toBe(25);
    const row = ledger(app.sqlite, GUILD_A, `pay-intent:${reply.confirmIntentId}`);
    expect(row?.operation_type).toBe("company_deposit");
    expect(JSON.parse(row?.context_json ?? "{}")).toMatchObject({
      companyId: harbor.companyId,
      companyName: "Harbor",
      sourceAccountId: walletId(USER_A),
      destinationAccountId: treasuryId(harbor.companyId),
    });

    const intoOwn = executeCommand(app.services, payCall({ amount: 10, corporation: own.companyId, memo: "seed" }, "ix:own"));
    const ownReceipt = app.services.payments.confirm({ guildId: GUILD_A, userId: USER_A, intentId: intoOwn.confirmIntentId ?? "" });
    expect(ownReceipt.content).toBe(`<@${USER_A}> paid Northwind $10.00. Memo: seed.`);
    expect(treasuryBalance(app.sqlite, GUILD_A, own.companyId)).toBe(10);
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(110);
  });

  it("confirms a treasury payment to the chief executive's own wallet when they are not the sole shareholder", () => {
    const app = open();
    app.services.economy.work({ guildId: GUILD_A, person: person(USER_B, "bea"), idempotencyKey: "wage-bea" });
    const harbor = app.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_A, "Josh"),
      name: "Harbor",
      idempotencyKey: "harbor",
    });
    const shareClass = app.sqlite
      .prepare("SELECT id FROM company_share_classes WHERE guild_id = ? AND company_id = ?")
      .get(GUILD_A, harbor.companyId) as { id: string };
    app.sqlite
      .prepare("UPDATE share_holdings SET shares = 400 WHERE guild_id = ? AND company_id = ? AND holder_user_id = ?")
      .run(GUILD_A, harbor.companyId, USER_A);
    app.sqlite
      .prepare(
        `INSERT INTO share_holdings (
          guild_id, id, company_id, share_class_id, holder_type, holder_user_id, holder_company_id, shares
        ) VALUES (?, 'h-bea', ?, ?, 'user', ?, NULL, 600)`,
      )
      .run(GUILD_A, harbor.companyId, shareClass.id, USER_B);
    expect(app.services.companies.detail(GUILD_A, harbor.companyId, USER_A).founderShares).toBe(400);
    app.services.companies.deposit({
      guildId: GUILD_A,
      person: person(USER_A, "Josh"),
      company: harbor.companyId,
      amount: 80,
      idempotencyKey: "fund",
    });

    const preview = executeCommand(
      app.services,
      payCall({ amount: 30, from: harbor.companyId, user: person(USER_A, "Josh"), memo: "draw" }, "ix:treasury-self"),
    );
    expect(preview.ephemeral).toBe(true);
    expect(preview.content).toBe(`Pay $30.00 from Harbor to <@${USER_A}>? Memo: draw.`);
    expect(preview.confirmIntentId).toBeTruthy();
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(65);
    expect(treasuryBalance(app.sqlite, GUILD_A, harbor.companyId)).toBe(80);

    const confirmed = app.services.payments.confirm({
      guildId: GUILD_A,
      userId: USER_A,
      intentId: preview.confirmIntentId ?? "",
    });
    expect(confirmed.content).toBe(`<@${USER_A}> paid <@${USER_A}> $30.00 from Harbor. Memo: draw.`);
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(95);
    expect(treasuryBalance(app.sqlite, GUILD_A, harbor.companyId)).toBe(50);
    const row = ledger(app.sqlite, GUILD_A, `pay-intent:${preview.confirmIntentId}`);
    expect(row?.operation_type).toBe("company_pay");
    expect(row?.actor_user_id).toBe(USER_A);
    expect(JSON.parse(row?.context_json ?? "{}")).toMatchObject({
      companyId: harbor.companyId,
      memo: "draw",
      sourceAccountId: treasuryId(harbor.companyId),
      destinationAccountId: walletId(USER_A),
    });

    const again = app.services.payments.confirm({
      guildId: GUILD_A,
      userId: USER_A,
      intentId: preview.confirmIntentId ?? "",
    });
    expect(again.content).toBe(confirmed.content);
    expect(treasuryBalance(app.sqlite, GUILD_A, harbor.companyId)).toBe(50);
    const replay = executeCommand(
      app.services,
      payCall({ amount: 30, from: harbor.companyId, user: person(USER_A, "Josh"), memo: "draw" }, "ix:treasury-self"),
    );
    expect(replay.ephemeral).toBe(true);
    expect(replay.confirmIntentId).toBeUndefined();
    expect(replay.content).toBe(confirmed.content);
  });

  it("confirms a payment from one treasury to another and leaves personal cash rows alone", () => {
    const app = open();
    const harbor = app.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_A, "Josh"),
      name: "Harbor",
      idempotencyKey: "harbor",
    });
    const north = app.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_B, "bea"),
      name: "Northwind",
      idempotencyKey: "north",
    });
    app.services.companies.deposit({
      guildId: GUILD_A,
      person: person(USER_A, "Josh"),
      company: harbor.companyId,
      amount: 40,
      idempotencyKey: "fund",
    });
    const preview = executeCommand(
      app.services,
      payCall({ amount: 15, from: harbor.companyId, corporation: north.companyId }, "ix:between"),
    );
    expect(preview.content).toBe("Pay $15.00 from Harbor to Northwind?");
    expect(treasuryBalance(app.sqlite, GUILD_A, harbor.companyId)).toBe(40);
    expect(treasuryBalance(app.sqlite, GUILD_A, north.companyId)).toBe(0);
    app.services.payments.confirm({ guildId: GUILD_A, userId: USER_A, intentId: preview.confirmIntentId ?? "" });
    expect(treasuryBalance(app.sqlite, GUILD_A, harbor.companyId)).toBe(25);
    expect(treasuryBalance(app.sqlite, GUILD_A, north.companyId)).toBe(15);
    expect(ledger(app.sqlite, GUILD_A, `pay-intent:${preview.confirmIntentId}`)?.operation_type).toBe("treasury_transfer");
    expect(walletPosts(app.sqlite, GUILD_A, "treasury_transfer")).toBe(0);
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(105);
  });
});

describe("payment rejections", () => {
  it("requires exactly one recipient and rejects bots, self payment, and bad corporation ids", () => {
    const app = open();
    const harbor = app.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_A, "Josh"),
      name: "Harbor",
      idempotencyKey: "harbor",
    });
    const elsewhere = app.services.companies.create({
      guildId: GUILD_B,
      founder: person(USER_A, "Josh"),
      name: "Harbor",
      idempotencyKey: "harbor-b",
    });
    const before = walletBalance(app.sqlite, GUILD_A, USER_A);

    expect(executeCommand(app.services, payCall({ amount: 10 }, "ix:none")).content).toBe("Choose a user or a corporation to pay.");
    expect(executeCommand(app.services, payCall({ amount: 10, user: ALEX, corporation: harbor.companyId }, "ix:both")).content).toBe(
      "Choose either a user or a corporation as the recipient.",
    );
    expect(executeCommand(app.services, payCall({ amount: 10, user: { ...ALEX, isBot: true } }, "ix:bot")).content).toBe(
      "Bots do not hold a wallet in this server.",
    );
    expect(executeCommand(app.services, payCall({ amount: 10, user: person(USER_A, "Josh") }, "ix:self")).content).toBe(
      "You cannot pay yourself.",
    );
    expect(
      executeCommand(app.services, payCall({ amount: 10, from: harbor.companyId, corporation: harbor.companyId }, "ix:same")).content,
    ).toBe("That payment stays in the same account.");
    for (const corporation of ["Harbor", "missing-id", elsewhere.companyId]) {
      expect(executeCommand(app.services, payCall({ amount: 10, corporation }, `ix:${corporation}`)).content).toBe(
        "Select that corporation again.",
      );
    }
    app.sqlite.prepare("UPDATE companies SET status = 'dissolved' WHERE guild_id = ? AND id = ?").run(GUILD_A, harbor.companyId);
    expect(executeCommand(app.services, payCall({ amount: 10, corporation: harbor.companyId }, "ix:dissolved")).content).toBe(
      "Select that corporation again.",
    );
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(before);
    expect(walletBalance(app.sqlite, GUILD_A, USER_B)).toBe(0);
    expect(treasuryBalance(app.sqlite, GUILD_A, harbor.companyId)).toBe(0);
  });

  it("rejects an invalid treasury and does not fall back to the wallet", () => {
    const app = open();
    const harbor = app.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_B, "bea"),
      name: "Harbor",
      idempotencyKey: "harbor",
    });
    const reply = executeCommand(app.services, payCall({ amount: 10, from: harbor.companyId, user: ALEX }, "ix:from"));
    expect(reply.ephemeral).toBe(true);
    expect(reply.content).toBe("Select that treasury again.");
    expect(executeCommand(app.services, payCall({ amount: 10, from: "Harbor", user: ALEX }, "ix:typed-from")).content).toBe(
      "Select that treasury again.",
    );
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(145);
    expect(walletBalance(app.sqlite, GUILD_A, USER_B)).toBe(0);
    expect(treasuryBalance(app.sqlite, GUILD_A, harbor.companyId)).toBe(0);
  });

  it("applies transfersEnabled before opening a payment and again when a treasury payment is confirmed", () => {
    const app = open();
    const harbor = app.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_A, "Josh"),
      name: "Harbor",
      idempotencyKey: "harbor",
    });
    app.services.companies.deposit({
      guildId: GUILD_A,
      person: person(USER_A, "Josh"),
      company: harbor.companyId,
      amount: 40,
      idempotencyKey: "fund",
    });
    const preview = executeCommand(app.services, payCall({ amount: 10, from: harbor.companyId, user: ALEX }, "ix:hold"));
    app.services.universe.updateSettings(GUILD_A, USER_A, { transfersEnabled: false });
    expect(() => app.services.payments.confirm({ guildId: GUILD_A, userId: USER_A, intentId: preview.confirmIntentId ?? "" })).toThrow(
      /turned off/,
    );
    expect(walletBalance(app.sqlite, GUILD_A, USER_B)).toBe(0);
    expect(treasuryBalance(app.sqlite, GUILD_A, harbor.companyId)).toBe(40);
    expect(
      (app.sqlite.prepare("SELECT state FROM payment_intents WHERE guild_id = ? AND id = ?").get(GUILD_A, preview.confirmIntentId) as { state: string })
        .state,
    ).toBe("open");
    expect(executeCommand(app.services, payCall({ amount: 5, user: ALEX }, "ix:blocked")).content).toBe(
      "Transfers are turned off in this server.",
    );
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(105);

    app.services.universe.updateSettings(GUILD_A, USER_A, { transfersEnabled: true });
    app.services.payments.confirm({ guildId: GUILD_A, userId: USER_A, intentId: preview.confirmIntentId ?? "" });
    expect(walletBalance(app.sqlite, GUILD_A, USER_B)).toBe(10);
    expect(treasuryBalance(app.sqlite, GUILD_A, harbor.companyId)).toBe(30);
  });

  it("leaves an underfunded treasury payment open, and blocks a former chief executive, a missing account, cancel, and expiry", () => {
    const app = open();
    const harbor = app.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_A, "Josh"),
      name: "Harbor",
      idempotencyKey: "harbor",
    });
    const empty = executeCommand(app.services, payCall({ amount: 10, from: harbor.companyId, user: ALEX }, "ix:empty"));
    expect(() => app.services.payments.confirm({ guildId: GUILD_A, userId: USER_A, intentId: empty.confirmIntentId ?? "" })).toThrow(/too low/);
    expect(
      (app.sqlite.prepare("SELECT state FROM payment_intents WHERE id = ?").get(empty.confirmIntentId) as { state: string }).state,
    ).toBe("open");
    app.services.companies.deposit({
      guildId: GUILD_A,
      person: person(USER_A, "Josh"),
      company: harbor.companyId,
      amount: 50,
      idempotencyKey: "fund",
    });
    expect(app.services.payments.confirm({ guildId: GUILD_A, userId: USER_A, intentId: empty.confirmIntentId ?? "" }).content).toBe(
      `<@${USER_A}> paid <@${USER_B}> $10.00 from Harbor.`,
    );

    const owned = executeCommand(app.services, payCall({ amount: 12, from: harbor.companyId, user: ALEX }, "ix:ceo"));
    app.services.economy.work({ guildId: GUILD_A, person: person(USER_B, "bea"), idempotencyKey: "wage-bea" });
    app.sqlite.prepare("UPDATE companies SET ceo_user_id = ? WHERE guild_id = ? AND id = ?").run(USER_B, GUILD_A, harbor.companyId);
    expect(() => app.services.payments.confirm({ guildId: GUILD_A, userId: USER_A, intentId: owned.confirmIntentId ?? "" })).toThrow(
      /chief executive/,
    );
    expect(treasuryBalance(app.sqlite, GUILD_A, harbor.companyId)).toBe(40);
    app.sqlite.prepare("UPDATE companies SET ceo_user_id = ? WHERE guild_id = ? AND id = ?").run(USER_A, GUILD_A, harbor.companyId);

    const missing = executeCommand(
      app.services,
      payCall({ amount: 8, from: harbor.companyId, user: { userId: OUTSIDER, username: "cam", globalName: "Cam" } }, "ix:missing"),
    );
    app.sqlite.prepare("DELETE FROM accounts WHERE guild_id = ? AND id = ?").run(GUILD_A, walletId(OUTSIDER));
    expect(() => app.services.payments.confirm({ guildId: GUILD_A, userId: USER_A, intentId: missing.confirmIntentId ?? "" })).toThrow(
      /not available/,
    );
    expect(treasuryBalance(app.sqlite, GUILD_A, harbor.companyId)).toBe(40);

    const cancelled = executeCommand(app.services, payCall({ amount: 5, from: harbor.companyId, user: ALEX }, "ix:cancel"));
    expect(app.services.payments.cancel({ guildId: GUILD_A, userId: USER_A, intentId: cancelled.confirmIntentId ?? "" }).content).toBe(
      "Payment cancelled. Nothing was moved.",
    );
    expect(app.services.payments.confirm({ guildId: GUILD_A, userId: USER_A, intentId: cancelled.confirmIntentId ?? "" }).content).toBe(
      "Payment cancelled. Nothing was moved.",
    );
    const cancelledReplay = executeCommand(app.services, payCall({ amount: 5, from: harbor.companyId, user: ALEX }, "ix:cancel"));
    expect(cancelledReplay.content).toBe("Payment cancelled. Nothing was moved.");
    expect(cancelledReplay.confirmIntentId).toBeUndefined();
    expect(treasuryBalance(app.sqlite, GUILD_A, harbor.companyId)).toBe(40);
    expect(
      (app.sqlite.prepare("SELECT COUNT(*) AS count FROM payment_intents WHERE guild_id = ? AND interaction_key = ?").get(GUILD_A, "ix:cancel") as {
        count: number;
      }).count,
    ).toBe(1);

    const now = new Date("2026-01-01T00:00:00.000Z");
    const expiring = app.services.payments.pay({
      guildId: GUILD_A,
      actor: person(USER_A, "Josh"),
      amount: 4,
      fromCompanyId: harbor.companyId,
      recipient: ALEX,
      idempotencyKey: "ix:expire",
      now,
    });
    expect(expiring.kind).toBe("preview");
    const expired = app.services.payments.confirm({
      guildId: GUILD_A,
      userId: USER_A,
      intentId: expiring.kind === "preview" ? expiring.intentId : "",
      now: new Date("2026-01-01T00:10:00.000Z"),
    });
    expect(expired.content).toBe("That payment expired. Nothing was moved.");
    expect(treasuryBalance(app.sqlite, GUILD_A, harbor.companyId)).toBe(40);
    const expiredReplay = app.services.payments.pay({
      guildId: GUILD_A,
      actor: person(USER_A, "Josh"),
      amount: 4,
      fromCompanyId: harbor.companyId,
      recipient: ALEX,
      idempotencyKey: "ix:expire",
      now: new Date("2026-01-01T00:20:00.000Z"),
    });
    expect(expiredReplay.kind).toBe("closed");
    expect(
      (app.sqlite.prepare("SELECT COUNT(*) AS count FROM payment_intents WHERE interaction_key = 'ix:expire'").get() as { count: number }).count,
    ).toBe(1);
  });

  it("hides a treasury confirmation from another person and another universe", () => {
    const app = open();
    const harbor = app.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_A, "Josh"),
      name: "Harbor",
      idempotencyKey: "harbor",
    });
    app.services.companies.deposit({
      guildId: GUILD_A,
      person: person(USER_A, "Josh"),
      company: harbor.companyId,
      amount: 20,
      idempotencyKey: "fund",
    });
    const preview = executeCommand(app.services, payCall({ amount: 9, from: harbor.companyId, user: ALEX }, "ix:private"));
    expect(() => app.services.payments.confirm({ guildId: GUILD_A, userId: USER_B, intentId: preview.confirmIntentId ?? "" })).toThrow(
      /someone else/,
    );
    expect(() => app.services.payments.cancel({ guildId: GUILD_B, userId: USER_A, intentId: preview.confirmIntentId ?? "" })).toThrow(
      /not in this server/,
    );
    expect(treasuryBalance(app.sqlite, GUILD_A, harbor.companyId)).toBe(20);
    try {
      app.services.payments.confirm({ guildId: GUILD_A, userId: USER_B, intentId: preview.confirmIntentId ?? "" });
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      expect(message).not.toContain("Harbor");
      expect(message).not.toContain("9");
      expect(message).not.toContain("Alex");
    }
  });
});

describe("payment races", () => {
  it("lets confirm and cancel contend on one intent", async () => {
    const app = open();
    const harbor = app.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_A, "Josh"),
      name: "Harbor",
      idempotencyKey: "harbor",
    });
    app.services.companies.deposit({
      guildId: GUILD_A,
      person: person(USER_A, "Josh"),
      company: harbor.companyId,
      amount: 30,
      idempotencyKey: "fund",
    });
    const preview = executeCommand(app.services, payCall({ amount: 11, from: harbor.companyId, user: ALEX }, "ix:race"));
    const intentId = preview.confirmIntentId ?? "";
    const [confirmed, cancelled] = await Promise.all([race(app.dbPath, intentId, "confirm"), race(app.dbPath, intentId, "cancel")]);
    expect(confirmed.ok).toBe(true);
    expect(cancelled.ok).toBe(true);
    const state = app.sqlite.prepare("SELECT state, receipt FROM payment_intents WHERE guild_id = ? AND id = ?").get(GUILD_A, intentId) as {
      state: string;
      receipt: string | null;
    };
    const posts = app.sqlite
      .prepare("SELECT COUNT(*) AS count FROM ledger_transactions WHERE guild_id = ? AND idempotency_key = ?")
      .get(GUILD_A, `pay-intent:${intentId}`) as { count: number };
    if (state.state === "confirmed") {
      expect(posts.count).toBe(1);
      expect(confirmed.content).toBe(state.receipt);
      expect(cancelled.content).toBe(state.receipt);
      expect(walletBalance(app.sqlite, GUILD_A, USER_B)).toBe(11);
      expect(treasuryBalance(app.sqlite, GUILD_A, harbor.companyId)).toBe(19);
    } else {
      expect(state.state).toBe("cancelled");
      expect(posts.count).toBe(0);
      expect(confirmed.content).toBe("Payment cancelled. Nothing was moved.");
      expect(cancelled.content).toBe("Payment cancelled. Nothing was moved.");
      expect(walletBalance(app.sqlite, GUILD_A, USER_B)).toBe(0);
      expect(treasuryBalance(app.sqlite, GUILD_A, harbor.companyId)).toBe(30);
    }
    const replay = app.services.payments.confirm({ guildId: GUILD_A, userId: USER_A, intentId });
    expect(replay.content).toBe(state.state === "confirmed" ? state.receipt : "Payment cancelled. Nothing was moved.");
    const postsAfter = app.sqlite
      .prepare("SELECT COUNT(*) AS count FROM ledger_transactions WHERE guild_id = ? AND idempotency_key = ?")
      .get(GUILD_A, `pay-intent:${intentId}`) as { count: number };
    expect(postsAfter.count).toBe(posts.count);
  });

  it("does not let cancel undo a confirmed payment or confirm revive a cancelled one", () => {
    const app = open();
    const harbor = app.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_A, "Josh"),
      name: "Harbor",
      idempotencyKey: "harbor",
    });
    app.services.companies.deposit({
      guildId: GUILD_A,
      person: person(USER_A, "Josh"),
      company: harbor.companyId,
      amount: 30,
      idempotencyKey: "fund",
    });
    const paid = executeCommand(app.services, payCall({ amount: 7, from: harbor.companyId, user: ALEX }, "ix:paid"));
    const receipt = app.services.payments.confirm({ guildId: GUILD_A, userId: USER_A, intentId: paid.confirmIntentId ?? "" }).content;
    expect(app.services.payments.cancel({ guildId: GUILD_A, userId: USER_A, intentId: paid.confirmIntentId ?? "" }).content).toBe(receipt);
    expect(treasuryBalance(app.sqlite, GUILD_A, harbor.companyId)).toBe(23);

    const dropped = executeCommand(app.services, payCall({ amount: 6, from: harbor.companyId, user: ALEX }, "ix:dropped"));
    app.services.payments.cancel({ guildId: GUILD_A, userId: USER_A, intentId: dropped.confirmIntentId ?? "" });
    expect(app.services.payments.confirm({ guildId: GUILD_A, userId: USER_A, intentId: dropped.confirmIntentId ?? "" }).content).toBe(
      "Payment cancelled. Nothing was moved.",
    );
    expect(treasuryBalance(app.sqlite, GUILD_A, harbor.companyId)).toBe(23);
  });
});

describe("pay command surface", () => {
  it("registers /pay first and keeps the opening deposit on create", async () => {
    const pay = commandDefinitions.find((command) => command.name === "pay") as {
      description: string;
      options?: { name: string; required?: boolean; autocomplete?: boolean }[];
    };
    expect(pay.description.toLowerCase()).toContain("treasury");
    expect(pay.options?.map((option) => option.name)).toEqual(["amount", "user", "corporation", "from", "memo"]);
    expect(pay.options?.[0]?.required).toBe(true);
    expect(pay.options?.find((option) => option.name === "corporation")?.autocomplete).toBe(true);
    expect(pay.options?.find((option) => option.name === "from")?.autocomplete).toBe(true);
    const corporation = commandDefinitions.find((command) => command.name === "corporation") as { options?: { name: string }[] };
    const names = corporation.options?.map((option) => option.name) ?? [];
    expect(names).not.toContain("deposit");
    expect(names).not.toContain("pay");
    expect(helpText()).toContain("/pay");

    const app = open();
    const drafted = await app.services.companies.openDraft({
      guildId: GUILD_A,
      founder: person(USER_A, "Josh"),
      name: "Opened",
      deposit: 40,
    });
    const created = app.services.companies.confirmDraft({
      guildId: GUILD_A,
      userId: USER_A,
      draftId: drafted.draftId,
      quoteHash: drafted.preview.quoteHash,
    });
    expect(created.deposit).toBe(40);
    expect(created.treasury).toBe(40);
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(105);
  });

  it("answers a stale corporation payment with /pay guidance and moves nothing", () => {
    const app = open();
    const harbor = app.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_A, "Josh"),
      name: "Harbor",
      idempotencyKey: "harbor",
    });
    const deposit = executeCommand(app.services, {
      name: "corporation",
      subcommand: "deposit",
      guildId: GUILD_A,
      user: person(USER_A, "Josh"),
      options: { corporation: harbor.companyId, amount: 25 },
      idempotencyKey: "stale-deposit",
      origin: "https://corpbot.test",
    });
    expect(deposit.ephemeral).toBe(true);
    expect(deposit.content).toBe("Pay a corporation with /pay amount:25 corporation:Name.");
    const payout = executeCommand(app.services, {
      name: "corporation",
      subcommand: "pay",
      guildId: GUILD_A,
      user: person(USER_A, "Josh"),
      options: { corporation: harbor.companyId, amount: 25, user: ALEX },
      idempotencyKey: "stale-pay",
      origin: "https://corpbot.test",
    });
    expect(payout.ephemeral).toBe(true);
    expect(payout.content).toContain("/pay amount:75 from:");
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(145);
    expect(treasuryBalance(app.sqlite, GUILD_A, harbor.companyId)).toBe(0);
    expect(ledger(app.sqlite, GUILD_A, "stale-deposit")).toBeUndefined();
    expect(ledger(app.sqlite, GUILD_A, "stale-pay")).toBeUndefined();
  });

  it("confirms every payment in private and posts the receipt in public", async () => {
    const app = open();
    const harbor = app.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_A, "Josh"),
      name: "Harbor",
      idempotencyKey: "harbor",
    });
    app.services.companies.deposit({
      guildId: GUILD_A,
      person: person(USER_A, "Josh"),
      company: harbor.companyId,
      amount: 20,
      idempotencyKey: "fund",
    });
    let handler: ((interaction: unknown) => void) | undefined;
    const client = {
      once() {},
      on(event: string, listener: (interaction: unknown) => void) {
        if (event === "interactionCreate") handler = listener;
      },
      guilds: { cache: { values: () => [] } },
    };
    wireBot(client as unknown as Client, app.services, "https://corpbot.test", undefined, undefined, undefined, eligibleLookup());

    const personal = slash({ amount: 25, user: discordUser(ALEX), id: "public-pay" });
    handler?.(personal.interaction);
    await flush();
    expect(personal.captured.flags).toBe(MessageFlags.Ephemeral);
    expect(personal.captured.allowedMentions).toEqual({ parse: [] });
    expect(personal.captured.content).toBe(`Pay $25.00 from <@${USER_A}> to <@${USER_B}>?`);
    const personalId = buttonId(personal.captured.components, "pay:ok:");
    const personalConfirm = button(personalId, USER_A);
    handler?.(personalConfirm.interaction);
    await flush();
    expect(personalConfirm.captured.method).toBe("update");
    expect(personalConfirm.captured.content).toBe("Paid.");
    expect(personalConfirm.captured.components).toEqual([]);
    expect(personalConfirm.captured.followUp?.content).toBe(`<@${USER_A}> paid <@${USER_B}> $25.00.`);
    expect(personalConfirm.captured.followUp?.ephemeral).toBe(false);
    expect(personalConfirm.captured.followUp?.allowedMentions).toEqual({ parse: [], users: [USER_A, USER_B] });

    const treasury = slash({
      amount: 9,
      from: harbor.companyId,
      user: discordUser(ALEX),
      id: "private-pay",
    });
    handler?.(treasury.interaction);
    await flush();
    expect(treasury.captured.flags).toBe(MessageFlags.Ephemeral);
    expect(treasury.captured.allowedMentions).toEqual({ parse: [] });
    expect(treasury.captured.content).toBe(`Pay $9.00 from Harbor to <@${USER_B}>?`);
    const customId = buttonId(treasury.captured.components, "pay:ok:");
    expect(customId).toContain("pay:ok:");
    expect(JSON.stringify(payConfirmRow("pi").toJSON())).toContain("Confirm");
    expect(parsePayIntentId(customId)).toMatchObject({ action: "confirm" });

    const stranger = button(customId, USER_B);
    handler?.(stranger.interaction);
    await flush();
    expect(stranger.captured.method).toBe("reply");
    expect(stranger.captured.flags).toBe(MessageFlags.Ephemeral);
    expect(stranger.captured.content).toBe("That confirmation belongs to someone else.");
    expect(stranger.captured.content).not.toContain("Harbor");
    expect(treasuryBalance(app.sqlite, GUILD_A, harbor.companyId)).toBe(20);

    const confirm = button(customId, USER_A);
    handler?.(confirm.interaction);
    await flush();
    expect(confirm.captured.method).toBe("update");
    expect(confirm.captured.components).toEqual([]);
    expect(confirm.captured.allowedMentions).toEqual({ parse: [] });
    expect(confirm.captured.content).toBe("Paid.");
    expect(confirm.captured.followUp?.content).toBe(`<@${USER_A}> paid <@${USER_B}> $9.00 from Harbor.`);
    expect(confirm.captured.followUp?.ephemeral).toBe(false);
    expect(confirm.captured.followUp?.allowedMentions).toEqual({ parse: [], users: [USER_A, USER_B] });
    expect(walletBalance(app.sqlite, GUILD_A, USER_B)).toBe(34);
    expect(treasuryBalance(app.sqlite, GUILD_A, harbor.companyId)).toBe(11);
  });
});

function discordUser(personRef: { userId: string; username: string; globalName?: string | null }) {
  return { id: personRef.userId, username: personRef.username, globalName: personRef.globalName ?? null, bot: false };
}

function slash(input: { id: string; amount: number; user?: ReturnType<typeof discordUser> | null; from?: string; corporation?: string }) {
  const captured: {
    content?: string;
    flags?: number;
    allowedMentions?: { parse: string[] };
    components?: unknown;
  } = {};
  const interaction = {
    commandName: "pay",
    guildId: GUILD_A,
    id: input.id,
    user: { id: USER_A, username: "josh", globalName: "Josh", bot: false },
    isButton: () => false,
    isAnySelectMenu: () => false,
    isModalSubmit: () => false,
    isAutocomplete: () => false,
    isChatInputCommand: () => true,
    options: {
      getSubcommand: () => null,
      getUser: (name: string) => (name === "user" ? (input.user ?? null) : null),
      getString: (name: string) => (name === "from" ? (input.from ?? null) : name === "corporation" ? (input.corporation ?? null) : null),
      getInteger: (name: string) => (name === "amount" ? input.amount : null),
    },
    reply: async (payload: { content: string; flags?: number; allowedMentions?: { parse: string[] }; components?: unknown }) => {
      captured.content = payload.content;
      captured.flags = payload.flags;
      captured.allowedMentions = payload.allowedMentions;
      captured.components = payload.components;
    },
  };
  return { interaction, captured };
}

function button(customId: string, userId: string) {
  const captured: {
    method?: string;
    content?: string;
    flags?: number;
    components?: unknown;
    allowedMentions?: { parse: string[]; users?: string[] };
    followUp?: { content: string; ephemeral?: boolean; allowedMentions?: { parse: string[]; users?: string[] } };
  } = {};
  const interaction = {
    customId,
    guildId: GUILD_A,
    user: { id: userId },
    isButton: () => true,
    isAnySelectMenu: () => false,
    isModalSubmit: () => false,
    isAutocomplete: () => false,
    isChatInputCommand: () => false,
    reply: async (payload: { content: string; flags?: number; allowedMentions?: { parse: string[] } }) => {
      captured.method = "reply";
      captured.content = payload.content;
      captured.flags = payload.flags;
      captured.allowedMentions = payload.allowedMentions;
    },
    update: async (payload: { content: string; components?: unknown; allowedMentions?: { parse: string[] } }) => {
      captured.method = "update";
      captured.content = payload.content;
      captured.components = payload.components;
      captured.allowedMentions = payload.allowedMentions;
    },
    followUp: async (payload: { content: string; ephemeral?: boolean; allowedMentions?: { parse: string[]; users?: string[] } }) => {
      captured.followUp = payload;
    },
    editReply: async () => undefined,
  };
  return { interaction, captured };
}

function buttonId(components: unknown, prefix: string): string {
  const row = (components as { toJSON(): { components: { custom_id: string }[] } }[])[0];
  const id = row?.toJSON().components.find((component) => component.custom_id.startsWith(prefix))?.custom_id;
  if (!id) throw new Error("missing payment button");
  return id;
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function race(dbPath: string, intentId: string, action: "confirm" | "cancel"): Promise<{ ok: boolean; content?: string; code?: string }> {
  return new Promise((resolve, reject) => {
    let message: { ok: boolean; content?: string; code?: string } | undefined;
    const child = fork(fileURLToPath(new URL("./pay-race-worker.ts", import.meta.url)), [], {
      execArgv: ["--import", "tsx"],
      stdio: ["inherit", "inherit", "inherit", "ipc"],
    });
    child.on("message", (value: { ok: boolean; content?: string; code?: string }) => {
      message = value;
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (!message) reject(new Error(`worker exited ${code} without a result`));
      else resolve(message);
    });
    child.send({ dbPath, guildId: GUILD_A, userId: USER_A, intentId, action });
  });
}
