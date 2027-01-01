import { formatMoney, moneyUnitFor, snowflakeSchema } from "@corpbot/shared";
import type { SqliteDatabase } from "../db/connection.js";
import { withImmediate } from "../db/tx.js";
import { literalDiscordText } from "../discord-text.js";
import { AppError } from "../errors.js";
import { newId, nowIso, payloadHash } from "../ids.js";
import { treasuryId } from "./companies.js";
import { postBalanced, readLedgerReplay, type LedgerResult } from "./ledger.js";
import { walletId, type UniverseDomain } from "./universe.js";

const PAY_TTL_MS = 10 * 60 * 1000;
const CANCELLED = "Payment cancelled. Nothing was moved.";
const EXPIRED = "That payment expired. Nothing was moved.";

type Person = { userId: string; username: string; globalName?: string | null; isBot?: boolean };

type Side = {
  kind: "wallet" | "treasury";
  accountId: string;
  companyId: string | null;
  name: string;
};

type IntentRow = {
  guild_id: string;
  id: string;
  issuer_user_id: string;
  amount: number;
  source_account_id: string;
  source_kind: "wallet" | "treasury";
  source_company_id: string | null;
  source_name: string;
  destination_account_id: string;
  destination_kind: "wallet" | "treasury";
  destination_company_id: string | null;
  destination_name: string;
  memo: string | null;
  currency_name: string;
  currency_symbol: string;
  state: "open" | "confirmed" | "cancelled" | "expired";
  expires_at: string;
  interaction_key: string;
  payload_hash: string;
  receipt: string | null;
};

export type PayOutcome =
  | { kind: "posted"; content: string }
  | { kind: "preview"; content: string; intentId: string }
  | { kind: "closed"; content: string };

type CompanyPayRow = { id: string; name: string; status: string; ceo_user_id: string };

/** Shown first in `/pay` `from`. Selecting it pays from the caller's wallet. */
export const PAY_FROM_WALLET_NAME = "-- My Account --";
/**
 * Submitted value for {@link PAY_FROM_WALLET_NAME}. Company ids are `c` plus 24 hex
 * characters, so this cannot collide with a treasury.
 */
export const PAY_FROM_WALLET_VALUE = "wallet";

export function createPayments(sqlite: SqliteDatabase, universe: UniverseDomain) {
  function pay(input: {
    guildId: string;
    actor: Person;
    amount: number;
    recipient?: Person | null;
    corporationId?: string | null;
    fromCompanyId?: string | null;
    memo?: string | null;
    idempotencyKey: string;
    now?: Date;
  }): PayOutcome {
    const corporationId = cleanId(input.corporationId);
    const suppliedFrom = cleanId(input.fromCompanyId);
    const fromCompanyId = isPersonalWallet(suppliedFrom) ? null : suppliedFrom;
    const hasUser = Boolean(input.recipient);
    const hasCorporation = corporationId !== null;
    if (!hasUser && !hasCorporation) throw new AppError("INVALID", "Choose a user or a corporation to pay.", 422);
    if (hasUser && hasCorporation) throw new AppError("INVALID", "Choose either a user or a corporation as the recipient.", 422);
    assertAmount(input.amount);
    const memo = normalizeMemo(input.memo);
    const now = input.now ?? new Date();
    const hash = payloadHash({
      op: "pay.direct",
      guildId: input.guildId,
      actorUserId: input.actor.userId,
      amount: input.amount,
      recipientUserId: input.recipient?.userId ?? null,
      corporationId,
      fromCompanyId,
      memo,
    });
    return withImmediate(sqlite, () => {
      const existing = intentByKey(input.guildId, input.idempotencyKey);
      if (existing) {
        if (existing.payload_hash !== hash) {
          throw new AppError("CONFLICT", "That was already used for something else. Nothing new was changed.", 409);
        }
        return replayIntent(existing, now);
      }
      const ledger = readLedgerReplay(sqlite, input.guildId, input.idempotencyKey, hash);
      if (ledger) return { kind: "posted", content: storedReceipt(ledger) };

      if (input.actor.isBot || input.recipient?.isBot) {
        throw new AppError("INVALID", "Bots do not hold a wallet in this server.", 422);
      }
      universe.ensureUniverseUnlocked(input.guildId);
      const settings = universe.getSettingsUnlocked(input.guildId);
      if (!settings.transfersEnabled) throw new AppError("FORBIDDEN", "Transfers are turned off in this server.", 403);
      const source = resolveSource(input.guildId, input.actor, fromCompanyId);
      const destination = resolveDestination(input.guildId, input.recipient ?? null, corporationId);
      if (source.accountId === destination.accountId) {
        throw new AppError(
          "INVALID",
          source.kind === "wallet" ? "You cannot pay yourself." : "That payment stays in the same account.",
          422,
        );
      }
      universe.ensurePersonUnlocked(input.guildId, input.actor.userId, input.actor.username, input.actor.globalName);
      const intentId = newId("pi");
      const expiresAt = new Date(now.getTime() + PAY_TTL_MS).toISOString();
      try {
        sqlite
          .prepare(
            `INSERT INTO payment_intents (
              guild_id, id, issuer_user_id, amount, source_account_id, source_kind, source_company_id, source_name,
              destination_account_id, destination_kind, destination_company_id, destination_name, memo,
              currency_name, currency_symbol, state, expires_at, interaction_key, payload_hash, receipt, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, NULL, ?)`,
          )
          .run(
            input.guildId,
            intentId,
            input.actor.userId,
            input.amount,
            source.accountId,
            source.kind,
            source.companyId,
            source.name,
            destination.accountId,
            destination.kind,
            destination.companyId,
            destination.name,
            memo,
            settings.currencyName,
            settings.currencySymbol,
            expiresAt,
            input.idempotencyKey,
            hash,
            nowIso(now),
          );
      } catch (error) {
        if (!isConstraint(error)) throw error;
        const raced = intentByKey(input.guildId, input.idempotencyKey);
        if (!raced || raced.payload_hash !== hash) {
          throw new AppError("CONFLICT", "That was already used for something else. Nothing new was changed.", 409);
        }
        return replayIntent(raced, now);
      }
      return {
        kind: "preview",
        intentId,
        content: renderPreview(source, destination, input.amount, settings.currencyName, settings.currencySymbol, memo),
      };
    });
  }

  function confirm(input: { guildId: string; userId: string; intentId: string; now?: Date }): PaymentSettlement {
    return settle(input, "confirm");
  }

  function cancel(input: { guildId: string; userId: string; intentId: string; now?: Date }): PaymentSettlement {
    return settle(input, "cancel");
  }

  function settle(input: { guildId: string; userId: string; intentId: string; now?: Date }, action: "confirm" | "cancel"): PaymentSettlement {
    const now = input.now ?? new Date();
    return withImmediate(sqlite, () => {
      const row = intentById(input.guildId, input.intentId);
      if (!row) throw new AppError("NOT_FOUND", "That confirmation is not in this server.", 404);
      if (row.issuer_user_id !== input.userId) throw new AppError("FORBIDDEN", "That confirmation belongs to someone else.", 403);
      if (row.state === "confirmed") return held(row.receipt ?? "");
      if (row.state === "cancelled") return held(CANCELLED);
      if (row.state === "expired" || isExpired(row, now)) {
        markExpired(row);
        return held(EXPIRED);
      }
      if (action === "cancel") {
        const info = sqlite
          .prepare("UPDATE payment_intents SET state = 'cancelled' WHERE guild_id = ? AND id = ? AND state = 'open'")
          .run(input.guildId, input.intentId);
        if (info.changes !== 1) throw new AppError("CONFLICT", "That payment was already settled.", 409);
        return held(CANCELLED);
      }
      recheck(row, input.userId);
      const source = sideFrom(row, "source");
      const destination = sideFrom(row, "destination");
      const receipt = renderPaid(source, destination, row.issuer_user_id, row.amount, row.currency_name, row.currency_symbol, row.memo);
      postPayment({
        guildId: row.guild_id,
        idempotencyKey: `pay-intent:${row.id}`,
        payloadHash: payloadHash({ op: "pay.intent", guildId: row.guild_id, intentId: row.id }),
        actorUserId: row.issuer_user_id,
        amount: row.amount,
        source,
        destination,
        memo: row.memo,
        currencyName: row.currency_name,
        currencySymbol: row.currency_symbol,
        now,
        receipt,
      });
      const info = sqlite
        .prepare("UPDATE payment_intents SET state = 'confirmed', receipt = ? WHERE guild_id = ? AND id = ? AND state = 'open'")
        .run(receipt, input.guildId, input.intentId);
      if (info.changes !== 1) throw new AppError("CONFLICT", "That payment was already settled.", 409);
      return { content: receipt, announced: true, mentions: receiptMentions(row.issuer_user_id, destination) };
    });
  }

  function resolveSource(guildId: string, actor: Person, fromCompanyId: string | null): Side {
    if (!fromCompanyId) {
      universe.ensurePersonUnlocked(guildId, actor.userId, actor.username, actor.globalName);
      return { kind: "wallet", accountId: walletId(actor.userId), companyId: null, name: personName(actor) };
    }
    const company = findCompany(guildId, fromCompanyId);
    if (!company || company.status !== "active" || company.ceo_user_id !== actor.userId) {
      throw new AppError("INVALID", "Select that treasury again.", 422);
    }
    return { kind: "treasury", accountId: treasuryId(company.id), companyId: company.id, name: company.name };
  }

  function resolveDestination(guildId: string, recipient: Person | null, corporationId: string | null): Side {
    if (recipient) {
      universe.ensurePersonUnlocked(guildId, recipient.userId, recipient.username, recipient.globalName);
      return { kind: "wallet", accountId: walletId(recipient.userId), companyId: null, name: personName(recipient) };
    }
    const company = findCompany(guildId, corporationId ?? "");
    if (!company || company.status !== "active") throw new AppError("INVALID", "Select that corporation again.", 422);
    return { kind: "treasury", accountId: treasuryId(company.id), companyId: company.id, name: company.name };
  }

  function findCompany(guildId: string, companyId: string): CompanyPayRow | undefined {
    return sqlite
      .prepare("SELECT id, name, status, ceo_user_id FROM companies WHERE guild_id = ? AND id = ?")
      .get(guildId, companyId) as CompanyPayRow | undefined;
  }

  function intentByKey(guildId: string, interactionKey: string): IntentRow | undefined {
    return sqlite.prepare("SELECT * FROM payment_intents WHERE guild_id = ? AND interaction_key = ?").get(guildId, interactionKey) as
      | IntentRow
      | undefined;
  }

  function intentById(guildId: string, intentId: string): IntentRow | undefined {
    return sqlite.prepare("SELECT * FROM payment_intents WHERE guild_id = ? AND id = ?").get(guildId, intentId) as IntentRow | undefined;
  }

  function replayIntent(row: IntentRow, now: Date): PayOutcome {
    if (row.state === "confirmed") return { kind: "closed", content: row.receipt ?? "" };
    if (row.state === "cancelled") return { kind: "closed", content: CANCELLED };
    if (row.state === "expired" || isExpired(row, now)) {
      markExpired(row);
      return { kind: "closed", content: EXPIRED };
    }
    return {
      kind: "preview",
      intentId: row.id,
      content: renderPreview(sideFrom(row, "source"), sideFrom(row, "destination"), row.amount, row.currency_name, row.currency_symbol, row.memo),
    };
  }

  function markExpired(row: IntentRow): void {
    if (row.state !== "open") return;
    sqlite.prepare("UPDATE payment_intents SET state = 'expired' WHERE guild_id = ? AND id = ? AND state = 'open'").run(row.guild_id, row.id);
  }

  function recheck(row: IntentRow, actorUserId: string): void {
    const settings = universe.getSettingsUnlocked(row.guild_id);
    if (!settings.transfersEnabled) throw new AppError("FORBIDDEN", "Transfers are turned off in this server.", 403);
    if (row.source_account_id === row.destination_account_id) {
      throw new AppError("INVALID", "That payment stays in the same account.", 422);
    }
    if (row.source_kind === "treasury") {
      const company = findCompany(row.guild_id, row.source_company_id ?? "");
      if (!company || company.status !== "active" || company.ceo_user_id !== actorUserId) {
        throw new AppError("FORBIDDEN", "Only the chief executive can pay from this treasury.", 403);
      }
    }
    if (row.destination_kind === "treasury") {
      const company = findCompany(row.guild_id, row.destination_company_id ?? "");
      if (!company || company.status !== "active") throw new AppError("INVALID", "Select that corporation again.", 422);
    }
    assertAccount(row.guild_id, row.source_account_id, row.source_kind);
    assertAccount(row.guild_id, row.destination_account_id, row.destination_kind);
  }

  function assertAccount(guildId: string, accountId: string, kind: "wallet" | "treasury"): void {
    const expected = kind === "wallet" ? "user_wallet" : "company_treasury";
    const account = sqlite.prepare("SELECT kind FROM accounts WHERE guild_id = ? AND id = ?").get(guildId, accountId) as
      | { kind: string }
      | undefined;
    if (!account || account.kind !== expected) throw new AppError("NOT_FOUND", "That account is not available.", 404);
  }

  function postPayment(input: {
    guildId: string;
    idempotencyKey: string;
    payloadHash: string;
    actorUserId: string;
    amount: number;
    source: Side;
    destination: Side;
    memo: string | null;
    currencyName: string;
    currencySymbol: string;
    now: Date;
    receipt: string;
  }): LedgerResult {
    const operationType = operationFor(input.source.kind, input.destination.kind);
    const context: Record<string, unknown> = {
      fromName: input.source.name,
      toName: input.destination.name,
      sourceAccountId: input.source.accountId,
      destinationAccountId: input.destination.accountId,
      amount: input.amount,
    };
    if (input.memo) context.memo = input.memo;
    if (operationType === "transfer") {
      context.fromId = input.actorUserId;
      context.toId = input.destination.accountId.slice(1);
    }
    if (operationType === "company_deposit" && input.destination.companyId) {
      context.companyName = input.destination.name;
      context.companyId = input.destination.companyId;
    }
    if (operationType === "company_pay" && input.source.companyId) {
      context.companyName = input.source.name;
      context.companyId = input.source.companyId;
    }
    if (operationType === "treasury_transfer") {
      context.companyName = input.source.name;
      context.companyId = input.source.companyId;
      context.toCompanyId = input.destination.companyId;
      context.toCompanyName = input.destination.name;
    }
    return postBalanced(sqlite, {
      guildId: input.guildId,
      idempotencyKey: input.idempotencyKey,
      payloadHash: input.payloadHash,
      actorUserId: input.actorUserId,
      operationType,
      createdAt: nowIso(input.now),
      context,
      entries: [
        { accountId: input.source.accountId, delta: -input.amount },
        { accountId: input.destination.accountId, delta: input.amount },
      ],
      result: {
        amount: input.amount,
        sourceName: input.source.name,
        destinationName: input.destination.name,
        sourceKind: input.source.kind,
        destinationKind: input.destination.kind,
        memo: input.memo,
        currencyName: input.currencyName,
        currencySymbol: input.currencySymbol,
        receipt: input.receipt,
      },
    });
  }

  function inspect(guildId: string, intentId: string): { issuerUserId: string; recipientUserId: string | null; state: IntentRow["state"] } | undefined {
    const row = intentById(guildId, intentId);
    if (!row) return undefined;
    return {
      issuerUserId: row.issuer_user_id,
      recipientUserId: row.destination_kind === "wallet" && row.destination_account_id.startsWith("w") ? row.destination_account_id.slice(1) : null,
      state: row.state,
    };
  }

  return { pay, confirm, cancel, inspect };
}

function sideFrom(row: IntentRow, which: "source" | "destination"): Side {
  if (which === "source") {
    return {
      kind: row.source_kind,
      accountId: row.source_account_id,
      companyId: row.source_company_id,
      name: row.source_name,
    };
  }
  return {
    kind: row.destination_kind,
    accountId: row.destination_account_id,
    companyId: row.destination_company_id,
    name: row.destination_name,
  };
}

function operationFor(source: "wallet" | "treasury", destination: "wallet" | "treasury"): string {
  if (source === "wallet" && destination === "wallet") return "transfer";
  if (source === "wallet" && destination === "treasury") return "company_deposit";
  if (source === "treasury" && destination === "wallet") return "company_pay";
  return "treasury_transfer";
}

type PaymentSettlement = { content: string; announced: boolean; mentions: string[] };

function held(content: string): PaymentSettlement {
  return { content, announced: false, mentions: [] };
}

function renderPaid(
  source: Side,
  destination: Side,
  actorUserId: string,
  amount: number,
  currencyName: string,
  currencySymbol: string,
  memo: string | null,
): string {
  const unit = moneyUnitFor(currencyName, currencySymbol);
  const shown = formatMoney(amount, unit, currencySymbol);
  const payer = mentionUser(actorUserId);
  const paidTo = partyLabel(destination, true);
  let text =
    source.kind === "treasury"
      ? `${payer} paid ${paidTo} ${shown} from ${literalDiscordText(source.name)}.`
      : `${payer} paid ${paidTo} ${shown}.`;
  if (memo) text += ` Memo: ${literalDiscordText(memo)}.`;
  return text;
}

function renderPreview(source: Side, destination: Side, amount: number, currencyName: string, currencySymbol: string, memo: string | null): string {
  const unit = moneyUnitFor(currencyName, currencySymbol);
  let text = `Pay ${formatMoney(amount, unit, currencySymbol)} from ${partyLabel(source, true)} to ${partyLabel(destination, true)}?`;
  if (memo) text += ` Memo: ${literalDiscordText(memo)}.`;
  return text;
}

function partyLabel(side: Side, mentionUsers: boolean): string {
  if (mentionUsers && side.kind === "wallet") {
    const userId = userIdFromWallet(side.accountId);
    if (userId) return mentionUser(userId);
  }
  return literalDiscordText(side.name);
}

function mentionUser(userId: string): string {
  return snowflakeSchema.safeParse(userId).success ? `<@${userId}>` : "Member";
}

function receiptMentions(actorUserId: string, destination: Side): string[] {
  const ids: string[] = [];
  if (snowflakeSchema.safeParse(actorUserId).success) ids.push(actorUserId);
  const recipient = destination.kind === "wallet" ? userIdFromWallet(destination.accountId) : null;
  if (recipient && !ids.includes(recipient)) ids.push(recipient);
  return ids;
}

function userIdFromWallet(accountId: string): string | null {
  const userId = accountId.startsWith("w") ? accountId.slice(1) : "";
  return snowflakeSchema.safeParse(userId).success ? userId : null;
}

function storedReceipt(result: LedgerResult): string {
  return typeof result.receipt === "string" ? result.receipt : "";
}

function isExpired(row: IntentRow, now: Date): boolean {
  return Date.parse(row.expires_at) <= now.getTime();
}

function cleanId(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isPersonalWallet(value: string | null): boolean {
  return value === null || value === PAY_FROM_WALLET_VALUE || value === PAY_FROM_WALLET_NAME;
}

function personName(person: Person): string {
  const name = (person.globalName || person.username || "").trim();
  return name || "Member";
}

function normalizeMemo(memo: string | null | undefined): string | null {
  if (memo === undefined || memo === null) return null;
  const display = memo.trim().replace(/\s+/g, " ");
  if (!display) return null;
  if (display.length > 300 || hasControlCharacter(display)) {
    throw new AppError("INVALID", "The memo must be 300 characters or fewer.", 422);
  }
  return display;
}

function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    if (character.charCodeAt(0) < 32) return true;
  }
  return false;
}

function assertAmount(amount: number): void {
  if (!Number.isSafeInteger(amount) || amount < 1) {
    throw new AppError("INVALID", "Amount must be a positive whole number.", 422);
  }
}

function isConstraint(error: unknown): boolean {
  return error instanceof Error && error.message.includes("UNIQUE");
}

export type PaymentsDomain = ReturnType<typeof createPayments>;
