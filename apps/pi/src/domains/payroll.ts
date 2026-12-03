import { allocatePayroll, type PayrollPayout } from "@corpbot/shared";
import type { SqliteDatabase } from "../db/connection.js";
import { withImmediate } from "../db/tx.js";
import { AppError } from "../errors.js";
import { nowIso, payloadHash } from "../ids.js";
import { treasuryId } from "./companies.js";
import { accountBalance, postBalanced } from "./ledger.js";
import { walletId } from "./universe.js";

type CompanyPayroll = { id: string; name: string; status: string };

export function payrollPeriod(now: Date): string {
  return now.toISOString().slice(0, 10);
}

export function createPayroll(sqlite: SqliteDatabase) {
  function sweep(now = new Date()): void {
    try {
      const period = payrollPeriod(now);
      const guilds = sqlite
        .prepare(
          `SELECT g.guild_id AS guild_id, c.last_period AS last_period, s.pay_cycle AS pay_cycle
           FROM guilds g
           LEFT JOIN payroll_cursors c ON c.guild_id = g.guild_id
           LEFT JOIN guild_settings s ON s.guild_id = g.guild_id
           WHERE g.status <> 'removed'`,
        )
        .all() as { guild_id: string; last_period: string | null; pay_cycle: string | null }[];
      for (const guild of guilds) {
        try {
          if (guild.pay_cycle !== "daily") continue;
          if (guild.last_period === null) {
            sqlite
              .prepare("INSERT INTO payroll_cursors (guild_id, last_period) VALUES (?, ?) ON CONFLICT(guild_id) DO NOTHING")
              .run(guild.guild_id, period);
            continue;
          }
          if (guild.last_period >= period) continue;
          runGuild(guild.guild_id, period, now);
        } catch (error) {
          console.error("payroll failed", guild.guild_id, error instanceof Error ? error.message : "error");
        }
      }
    } catch (error) {
      console.error("payroll sweep failed", error instanceof Error ? error.message : "error");
    }
  }

  function runGuild(guildId: string, period: string, now: Date): void {
    const companies = sqlite
      .prepare("SELECT id FROM companies WHERE guild_id = ? AND status = 'active' ORDER BY id")
      .all(guildId) as { id: string }[];
    for (const company of companies) runCompany(guildId, company.id, period, now);
    withImmediate(sqlite, () => {
      const missing = sqlite
        .prepare(
          `SELECT c.id
           FROM companies c
           LEFT JOIN payroll_runs r
             ON r.guild_id = c.guild_id AND r.company_id = c.id AND r.period = ?
           WHERE c.guild_id = ? AND c.status = 'active' AND r.period IS NULL
           LIMIT 1`,
        )
        .get(period, guildId) as { id: string } | undefined;
      if (missing) return;
      sqlite
        .prepare(
          `INSERT INTO payroll_cursors (guild_id, last_period) VALUES (?, ?)
           ON CONFLICT(guild_id) DO UPDATE SET last_period = excluded.last_period
           WHERE payroll_cursors.last_period < excluded.last_period`,
        )
        .run(guildId, period);
    });
  }

  function runCompany(guildId: string, companyId: string, period: string, now: Date): void {
    withImmediate(sqlite, () => {
      const company = sqlite.prepare("SELECT id, name, status FROM companies WHERE guild_id = ? AND id = ?").get(guildId, companyId) as
        | CompanyPayroll
        | undefined;
      if (!company || company.status !== "active") return;
      const existing = sqlite
        .prepare("SELECT 1 AS ok FROM payroll_runs WHERE guild_id = ? AND company_id = ? AND period = ?")
        .get(guildId, company.id, period) as { ok: number } | undefined;
      if (existing) return;

      const members = sqlite
        .prepare(
          `SELECT user_id, wage FROM company_memberships
           WHERE guild_id = ? AND company_id = ? AND status = 'active' AND wage > 0
           ORDER BY user_id`,
        )
        .all(guildId, company.id) as { user_id: string; wage: number }[];
      const treasury = accountBalance(sqlite, guildId, treasuryId(company.id));
      const payouts = divide(treasury, members.map((member) => ({ userId: member.user_id, wage: member.wage })));
      const totalOwed = payouts.reduce((sum, line) => sum + line.wage, 0);
      const totalPaid = payouts.reduce((sum, line) => sum + line.paid, 0);
      if (totalPaid > treasury || payouts.some((line) => line.paid < 0 || line.paid > line.wage) || !Number.isSafeInteger(totalPaid)) {
        throw new AppError("INVALID", "Payroll could not be divided.", 422);
      }
      if (totalPaid > 0) {
        const ensureWallet = sqlite.prepare(
          `INSERT INTO accounts (guild_id, id, kind, owner_user_id, owner_company_id, balance)
           VALUES (?, ?, 'user_wallet', ?, NULL, 0)
           ON CONFLICT(guild_id, id) DO NOTHING`,
        );
        const paid = payouts.filter((line) => line.paid > 0);
        for (const line of paid) ensureWallet.run(guildId, walletId(line.userId), line.userId);
        postBalanced(sqlite, {
          guildId,
          idempotencyKey: `payroll:${guildId}:${company.id}:${period}`,
          payloadHash: payloadHash({
            op: "payroll",
            guildId,
            companyId: company.id,
            period,
            lines: paid.map((line) => ({ userId: line.userId, paid: line.paid })),
          }),
          actorUserId: null,
          operationType: "payroll",
          createdAt: nowIso(now),
          context: { companyName: company.name, companyId: company.id, period },
          entries: [
            { accountId: treasuryId(company.id), delta: -totalPaid },
            ...paid.map((line) => ({ accountId: walletId(line.userId), delta: line.paid })),
          ],
          result: { companyId: company.id, name: company.name, period, totalOwed, totalPaid },
        });
      }
      sqlite
        .prepare(
          `INSERT INTO payroll_runs (guild_id, company_id, period, total_owed, total_paid, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(guildId, company.id, period, totalOwed, totalPaid, nowIso(now));
      const insertLine = sqlite.prepare(
        `INSERT INTO payroll_lines (guild_id, company_id, period, user_id, wage, paid)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      for (const line of payouts) insertLine.run(guildId, company.id, period, line.userId, line.wage, line.paid);
    });
  }

  return { sweep };
}

function divide(treasury: number, wages: { userId: string; wage: number }[]): PayrollPayout[] {
  try {
    return allocatePayroll(treasury, wages);
  } catch (error) {
    throw new AppError("INVALID", error instanceof Error ? error.message : "Payroll could not be divided.", 422);
  }
}

export type PayrollDomain = ReturnType<typeof createPayroll>;
