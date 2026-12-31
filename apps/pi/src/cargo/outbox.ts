import type { SqliteDatabase } from "../db/connection.js";
import { withImmediate } from "../db/tx.js";
import { accessAllows } from "../domains/cargo/access.js";
import { newId, nowIso } from "../ids.js";

const LEASE_MS = 60_000;
const MAX_ATTEMPTS = 8;

function backoffMs(attempts: number): number {
  return Math.min(15 * 60_000, 30_000 * 2 ** Math.max(0, attempts - 1));
}

export function enqueueCargoPost(
  sqlite: SqliteDatabase,
  guildId: string,
  runId: string | null,
  kind: string,
  payload: unknown,
): string {
  const id = newId("k");
  const now = nowIso();
  sqlite
    .prepare(
      `INSERT INTO cargo_outbox (guild_id, id, run_id, kind, payload_json, status, attempts, lease_until, discord_id, last_error, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'pending', 0, NULL, NULL, NULL, ?, ?)`,
    )
    .run(guildId, id, runId, kind, JSON.stringify(payload), now, now);
  return id;
}

export function createCargoOutbox(
  sqlite: SqliteDatabase,
  send: (guildId: string, kind: string, payload: Record<string, unknown>) => Promise<string | null>,
) {
  const inflight = new Set<string>();

  function recoverExpired(now: string): void {
    sqlite
      .prepare(
        `UPDATE cargo_outbox
         SET status = CASE WHEN discord_id IS NOT NULL THEN 'sent' ELSE 'pending' END,
             lease_until = NULL,
             updated_at = ?
         WHERE status = 'sending' AND (lease_until IS NULL OR lease_until <= ?)`,
      )
      .run(now, now);
  }

  function releaseHeld(now: string): void {
    const held = sqlite.prepare("SELECT guild_id, id FROM cargo_outbox WHERE status = 'held'").all() as { guild_id: string; id: string }[];
    for (const item of held) {
      if (!accessAllows(sqlite, item.guild_id)) continue;
      sqlite.prepare("UPDATE cargo_outbox SET status = 'pending', updated_at = ? WHERE guild_id = ? AND id = ? AND status = 'held'").run(now, item.guild_id, item.id);
    }
  }

  async function sweep(): Promise<void> {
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
        sqlite.prepare("UPDATE cargo_outbox SET status = 'held', updated_at = ? WHERE guild_id = ? AND id = ?").run(nowIso(), item.guild_id, item.id);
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

  async function sendOne(guildId: string, id: string): Promise<void> {
    const leaseUntil = new Date(Date.now() + LEASE_MS).toISOString();
    const claimed = sqlite
      .prepare("UPDATE cargo_outbox SET status = 'sending', lease_until = ?, updated_at = ? WHERE guild_id = ? AND id = ? AND status IN ('pending', 'held')")
      .run(leaseUntil, nowIso(), guildId, id);
    if (claimed.changes !== 1) return;
    const row = sqlite.prepare("SELECT * FROM cargo_outbox WHERE guild_id = ? AND id = ?").get(guildId, id) as
      | { kind: string; payload_json: string; discord_id: string | null; attempts: number }
      | undefined;
    if (!row) return;
    if (row.discord_id) {
      sqlite.prepare("UPDATE cargo_outbox SET status = 'sent', lease_until = NULL, updated_at = ? WHERE guild_id = ? AND id = ?").run(nowIso(), guildId, id);
      return;
    }
    try {
      const discordId = await send(guildId, row.kind, JSON.parse(row.payload_json) as Record<string, unknown>);
      if (!discordId) throw new Error("Discord did not accept the post.");
      withImmediate(sqlite, () => {
        sqlite
          .prepare("UPDATE cargo_outbox SET status = 'sent', discord_id = ?, lease_until = NULL, updated_at = ? WHERE guild_id = ? AND id = ?")
          .run(discordId, nowIso(), guildId, id);
      });
    } catch (error) {
      const attempts = row.attempts + 1;
      const retryAt = new Date(Date.now() + backoffMs(attempts)).toISOString();
      sqlite
        .prepare("UPDATE cargo_outbox SET status = ?, attempts = ?, last_error = ?, lease_until = ?, updated_at = ? WHERE guild_id = ? AND id = ?")
        .run(attempts >= MAX_ATTEMPTS ? "failed" : "pending", attempts, error instanceof Error ? error.message : "error", attempts >= MAX_ATTEMPTS ? null : retryAt, nowIso(), guildId, id);
    }
  }

  return { sweep };
}
