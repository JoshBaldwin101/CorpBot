import { MAX_MONEY } from "@corpbot/shared";
import type { SqliteDatabase } from "../db/connection.js";
import { AppError } from "../errors.js";
import { newId, nowIso } from "../ids.js";

export type LedgerResult = Record<string, unknown>;

type Stored = { payload_hash: string; result_json: string };

export function readLedgerReplay(
  sqlite: SqliteDatabase,
  guildId: string,
  idempotencyKey: string,
  payloadHash: string,
): LedgerResult | undefined {
  const row = sqlite
    .prepare("SELECT payload_hash, result_json FROM ledger_transactions WHERE guild_id = ? AND idempotency_key = ?")
    .get(guildId, idempotencyKey) as Stored | undefined;
  if (!row) return undefined;
  if (row.payload_hash !== payloadHash) {
    throw new AppError("CONFLICT", "That was already used for something else. Nothing new was changed.", 409);
  }
  return JSON.parse(row.result_json) as LedgerResult;
}

export function readReceiptReplay(
  sqlite: SqliteDatabase,
  guildId: string,
  idempotencyKey: string,
  payloadHash: string,
): LedgerResult | undefined {
  const row = sqlite
    .prepare("SELECT payload_hash, result_json FROM operation_receipts WHERE guild_id = ? AND idempotency_key = ?")
    .get(guildId, idempotencyKey) as Stored | undefined;
  if (!row) return undefined;
  if (row.payload_hash !== payloadHash) {
    throw new AppError("CONFLICT", "That was already used for something else. Nothing new was changed.", 409);
  }
  return JSON.parse(row.result_json) as LedgerResult;
}

export function writeReceipt(
  sqlite: SqliteDatabase,
  guildId: string,
  idempotencyKey: string,
  payloadHash: string,
  result: LedgerResult,
): void {
  sqlite
    .prepare(
      `INSERT INTO operation_receipts (guild_id, idempotency_key, payload_hash, result_json, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(guildId, idempotencyKey, payloadHash, JSON.stringify(result), nowIso());
}

export function accountBalance(sqlite: SqliteDatabase, guildId: string, accountId: string): number {
  const row = sqlite.prepare("SELECT balance FROM accounts WHERE guild_id = ? AND id = ?").get(guildId, accountId) as
    | { balance: number }
    | undefined;
  if (!row) throw new AppError("NOT_FOUND", "That account does not exist.", 404);
  return row.balance;
}

export function postBalanced(
  sqlite: SqliteDatabase,
  input: {
    guildId: string;
    idempotencyKey: string;
    payloadHash: string;
    actorUserId: string | null;
    operationType: string;
    context: Record<string, unknown>;
    entries: { accountId: string; delta: number }[];
    result: LedgerResult;
    createdAt?: string;
  },
): LedgerResult {
  const replay = readLedgerReplay(sqlite, input.guildId, input.idempotencyKey, input.payloadHash);
  if (replay) return replay;

  const sum = input.entries.reduce((total, entry) => total + entry.delta, 0);
  if (input.entries.length === 0 || sum !== 0 || input.entries.some((entry) => entry.delta === 0 || !Number.isSafeInteger(entry.delta))) {
    throw new AppError("INVALID", "That couldn't be completed. Nothing was changed.", 422);
  }

  const update = sqlite.prepare(
    `UPDATE accounts
     SET balance = balance + ?
     WHERE guild_id = ? AND id = ?
       AND balance + ? BETWEEN ? AND ?
       AND (kind IN ('system_issuance', 'system_sink') OR balance + ? >= 0)`,
  );
  for (const entry of input.entries) {
    const info = update.run(entry.delta, input.guildId, entry.accountId, entry.delta, -MAX_MONEY, MAX_MONEY, entry.delta);
    if (info.changes !== 1) throw new AppError("INSUFFICIENT_FUNDS", "The balance is too low.", 409);
  }

  const transactionId = newId("t");
  const createdAt = input.createdAt ?? nowIso();
  const stored = { ...input.result, transactionId, createdAt };
  sqlite
    .prepare(
      `INSERT INTO ledger_transactions (
        guild_id, id, idempotency_key, payload_hash, actor_user_id, operation_type, created_at, context_json, result_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.guildId,
      transactionId,
      input.idempotencyKey,
      input.payloadHash,
      input.actorUserId,
      input.operationType,
      createdAt,
      JSON.stringify(input.context),
      JSON.stringify(stored),
    );
  const insertEntry = sqlite.prepare(
    "INSERT INTO ledger_entries (guild_id, id, transaction_id, account_id, delta) VALUES (?, ?, ?, ?, ?)",
  );
  for (const entry of input.entries) {
    insertEntry.run(input.guildId, newId("e"), transactionId, entry.accountId, entry.delta);
  }
  return stored;
}
