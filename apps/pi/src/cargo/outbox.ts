import type { SqliteDatabase } from "../db/connection.js";
import { withImmediate } from "../db/tx.js";
import { accessAllows } from "../domains/cargo/access.js";
import { AppError } from "../errors.js";
import { newId, nowIso } from "../ids.js";

const LEASE_MS = 60_000;
const MAX_ATTEMPTS = 8;

function backoffMs(attempts: number): number {
  return Math.min(15 * 60_000, 30_000 * 2 ** Math.max(0, attempts - 1));
}

export type CargoOutboxJob = {
  id: string;
  runId: string | null;
  kind: string;
  status: string;
  attempts: number;
  lastError: string | null;
  eventKey: string | null;
  createdAt: string;
  updatedAt: string;
};

export function enqueueCargoPost(
  sqlite: SqliteDatabase,
  guildId: string,
  runId: string | null,
  kind: string,
  payload: unknown,
  eventKey?: string | null,
): string {
  if (eventKey) {
    const existing = sqlite
      .prepare("SELECT id FROM cargo_outbox WHERE guild_id = ? AND event_key = ?")
      .get(guildId, eventKey) as { id: string } | undefined;
    if (existing) return existing.id;
  }
  const id = newId("k");
  const now = nowIso();
  const storedPayload =
    eventKey && payload && typeof payload === "object" && !Array.isArray(payload) ? { ...(payload as Record<string, unknown>), eventKey } : payload;
  try {
    sqlite
      .prepare(
        `INSERT INTO cargo_outbox (guild_id, id, run_id, kind, payload_json, status, attempts, lease_until, discord_id, last_error, created_at, updated_at, event_key)
         VALUES (?, ?, ?, ?, ?, 'pending', 0, NULL, NULL, NULL, ?, ?, ?)`,
      )
      .run(guildId, id, runId, kind, JSON.stringify(storedPayload), now, now, eventKey ?? null);
  } catch (error) {
    if (!eventKey) throw error;
    const raced = sqlite
      .prepare("SELECT id FROM cargo_outbox WHERE guild_id = ? AND event_key = ?")
      .get(guildId, eventKey) as { id: string } | undefined;
    if (!raced) throw error;
    return raced.id;
  }
  return id;
}

export function listCargoDeliveryJobs(sqlite: SqliteDatabase, guildId: string): CargoOutboxJob[] {
  return (
    sqlite
      .prepare(
        `SELECT id, run_id AS runId, kind, status, attempts, last_error AS lastError, event_key AS eventKey, created_at AS createdAt, updated_at AS updatedAt
         FROM cargo_outbox
         WHERE guild_id = ? AND status IN ('failed', 'held', 'pending', 'sending')
         ORDER BY updated_at DESC, id DESC
         LIMIT 50`,
      )
      .all(guildId) as CargoOutboxJob[]
  );
}

export function retryCargoDeliveryJob(sqlite: SqliteDatabase, guildId: string, jobId: string): CargoOutboxJob {
  const row = sqlite.prepare("SELECT id, status FROM cargo_outbox WHERE guild_id = ? AND id = ?").get(guildId, jobId) as
    | { id: string; status: string }
    | undefined;
  if (!row) throw new AppError("NOT_FOUND", "That delivery job is not in this server.", 404);
  if (row.status !== "failed" && row.status !== "held") {
    throw new AppError("INVALID", "Only a failed or held delivery job can be retried.", 422);
  }
  sqlite
    .prepare(
      `UPDATE cargo_outbox
       SET status = 'pending', lease_until = NULL, last_error = NULL, attempts = 0, updated_at = ?
       WHERE guild_id = ? AND id = ? AND status IN ('failed', 'held')`,
    )
    .run(nowIso(), guildId, jobId);
  const next = listCargoDeliveryJobs(sqlite, guildId).find((job) => job.id === jobId);
  if (!next) {
    const stored = sqlite
      .prepare(
        `SELECT id, run_id AS runId, kind, status, attempts, last_error AS lastError, event_key AS eventKey, created_at AS createdAt, updated_at AS updatedAt
         FROM cargo_outbox WHERE guild_id = ? AND id = ?`,
      )
      .get(guildId, jobId) as CargoOutboxJob;
    return stored;
  }
  return next;
}

export function createCargoOutbox(
  sqlite: SqliteDatabase,
  send: (guildId: string, kind: string, payload: Record<string, unknown>) => Promise<string | null>,
) {
  const inflight = new Set<string>();
  let active: Promise<void> | null = null;
  let again = false;

  function recoverExpired(now: string): void {
    const expired = sqlite
      .prepare(
        `SELECT guild_id, id, discord_id FROM cargo_outbox
         WHERE status = 'sending' AND (lease_until IS NULL OR lease_until <= ?)`,
      )
      .all(now) as { guild_id: string; id: string; discord_id: string | null }[];
    for (const row of expired) {
      if (inflight.has(`${row.guild_id}:${row.id}`)) continue;
      sqlite
        .prepare(
          `UPDATE cargo_outbox
           SET status = ?,
               lease_until = NULL,
               updated_at = ?
           WHERE guild_id = ? AND id = ? AND status = 'sending'`,
        )
        .run(row.discord_id ? "sent" : "pending", now, row.guild_id, row.id);
    }
  }

  function releaseHeld(now: string): void {
    const held = sqlite.prepare("SELECT guild_id, id FROM cargo_outbox WHERE status = 'held'").all() as { guild_id: string; id: string }[];
    for (const item of held) {
      if (!accessAllows(sqlite, item.guild_id)) continue;
      sqlite.prepare("UPDATE cargo_outbox SET status = 'pending', updated_at = ? WHERE guild_id = ? AND id = ? AND status = 'held'").run(now, item.guild_id, item.id);
    }
  }

  async function runSweep(): Promise<void> {
    const now = nowIso();
    recoverExpired(now);
    releaseHeld(now);
    const due = sqlite
      .prepare(
        `SELECT guild_id, id FROM cargo_outbox
         WHERE status = 'pending'
           AND (lease_until IS NULL OR lease_until <= ?)
         ORDER BY created_at
         LIMIT 20`,
      )
      .all(now) as { guild_id: string; id: string }[];
    for (const item of due) {
      const key = `${item.guild_id}:${item.id}`;
      if (inflight.has(key)) continue;
      if (!accessAllows(sqlite, item.guild_id)) {
        sqlite.prepare("UPDATE cargo_outbox SET status = 'held', updated_at = ? WHERE guild_id = ? AND id = ? AND status = 'pending'").run(nowIso(), item.guild_id, item.id);
        continue;
      }
      inflight.add(key);
      try {
        await sendOne(item.guild_id, item.id);
      } catch (error) {
        console.error("cargo outbox send failed", error instanceof Error ? error.message : "error");
      } finally {
        inflight.delete(key);
      }
    }
  }

  function sweep(): Promise<void> {
    if (active) {
      again = true;
      return active;
    }
    active = (async () => {
      do {
        again = false;
        await runSweep();
      } while (again);
    })().finally(() => {
      active = null;
    });
    return active;
  }

  async function sendOne(guildId: string, id: string): Promise<void> {
    const leaseUntil = new Date(Date.now() + LEASE_MS).toISOString();
    const claimed = sqlite
      .prepare("UPDATE cargo_outbox SET status = 'sending', lease_until = ?, updated_at = ? WHERE guild_id = ? AND id = ? AND status IN ('pending', 'held')")
      .run(leaseUntil, nowIso(), guildId, id);
    if (claimed.changes !== 1) return;
    if (!accessAllows(sqlite, guildId)) {
      sqlite.prepare("UPDATE cargo_outbox SET status = 'held', lease_until = NULL, updated_at = ? WHERE guild_id = ? AND id = ? AND status = 'sending'").run(nowIso(), guildId, id);
      return;
    }
    const row = sqlite.prepare("SELECT * FROM cargo_outbox WHERE guild_id = ? AND id = ?").get(guildId, id) as
      | { kind: string; payload_json: string; discord_id: string | null; attempts: number }
      | undefined;
    if (!row) return;
    if (row.discord_id) {
      sqlite.prepare("UPDATE cargo_outbox SET status = 'sent', lease_until = NULL, updated_at = ? WHERE guild_id = ? AND id = ? AND status = 'sending'").run(nowIso(), guildId, id);
      return;
    }
    try {
      const discordId = await send(guildId, row.kind, JSON.parse(row.payload_json) as Record<string, unknown>);
      if (!discordId) throw new Error("Discord did not accept the post.");
      withImmediate(sqlite, () => {
        sqlite
          .prepare("UPDATE cargo_outbox SET status = 'sent', discord_id = ?, lease_until = NULL, updated_at = ? WHERE guild_id = ? AND id = ? AND status = 'sending'")
          .run(discordId, nowIso(), guildId, id);
      });
    } catch (error) {
      const attempts = row.attempts + 1;
      const retryAt = new Date(Date.now() + backoffMs(attempts)).toISOString();
      sqlite
        .prepare("UPDATE cargo_outbox SET status = ?, attempts = ?, last_error = ?, lease_until = ?, updated_at = ? WHERE guild_id = ? AND id = ? AND status = 'sending'")
        .run(attempts >= MAX_ATTEMPTS ? "failed" : "pending", attempts, error instanceof Error ? error.message : "error", attempts >= MAX_ATTEMPTS ? null : retryAt, nowIso(), guildId, id);
    }
  }

  return { sweep };
}
