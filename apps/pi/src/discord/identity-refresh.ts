import { snowflakeSchema } from "@corpbot/shared";
import type { SqliteDatabase } from "../db/connection.js";
import type { DiscordProfile, GuildNickname, UniverseDomain } from "../domains/universe.js";

export const IDENTITY_TTL_MS = 60 * 60 * 1000;
export const IDENTITY_VIEW_WRITE_MS = 10 * 60 * 1000;
export const IDENTITY_RECENT_VIEW_MS = 24 * 60 * 60 * 1000;
export const IDENTITY_REQUEST_CAP = 5;
export const IDENTITY_SWEEP_CAP = 5;
export const IDENTITY_QUEUE_CAP = 50;
export const IDENTITY_LOOKUP_MS = 2500;
export const IDENTITY_LOOKUP_HANG_MS = 10_000;
const BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 6 * 60 * 60_000];

export type GuildIdentityRecord = {
  userId: string;
  username: string;
  globalName: string | null;
  nickname?: string | null;
  avatar: string | null;
  guildAvatar?: string | null;
};

export type GuildIdentityLookup = (guildId: string, userId: string) => Promise<GuildIdentityRecord | null>;

type FreshnessRow = {
  user_id: string;
  identity_refreshed_at: string | null;
  identity_retry_at: string | null;
  identity_fail_count: number | null;
  guild_avatar: string | null;
  profile_refreshed_at: string | null;
  avatar: string | null;
};

export function createIdentityRefresh(input: {
  sqlite: SqliteDatabase;
  universe: UniverseDomain;
  lookup?: GuildIdentityLookup;
  lookupUsers?: (userIds: string[]) => Promise<DiscordProfile[]>;
  lookupNicknames?: (guildId: string, userIds: string[]) => Promise<GuildNickname[]>;
  now?: () => number;
  lookupMs?: number;
  hangMs?: number;
}) {
  const now = input.now ?? Date.now;
  const lookupMs = input.lookupMs ?? IDENTITY_LOOKUP_MS;
  const hangMs = input.hangMs ?? IDENTITY_LOOKUP_HANG_MS;
  const inflight = new Map<string, { promise: Promise<GuildIdentityRecord | null>; startedAt: number; id: number }>();
  const queued = new Map<string, Set<string>>();
  let sweeping = false;
  let nextLookupId = 0;

  function stamp(): string {
    return new Date(now()).toISOString();
  }

  function isoMs(value: string | null | undefined): number | null {
    if (!value) return null;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  function lookupAvailable(): boolean {
    return Boolean(input.lookup || input.lookupUsers || input.lookupNicknames);
  }

  function canRefreshGuild(): boolean {
    return Boolean(input.lookup || input.lookupNicknames);
  }

  async function fetchIdentity(guildId: string, userId: string): Promise<GuildIdentityRecord | null> {
    if (input.lookup) return input.lookup(guildId, userId);
    const [users, nicknames] = await Promise.all([
      input.lookupUsers ? input.lookupUsers([userId]) : Promise.resolve([] as DiscordProfile[]),
      input.lookupNicknames ? input.lookupNicknames(guildId, [userId]) : Promise.resolve([] as GuildNickname[]),
    ]);
    const user = users.find((row) => row.userId === userId);
    const nick = nicknames.find((row) => row.userId === userId);
    if (!user && !nick) return null;
    return {
      userId,
      username: user?.username ?? "",
      globalName: user ? (user.globalName ?? null) : null,
      avatar: user ? (user.avatar ?? null) : null,
      ...(nick ? { nickname: nick.nickname, guildAvatar: nick.guildAvatar ?? null } : {}),
    };
  }

  function lookupOnce(guildId: string, userId: string): Promise<GuildIdentityRecord | null> {
    const key = `${guildId}:${userId}`;
    const existing = inflight.get(key);
    if (existing && now() - existing.startedAt < hangMs) return existing.promise;
    if (existing) inflight.delete(key);
    const id = ++nextLookupId;
    const pending = settleLookup(fetchIdentity(guildId, userId), hangMs).finally(() => {
      const current = inflight.get(key);
      if (current?.id === id) inflight.delete(key);
    });
    inflight.set(key, { promise: pending, startedAt: now(), id });
    return pending;
  }

  function remainingBudget(guildId: string, userId: string): number {
    const slot = inflight.get(`${guildId}:${userId}`);
    if (!slot) return lookupMs;
    return Math.max(0, lookupMs - (now() - slot.startedAt));
  }

  function markViewed(guildId: string, userIds: string[]): void {
    const ids = uniqueIds(userIds);
    if (!snowflakeSchema.safeParse(guildId).success || ids.length === 0) return;
    const viewedAt = stamp();
    const staleBefore = new Date(now() - IDENTITY_VIEW_WRITE_MS).toISOString();
    const statement = input.sqlite.prepare(
      `UPDATE universe_members
       SET identity_viewed_at = ?
       WHERE guild_id = ? AND user_id = ?
         AND (identity_viewed_at IS NULL OR identity_viewed_at < ?)`,
    );
    const write = input.sqlite.transaction((rows: string[]) => {
      for (const userId of rows) statement.run(viewedAt, guildId, userId, staleBefore);
    });
    write(ids);
  }

  function freshnessRows(guildId: string, userIds: string[]): FreshnessRow[] {
    const ids = uniqueIds(userIds);
    if (ids.length === 0) return [];
    return input.sqlite
      .prepare(
        `SELECT m.user_id AS user_id, m.identity_refreshed_at AS identity_refreshed_at, m.identity_retry_at AS identity_retry_at,
                m.identity_fail_count AS identity_fail_count, m.guild_avatar AS guild_avatar,
                u.profile_refreshed_at AS profile_refreshed_at, u.avatar AS avatar
         FROM universe_members m
         LEFT JOIN discord_users u ON u.user_id = m.user_id
         WHERE m.guild_id = ? AND m.user_id IN (${ids.map(() => "?").join(",")})`,
      )
      .all(guildId, ...ids) as FreshnessRow[];
  }

  function isBackedOff(row: FreshnessRow, at: number): boolean {
    const retryAt = isoMs(row.identity_retry_at);
    return retryAt !== null && retryAt > at;
  }

  function isStale(row: FreshnessRow, at: number): boolean {
    if (row.avatar === null) return true;
    if (canRefreshGuild() && row.guild_avatar === null) return true;
    const profileAt = isoMs(row.profile_refreshed_at);
    const guildAt = isoMs(row.identity_refreshed_at);
    if (profileAt === null || at - profileAt >= IDENTITY_TTL_MS) return true;
    if (guildAt === null || at - guildAt >= IDENTITY_TTL_MS) return true;
    return false;
  }

  function staleIds(guildId: string, userIds: string[]): string[] {
    const at = now();
    return freshnessRows(guildId, userIds)
      .filter((row) => !isBackedOff(row, at) && isStale(row, at))
      .map((row) => row.user_id);
  }

  function recordFailure(guildId: string, userId: string): void {
    const row = input.sqlite
      .prepare("SELECT identity_fail_count AS failCount FROM universe_members WHERE guild_id = ? AND user_id = ?")
      .get(guildId, userId) as { failCount: number } | undefined;
    const fails = Math.min((row?.failCount ?? 0) + 1, BACKOFF_MS.length);
    const wait = BACKOFF_MS[fails - 1] ?? BACKOFF_MS[BACKOFF_MS.length - 1]!;
    input.sqlite
      .prepare("UPDATE universe_members SET identity_fail_count = ?, identity_retry_at = ? WHERE guild_id = ? AND user_id = ?")
      .run(fails, new Date(now() + wait).toISOString(), guildId, userId);
  }

  function rememberSuccess(guildId: string, member: GuildIdentityRecord): void {
    if (member.username.trim() || member.avatar !== undefined) {
      input.universe.rememberUsers([
        {
          userId: member.userId,
          username: member.username,
          ...(member.username.trim() ? { globalName: member.globalName } : {}),
          ...(member.username.trim() || member.avatar !== undefined ? { avatar: member.avatar } : {}),
        },
      ]);
    }
    if (member.nickname !== undefined || member.guildAvatar !== undefined) {
      input.universe.rememberNicknames(guildId, [
        {
          userId: member.userId,
          nickname: member.nickname ?? null,
          ...(member.guildAvatar !== undefined ? { guildAvatar: member.guildAvatar } : {}),
        },
      ]);
    } else {
      input.sqlite
        .prepare(
          "UPDATE universe_members SET identity_refreshed_at = COALESCE(identity_refreshed_at, ?), identity_retry_at = NULL, identity_fail_count = 0 WHERE guild_id = ? AND user_id = ?",
        )
        .run(stamp(), guildId, member.userId);
    }
  }

  async function refreshOne(guildId: string, userId: string): Promise<boolean> {
    try {
      const member = await lookupOnce(guildId, userId);
      if (!member) {
        recordFailure(guildId, userId);
        return false;
      }
      rememberSuccess(guildId, member);
      return true;
    } catch {
      recordFailure(guildId, userId);
      return false;
    }
  }

  function enqueue(guildId: string, userIds: string[]): void {
    if (userIds.length === 0) return;
    const current = queued.get(guildId) ?? new Set<string>();
    for (const userId of userIds) {
      if (current.size >= IDENTITY_QUEUE_CAP && !current.has(userId)) continue;
      current.add(userId);
    }
    queued.set(guildId, current);
  }

  function takeQueued(limit: number): Array<{ guildId: string; userId: string }> {
    const pending: Array<{ guildId: string; userId: string }> = [];
    for (const [guildId, ids] of queued) {
      for (const userId of [...ids]) {
        if (pending.length >= limit) return pending;
        ids.delete(userId);
        if (staleIds(guildId, [userId]).length === 0) continue;
        pending.push({ guildId, userId });
      }
      if (ids.size === 0) queued.delete(guildId);
    }
    return pending;
  }

  async function refreshBatch(rows: Array<{ guildId: string; userId: string }>): Promise<boolean[]> {
    if (rows.length === 0) return [];
    const work = Promise.all(rows.map((row) => refreshOne(row.guildId, row.userId)));
    const wait = Math.max(0, ...rows.map((row) => remainingBudget(row.guildId, row.userId)));
    if (wait <= 0) {
      void work;
      return rows.map(() => false);
    }
    const result = await withTimeout(wait, work, null);
    if (result) return result;
    for (const row of rows) enqueue(row.guildId, [row.userId]);
    return rows.map(() => false);
  }

  async function refreshShown(guildId: string, userIds: string[]): Promise<boolean> {
    markViewed(guildId, userIds);
    if (!lookupAvailable()) return false;
    const stale = staleIds(guildId, userIds);
    const batch = stale.slice(0, IDENTITY_REQUEST_CAP);
    enqueue(guildId, stale.slice(IDENTITY_REQUEST_CAP));
    if (batch.length === 0) return false;
    const refreshed = await refreshBatch(batch.map((userId) => ({ guildId, userId })));
    return refreshed.some(Boolean);
  }

  function sweepCandidates(): Array<{ guildId: string; userId: string }> {
    const at = stamp();
    const viewedAfter = new Date(now() - IDENTITY_RECENT_VIEW_MS).toISOString();
    const profileBefore = new Date(now() - IDENTITY_TTL_MS).toISOString();
    return input.sqlite
      .prepare(
        `SELECT m.guild_id AS guildId, m.user_id AS userId
         FROM universe_members m
         LEFT JOIN discord_users u ON u.user_id = m.user_id
         WHERE (m.identity_retry_at IS NULL OR m.identity_retry_at <= ?)
           AND (
             m.identity_viewed_at >= ?
             OR EXISTS (
               SELECT 1 FROM company_memberships c
               JOIN companies co ON co.guild_id = c.guild_id AND co.id = c.company_id
               WHERE c.guild_id = m.guild_id AND c.user_id = m.user_id AND c.status = 'active' AND co.status = 'active'
             )
             OR EXISTS (
               SELECT 1 FROM cargo_runs r
               WHERE r.guild_id = m.guild_id AND r.owner_user_id = m.user_id AND r.state IN ('active', 'paused', 'ended', 'submitted')
             )
           )
           AND (
             m.guild_avatar IS NULL
             OR u.avatar IS NULL
             OR m.identity_refreshed_at IS NULL
             OR m.identity_refreshed_at < ?
             OR u.profile_refreshed_at IS NULL
             OR u.profile_refreshed_at < ?
           )
         ORDER BY COALESCE(m.identity_viewed_at, '') DESC, m.guild_id, m.user_id
         LIMIT ?`,
      )
      .all(at, viewedAfter, profileBefore, profileBefore, IDENTITY_SWEEP_CAP) as Array<{ guildId: string; userId: string }>;
  }

  async function sweep(): Promise<number> {
    if (!lookupAvailable() || sweeping) return 0;
    sweeping = true;
    try {
      const pending = takeQueued(IDENTITY_SWEEP_CAP);
      const seen = new Set(pending.map((row) => `${row.guildId}:${row.userId}`));
      for (const row of sweepCandidates()) {
        const key = `${row.guildId}:${row.userId}`;
        if (seen.has(key) || inflightActive(key)) continue;
        pending.push(row);
        seen.add(key);
        if (pending.length >= IDENTITY_SWEEP_CAP) break;
      }
      const refreshed = await refreshBatch(pending);
      return refreshed.filter(Boolean).length;
    } finally {
      sweeping = false;
    }
  }

  function inflightActive(key: string): boolean {
    const slot = inflight.get(key);
    if (!slot) return false;
    if (now() - slot.startedAt < hangMs) return true;
    inflight.delete(key);
    return false;
  }

  return {
    markViewed,
    refreshShown,
    sweep,
    staleIds,
    lookupOnce,
    queuedCount: () => [...queued.values()].reduce((sum, ids) => sum + ids.size, 0),
    inflightCount: () => [...inflight.keys()].filter((key) => inflightActive(key)).length,
  };
}

function uniqueIds(userIds: string[]): string[] {
  return [...new Set(userIds)].filter((userId) => snowflakeSchema.safeParse(userId).success);
}

function settleLookup<T>(work: Promise<T>, hangMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error("Discord identity lookup hung."));
    }, hangMs);
    work.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function withTimeout<T>(ms: number, work: Promise<T>, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      settled = true;
      resolve(fallback);
    }, ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        if (!settled) resolve(value);
      },
      () => {
        clearTimeout(timer);
        if (!settled) resolve(fallback);
      },
    );
  });
}
