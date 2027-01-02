import { snowflakeSchema } from "@corpbot/shared";
import { Routes } from "discord.js";
import type { SqliteDatabase } from "../db/connection.js";
import { newId, nowIso } from "../ids.js";
import type { DiscordMemberRecord } from "./member-search.js";

export const PENDING_SEARCH_NOTICE = "They still need to accept this server's rules.";

export type DirectoryMember = DiscordMemberRecord;

type DirectoryRow = {
  user_id: string;
  username: string;
  global_name: string | null;
  nickname: string | null;
  avatar: string | null;
  guild_avatar: string | null;
  bot: number;
  pending: number;
  revision: number;
  seen_sync_id: string | null;
};

type SyncRow = {
  sync_id: string | null;
  status: "idle" | "running" | "complete" | "failed";
  started_revision: number;
};

export type GuildMemberLister = (guildId: string) => AsyncIterable<DirectoryMember[]>;

export function createGuildDirectory(sqlite: SqliteDatabase, now: () => string = nowIso) {
  const inflight = new Map<string, Promise<"complete" | "failed">>();

  function currentRevision(guildId: string): number {
    const row = sqlite.prepare("SELECT revision FROM guild_member_clock WHERE guild_id = ?").get(guildId) as { revision: number } | undefined;
    return row?.revision ?? 0;
  }

  function nextRevision(guildId: string): number {
    sqlite
      .prepare(
        `INSERT INTO guild_member_clock (guild_id, revision) VALUES (?, 1)
         ON CONFLICT(guild_id) DO UPDATE SET revision = revision + 1`,
      )
      .run(guildId);
    return currentRevision(guildId);
  }

  function syncState(guildId: string): SyncRow {
    return (
      (sqlite.prepare("SELECT sync_id, status, started_revision FROM guild_member_sync WHERE guild_id = ?").get(guildId) as SyncRow | undefined) ?? {
        sync_id: null,
        status: "idle",
        started_revision: 0,
      }
    );
  }

  function tombstoneRevision(guildId: string, userId: string): number | null {
    const row = sqlite.prepare("SELECT revision FROM guild_member_tombstones WHERE guild_id = ? AND user_id = ?").get(guildId, userId) as
      | { revision: number }
      | undefined;
    return row?.revision ?? null;
  }

  function readRow(guildId: string, userId: string): DirectoryRow | undefined {
    return sqlite
      .prepare(
        `SELECT user_id, username, global_name, nickname, avatar, guild_avatar, bot, pending, revision, seen_sync_id
         FROM guild_member_directory WHERE guild_id = ? AND user_id = ?`,
      )
      .get(guildId, userId) as DirectoryRow | undefined;
  }

  function toRecord(row: DirectoryRow): DirectoryMember {
    return {
      userId: row.user_id,
      username: row.username,
      globalName: row.global_name,
      nickname: row.nickname,
      avatar: row.avatar,
      guildAvatar: row.guild_avatar,
      bot: row.bot === 1,
      pending: row.pending === 1,
    };
  }

  function writeMember(guildId: string, member: DirectoryMember, revision: number, seenSyncId: string | null): void {
    sqlite
      .prepare(
        `INSERT INTO guild_member_directory (
           guild_id, user_id, username, global_name, nickname, avatar, guild_avatar, bot, pending, updated_at, revision, seen_sync_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(guild_id, user_id) DO UPDATE SET
           username = excluded.username,
           global_name = excluded.global_name,
           nickname = excluded.nickname,
           avatar = excluded.avatar,
           guild_avatar = excluded.guild_avatar,
           bot = excluded.bot,
           pending = excluded.pending,
           updated_at = excluded.updated_at,
           revision = excluded.revision,
           seen_sync_id = COALESCE(excluded.seen_sync_id, guild_member_directory.seen_sync_id)`,
      )
      .run(
        guildId,
        member.userId,
        member.username,
        member.globalName,
        member.nickname,
        member.avatar,
        member.guildAvatar,
        member.bot ? 1 : 0,
        member.pending ? 1 : 0,
        now(),
        revision,
        seenSyncId,
      );
  }

  function upsertEvent(guildId: string, member: DirectoryMember): void {
    if (!snowflakeSchema.safeParse(guildId).success || !snowflakeSchema.safeParse(member.userId).success) return;
    const revision = nextRevision(guildId);
    sqlite.prepare("DELETE FROM guild_member_tombstones WHERE guild_id = ? AND user_id = ?").run(guildId, member.userId);
    const sync = syncState(guildId);
    writeMember(guildId, member, revision, sync.status === "running" ? sync.sync_id : readRow(guildId, member.userId)?.seen_sync_id ?? null);
  }

  function removeMember(guildId: string, userId: string): void {
    if (!snowflakeSchema.safeParse(guildId).success || !snowflakeSchema.safeParse(userId).success) return;
    const revision = nextRevision(guildId);
    sqlite.prepare("DELETE FROM guild_member_directory WHERE guild_id = ? AND user_id = ?").run(guildId, userId);
    sqlite
      .prepare(
        `INSERT INTO guild_member_tombstones (guild_id, user_id, revision, left_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(guild_id, user_id) DO UPDATE SET revision = excluded.revision, left_at = excluded.left_at`,
      )
      .run(guildId, userId, revision, now());
  }

  function clearGuild(guildId: string): void {
    sqlite.prepare("DELETE FROM guild_member_directory WHERE guild_id = ?").run(guildId);
    sqlite.prepare("DELETE FROM guild_member_tombstones WHERE guild_id = ?").run(guildId);
    sqlite.prepare("DELETE FROM guild_member_sync WHERE guild_id = ?").run(guildId);
    sqlite.prepare("DELETE FROM guild_member_clock WHERE guild_id = ?").run(guildId);
  }

  function applyChunk(guildId: string, syncId: string, members: DirectoryMember[]): void {
    const sync = syncState(guildId);
    if (sync.status !== "running" || sync.sync_id !== syncId) return;
    const write = sqlite.transaction((rows: DirectoryMember[]) => {
      for (const member of rows) {
        if (!snowflakeSchema.safeParse(member.userId).success || !member.username.trim()) continue;
        const leftAt = tombstoneRevision(guildId, member.userId);
        if (leftAt !== null && leftAt > sync.started_revision) continue;
        const existing = readRow(guildId, member.userId);
        if (existing && (existing.revision > sync.started_revision || sameMember(existing, member))) {
          if (existing.seen_sync_id !== syncId) {
            sqlite
              .prepare("UPDATE guild_member_directory SET seen_sync_id = ? WHERE guild_id = ? AND user_id = ?")
              .run(syncId, guildId, member.userId);
          }
          continue;
        }
        const revision = nextRevision(guildId);
        writeMember(guildId, member, revision, syncId);
      }
    });
    write(members);
  }

  function beginSync(guildId: string): { syncId: string; startedRevision: number } {
    const syncId = newId("s");
    const startedRevision = currentRevision(guildId);
    sqlite
      .prepare(
        `INSERT INTO guild_member_sync (guild_id, sync_id, status, started_revision, completed_at)
         VALUES (?, ?, 'running', ?, NULL)
         ON CONFLICT(guild_id) DO UPDATE SET
           sync_id = excluded.sync_id,
           status = 'running',
           started_revision = excluded.started_revision,
           completed_at = NULL`,
      )
      .run(guildId, syncId, startedRevision);
    return { syncId, startedRevision };
  }

  function failSync(guildId: string, syncId: string): void {
    sqlite
      .prepare("UPDATE guild_member_sync SET status = 'failed' WHERE guild_id = ? AND sync_id = ? AND status = 'running'")
      .run(guildId, syncId);
  }

  function completeSync(guildId: string, syncId: string): void {
    const sync = syncState(guildId);
    if (sync.status !== "running" || sync.sync_id !== syncId) return;
    sqlite
      .prepare(
        `DELETE FROM guild_member_directory
         WHERE guild_id = ?
           AND (seen_sync_id IS NULL OR seen_sync_id <> ?)
           AND revision <= ?`,
      )
      .run(guildId, syncId, sync.started_revision);
    sqlite
      .prepare("UPDATE guild_member_sync SET status = 'complete', completed_at = ? WHERE guild_id = ? AND sync_id = ?")
      .run(now(), guildId, syncId);
    sqlite
      .prepare(
        `DELETE FROM guild_member_tombstones
         WHERE guild_id = ? AND revision <= ?`,
      )
      .run(guildId, sync.started_revision);
  }

  async function syncGuild(guildId: string, listMembers: GuildMemberLister): Promise<"complete" | "failed"> {
    const active = inflight.get(guildId);
    if (active) return active;
    const work = (async () => {
      const { syncId } = beginSync(guildId);
      try {
        for await (const chunk of listMembers(guildId)) {
          applyChunk(guildId, syncId, chunk);
        }
        completeSync(guildId, syncId);
        return syncState(guildId).status === "complete" ? "complete" : "failed";
      } catch {
        failSync(guildId, syncId);
        return "failed";
      }
    })();
    inflight.set(guildId, work);
    try {
      return await work;
    } finally {
      inflight.delete(guildId);
    }
  }

  function invalidateCompletedSyncs(): void {
    sqlite.prepare("UPDATE guild_member_sync SET status = 'failed' WHERE status IN ('complete', 'running')").run();
  }

  function syncComplete(guildId: string): boolean {
    return syncState(guildId).status === "complete";
  }

  function get(guildId: string, userId: string): DirectoryMember | null {
    const row = readRow(guildId, userId);
    return row ? toRecord(row) : null;
  }

  function search(guildId: string, query: string, limit: number): DirectoryMember[] {
    const needle = `%${query.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
    const rows = sqlite
      .prepare(
        `SELECT user_id, username, global_name, nickname, avatar, guild_avatar, bot, pending, revision, seen_sync_id
         FROM guild_member_directory
         WHERE guild_id = ?
           AND (
             username LIKE ? ESCAPE '\\'
             OR IFNULL(global_name, '') LIKE ? ESCAPE '\\'
             OR IFNULL(nickname, '') LIKE ? ESCAPE '\\'
           )
         LIMIT ?`,
      )
      .all(guildId, needle, needle, needle, Math.max(limit * 3, limit)) as DirectoryRow[];
    return rows.map(toRecord);
  }

  return {
    upsertEvent,
    removeMember,
    clearGuild,
    beginSync,
    applyChunk,
    completeSync,
    failSync,
    syncGuild,
    syncComplete,
    invalidateCompletedSyncs,
    get,
    search,
    syncState,
  };
}

function sameMember(row: DirectoryRow, member: DirectoryMember): boolean {
  return (
    row.username === member.username &&
    row.global_name === member.globalName &&
    row.nickname === member.nickname &&
    row.avatar === member.avatar &&
    row.guild_avatar === member.guildAvatar &&
    row.bot === (member.bot ? 1 : 0) &&
    row.pending === (member.pending ? 1 : 0)
  );
}

export type GuildDirectory = ReturnType<typeof createGuildDirectory>;

function lastMemberId(data: unknown): string | undefined {
  if (!Array.isArray(data)) return undefined;
  for (let index = data.length - 1; index >= 0; index -= 1) {
    const userId = (data[index] as { user?: { id?: string } } | undefined)?.user?.id;
    if (userId) return userId;
  }
  return undefined;
}

export function createRestMemberLister(rest: { get(route: string, options?: { query?: URLSearchParams }): Promise<unknown> }): GuildMemberLister {
  return async function* listMembers(guildId: string) {
    let after: string | undefined;
    for (;;) {
      const query = new URLSearchParams({ limit: "1000" });
      if (after) query.set("after", after);
      const data = (await rest.get(Routes.guildMembers(guildId), { query })) as Array<{
        user?: { id?: string; username?: string; global_name?: string | null; avatar?: string | null; bot?: boolean };
        nick?: string | null;
        avatar?: string | null;
        pending?: boolean;
      }>;
      const chunk = (Array.isArray(data) ? data : [])
        .map((row) => {
          const userId = row.user?.id;
          const username = row.user?.username?.trim();
          if (!userId || !username) return null;
          return {
            userId,
            username,
            globalName: row.user?.global_name?.trim() || null,
            nickname: row.nick?.trim() || null,
            avatar: row.user?.avatar ?? null,
            guildAvatar: row.avatar ?? null,
            bot: row.user?.bot === true,
            pending: row.pending === true,
          } satisfies DirectoryMember;
        })
        .filter((row): row is DirectoryMember => Boolean(row));
      yield chunk;
      if ((Array.isArray(data) ? data.length : 0) < 1000) return;
      after = lastMemberId(data);
      if (!after) return;
    }
  };
}
