import type { SqliteDatabase } from "../db/connection.js";
import { withImmediate } from "../db/tx.js";
import { newId, nowIso } from "../ids.js";
import { logoFilename } from "../domains/logo.js";
import { displayUser } from "../domains/universe.js";
import { ForumError, type ForumAdapter, type ForumMessage } from "./forum.js";
import { profileUrl, starterBody } from "./message.js";

const LEASE_MS = 60_000;

type Snapshot = {
  guildId: string;
  companyId: string;
  name: string;
  intro: string;
  ceoName: string;
  ceoUserId: string | null;
  founderUserId: string;
  founderName: string;
  revision: number;
  logoId: string | null;
  logoBytes: Buffer | null;
  logoType: string | null;
  forumChannelId: string;
  threadId: string | null;
  starterMessageId: string | null;
  mode: "create" | "edit" | "reconcile";
  owner: string;
};

export function createPublisher(sqlite: SqliteDatabase, forums: ForumAdapter, options: { origin: string }) {
  const inflight = new Set<string>();

  function resume(now = new Date()): void {
    const timestamp = nowIso(now);
    sqlite
      .prepare(
        `UPDATE corporation_publications
         SET state = CASE WHEN thread_id IS NULL THEN 'reconciling' ELSE 'pending' END,
             lease_owner = NULL,
             lease_expires_at = NULL,
             updated_at = ?
         WHERE state = 'publishing'
            OR (lease_owner IS NOT NULL AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?)`,
      )
      .run(timestamp, timestamp);
  }

  async function sweep(now = new Date()): Promise<void> {
    const timestamp = nowIso(now);
    const due = sqlite
      .prepare(
        `SELECT guild_id, company_id
         FROM corporation_publications
         WHERE state IN ('pending', 'reconciling')
           AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
           AND (lease_expires_at IS NULL OR lease_expires_at <= ?)
         ORDER BY updated_at
         LIMIT 5`,
      )
      .all(timestamp, timestamp) as { guild_id: string; company_id: string }[];
    for (const row of due) {
      const key = `${row.guild_id}:${row.company_id}`;
      if (inflight.has(key)) continue;
      inflight.add(key);
      try {
        await publishOne(row.guild_id, row.company_id, now);
      } catch (error) {
        console.error("corporation publication failed", error instanceof Error ? error.message : "error");
      } finally {
        inflight.delete(key);
      }
    }
  }

  async function publishOne(guildId: string, companyId: string, now: Date): Promise<void> {
    const snapshot = claim(guildId, companyId, now);
    if (!snapshot) return;
    const gate = stillCurrent(snapshot);
    if (gate === "skip") return;
    if (gate === "stale") {
      release(snapshot, "pending", null);
      return;
    }
    try {
      if (snapshot.mode === "reconcile") {
        const found = await forums.findByProfile(snapshot.forumChannelId, profileUrl(options.origin, guildId, companyId));
        if (found === "unknown") {
          repair(snapshot, "ambiguous", "The forum post couldn't be matched. Link the existing post or retry.");
          return;
        }
        if (!found) {
          release(snapshot, "pending", null);
          return;
        }
        snapshot.threadId = found.threadId;
        snapshot.starterMessageId = found.messageId;
        snapshot.mode = "edit";
      }
      const message = render(snapshot);
      if (snapshot.mode === "create" || !snapshot.threadId || !snapshot.starterMessageId) {
        const created = await forums.createPost(snapshot.forumChannelId, message);
        snapshot.threadId = created.threadId;
        snapshot.starterMessageId = created.messageId;
      } else {
        const logo = logoMode(snapshot);
        await forums.editPost(snapshot.threadId, snapshot.starterMessageId, message, logo);
      }
      complete(snapshot);
    } catch (error) {
      fail(snapshot, error);
    }
  }

  function claim(guildId: string, companyId: string, now: Date): Snapshot | null {
    return withImmediate(sqlite, () => {
      const row = loadRow(guildId, companyId);
      if (!row || (row.state !== "pending" && row.state !== "reconciling")) return null;
      if (row.lease_expires_at && Date.parse(row.lease_expires_at) > now.getTime()) return null;
      if (row.next_attempt_at && Date.parse(row.next_attempt_at) > now.getTime()) return null;
      if (!row.forum_channel_id) return null;
      const owner = newId("p");
      const expiry = new Date(now.getTime() + LEASE_MS).toISOString();
      const info = sqlite
        .prepare(
          `UPDATE corporation_publications
           SET state = 'publishing', lease_owner = ?, lease_expires_at = ?, attempts = attempts + 1, updated_at = ?
           WHERE guild_id = ? AND company_id = ? AND state = ?
             AND (lease_expires_at IS NULL OR lease_expires_at <= ?)`,
        )
        .run(owner, expiry, nowIso(now), guildId, companyId, row.state, nowIso(now));
      if (info.changes !== 1) return null;
      const logo = row.logo_id ? readLogo(guildId, row.logo_id) : null;
      return {
        guildId,
        companyId,
        name: row.name,
        intro: row.intro,
        ceoName: row.ceo_user_id ? displayUser(sqlite, row.ceo_user_id, { guildId }) : "Vacant",
        ceoUserId: row.ceo_user_id,
        founderUserId: row.founder_user_id,
        founderName: displayUser(sqlite, row.founder_user_id, { guildId }),
        revision: row.revision,
        logoId: row.logo_id,
        logoBytes: logo?.bytes ?? null,
        logoType: logo?.content_type ?? null,
        forumChannelId: row.forum_channel_id,
        threadId: row.thread_id,
        starterMessageId: row.starter_message_id,
        mode: row.state === "reconciling" ? "reconcile" : row.thread_id ? "edit" : "create",
        owner,
      };
    });
  }

  function stillCurrent(snapshot: Snapshot): "ok" | "stale" | "skip" {
    const row = sqlite
      .prepare(
        `SELECT p.revision AS revision, pub.lease_owner AS lease_owner, pub.published_revision AS published_revision
         FROM corporation_publications pub
         LEFT JOIN corporation_profiles p ON p.guild_id = pub.guild_id AND p.company_id = pub.company_id
         WHERE pub.guild_id = ? AND pub.company_id = ?`,
      )
      .get(snapshot.guildId, snapshot.companyId) as
      | { revision: number | null; lease_owner: string | null; published_revision: number }
      | undefined;
    if (!row || row.lease_owner !== snapshot.owner) return "skip";
    if (row.published_revision > snapshot.revision) return "skip";
    if ((row.revision ?? 0) !== snapshot.revision) return "stale";
    return "ok";
  }

  function render(snapshot: Snapshot): ForumMessage {
    const url = profileUrl(options.origin, snapshot.guildId, snapshot.companyId);
    return {
      title: snapshot.name,
      profileUrl: url,
      body: starterBody({
        intro: snapshot.intro,
        ceoName: snapshot.ceoName,
        founderName: snapshot.founderName,
        profileUrl: url,
        ceoUserId: snapshot.ceoUserId,
        founderUserId: snapshot.founderUserId,
      }),
      logo: logoFile(snapshot.logoBytes, snapshot.logoType),
    };
  }

  function logoMode(snapshot: Snapshot): "retain" | "replace" | "remove" {
    const published = sqlite
      .prepare("SELECT published_logo_id FROM corporation_publications WHERE guild_id = ? AND company_id = ?")
      .get(snapshot.guildId, snapshot.companyId) as { published_logo_id: string | null } | undefined;
    const previous = published?.published_logo_id ?? null;
    if (snapshot.logoId === previous) return "retain";
    if (!snapshot.logoId) return "remove";
    return "replace";
  }

  function complete(snapshot: Snapshot): void {
    const timestamp = nowIso();
    withImmediate(sqlite, () => {
      const current = sqlite
        .prepare("SELECT revision, logo_id FROM corporation_profiles WHERE guild_id = ? AND company_id = ?")
        .get(snapshot.guildId, snapshot.companyId) as { revision: number; logo_id: string | null } | undefined;
      const behind = (current?.revision ?? snapshot.revision) > snapshot.revision;
      sqlite
        .prepare(
          `UPDATE corporation_publications
           SET thread_id = COALESCE(thread_id, ?),
               starter_message_id = COALESCE(starter_message_id, ?),
               published_revision = CASE WHEN ? >= published_revision THEN ? ELSE published_revision END,
               published_logo_id = CASE WHEN ? >= published_revision THEN ? ELSE published_logo_id END,
               state = ?,
               error_code = NULL,
               error_message = NULL,
               lease_owner = NULL,
               lease_expires_at = NULL,
               next_attempt_at = NULL,
               updated_at = ?
           WHERE guild_id = ? AND company_id = ? AND lease_owner = ?`,
        )
        .run(
          snapshot.threadId,
          snapshot.starterMessageId,
          snapshot.revision,
          snapshot.revision,
          snapshot.revision,
          snapshot.logoId,
          behind ? "pending" : "published",
          timestamp,
          snapshot.guildId,
          snapshot.companyId,
          snapshot.owner,
        );
      if (snapshot.threadId) {
        sqlite
          .prepare(
            `UPDATE corporation_publications
             SET thread_id = COALESCE(thread_id, ?), starter_message_id = COALESCE(starter_message_id, ?)
             WHERE guild_id = ? AND company_id = ? AND thread_id IS NULL`,
          )
          .run(snapshot.threadId, snapshot.starterMessageId, snapshot.guildId, snapshot.companyId);
      }
    });
  }

function logoFile(bytes: Buffer | null, contentType: string | null): ForumMessage["logo"] {
  if (!bytes || (contentType !== "image/png" && contentType !== "image/jpeg" && contentType !== "image/webp")) return null;
  return { bytes, filename: logoFilename(contentType) };
}

  function release(snapshot: Snapshot, state: "pending" | "reconciling", error: { code: string; message: string } | null): void {
    sqlite
      .prepare(
        `UPDATE corporation_publications
         SET state = ?, thread_id = COALESCE(thread_id, ?), starter_message_id = COALESCE(starter_message_id, ?),
             error_code = ?, error_message = ?, lease_owner = NULL, lease_expires_at = NULL,
             next_attempt_at = ?, updated_at = ?
         WHERE guild_id = ? AND company_id = ? AND lease_owner = ?`,
      )
      .run(
        state,
        snapshot.threadId,
        snapshot.starterMessageId,
        error?.code ?? null,
        error?.message ?? null,
        state === "pending" ? backoff(snapshot, new Date()) : null,
        nowIso(),
        snapshot.guildId,
        snapshot.companyId,
        snapshot.owner,
      );
  }

  function repair(snapshot: Snapshot, code: string, message: string): void {
    sqlite
      .prepare(
        `UPDATE corporation_publications
         SET state = 'repair_required', error_code = ?, error_message = ?,
             lease_owner = NULL, lease_expires_at = NULL, next_attempt_at = NULL, updated_at = ?
         WHERE guild_id = ? AND company_id = ? AND lease_owner = ?`,
      )
      .run(code, message, nowIso(), snapshot.guildId, snapshot.companyId, snapshot.owner);
  }

  function fail(snapshot: Snapshot, error: unknown): void {
    const forumError = error instanceof ForumError ? error : new ForumError("unavailable", "Discord didn't accept the post. It will be tried again.");
    if (forumError.code === "forbidden" || forumError.code === "missing" || forumError.code === "locked" || forumError.code === "ambiguous") {
      repair(snapshot, forumError.code, forumError.message);
      return;
    }
    if (!snapshot.threadId && snapshot.mode !== "edit") {
      release(snapshot, "reconciling", {
        code: forumError.code,
        message: "Discord didn't confirm the post. It will be tried again.",
      });
      return;
    }
    release(snapshot, "pending", { code: forumError.code, message: forumError.message });
  }

  function backoff(snapshot: Snapshot, now: Date): string {
    const row = sqlite
      .prepare("SELECT attempts FROM corporation_publications WHERE guild_id = ? AND company_id = ?")
      .get(snapshot.guildId, snapshot.companyId) as { attempts: number } | undefined;
    const delay = Math.min(300_000, Math.max(1, row?.attempts ?? 1) * 15_000);
    return new Date(now.getTime() + delay).toISOString();
  }

  function loadRow(guildId: string, companyId: string) {
    return sqlite
      .prepare(
        `SELECT c.name AS name, c.ceo_user_id AS ceo_user_id, c.founder_user_id AS founder_user_id,
                COALESCE(p.intro, '') AS intro, COALESCE(p.revision, 0) AS revision, p.logo_id AS logo_id,
                pub.state AS state, pub.forum_channel_id AS forum_channel_id, pub.thread_id AS thread_id,
                pub.starter_message_id AS starter_message_id, pub.attempts AS attempts,
                pub.lease_expires_at AS lease_expires_at, pub.next_attempt_at AS next_attempt_at
         FROM corporation_publications pub
         JOIN companies c ON c.guild_id = pub.guild_id AND c.id = pub.company_id
         LEFT JOIN corporation_profiles p ON p.guild_id = pub.guild_id AND p.company_id = pub.company_id
         WHERE pub.guild_id = ? AND pub.company_id = ?`,
      )
      .get(guildId, companyId) as
      | {
          name: string;
          intro: string;
          revision: number;
          logo_id: string | null;
          ceo_user_id: string | null;
          founder_user_id: string;
          state: string;
          forum_channel_id: string | null;
          thread_id: string | null;
          starter_message_id: string | null;
          attempts: number;
          lease_expires_at: string | null;
          next_attempt_at: string | null;
        }
      | undefined;
  }

  function readLogo(guildId: string, logoId: string): { bytes: Buffer; content_type: string } | null {
    return (
      (sqlite.prepare("SELECT bytes, content_type FROM corporation_logos WHERE guild_id = ? AND id = ?").get(guildId, logoId) as
        | { bytes: Buffer; content_type: string }
        | undefined) ?? null
    );
  }

  return { resume, sweep };
}

export type Publisher = ReturnType<typeof createPublisher>;
