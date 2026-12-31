import { CARGO_RULE_BY_ID, allowedFindingAction, type FindingStatus, type RuleClass } from "@corpbot/shared";
import type { SqliteDatabase } from "../../db/connection.js";
import { AppError } from "../../errors.js";
import { newId, nowIso } from "../../ids.js";

export type FindingRow = {
  guild_id: string;
  id: string;
  run_id: string;
  rule_id: string;
  class: RuleClass;
  source: "automatic" | "player" | "reviewer";
  status: FindingStatus;
  internal_note: string | null;
  player_message: string | null;
  resolver_user_id: string | null;
  reason: string | null;
  values_hash: string | null;
  created_at: string;
  updated_at: string;
};

export function listFindings(sqlite: SqliteDatabase, guildId: string, runId: string): FindingRow[] {
  return sqlite.prepare("SELECT * FROM cargo_findings WHERE guild_id = ? AND run_id = ? ORDER BY created_at").all(guildId, runId) as FindingRow[];
}

export function raiseFinding(
  sqlite: SqliteDatabase,
  input: {
    guildId: string;
    runId: string;
    ruleId: string;
    source: "automatic" | "player" | "reviewer";
    valuesHash?: string | null;
    playerMessage?: string | null;
    internalNote?: string | null;
  },
): FindingRow {
  const rule = CARGO_RULE_BY_ID.get(input.ruleId);
  if (!rule) throw new AppError("INVALID", "That rule is not on the books.", 422);
  const existing = sqlite
    .prepare("SELECT * FROM cargo_findings WHERE guild_id = ? AND run_id = ? AND rule_id = ? AND status IN ('open', 'confirmed', 'excepted')")
    .get(input.guildId, input.runId, input.ruleId) as FindingRow | undefined;
  if (existing) return existing;
  const now = nowIso();
  const id = newId("fd");
  sqlite
    .prepare(
      `INSERT INTO cargo_findings (
        guild_id, id, run_id, rule_id, class, source, status, internal_note, player_message, resolver_user_id, reason, values_hash, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, NULL, NULL, ?, ?, ?)`,
    )
    .run(input.guildId, id, input.runId, input.ruleId, rule.class, input.source, input.internalNote ?? null, input.playerMessage ?? null, input.valuesHash ?? null, now, now);
  return sqlite.prepare("SELECT * FROM cargo_findings WHERE guild_id = ? AND id = ?").get(input.guildId, id) as FindingRow;
}

export function resolveFinding(
  sqlite: SqliteDatabase,
  input: {
    guildId: string;
    findingId: string;
    actorUserId: string;
    action: "confirm" | "except" | "dismiss" | "reopen";
    reason: string;
    valuesHash?: string | null;
  },
): FindingRow {
  const row = sqlite.prepare("SELECT * FROM cargo_findings WHERE guild_id = ? AND id = ?").get(input.guildId, input.findingId) as FindingRow | undefined;
  if (!row) throw new AppError("NOT_FOUND", "That finding is not in this server.", 404);
  if (!allowedFindingAction(row.class, input.action)) {
    throw new AppError("INVALID", "That action is not available for this finding.", 422);
  }
  if (!input.reason.trim()) throw new AppError("INVALID", "A reason is required.", 422);
  let status: FindingStatus = row.status;
  if (input.action === "reopen") {
    if (row.status !== "confirmed" && row.status !== "excepted" && row.status !== "dismissed") {
      throw new AppError("INVALID", "That finding cannot be reopened.", 422);
    }
    status = "open";
  } else if (input.action === "confirm") {
    if (row.status !== "open") throw new AppError("INVALID", "That finding cannot be confirmed.", 422);
    status = "confirmed";
  } else if (input.action === "except") {
    if (row.status !== "open") throw new AppError("INVALID", "That finding cannot be excepted.", 422);
    status = "excepted";
  } else {
    if (row.status !== "open") throw new AppError("INVALID", "That finding cannot be dismissed.", 422);
    status = "dismissed";
  }
  sqlite
    .prepare("UPDATE cargo_findings SET status = ?, resolver_user_id = ?, reason = ?, values_hash = COALESCE(?, values_hash), updated_at = ? WHERE guild_id = ? AND id = ?")
    .run(status, input.actorUserId, input.reason.trim(), input.action === "dismiss" ? (input.valuesHash ?? null) : null, nowIso(), input.guildId, input.findingId);
  return sqlite.prepare("SELECT * FROM cargo_findings WHERE guild_id = ? AND id = ?").get(input.guildId, input.findingId) as FindingRow;
}

export function recheckAutomaticFindings(
  sqlite: SqliteDatabase,
  guildId: string,
  runId: string,
  openRuleIds: Set<string>,
  hashFor: (ruleId: string) => string,
): void {
  const rows = listFindings(sqlite, guildId, runId).filter((row) => row.source === "automatic");
  const now = nowIso();
  for (const row of rows) {
    const still = openRuleIds.has(row.rule_id);
    const currentHash = hashFor(row.rule_id);
    if (!still && row.status === "open") {
      sqlite.prepare("UPDATE cargo_findings SET status = 'superseded', updated_at = ? WHERE guild_id = ? AND id = ?").run(now, guildId, row.id);
    } else if (still && row.status === "dismissed" && row.values_hash !== currentHash) {
      sqlite
        .prepare("UPDATE cargo_findings SET status = 'open', values_hash = ?, updated_at = ? WHERE guild_id = ? AND id = ?")
        .run(currentHash, now, guildId, row.id);
    }
  }
  for (const ruleId of openRuleIds) {
    const rule = CARGO_RULE_BY_ID.get(ruleId);
    if (!rule || rule.class === "check") continue;
    const dismissed = rows.find((row) => row.rule_id === ruleId && row.status === "dismissed" && row.values_hash === hashFor(ruleId));
    if (dismissed) continue;
    raiseFinding(sqlite, { guildId, runId, ruleId, source: "automatic", valuesHash: hashFor(ruleId) });
  }
}

export function closeFindings(sqlite: SqliteDatabase, guildId: string, runId: string): void {
  sqlite
    .prepare("UPDATE cargo_findings SET status = CASE WHEN status = 'open' THEN 'superseded' ELSE status END, updated_at = ? WHERE guild_id = ? AND run_id = ?")
    .run(nowIso(), guildId, runId);
}
