import {
  CASH_MOVEMENTS,
  boundStepPoints,
  cashMovementKey,
  corporateEfficiency,
  corporateRevenue as corporateRevenuePayout,
  rangeWindow,
  type OverviewRange,
} from "@corpbot/shared";
import { randomInt } from "node:crypto";
import type { SqliteDatabase } from "../db/connection.js";
import { withImmediate } from "../db/tx.js";
import { AppError } from "../errors.js";
import { nowIso, payloadHash } from "../ids.js";
import { treasuryId } from "./companies.js";
import { accountBalance, postBalanced, readReceiptReplay, writeReceipt, type LedgerResult } from "./ledger.js";
import { walletId, type UniverseDomain } from "./universe.js";

/** Shown first in `/work` employer. Selecting it mints nothing for a corporation. */
export const SELF_EMPLOYMENT_NAME = "-- Self Employment --";
/**
 * Submitted value for {@link SELF_EMPLOYMENT_NAME}. Company ids are `c` plus 24 hex
 * characters, so this cannot collide with a corporation.
 */
export const SELF_EMPLOYMENT_VALUE = "self";

export type WorkResult = {
  status: "paid" | "cooldown";
  award: number;
  balance: number;
  currencySymbol: string;
  currencyName: string;
  nextEligibleAt: string | null;
  retryAfterSeconds: number;
  transactionId: string | null;
  employerCompanyId: string | null;
  employerName: string | null;
  corporateRevenue: number;
};

type ResolvedEmployer = { companyId: string; name: string } | null;

function employerToken(employer: string | null | undefined): string {
  if (employer === undefined || employer === null) return "last";
  const value = employer.trim();
  if (!value) return "last";
  if (value === SELF_EMPLOYMENT_VALUE || value === SELF_EMPLOYMENT_NAME) return "self";
  return value;
}

export type TransferResult = {
  amount: number;
  fromBalance: number;
  toBalance: number;
  currencySymbol: string;
  transactionId: string;
};

type Person = { userId: string; username: string; globalName?: string | null; isBot?: boolean };

function asWork(result: LedgerResult): WorkResult {
  return result as WorkResult;
}

function asTransfer(result: LedgerResult): TransferResult {
  return result as TransferResult;
}

export function createEconomy(sqlite: SqliteDatabase, universe: UniverseDomain) {
  function assertPerson(person: Person): void {
    if (person.isBot) throw new AppError("INVALID", "Bots do not hold a wallet in this server.", 422);
  }

  function assertAmount(amount: number): void {
    if (!Number.isSafeInteger(amount) || amount < 1) {
      throw new AppError("INVALID", "Amount must be a positive whole number.", 422);
    }
  }

  function eligibleEmployer(guildId: string, userId: string, companyId: string): ResolvedEmployer {
    const row = sqlite
      .prepare(
        `SELECT c.id AS id, c.name AS name
         FROM companies c
         WHERE c.guild_id = ? AND c.id = ? AND c.status = 'active'
           AND (
             c.ceo_user_id = ?
             OR EXISTS (
               SELECT 1 FROM company_memberships m
               WHERE m.guild_id = c.guild_id AND m.company_id = c.id AND m.user_id = ? AND m.status = 'active'
             )
           )`,
      )
      .get(guildId, companyId, userId, userId) as { id: string; name: string } | undefined;
    return row ? { companyId: row.id, name: row.name } : null;
  }

  function rememberedEmployer(guildId: string, userId: string): ResolvedEmployer {
    const row = sqlite
      .prepare("SELECT company_id FROM work_employers WHERE guild_id = ? AND user_id = ?")
      .get(guildId, userId) as { company_id: string | null } | undefined;
    if (!row?.company_id) return null;
    return eligibleEmployer(guildId, userId, row.company_id);
  }

  function resolveEmployer(guildId: string, userId: string, employer: string | null | undefined): ResolvedEmployer {
    const token = employerToken(employer);
    if (token === "last") return rememberedEmployer(guildId, userId);
    if (token === "self") return null;
    const resolved = eligibleEmployer(guildId, userId, token);
    if (!resolved) {
      throw new AppError("INVALID", "You can work for yourself or for a corporation you belong to.", 422);
    }
    return resolved;
  }

  function rememberEmployer(guildId: string, userId: string, employer: ResolvedEmployer): void {
    sqlite
      .prepare(
        `INSERT INTO work_employers (guild_id, user_id, company_id) VALUES (?, ?, ?)
         ON CONFLICT(guild_id, user_id) DO UPDATE SET company_id = excluded.company_id`,
      )
      .run(guildId, userId, employer?.companyId ?? null);
  }

  function work(input: {
    guildId: string;
    person: Person;
    idempotencyKey: string;
    now?: Date;
    employer?: string | null;
  }): WorkResult {
    assertPerson(input.person);
    const now = input.now ?? new Date();
    const hash = payloadHash({
      op: "work",
      guildId: input.guildId,
      userId: input.person.userId,
      employer: employerToken(input.employer),
    });
    const result = withImmediate(sqlite, () => {
      const ledgerReplay = sqlite
        .prepare("SELECT payload_hash, result_json FROM ledger_transactions WHERE guild_id = ? AND idempotency_key = ?")
        .get(input.guildId, input.idempotencyKey) as { payload_hash: string; result_json: string } | undefined;
      if (ledgerReplay) {
        if (ledgerReplay.payload_hash !== hash) {
          throw new AppError("CONFLICT", "That was already used for something else. Nothing new was changed.", 409);
        }
        return JSON.parse(ledgerReplay.result_json) as WorkResult;
      }
      const receiptReplay = readReceiptReplay(sqlite, input.guildId, input.idempotencyKey, hash);
      if (receiptReplay) return asWork(receiptReplay);

      universe.ensureUniverseUnlocked(input.guildId);
      universe.ensurePersonUnlocked(input.guildId, input.person.userId, input.person.username, input.person.globalName);
      const settings = universe.getSettingsUnlocked(input.guildId);
      if (!settings.workEnabled) throw new AppError("FORBIDDEN", "Work is turned off in this server.", 403);
      const employer = resolveEmployer(input.guildId, input.person.userId, input.employer);
      const wallet = walletId(input.person.userId);
      const balance = accountBalance(sqlite, input.guildId, wallet);
      const employerFields = {
        employerCompanyId: employer?.companyId ?? null,
        employerName: employer?.name ?? null,
        corporateRevenue: 0,
      };
      if (settings.workCooldownSeconds > 0) {
        const cooldown = sqlite
          .prepare("SELECT next_eligible_at FROM work_cooldowns WHERE guild_id = ? AND user_id = ?")
          .get(input.guildId, input.person.userId) as { next_eligible_at: string } | undefined;
        if (cooldown) {
          const next = Date.parse(cooldown.next_eligible_at);
          if (next > now.getTime()) {
            const blocked: WorkResult = {
              status: "cooldown",
              award: 0,
              balance,
              currencySymbol: settings.currencySymbol,
              currencyName: settings.currencyName,
              nextEligibleAt: cooldown.next_eligible_at,
              retryAfterSeconds: Math.ceil((next - now.getTime()) / 1000),
              transactionId: null,
              ...employerFields,
            };
            writeReceipt(sqlite, input.guildId, input.idempotencyKey, hash, blocked);
            return blocked;
          }
        }
      }

      const award =
        settings.workMin === settings.workMax ? settings.workMin : randomInt(settings.workMin, settings.workMax + 1);
      const nextEligibleAt =
        settings.workCooldownSeconds > 0
          ? new Date(now.getTime() + settings.workCooldownSeconds * 1000).toISOString()
          : null;
      if (nextEligibleAt) {
        sqlite
          .prepare(
            `INSERT INTO work_cooldowns (guild_id, user_id, next_eligible_at) VALUES (?, ?, ?)
             ON CONFLICT(guild_id, user_id) DO UPDATE SET next_eligible_at = excluded.next_eligible_at`,
          )
          .run(input.guildId, input.person.userId, nextEligibleAt);
      }

      let corporateRevenue = 0;
      let efficiency: number | null = null;
      if (employer && award > 0) {
        const memberCount = (
          sqlite
            .prepare(
              "SELECT COUNT(*) AS count FROM company_memberships WHERE guild_id = ? AND company_id = ? AND status = 'active'",
            )
            .get(input.guildId, employer.companyId) as { count: number }
        ).count;
        efficiency = corporateEfficiency(settings.memberCap, memberCount);
        corporateRevenue = corporateRevenuePayout(award, settings.corporateRevenueRateBps, efficiency);
      }
      rememberEmployer(input.guildId, input.person.userId, employer);

      if (award === 0) {
        const zero: WorkResult = {
          status: "paid",
          award: 0,
          balance,
          currencySymbol: settings.currencySymbol,
          currencyName: settings.currencyName,
          nextEligibleAt,
          retryAfterSeconds: 0,
          transactionId: null,
          ...employerFields,
        };
        writeReceipt(sqlite, input.guildId, input.idempotencyKey, hash, zero);
        return zero;
      }

      const posted = postBalanced(sqlite, {
        guildId: input.guildId,
        idempotencyKey: input.idempotencyKey,
        payloadHash: hash,
        actorUserId: input.person.userId,
        operationType: "work",
        createdAt: nowIso(now),
        context: employer
          ? {
              label: "Wage",
              companyId: employer.companyId,
              companyName: employer.name,
              corporateRevenue,
              corporateEfficiency: efficiency,
            }
          : { label: "Wage" },
        entries: [
          { accountId: wallet, delta: award },
          ...(employer && corporateRevenue > 0 ? [{ accountId: treasuryId(employer.companyId), delta: corporateRevenue }] : []),
          { accountId: "sys_issue", delta: -(award + corporateRevenue) },
        ],
        result: {
          status: "paid",
          award,
          balance: balance + award,
          currencySymbol: settings.currencySymbol,
          currencyName: settings.currencyName,
          nextEligibleAt,
          retryAfterSeconds: 0,
          transactionId: null,
          ...employerFields,
          corporateRevenue,
        },
      });
      return asWork(posted);
    });
    if (result.status === "cooldown") {
      throw new AppError("COOLDOWN", `Work is available again in ${result.retryAfterSeconds} seconds.`, 409);
    }
    return result;
  }

  function transfer(input: {
    guildId: string;
    from: Person;
    to: Person;
    amount: number;
    idempotencyKey: string;
    now?: Date;
  }): TransferResult {
    assertPerson(input.from);
    assertPerson(input.to);
    assertAmount(input.amount);
    if (input.from.userId === input.to.userId) {
      throw new AppError("INVALID", "You cannot pay yourself.", 422);
    }
    const hash = payloadHash({
      op: "transfer",
      guildId: input.guildId,
      from: input.from.userId,
      to: input.to.userId,
      amount: input.amount,
    });
    const now = input.now ?? new Date();
    return withImmediate(sqlite, () => {
      universe.ensureUniverseUnlocked(input.guildId);
      const settings = universe.getSettingsUnlocked(input.guildId);
      if (!settings.transfersEnabled) throw new AppError("FORBIDDEN", "Transfers are turned off in this server.", 403);
      universe.ensurePersonUnlocked(input.guildId, input.from.userId, input.from.username, input.from.globalName);
      universe.ensurePersonUnlocked(input.guildId, input.to.userId, input.to.username, input.to.globalName);
      const fromAccount = walletId(input.from.userId);
      const toAccount = walletId(input.to.userId);
      const posted = postBalanced(sqlite, {
        guildId: input.guildId,
        idempotencyKey: input.idempotencyKey,
        payloadHash: hash,
        actorUserId: input.from.userId,
        operationType: "transfer",
        createdAt: nowIso(now),
        context: {
          fromId: input.from.userId,
          toId: input.to.userId,
          fromName: input.from.globalName || input.from.username,
          toName: input.to.globalName || input.to.username,
        },
        entries: [
          { accountId: fromAccount, delta: -input.amount },
          { accountId: toAccount, delta: input.amount },
        ],
        result: {
          amount: input.amount,
          fromBalance: accountBalance(sqlite, input.guildId, fromAccount) - input.amount,
          toBalance: accountBalance(sqlite, input.guildId, toAccount) + input.amount,
          currencySymbol: settings.currencySymbol,
          transactionId: "",
        },
      });
      return asTransfer(posted);
    });
  }

  function balance(guildId: string, userId: string): { balance: number; currencySymbol: string; currencyName: string } {
    return withImmediate(sqlite, () => {
      const settings = universe.getSettingsUnlocked(guildId);
      const row = sqlite
        .prepare("SELECT balance FROM accounts WHERE guild_id = ? AND id = ?")
        .get(guildId, walletId(userId)) as { balance: number } | undefined;
      return {
        balance: row?.balance ?? 0,
        currencySymbol: settings.currencySymbol,
        currencyName: settings.currencyName,
      };
    });
  }

  function history(guildId: string, userId: string, limit = 20) {
    const bounded = Math.min(Math.max(limit, 1), 50);
    const rows = sqlite
      .prepare(
        `SELECT t.id AS transaction_id, t.created_at, t.operation_type, t.context_json, e.delta
         FROM ledger_entries e
         JOIN ledger_transactions t ON t.guild_id = e.guild_id AND t.id = e.transaction_id
         JOIN accounts a ON a.guild_id = e.guild_id AND a.id = e.account_id
         WHERE e.guild_id = ? AND a.kind = 'user_wallet' AND a.owner_user_id = ?
         ORDER BY t.created_at DESC, e.id DESC
         LIMIT ?`,
      )
      .all(guildId, userId, bounded) as {
      transaction_id: string;
      created_at: string;
      operation_type: string;
      context_json: string;
      delta: number;
    }[];
    return rows.map((row) => ({
      id: row.transaction_id,
      at: row.created_at,
      delta: row.delta,
      label: historyLabel(row.operation_type, row.delta, JSON.parse(row.context_json) as Record<string, unknown>),
    }));
  }

  function walletSeries(guildId: string, userId: string, range: OverviewRange, asOf = new Date()) {
    const window = rangeWindow(range, asOf);
    const accountId = walletId(userId);
    const read = sqlite.transaction(() => {
      const balanceRow = sqlite.prepare("SELECT balance FROM accounts WHERE guild_id = ? AND id = ?").get(guildId, accountId) as
        | { balance: number }
        | undefined;
      const recorded = balanceRow?.balance ?? 0;
      const total = (
        sqlite.prepare("SELECT COALESCE(SUM(delta), 0) AS value FROM ledger_entries WHERE guild_id = ? AND account_id = ?").get(
          guildId,
          accountId,
        ) as { value: number }
      ).value;
      const period = { start: window.start, end: window.end, label: window.label, detail: window.detail };
      if (total !== recorded) {
        console.error("overview history failed to reconcile");
        return {
          opening: null,
          closing: null,
          change: null,
          changePercent: null,
          coverage: "none" as const,
          points: [],
          breakdown: [],
          period,
        };
      }

      const opening = window.start
        ? (
            sqlite
              .prepare(
                `SELECT COALESCE(SUM(e.delta), 0) AS value
                 FROM ledger_entries e
                 JOIN ledger_transactions t ON t.guild_id = e.guild_id AND t.id = e.transaction_id
                 WHERE e.guild_id = ? AND e.account_id = ? AND t.created_at < ?`,
              )
              .get(guildId, accountId, window.start) as { value: number }
          ).value
        : 0;
      const rows = sqlite
        .prepare(
          `SELECT t.created_at, t.operation_type, e.delta
           FROM ledger_entries e
           JOIN ledger_transactions t ON t.guild_id = e.guild_id AND t.id = e.transaction_id
           WHERE e.guild_id = ? AND e.account_id = ?
             AND (? IS NULL OR t.created_at >= ?)
             AND t.created_at <= ?
           ORDER BY t.created_at ASC, e.id ASC`,
        )
        .all(guildId, accountId, window.start, window.start, window.end) as {
        created_at: string;
        operation_type: string;
        delta: number;
      }[];
      const change = rows.reduce((sum, row) => sum + row.delta, 0);
      const closing = opening + change;
      const totals = new Map<string, number>();
      for (const row of rows) {
        const key = cashMovementKey(row.operation_type, row.delta);
        totals.set(key, (totals.get(key) ?? 0) + row.delta);
      }
      const startAt = window.start ?? rows[0]?.created_at ?? window.end;
      const points = [{ at: startAt, value: opening }];
      let running = opening;
      for (const row of rows) {
        running += row.delta;
        points.push({ at: row.created_at, value: running });
      }
      const last = points[points.length - 1];
      if (last && last.at !== window.end) points.push({ at: window.end, value: closing });
      return {
        opening,
        closing,
        change,
        changePercent: opening > 0 ? (change / opening) * 100 : null,
        coverage: "complete" as const,
        points: boundStepPoints(points),
        breakdown: CASH_MOVEMENTS.flatMap((movement) => {
          const amount = totals.get(movement.key) ?? 0;
          return amount === 0 ? [] : [{ key: movement.key, label: movement.label, amount }];
        }),
        period,
      };
    });
    return read();
  }

  function reconcile(guildId: string) {
    const entrySum = (
      sqlite.prepare("SELECT COALESCE(SUM(delta), 0) AS value FROM ledger_entries WHERE guild_id = ?").get(guildId) as {
        value: number;
      }
    ).value;
    const balanceSum = (
      sqlite.prepare("SELECT COALESCE(SUM(balance), 0) AS value FROM accounts WHERE guild_id = ?").get(guildId) as {
        value: number;
      }
    ).value;
    return { entrySum, balanceSum };
  }

  return { work, transfer, balance, history, walletSeries, reconcile, postBalanced };
}

function historyLabel(operation: string, delta: number, context: Record<string, unknown>): string {
  const company = typeof context.companyName === "string" ? context.companyName : "corporation";
  const toName = typeof context.toName === "string" ? context.toName : "member";
  const fromName = typeof context.fromName === "string" ? context.fromName : "member";
  if (operation === "work") {
    return typeof context.companyName === "string" && context.companyName.length > 0 ? `Wage at ${context.companyName}` : "Wage";
  }
  if (operation === "transfer") return delta < 0 ? `To ${toName}` : `From ${fromName}`;
  if (operation === "company_deposit") return `Deposited to ${company}`;
  if (operation === "corporation_founding") return `Founded ${company}`;
  if (operation === "company_pay") return delta < 0 ? `Paid from ${company}` : `Payment from ${company}`;
  if (operation === "payroll") return `Payroll from ${company}`;
  if (operation === "share_trade") return delta < 0 ? `Shares of ${company}` : `Share sale of ${company}`;
  if (operation === "cargo_payout") return `Cargo run #${typeof context.number === "number" ? context.number : ""}`.trim();
  if (operation === "cargo_reversal") return `Cargo payment reversed #${typeof context.number === "number" ? context.number : ""}`.trim();
  return operation;
}

export type EconomyDomain = ReturnType<typeof createEconomy>;
