import { discordAvatarHash, snowflakeSchema, type MemberNameStyle } from "@corpbot/shared";
import { REST, Routes } from "discord.js";
import type { SqliteDatabase } from "../db/connection.js";
import { AppError } from "../errors.js";

export const MEMBER_SEARCH_LIMIT = 8;
export const CARGO_MEMBER_SEARCH_LIMIT = 25;
const LOCAL_CANDIDATE_LIMIT = 8;
const CACHE_MS = 2_000;

export type DiscordMemberRecord = {
  userId: string;
  username: string;
  globalName: string | null;
  nickname: string | null;
  avatar: string | null;
  guildAvatar: string | null;
  bot: boolean;
  pending: boolean;
};

export type MemberHit = {
  userId: string;
  username: string | null;
  globalName: string | null;
  nickname: string | null;
  displayName: string;
  avatar: string | null;
  guildAvatar?: string | null;
};

export type MemberDirectory = {
  search(guildId: string, query: string, limit: number): Promise<DiscordMemberRecord[]>;
  get(guildId: string, userId: string): Promise<DiscordMemberRecord | null>;
};

type ApiMember = {
  user?: { id?: string; username?: string; global_name?: string | null; avatar?: string | null; bot?: boolean };
  nick?: string | null;
  avatar?: string | null;
  pending?: boolean;
};

type CacheEntry<T> = { at: number; value: T };

export function parseMemberSearchQuery(raw: string): { userId: string | null; query: string | null } {
  const trimmed = raw.trim();
  const mention = /^<@!?(\d{17,20})>$/.exec(trimmed);
  if (mention?.[1]) return { userId: mention[1], query: mention[1] };
  if (snowflakeSchema.safeParse(trimmed).success) return { userId: trimmed, query: trimmed };
  const query = trimmed.startsWith("@") ? trimmed.slice(1).trim() : trimmed;
  if (query.length >= 2 && query.length <= 40) return { userId: null, query };
  return { userId: null, query: null };
}

export function eligibleMember(member: DiscordMemberRecord | null): member is DiscordMemberRecord {
  return Boolean(member && !member.bot && !member.pending);
}

export function formatMemberDisplayName(
  member: Pick<DiscordMemberRecord, "username" | "globalName" | "nickname">,
  style: MemberNameStyle,
): string {
  const username = member.username.trim();
  const displayName = member.globalName?.trim() || "";
  const nickname = member.nickname?.trim() || "";
  if (style === "username") return username || "Member";
  if (style === "nickname") return nickname || displayName || username || "Member";
  return displayName || username || "Member";
}

export function toMemberHit(member: DiscordMemberRecord, style: MemberNameStyle): MemberHit {
  return {
    userId: member.userId,
    username: member.username,
    globalName: member.globalName,
    nickname: member.nickname,
    displayName: formatMemberDisplayName(member, style),
    avatar: discordAvatarHash(member.avatar),
    guildAvatar: discordAvatarHash(member.guildAvatar),
  };
}

export function createRestMemberDirectory(rest: REST): MemberDirectory {
  return {
    async search(guildId, query, limit) {
      const data = (await rest.get(Routes.guildMembersSearch(guildId), {
        query: new URLSearchParams({ query, limit: String(limit) }),
      })) as ApiMember[];
      return (Array.isArray(data) ? data : []).map(fromApiMember).filter((member): member is DiscordMemberRecord => Boolean(member));
    },
    async get(guildId, userId) {
      try {
        const data = (await rest.get(Routes.guildMember(guildId, userId))) as ApiMember;
        const member = fromApiMember(data);
        if (!member) throw new Error("Discord returned an unreadable member.");
        return member;
      } catch (error) {
        const code = discordCode(error);
        if (code === 10007 || code === 10013) return null;
        throw error;
      }
    },
  };
}

export function createMemberSearch(input: {
  directory: MemberDirectory;
  sqlite: SqliteDatabase;
  memberNameStyle: (guildId: string) => MemberNameStyle;
  guildDirectory?: {
    syncComplete(guildId: string): boolean;
    search(guildId: string, query: string, limit: number): DiscordMemberRecord[];
    get(guildId: string, userId: string): DiscordMemberRecord | null;
  };
  now?: () => number;
}) {
  const searchCache = new Map<string, CacheEntry<DiscordMemberRecord[]>>();
  const memberCache = new Map<string, CacheEntry<DiscordMemberRecord | null>>();
  const now = input.now ?? Date.now;

  async function cachedSearch(guildId: string, query: string, limit: number): Promise<DiscordMemberRecord[]> {
    const key = `${guildId}:${limit}:${query.toLowerCase()}`;
    const cached = searchCache.get(key);
    if (cached && now() - cached.at < CACHE_MS) return cached.value;
    const value = await input.directory.search(guildId, query, limit);
    searchCache.set(key, { at: now(), value });
    return value;
  }

  async function cachedGet(guildId: string, userId: string): Promise<DiscordMemberRecord | null> {
    const key = `${guildId}:${userId}`;
    const cached = memberCache.get(key);
    if (cached && now() - cached.at < CACHE_MS) return cached.value;
    const value = await input.directory.get(guildId, userId);
    memberCache.set(key, { at: now(), value });
    return value;
  }

  function hitsFor(found: DiscordMemberRecord[], style: MemberNameStyle, bounded: number): MemberSearchResult {
    const eligible = found.filter(eligibleMember);
    const members = eligible
      .slice(0, bounded)
      .map((member) => toMemberHit(member, style))
      .sort((left, right) => left.displayName.localeCompare(right.displayName) || left.userId.localeCompare(right.userId));
    const pendingOnly = members.length === 0 && found.some((member) => member.pending && !member.bot);
    return { members, notice: pendingOnly ? "They still need to accept this server's rules." : null };
  }

  async function searchWithNotice(guildId: string, rawQuery: string, limit = MEMBER_SEARCH_LIMIT): Promise<MemberSearchResult> {
    if (!snowflakeSchema.safeParse(guildId).success) throw new AppError("INVALID", "That server isn't available.", 422);
    const parsed = parseMemberSearchQuery(rawQuery);
    if (!parsed.query) return { members: [], notice: null };
    const style = input.memberNameStyle(guildId);
    const bounded = Math.min(Math.max(limit, 1), CARGO_MEMBER_SEARCH_LIMIT);
    try {
      const found = parsed.userId ? await lookupId(guildId, parsed.userId) : await lookupName(guildId, parsed.query, bounded);
      return hitsFor(found, style, bounded);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw discordSearchError(error);
    }
  }

  return {
    searchWithNotice,
    async search(guildId: string, rawQuery: string, limit = MEMBER_SEARCH_LIMIT): Promise<MemberHit[]> {
      return (await searchWithNotice(guildId, rawQuery, limit)).members;
    },
  };

  async function lookupId(guildId: string, userId: string): Promise<DiscordMemberRecord[]> {
    const member = await cachedGet(guildId, userId);
    return member ? [member] : [];
  }

  async function lookupName(guildId: string, query: string, limit: number): Promise<DiscordMemberRecord[]> {
    if (input.guildDirectory?.syncComplete(guildId)) {
      return input.guildDirectory.search(guildId, query, limit);
    }
    const remote = await cachedSearch(guildId, query, limit);
    const seen = new Set(remote.map((member) => member.userId));
    const extras: DiscordMemberRecord[] = [];
    const localIds = [
      ...localCandidateIds(input.sqlite, guildId, query),
      ...(input.guildDirectory?.search(guildId, query, limit).map((member) => member.userId) ?? []),
    ];
    for (const userId of localIds) {
      if (seen.has(userId)) continue;
      const member = await cachedGet(guildId, userId);
      if (!member) continue;
      seen.add(userId);
      extras.push(member);
    }
    return [...remote, ...extras];
  }
}

export type MemberSearchResult = { members: MemberHit[]; notice: string | null };

export type MemberSearch = ReturnType<typeof createMemberSearch>;

function localCandidateIds(sqlite: SqliteDatabase, guildId: string, query: string): string[] {
  const needle = `%${query.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
  const rows = sqlite
    .prepare(
      `SELECT u.user_id AS userId
       FROM discord_users u
       LEFT JOIN universe_members m ON m.user_id = u.user_id AND m.guild_id = ?
       WHERE u.username LIKE ? ESCAPE '\\'
          OR u.global_name LIKE ? ESCAPE '\\'
          OR m.nickname LIKE ? ESCAPE '\\'
       LIMIT ?`,
    )
    .all(guildId, needle, needle, needle, LOCAL_CANDIDATE_LIMIT) as { userId: string }[];
  return rows.map((row) => row.userId).filter((userId) => snowflakeSchema.safeParse(userId).success);
}

function fromApiMember(data: ApiMember | null | undefined): DiscordMemberRecord | null {
  const userId = data?.user?.id;
  const username = data?.user?.username?.trim();
  if (!userId || !snowflakeSchema.safeParse(userId).success || !username) return null;
  return {
    userId,
    username,
    globalName: data?.user?.global_name?.trim() || null,
    nickname: data?.nick?.trim() || null,
    avatar: data?.user?.avatar ?? null,
    guildAvatar: data?.avatar ?? null,
    bot: data?.user?.bot === true,
    pending: data?.pending === true,
  };
}

function discordCode(error: unknown): number {
  return typeof error === "object" && error && "code" in error ? Number(error.code) : 0;
}

function discordSearchError(error: unknown): AppError {
  const status = typeof error === "object" && error && "status" in error ? Number(error.status) : 0;
  if (status === 429) return new AppError("RATE_LIMITED", "Too many lookups. Try again shortly.", 429);
  return new AppError("UNAVAILABLE", "Discord could not search members. Try again.", 503);
}
