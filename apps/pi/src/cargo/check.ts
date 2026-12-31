import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { SqliteDatabase } from "../db/connection.js";
import { evidenceRoot } from "./evidence-store.js";

export type CargoCheckResult = { problems: string[] };

function walk(dir: string, visit: (file: string) => void): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, visit);
    else visit(path);
  }
}

export function checkCargo(sqlite: SqliteDatabase, databasePath: string): CargoCheckResult {
  const problems: string[] = [];
  const paid = sqlite
    .prepare("SELECT guild_id, id, payout, payout_tx_id, reversal_tx_id, state, owner_user_id FROM cargo_runs WHERE state IN ('paid', 'reversed')")
    .all() as {
    guild_id: string;
    id: string;
    payout: number | null;
    payout_tx_id: string | null;
    reversal_tx_id: string | null;
    state: string;
    owner_user_id: string;
  }[];

  for (const run of paid) {
    const tx = run.payout_tx_id
      ? (sqlite
          .prepare("SELECT id FROM ledger_transactions WHERE guild_id = ? AND id = ? AND operation_type = 'cargo_payout'")
          .get(run.guild_id, run.payout_tx_id) as { id: string } | undefined)
      : undefined;
    if (!tx) problems.push(`Missing payout transaction for voyage ${run.id}`);
    const credits = sqlite
      .prepare(
        `SELECT COUNT(*) AS n FROM ledger_transactions
         WHERE guild_id = ? AND operation_type = 'cargo_payout' AND (idempotency_key = ? OR context_json LIKE ?)`,
      )
      .get(run.guild_id, `cargo-payout:${run.id}`, `%"runId":"${run.id}"%`) as { n: number };
    if (credits.n > 1) problems.push(`Duplicate payout for voyage ${run.id}`);
    if (tx && run.payout_tx_id) {
      const credit = sqlite
        .prepare("SELECT account_id, delta FROM ledger_entries WHERE guild_id = ? AND transaction_id = ? AND delta > 0")
        .get(run.guild_id, run.payout_tx_id) as { account_id: string; delta: number } | undefined;
      if (!credit || credit.account_id !== `w${run.owner_user_id}` || (run.payout !== null && credit.delta !== run.payout)) {
        problems.push(`Incorrect payout amount for voyage ${run.id}`);
      }
    }
    if (run.state === "reversed") {
      const reversal = run.reversal_tx_id
        ? (sqlite
            .prepare("SELECT id FROM ledger_transactions WHERE guild_id = ? AND id = ? AND operation_type = 'cargo_reversal'")
            .get(run.guild_id, run.reversal_tx_id) as { id: string } | undefined)
        : undefined;
      if (!reversal) problems.push(`Missing reversal transaction for voyage ${run.id}`);
      if (tx && reversal && run.payout_tx_id && run.reversal_tx_id) {
        const paidAmount = sqlite
          .prepare("SELECT delta FROM ledger_entries WHERE guild_id = ? AND transaction_id = ? AND delta > 0")
          .get(run.guild_id, run.payout_tx_id) as { delta: number } | undefined;
        const reversedAmount = sqlite
          .prepare("SELECT delta FROM ledger_entries WHERE guild_id = ? AND transaction_id = ? AND delta < 0")
          .get(run.guild_id, run.reversal_tx_id) as { delta: number } | undefined;
        if (!paidAmount || !reversedAmount || paidAmount.delta !== -reversedAmount.delta) {
          problems.push(`Reversal amount does not match the original payment for voyage ${run.id}`);
        }
      }
    }
  }

  const payouts = sqlite
    .prepare("SELECT guild_id, id, idempotency_key, context_json FROM ledger_transactions WHERE operation_type = 'cargo_payout'")
    .all() as { guild_id: string; id: string; idempotency_key: string; context_json: string }[];
  for (const payout of payouts) {
    const runId = payout.idempotency_key.startsWith("cargo-payout:") ? payout.idempotency_key.slice("cargo-payout:".length) : null;
    const run = runId
      ? (sqlite.prepare("SELECT state, payout_tx_id FROM cargo_runs WHERE guild_id = ? AND id = ?").get(payout.guild_id, runId) as
          | { state: string; payout_tx_id: string | null }
          | undefined)
      : undefined;
    if (!run) problems.push(`Orphan payout transaction ${payout.id}`);
    else if (run.state !== "paid" && run.state !== "reversed") problems.push(`Payout exists for unpaid voyage ${runId}`);
    else if (run.payout_tx_id !== payout.id) problems.push(`Payout transaction ${payout.id} is not linked to voyage ${runId}`);
  }
  const reversals = sqlite
    .prepare("SELECT guild_id, id, idempotency_key FROM ledger_transactions WHERE operation_type = 'cargo_reversal'")
    .all() as { guild_id: string; id: string; idempotency_key: string }[];
  for (const reversal of reversals) {
    const runId = reversal.idempotency_key.startsWith("cargo-reversal:") ? reversal.idempotency_key.slice("cargo-reversal:".length) : null;
    const run = runId
      ? (sqlite.prepare("SELECT state, reversal_tx_id FROM cargo_runs WHERE guild_id = ? AND id = ?").get(reversal.guild_id, runId) as
          | { state: string; reversal_tx_id: string | null }
          | undefined)
      : undefined;
    if (!run || run.state !== "reversed" || run.reversal_tx_id !== reversal.id) {
      problems.push(`Reversal transaction ${reversal.id} is not consistent with its voyage`);
    }
  }

  const files = sqlite.prepare("SELECT path, thumb_path FROM cargo_evidence WHERE removed = 0").all() as { path: string; thumb_path: string | null }[];
  for (const file of files) {
    if (!existsSync(file.path)) problems.push("Evidence row has no file.");
    if (file.thumb_path && /[\\/]/.test(file.thumb_path) && !existsSync(file.thumb_path)) problems.push("Evidence row has no thumbnail.");
  }

  const leftover = sqlite.prepare("SELECT path, thumb_path FROM cargo_evidence WHERE removed = 1").all() as { path: string; thumb_path: string | null }[];
  for (const file of leftover) {
    if (existsSync(file.path) || (file.thumb_path && /[\\/]/.test(file.thumb_path) && existsSync(file.thumb_path))) {
      problems.push("Removed evidence still has a file.");
    }
  }
  const known = new Set(
    (sqlite.prepare("SELECT path, thumb_path FROM cargo_evidence WHERE removed = 0").all() as { path: string; thumb_path: string | null }[]).flatMap((row) =>
      [row.path, row.thumb_path].filter((item): item is string => Boolean(item)),
    ),
  );
  walk(evidenceRoot(databasePath), (file) => {
    if (!known.has(file) && !file.endsWith(".tmp")) problems.push(`Orphan evidence file ${file}`);
  });

  const fk = sqlite.prepare("PRAGMA foreign_key_check").all() as unknown[];
  if (fk.length > 0) problems.push("Foreign key integrity check failed.");

  const guilds = sqlite.prepare("SELECT DISTINCT guild_id FROM cargo_runs").all() as { guild_id: string }[];
  for (const guild of guilds) {
    const entrySum = (sqlite.prepare("SELECT COALESCE(SUM(delta), 0) AS value FROM ledger_entries WHERE guild_id = ?").get(guild.guild_id) as { value: number }).value;
    const balanceSum = (sqlite.prepare("SELECT COALESCE(SUM(balance), 0) AS value FROM accounts WHERE guild_id = ?").get(guild.guild_id) as { value: number }).value;
    if (entrySum !== 0 || balanceSum !== 0) problems.push(`Ledger is not balanced for guild ${guild.guild_id}`);
  }

  return { problems };
}
