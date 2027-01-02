import { REST, Routes } from "discord.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createMemberSearch,
  createRestMemberDirectory,
  parseMemberSearchQuery,
  type DiscordMemberRecord,
  type MemberDirectory,
} from "../src/discord/member-search.js";
import { GUILD_A, GUILD_B, USER_A, USER_B, primeWork, tempApp } from "./helpers.js";

const NEWCOMER = "200000000000000021";
const PENDING = "200000000000000022";
const BOT = "200000000000000023";
const DEPARTED = "200000000000000024";
const NICK = "200000000000000025";
const OTHER_GUILD_USER = "200000000000000026";

const apps: { close(): void }[] = [];

afterEach(() => {
  for (const app of apps.splice(0)) app.close();
  vi.restoreAllMocks();
});

function member(partial: Partial<DiscordMemberRecord> & Pick<DiscordMemberRecord, "userId" | "username">): DiscordMemberRecord {
  return {
    globalName: partial.globalName ?? partial.username,
    nickname: partial.nickname ?? null,
    avatar: partial.avatar ?? null,
    guildAvatar: partial.guildAvatar ?? null,
    bot: partial.bot ?? false,
    pending: partial.pending ?? false,
    ...partial,
  };
}

function directory(guilds: Record<string, DiscordMemberRecord[]>, fail = false): MemberDirectory & { searches: string[]; gets: string[] } {
  const searches: string[] = [];
  const gets: string[] = [];
  return {
    searches,
    gets,
    async search(guildId, query, limit) {
      searches.push(`${guildId}:${query}:${limit}`);
      if (fail) throw Object.assign(new Error("discord down"), { status: 503 });
      const needle = query.toLowerCase();
      return (guilds[guildId] ?? [])
        .filter((row) => row.username.toLowerCase().startsWith(needle) || (row.nickname ?? "").toLowerCase().startsWith(needle))
        .slice(0, limit);
    },
    async get(guildId, userId) {
      gets.push(`${guildId}:${userId}`);
      if (fail) throw Object.assign(new Error("discord down"), { status: 503 });
      return (guilds[guildId] ?? []).find((row) => row.userId === userId) ?? null;
    },
  };
}

describe("live member search", () => {
  it("parses usernames, ids and mentions", () => {
    expect(parseMemberSearchQuery("sa")).toEqual({ userId: null, query: "sa" });
    expect(parseMemberSearchQuery(NEWCOMER)).toEqual({ userId: NEWCOMER, query: NEWCOMER });
    expect(parseMemberSearchQuery(`<@${NEWCOMER}>`)).toEqual({ userId: NEWCOMER, query: NEWCOMER });
    expect(parseMemberSearchQuery(`<@!${NEWCOMER}>`)).toEqual({ userId: NEWCOMER, query: NEWCOMER });
    expect(parseMemberSearchQuery("a")).toEqual({ userId: null, query: null });
    expect(parseMemberSearchQuery("@newbie")).toEqual({ userId: null, query: "newbie" });
    expect(parseMemberSearchQuery("@a")).toEqual({ userId: null, query: null });
  });

  it("finds newly joined members who have never used CorpBot", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 5);
    const search = createMemberSearch({
      directory: directory({
        [GUILD_A]: [member({ userId: NEWCOMER, username: "newbie", globalName: "New Bee" })],
      }),
      sqlite: app.sqlite,
      memberNameStyle: () => "display_name",
    });
    const found = await search.search(GUILD_A, "new");
    expect(found).toEqual([
      expect.objectContaining({ userId: NEWCOMER, username: "newbie", displayName: "New Bee" }),
    ]);
    expect(app.sqlite.prepare("SELECT COUNT(*) AS count FROM universe_members WHERE user_id = ?").get(NEWCOMER)).toEqual({ count: 0 });
    expect(app.sqlite.prepare("SELECT COUNT(*) AS count FROM accounts WHERE owner_user_id = ?").get(NEWCOMER)).toEqual({ count: 0 });
  });

  it("hides pending screening members and shows them after they finish", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 5);
    const roster = [member({ userId: PENDING, username: "pendingpal", pending: true })];
    const search = createMemberSearch({
      directory: directory({ [GUILD_A]: roster }),
      sqlite: app.sqlite,
      memberNameStyle: () => "display_name",
    });
    expect(await search.search(GUILD_A, "pen")).toEqual([]);
    expect(await search.searchWithNotice(GUILD_A, "pen")).toEqual({
      members: [],
      notice: "They still need to accept this server's rules.",
    });
    roster[0] = member({ userId: PENDING, username: "pendingpal", pending: false });
    const later = createMemberSearch({
      directory: directory({ [GUILD_A]: roster }),
      sqlite: app.sqlite,
      memberNameStyle: () => "display_name",
      now: () => Date.now() + 20_000,
    });
    expect(await later.search(GUILD_A, "pen")).toEqual([expect.objectContaining({ userId: PENDING })]);
  });

  it("treats servers without screening as eligible", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 5);
    const search = createMemberSearch({
      directory: directory({
        [GUILD_A]: [member({ userId: USER_B, username: "bea", pending: false })],
      }),
      sqlite: app.sqlite,
      memberNameStyle: () => "display_name",
    });
    expect(await search.search(GUILD_A, "be")).toEqual([expect.objectContaining({ userId: USER_B })]);
  });

  it("excludes departed members and finds them again after they rejoin", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 5);
    app.services.universe.ensurePersonUnlocked(GUILD_A, DEPARTED, "fay", "Fay");
    const gone = createMemberSearch({
      directory: directory({ [GUILD_A]: [] }),
      sqlite: app.sqlite,
      memberNameStyle: () => "display_name",
    });
    expect(await gone.search(GUILD_A, "fay")).toEqual([]);
    expect(await gone.search(GUILD_A, DEPARTED)).toEqual([]);
    const back = createMemberSearch({
      directory: directory({ [GUILD_A]: [member({ userId: DEPARTED, username: "fay", globalName: "Fay" })] }),
      sqlite: app.sqlite,
      memberNameStyle: () => "display_name",
    });
    expect(await back.search(GUILD_A, DEPARTED)).toEqual([expect.objectContaining({ userId: DEPARTED })]);
    expect(app.sqlite.prepare("SELECT COUNT(*) AS count FROM accounts WHERE guild_id = ? AND owner_user_id = ?").get(GUILD_A, DEPARTED)).toEqual({
      count: 1,
    });
  });

  it("searches username, nickname, id, mention and known global names", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 5);
    app.sqlite
      .prepare("INSERT INTO discord_users (user_id, username, global_name, updated_at) VALUES (?, ?, ?, ?)")
      .run(NICK, "nickuser", "Global Nick", new Date().toISOString());
    const fake = directory({
      [GUILD_A]: [member({ userId: NICK, username: "nickuser", globalName: "Global Nick", nickname: "Harbour" })],
    });
    const search = createMemberSearch({
      directory: fake,
      sqlite: app.sqlite,
      memberNameStyle: () => "nickname",
    });
    expect(await search.search(GUILD_A, "nic")).toEqual([expect.objectContaining({ userId: NICK, displayName: "Harbour" })]);
    expect(await search.search(GUILD_A, "har")).toEqual([expect.objectContaining({ userId: NICK, nickname: "Harbour" })]);
    expect(await search.search(GUILD_A, NICK)).toEqual([expect.objectContaining({ userId: NICK })]);
    expect(await search.search(GUILD_A, `<@${NICK}>`)).toEqual([expect.objectContaining({ userId: NICK })]);
    expect(await search.search(GUILD_A, "Global")).toEqual([expect.objectContaining({ userId: NICK, globalName: "Global Nick" })]);
    expect(fake.gets.some((entry) => entry === `${GUILD_A}:${NICK}`)).toBe(true);
  });

  it("excludes bots and keeps searches inside the selected guild", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 5);
    primeWork(app.services, GUILD_B, 5);
    const fake = directory({
      [GUILD_A]: [member({ userId: BOT, username: "helper", bot: true }), member({ userId: USER_A, username: "ada" })],
      [GUILD_B]: [member({ userId: OTHER_GUILD_USER, username: "ada" })],
    });
    const search = createMemberSearch({
      directory: fake,
      sqlite: app.sqlite,
      memberNameStyle: () => "username",
    });
    expect(await search.search(GUILD_A, "hel")).toEqual([]);
    expect(await search.search(GUILD_A, "ad")).toEqual([expect.objectContaining({ userId: USER_A, displayName: "ada" })]);
    expect(fake.searches.every((entry) => entry.startsWith(`${GUILD_A}:`))).toBe(true);
  });

  it("does not revive a departed member from a stale local directory during an incomplete sync", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 5);
    const guildDirectory = {
      syncComplete: () => false,
      search: () => [member({ userId: DEPARTED, username: "fay", globalName: "Fay" })],
      get: () => member({ userId: DEPARTED, username: "fay", globalName: "Fay" }),
    };
    const fake = directory({ [GUILD_A]: [] });
    const search = createMemberSearch({
      directory: fake,
      sqlite: app.sqlite,
      memberNameStyle: () => "display_name",
      guildDirectory,
    });
    expect(await search.search(GUILD_A, "Fay")).toEqual([]);
    expect(fake.gets).toContain(`${GUILD_A}:${DEPARTED}`);
  });

  it("surfaces Discord lookup failures", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 5);
    const search = createMemberSearch({
      directory: directory({ [GUILD_A]: [] }, true),
      sqlite: app.sqlite,
      memberNameStyle: () => "display_name",
    });
    await expect(search.search(GUILD_A, "ada")).rejects.toMatchObject({ status: 503 });
  });

  it("uses Discord REST search and get-member routes", async () => {
    const calls: { route: string; query?: string }[] = [];
    const rest = {
      get: async (route: string, options?: { query?: URLSearchParams }) => {
        calls.push({ route, query: options?.query?.get("query") ?? undefined });
        if (route === Routes.guildMembersSearch(GUILD_A)) {
          return [{ user: { id: USER_B, username: "bea", global_name: "Bea", bot: false }, nick: null, pending: false }];
        }
        if (route === Routes.guildMember(GUILD_A, USER_B)) {
          return { user: { id: USER_B, username: "bea", global_name: "Bea", bot: false }, nick: "Bee", pending: false };
        }
        throw Object.assign(new Error("missing"), { code: 10007 });
      },
    } as unknown as REST;
    const directory = createRestMemberDirectory(rest);
    expect(await directory.search(GUILD_A, "be", 8)).toEqual([
      expect.objectContaining({ userId: USER_B, username: "bea", pending: false }),
    ]);
    expect(await directory.get(GUILD_A, USER_B)).toEqual(expect.objectContaining({ userId: USER_B, nickname: "Bee" }));
    expect(await directory.get(GUILD_A, DEPARTED)).toBeNull();
    expect(calls.map((call) => call.route)).toEqual([
      Routes.guildMembersSearch(GUILD_A),
      Routes.guildMember(GUILD_A, USER_B),
      Routes.guildMember(GUILD_A, DEPARTED),
    ]);
    expect(Routes.guildMembersSearch(GUILD_A)).toContain("/members/search");
  });
});
