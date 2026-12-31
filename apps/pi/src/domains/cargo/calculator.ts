import { existsSync } from "node:fs";
import type { SqliteDatabase } from "../../db/connection.js";

export type CalculatorEvidence = {
  id: string;
  path: string;
  sourceHash: string;
  decodedOk: number | null;
  createdAt: string;
};

export function listCalculatorEvidence(sqlite: SqliteDatabase, guildId: string, runId: string): CalculatorEvidence[] {
  return (
    sqlite
      .prepare(
        `SELECT id, path, source_hash AS sourceHash, decoded_ok AS decodedOk, created_at AS createdAt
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
