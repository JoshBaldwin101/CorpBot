import type { SqliteDatabase } from "../../db/connection.js";
import { AppError } from "../../errors.js";
import { newId, nowIso } from "../../ids.js";

export type EvidenceRequestRow = {
  guild_id: string;
  id: string;
  run_id: string;
  status: "open" | "answered" | "withdrawn" | "resolved" | "closed";
  created_by: string;
  created_at: string;
  updated_at: string;
};

export function openRequest(sqlite: SqliteDatabase, guildId: string, runId: string): EvidenceRequestRow | undefined {
  return sqlite
    .prepare("SELECT * FROM cargo_evidence_requests WHERE guild_id = ? AND run_id = ? AND status IN ('open', 'answered')")
    .get(guildId, runId) as EvidenceRequestRow | undefined;
}

export function createEvidenceRequest(
  sqlite: SqliteDatabase,
  input: { guildId: string; runId: string; actorUserId: string; question: string },
): EvidenceRequestRow {
  if (openRequest(sqlite, input.guildId, input.runId)) {
    throw new AppError("CONFLICT", "This voyage already has an evidence request.", 409);
  }
  if (!input.question.trim()) throw new AppError("INVALID", "Ask for the missing evidence.", 422);
  const now = nowIso();
  const id = newId("er");
  sqlite
    .prepare(
      `INSERT INTO cargo_evidence_requests (guild_id, id, run_id, status, created_by, created_at, updated_at)
       VALUES (?, ?, ?, 'open', ?, ?, ?)`,
    )
    .run(input.guildId, id, input.runId, input.actorUserId, now, now);
  sqlite
    .prepare(
      `INSERT INTO cargo_evidence_request_messages (guild_id, id, request_id, run_id, author_user_id, role, body, created_at)
       VALUES (?, ?, ?, ?, ?, 'reviewer', ?, ?)`,
    )
    .run(input.guildId, newId("em"), id, input.runId, input.actorUserId, input.question.trim(), now);
  return openRequest(sqlite, input.guildId, input.runId) as EvidenceRequestRow;
}

export function replyToEvidenceRequest(
  sqlite: SqliteDatabase,
  input: { guildId: string; runId: string; requestId: string; actorUserId: string; message: string; newPhotoCount: number },
): EvidenceRequestRow {
  const row = sqlite
    .prepare("SELECT * FROM cargo_evidence_requests WHERE guild_id = ? AND id = ? AND run_id = ?")
    .get(input.guildId, input.requestId, input.runId) as EvidenceRequestRow | undefined;
  if (!row) throw new AppError("NOT_FOUND", "That request is not in this server.", 404);
  if (row.status !== "open") throw new AppError("INVALID", "That request is not waiting for a reply.", 422);
  if (!input.message.trim() && input.newPhotoCount < 1) {
    throw new AppError("INVALID", "Add a photo or a message, then send the reply.", 422);
  }
  const now = nowIso();
  if (input.message.trim()) {
    sqlite
      .prepare(
        `INSERT INTO cargo_evidence_request_messages (guild_id, id, request_id, run_id, author_user_id, role, body, created_at)
         VALUES (?, ?, ?, ?, ?, 'player', ?, ?)`,
      )
      .run(input.guildId, newId("em"), input.requestId, input.runId, input.actorUserId, input.message.trim(), now);
  }
  sqlite.prepare("UPDATE cargo_evidence_requests SET status = 'answered', updated_at = ? WHERE guild_id = ? AND id = ?").run(now, input.guildId, input.requestId);
  return sqlite.prepare("SELECT * FROM cargo_evidence_requests WHERE guild_id = ? AND id = ?").get(input.guildId, input.requestId) as EvidenceRequestRow;
}

export function updateEvidenceRequest(
  sqlite: SqliteDatabase,
  input: { guildId: string; runId: string; requestId: string; actorUserId: string; action: "clarify" | "resolve" | "withdraw"; message?: string },
): EvidenceRequestRow {
  const row = sqlite
    .prepare("SELECT * FROM cargo_evidence_requests WHERE guild_id = ? AND id = ? AND run_id = ?")
    .get(input.guildId, input.requestId, input.runId) as EvidenceRequestRow | undefined;
  if (!row) throw new AppError("NOT_FOUND", "That request is not in this server.", 404);
  const now = nowIso();
  if (input.action === "clarify") {
    if (row.status !== "answered" && row.status !== "open") throw new AppError("INVALID", "That request cannot be clarified.", 422);
    if (!input.message?.trim()) throw new AppError("INVALID", "Say what is still needed.", 422);
    sqlite
      .prepare(
        `INSERT INTO cargo_evidence_request_messages (guild_id, id, request_id, run_id, author_user_id, role, body, created_at)
         VALUES (?, ?, ?, ?, ?, 'reviewer', ?, ?)`,
      )
      .run(input.guildId, newId("em"), input.requestId, input.runId, input.actorUserId, input.message.trim(), now);
    sqlite.prepare("UPDATE cargo_evidence_requests SET status = 'open', updated_at = ? WHERE guild_id = ? AND id = ?").run(now, input.guildId, input.requestId);
  } else if (input.action === "resolve") {
    if (row.status !== "open" && row.status !== "answered") throw new AppError("INVALID", "That request cannot be resolved.", 422);
    sqlite.prepare("UPDATE cargo_evidence_requests SET status = 'resolved', updated_at = ? WHERE guild_id = ? AND id = ?").run(now, input.guildId, input.requestId);
  } else {
    if (row.status !== "open" && row.status !== "answered") throw new AppError("INVALID", "That request cannot be withdrawn.", 422);
    sqlite.prepare("UPDATE cargo_evidence_requests SET status = 'withdrawn', updated_at = ? WHERE guild_id = ? AND id = ?").run(now, input.guildId, input.requestId);
  }
  return sqlite.prepare("SELECT * FROM cargo_evidence_requests WHERE guild_id = ? AND id = ?").get(input.guildId, input.requestId) as EvidenceRequestRow;
}

export function closeEvidenceRequests(sqlite: SqliteDatabase, guildId: string, runId: string): void {
  sqlite
    .prepare("UPDATE cargo_evidence_requests SET status = 'closed', updated_at = ? WHERE guild_id = ? AND run_id = ? AND status IN ('open', 'answered')")
    .run(nowIso(), guildId, runId);
}

export function photosForRequest(sqlite: SqliteDatabase, guildId: string, runId: string, requestId: string): number {
  const row = sqlite
    .prepare("SELECT COUNT(*) AS n FROM cargo_evidence WHERE guild_id = ? AND run_id = ? AND evidence_request_id = ? AND removed = 0")
    .get(guildId, runId, requestId) as { n: number };
  return row.n;
}
