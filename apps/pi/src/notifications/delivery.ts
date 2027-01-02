import type { NotificationView } from "@corpbot/shared";
import type { SqliteDatabase } from "../db/connection.js";
import { withImmediate } from "../db/tx.js";
import { newId, nowIso } from "../ids.js";
import { refersToNotification, renderNotificationDm, type OutboundDm } from "./discord.js";

const LEASE_MS = 60_000;
const BATCH = 5;
const MAX_ATTEMPTS = 6;
const BACKOFF_MS = [30_000, 120_000, 600_000, 3_600_000, 21_600_000];

export type ListedDm = OutboundDm & { id: string; authorId: string };

export type DmTransport = {
  botUserId: string;
  openChannel(userId: string): Promise<string>;
  listRecent(channelId: string): Promise<ListedDm[]>;
  send(channelId: string, body: OutboundDm, nonce: string): Promise<string>;
  edit(channelId: string, messageId: string, body: OutboundDm): Promise<void>;
};

type DeliveryRow = {
  guild_id: string;
  id: string;
  notification_id: string;
  status: string;
  attempts: number;
  discord_channel_id: string | null;
  discord_message_id: string | null;
  rendered_revision: number;
  sync_attempts: number;
  recipient_user_id: string;
  resolution: string | null;
  state_revision: number;
};

export function createDeliveryWorker(
  sqlite: SqliteDatabase,
  input: {
    present: (guildId: string, notificationId: string) => NotificationView | null;
    transport: DmTransport;
    origin: string;
    holdCargo?: (guildId: string) => boolean;
  },
) {
  let active: Promise<void> | null = null;
  let again = false;

  function guildName(guildId: string): string {
    const row = sqlite.prepare("SELECT name FROM guilds WHERE guild_id = ?").get(guildId) as { name: string | null } | undefined;
    const name = row?.name?.trim();
    return name || "Server";
  }

  function resume(now = new Date()): void {
    sqlite
      .prepare(
        `UPDATE notification_deliveries
         SET status = 'pending', lease_owner = NULL, lease_expires_at = NULL
         WHERE status = 'sending' AND (lease_expires_at IS NULL OR lease_expires_at <= ?)`,
      )
      .run(nowIso(now));
  }

  function claim(guildId: string, id: string, now: Date): DeliveryRow | null {
    return withImmediate(sqlite, () => {
      const row = loadDelivery(guildId, id);
      if (!row || (row.status !== "pending" && row.status !== "sending")) return null;
      if (row.lease_expires_at && Date.parse(row.lease_expires_at) > now.getTime()) return null;
      if (row.next_attempt_at && Date.parse(row.next_attempt_at) > now.getTime()) return null;
      const owner = newId("p");
      const expiry = new Date(now.getTime() + LEASE_MS).toISOString();
      const info = sqlite
        .prepare(
          `UPDATE notification_deliveries
           SET status = 'sending', lease_owner = ?, lease_expires_at = ?, attempts = attempts + 1
           WHERE guild_id = ? AND id = ? AND status = ?
             AND (lease_expires_at IS NULL OR lease_expires_at <= ?)`,
        )
        .run(owner, expiry, guildId, id, row.status, nowIso(now));
      if (info.changes !== 1) return null;
      const claimed = loadDelivery(guildId, id);
      return claimed ? { ...claimed, lease_owner: owner } : null;
    });
  }

  function sweep(now = new Date()): Promise<void> {
    if (!input.transport.botUserId) return Promise.resolve();
    if (active) {
      again = true;
      return active;
    }
    active = (async () => {
      do {
        again = false;
        await run(now);
      } while (again);
    })().finally(() => {
      active = null;
    });
    return active;
  }

  async function run(now: Date): Promise<void> {
    const due = sqlite
      .prepare(
        `SELECT guild_id, id FROM notification_deliveries
         WHERE status IN ('pending', 'sending')
           AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
           AND (lease_expires_at IS NULL OR lease_expires_at <= ?)
         ORDER BY next_attempt_at IS NULL DESC, next_attempt_at
         LIMIT ?`,
      )
      .all(nowIso(now), nowIso(now), BATCH) as { guild_id: string; id: string }[];
    for (const item of due) {
      const claimed = claim(item.guild_id, item.id, now);
      if (claimed) await deliver(claimed, now);
    }
    await syncStale(now);
  }

  async function deliver(row: DeliveryRow & { lease_owner?: string }, now: Date): Promise<void> {
    const owner = row.lease_owner ?? "";
    try {
      const view = input.present(row.guild_id, row.notification_id);
      if (!view) {
        finish(row, owner, { status: "failed", error: "Notification is missing." });
        return;
      }
      if ((view.kind === "cargo_update" || view.kind === "cargo_request") && input.holdCargo?.(row.guild_id)) {
        sqlite
          .prepare(
            `UPDATE notification_deliveries
             SET status = 'pending', lease_owner = NULL, lease_expires_at = NULL, last_error = 'held',
                 next_attempt_at = ?, attempts = CASE WHEN attempts > 0 THEN attempts - 1 ELSE 0 END
             WHERE guild_id = ? AND id = ? AND lease_owner = ?`,
          )
          .run(new Date(now.getTime() + 60_000).toISOString(), row.guild_id, row.id, owner);
        return;
      }
      const channelId = row.discord_channel_id ?? (await input.transport.openChannel(row.recipient_user_id));
      sqlite
        .prepare("UPDATE notification_deliveries SET discord_channel_id = ? WHERE guild_id = ? AND id = ? AND lease_owner = ?")
        .run(channelId, row.guild_id, row.id, owner);
      const recent = await input.transport.listRecent(channelId);
      const found = recent.find((message) => message.authorId === input.transport.botUserId && refersToNotification(message, row.notification_id));
      if (found) {
        markSent(row, owner, found.id, 0, now);
        return;
      }
      const fresh = input.present(row.guild_id, row.notification_id);
      if (!fresh || fresh.outcome) {
        finish(row, owner, { status: "skipped" });
        return;
      }
      const revision = fresh.stateRevision;
      const body = renderNotificationDm(fresh, { origin: input.origin, guildName: guildName(row.guild_id) });
      const messageId = await input.transport.send(channelId, body, row.id);
      markSent(row, owner, messageId, revision, now);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Discord did not accept the message.";
      if (isPermanentDeliveryError(error) || row.attempts >= MAX_ATTEMPTS) {
        finish(row, owner, { status: "failed", error: message.slice(0, 300) });
        return;
      }
      const delay = BACKOFF_MS[Math.min(row.attempts, BACKOFF_MS.length) - 1] ?? BACKOFF_MS[BACKOFF_MS.length - 1] ?? 30_000;
      finish(row, owner, { status: "pending", error: message.slice(0, 300), nextAttemptAt: new Date(now.getTime() + delay).toISOString() });
    }
  }

  async function syncStale(now: Date): Promise<void> {
    const rows = sqlite
      .prepare(
        `SELECT d.guild_id, d.id, d.notification_id, d.discord_channel_id, d.discord_message_id, d.sync_attempts
         FROM notification_deliveries d
         JOIN notifications n ON n.guild_id = d.guild_id AND n.id = d.notification_id
         WHERE d.status = 'sent'
           AND d.discord_channel_id IS NOT NULL
           AND d.discord_message_id IS NOT NULL
           AND d.rendered_revision < n.state_revision
           AND d.sync_attempts < ?
           AND (d.sync_next_attempt_at IS NULL OR d.sync_next_attempt_at <= ?)
         LIMIT ?`,
      )
      .all(MAX_ATTEMPTS, nowIso(now), BATCH) as {
      guild_id: string;
      id: string;
      notification_id: string;
      discord_channel_id: string;
      discord_message_id: string;
      sync_attempts: number;
    }[];
    for (const row of rows) {
      const view = input.present(row.guild_id, row.notification_id);
      if (!view) continue;
      const revision = view.stateRevision;
      const body = renderNotificationDm(view, { origin: input.origin, guildName: guildName(row.guild_id) });
      try {
        await input.transport.edit(row.discord_channel_id, row.discord_message_id, body);
        sqlite
          .prepare(
            `UPDATE notification_deliveries
             SET rendered_revision = ?, sync_attempts = 0, sync_next_attempt_at = NULL, last_error = NULL
             WHERE guild_id = ? AND id = ? AND rendered_revision < ?`,
          )
          .run(revision, row.guild_id, row.id, revision);
      } catch (error) {
        const attempts = row.sync_attempts + 1;
        const delay = BACKOFF_MS[Math.min(attempts, BACKOFF_MS.length) - 1] ?? BACKOFF_MS[BACKOFF_MS.length - 1] ?? 30_000;
        const message = error instanceof Error ? error.message : "Discord did not update the message.";
        sqlite
          .prepare(
            `UPDATE notification_deliveries
             SET sync_attempts = ?, sync_next_attempt_at = ?, last_error = ?
             WHERE guild_id = ? AND id = ?`,
          )
          .run(attempts, attempts >= MAX_ATTEMPTS ? null : new Date(now.getTime() + delay).toISOString(), message.slice(0, 300), row.guild_id, row.id);
      }
    }
  }

  function markSent(row: DeliveryRow, owner: string, messageId: string, revision: number, now: Date): void {
    sqlite
      .prepare(
        `UPDATE notification_deliveries
         SET status = 'sent', discord_message_id = ?, sent_at = ?, rendered_revision = ?,
             lease_owner = NULL, lease_expires_at = NULL, last_error = NULL, next_attempt_at = NULL
         WHERE guild_id = ? AND id = ? AND lease_owner = ?`,
      )
      .run(messageId, nowIso(now), revision, row.guild_id, row.id, owner);
  }

  function finish(row: DeliveryRow, owner: string, update: { status: "pending" | "failed" | "skipped"; error?: string; nextAttemptAt?: string }): void {
    sqlite
      .prepare(
        `UPDATE notification_deliveries
         SET status = ?, lease_owner = NULL, lease_expires_at = NULL, last_error = ?, next_attempt_at = ?
         WHERE guild_id = ? AND id = ? AND lease_owner = ?`,
      )
      .run(update.status, update.error ?? null, update.nextAttemptAt ?? null, row.guild_id, row.id, owner);
  }

  function loadDelivery(guildId: string, id: string): (DeliveryRow & { lease_expires_at: string | null; next_attempt_at: string | null }) | undefined {
    return sqlite
      .prepare(
        `SELECT d.guild_id, d.id, d.notification_id, d.status, d.attempts, d.discord_channel_id, d.discord_message_id,
                d.rendered_revision, d.sync_attempts, d.lease_expires_at, d.next_attempt_at,
                n.recipient_user_id, n.resolution, n.state_revision
         FROM notification_deliveries d
         JOIN notifications n ON n.guild_id = d.guild_id AND n.id = d.notification_id
         WHERE d.guild_id = ? AND d.id = ?`,
      )
      .get(guildId, id) as (DeliveryRow & { lease_expires_at: string | null; next_attempt_at: string | null }) | undefined;
  }

  return { sweep, resume };
}

export function isPermanentDeliveryError(error: unknown): boolean {
  const code = typeof error === "object" && error !== null && "code" in error ? Number((error as { code: unknown }).code) : Number.NaN;
  if (code === 50007 || code === 10013) return true;
  const message = error instanceof Error ? error.message : "";
  return /cannot send messages to this user/i.test(message) || /unknown user/i.test(message);
}

export type DeliveryWorker = ReturnType<typeof createDeliveryWorker>;
