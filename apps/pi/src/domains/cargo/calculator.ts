import { existsSync } from "node:fs";
import type { SqliteDatabase } from "../../db/connection.js";

export type CalculatorEvidence = {
  id: string;
  path: string;
  sourceHash: string;
  decodedOk: number | null;
  createdAt: string;
  readingStatus: string;
};

export type CalculatorStatus = "missing" | "inaccessible" | "corrupt" | "scan_failed" | "verified" | "ready";

export type CalculatorVerification = {
  id: string;
  evidenceId: string;
  sourceHash: string;
  actorUserId: string;
  createdAt: string;
  readingsJson: string;
};

export function listCalculatorEvidence(sqlite: SqliteDatabase, guildId: string, runId: string): CalculatorEvidence[] {
  return (
    sqlite
      .prepare(
        `SELECT id, path, source_hash AS sourceHash, decoded_ok AS decodedOk, created_at AS createdAt, reading_status AS readingStatus
         FROM cargo_evidence
         WHERE guild_id = ? AND run_id = ? AND category = 'distance_calculator' AND removed = 0 AND reviewer_only = 0
         ORDER BY created_at DESC, id DESC`,
      )
      .all(guildId, runId) as CalculatorEvidence[]
  );
}

export function eligibleCalculator(sqlite: SqliteDatabase, guildId: string, runId: string): { id: string; sourceHash: string } | null {
  for (const row of listCalculatorEvidence(sqlite, guildId, runId)) {
    if (row.decodedOk !== 1 || !existsSync(row.path)) continue;
    return { id: row.id, sourceHash: row.sourceHash };
  }
  return null;
}

export function latestCalculatorVerification(sqlite: SqliteDatabase, guildId: string, runId: string): CalculatorVerification | null {
  return (
    (sqlite
      .prepare(
        `SELECT id, evidence_id AS evidenceId, source_hash AS sourceHash, actor_user_id AS actorUserId, created_at AS createdAt, readings_json AS readingsJson
         FROM cargo_calculator_verifications
         WHERE guild_id = ? AND run_id = ?
         ORDER BY created_at DESC, id DESC
         LIMIT 1`,
      )
      .get(guildId, runId) as CalculatorVerification | undefined) ?? null
  );
}

function verifiedReadingsMatch(sqlite: SqliteDatabase, guildId: string, runId: string, readingsJson: string): boolean {
  const run = sqlite
    .prepare("SELECT travelled_metres AS travelledMetres, direct_metres AS directMetres, max_speed_hundredths AS maxSpeedHundredths FROM cargo_runs WHERE guild_id = ? AND id = ?")
    .get(guildId, runId) as { travelledMetres: number | null; directMetres: number | null; maxSpeedHundredths: number | null } | undefined;
  if (!run) return false;
  try {
    const verified = JSON.parse(readingsJson) as { travelledMetres?: number | null; directMetres?: number | null; maxSpeedHundredths?: number | null };
    return (
      verified.travelledMetres === run.travelledMetres &&
      verified.directMetres === run.directMetres &&
      verified.maxSpeedHundredths === run.maxSpeedHundredths
    );
  } catch {
    return false;
  }
}

export function currentCalculatorVerification(sqlite: SqliteDatabase, guildId: string, runId: string): CalculatorVerification | null {
  const eligible = eligibleCalculator(sqlite, guildId, runId);
  const latest = latestCalculatorVerification(sqlite, guildId, runId);
  if (!eligible || !latest) return null;
  if (latest.evidenceId !== eligible.id || latest.sourceHash !== eligible.sourceHash) return null;
  if (!verifiedReadingsMatch(sqlite, guildId, runId, latest.readingsJson)) return null;
  return latest;
}

export function calculatorEvidenceStatus(sqlite: SqliteDatabase, guildId: string, runId: string): CalculatorStatus {
  const rows = listCalculatorEvidence(sqlite, guildId, runId);
  if (rows.length === 0) return "missing";
  const eligible = eligibleCalculator(sqlite, guildId, runId);
  if (!eligible) {
    const newest = rows[0]!;
    if (!existsSync(newest.path)) return "inaccessible";
    if (newest.decodedOk === 0) return "corrupt";
    if (newest.readingStatus === "failed") return "scan_failed";
    return "ready";
  }
  if (currentCalculatorVerification(sqlite, guildId, runId)) return "verified";
  const photo = rows.find((row) => row.id === eligible.id);
  if (photo?.readingStatus === "failed") return "scan_failed";
  return "ready";
}

export function calculatorNeedsManualVerification(sqlite: SqliteDatabase, guildId: string, runId: string): boolean {
  return calculatorEvidenceStatus(sqlite, guildId, runId) === "scan_failed";
}
