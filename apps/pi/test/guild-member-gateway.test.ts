import { afterEach, describe, expect, it } from "vitest";
import { Client, Partials, Status, type Guild } from "discord.js";
import { wireBot } from "../src/bot/client.js";
import { discordClientOptions, GUILD_MEMBER_CACHE_LIMIT } from "../src/bot/discord-client.js";
import { createGuildDirectory } from "../src/discord/guild-directory.js";
import { createMemberSearch, type MemberDirectory } from "../src/discord/member-search.js";
import { GUILD_A, USER_A, primeWork, tempApp } from "./helpers.js";

const FRIEND = "200000000000000021";
const clients: Client[] = [];
const apps: { close(): void }[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.destroy();
  for (const app of apps.splice(0)) app.close();
});

function memberPayload(userId: string, username: string, extra: { globalName?: string; pending?: boolean } = {}) {
  return {
    guild_id: GUILD_A,
    user: {
      id: userId,
      username,
      global_name: extra.globalName ?? username,
      discriminator: "0",
      avatar: null,
      bot: false,
    },
    nick: null,
    avatar: null,
    roles: [] as string[],
    joined_at: "2026-01-01T00:00:00.000Z",
    deaf: false,
    mute: false,
    flags: 0,
    pending: extra.pending ?? false,
  };
}

function fillerId(index: number): string {
  return `2000000000000001${String(index).padStart(2, "0")}`;
}

type GatewayClient = {
  ws: {
    status: number;
    handlePacket(packet: { t: string; d: unknown }, shard: { status: number }): void;
  };
  guilds: { _add(data: unknown): Guild };
};

function asGateway(client: Client): GatewayClient {
  return client as unknown as GatewayClient;
}

function addMember(guild: Guild, data: unknown): void {
  (guild.members as unknown as { _add(payload: unknown): void })._add(data);
}

async function openGateway() {
  const app = tempApp();
  apps.push(app);
  primeWork(app.services, GUILD_A, 5);
  const directory = createGuildDirectory(app.sqlite);
  const client = new Client(discordClientOptions({ messageContent: false, guildMembers: true }));
  clients.push(client);
  wireBot(client, app.services, "https://corpbot.test", undefined, undefined, undefined, undefined, directory);
  const gateway = asGateway(client);
  const guild = gateway.guilds._add({
    id: GUILD_A,
    name: "Alpha",
    owner_id: USER_A,
    channels: [],
    roles: [{ id: GUILD_A, name: "@everyone", permissions: "0", position: 0, color: 0, hoist: false, managed: false, mentionable: false, flags: 0 }],
    emojis: [],
    member_count: 1,
  });
  gateway.ws.status = Status.Ready;
  const dispatch = (t: string, d: Record<string, unknown>) => {
    gateway.ws.handlePacket({ t, d }, { status: Status.Ready });
  };
  return { app, directory, client, guild, dispatch };
}

describe("discord.js gateway membership events", () => {
  it("drops an uncached departed member after a real GUILD_MEMBER_REMOVE packet", async () => {
    const { app, directory, guild, dispatch } = await openGateway();
    dispatch("GUILD_MEMBER_ADD", memberPayload(FRIEND, "newbie", { globalName: "New Bee" }));
    expect(directory.get(GUILD_A, FRIEND)?.globalName).toBe("New Bee");
    expect(app.sqlite.prepare("SELECT revision FROM guild_member_directory WHERE guild_id = ? AND user_id = ?").get(GUILD_A, FRIEND)).toEqual({
      revision: 1,
    });

    for (let index = 0; index < GUILD_MEMBER_CACHE_LIMIT + 5; index += 1) {
      addMember(guild, memberPayload(fillerId(index), `filler${index}`));
    }
    guild.members.cache.delete(FRIEND);
    expect(guild.members.cache.has(FRIEND)).toBe(false);

    dispatch("GUILD_MEMBER_REMOVE", { guild_id: GUILD_A, user: memberPayload(FRIEND, "newbie").user });
    expect(directory.get(GUILD_A, FRIEND)).toBeNull();
    expect(app.sqlite.prepare("SELECT revision FROM guild_member_tombstones WHERE guild_id = ? AND user_id = ?").get(GUILD_A, FRIEND)).toEqual({
      revision: 2,
    });

    const rest: MemberDirectory = {
      async search() {
        return [];
      },
      async get() {
        return null;
      },
    };
    await directory.syncGuild(GUILD_A, async function* () {
      yield [];
    });
    const search = createMemberSearch({
      directory: rest,
      sqlite: app.sqlite,
      memberNameStyle: () => "display_name",
      guildDirectory: directory,
    });
    expect(await search.search(GUILD_A, "New Bee")).toEqual([]);
    expect(app.sqlite.prepare("SELECT COUNT(*) AS count FROM accounts WHERE owner_user_id = ?").get(FRIEND)).toEqual({ count: 0 });
  });

  it("records screening completion for an uncached member from GUILD_MEMBER_UPDATE", async () => {
    const { directory, guild, dispatch } = await openGateway();
    dispatch("GUILD_MEMBER_ADD", memberPayload(FRIEND, "newbie", { globalName: "New Bee", pending: true }));
    expect(directory.get(GUILD_A, FRIEND)?.pending).toBe(true);
    guild.members.cache.delete(FRIEND);
    dispatch("GUILD_MEMBER_UPDATE", memberPayload(FRIEND, "newbie", { globalName: "New Bee", pending: false }));
    expect(directory.get(GUILD_A, FRIEND)).toEqual(expect.objectContaining({ pending: false, globalName: "New Bee" }));
    expect(guild.members.cache.get(FRIEND)?.user.username).toBe("newbie");
    expect(guild.members.cache.get(FRIEND)?.partial).toBe(false);
  });

  it("keeps a rapid leave and rejoin in the directory", async () => {
    const { directory, guild, dispatch } = await openGateway();
    dispatch("GUILD_MEMBER_ADD", memberPayload(FRIEND, "newbie", { globalName: "New Bee" }));
    guild.members.cache.delete(FRIEND);
    dispatch("GUILD_MEMBER_REMOVE", { guild_id: GUILD_A, user: memberPayload(FRIEND, "newbie").user });
    expect(directory.get(GUILD_A, FRIEND)).toBeNull();
    dispatch("GUILD_MEMBER_ADD", memberPayload(FRIEND, "newbie", { globalName: "New Bee" }));
    expect(directory.get(GUILD_A, FRIEND)?.username).toBe("newbie");
    guild.members.cache.delete(FRIEND);
    dispatch("GUILD_MEMBER_REMOVE", { guild_id: GUILD_A, user: memberPayload(FRIEND, "newbie").user });
    expect(directory.get(GUILD_A, FRIEND)).toBeNull();
  });

  it("does not emit guildMemberRemove for uncached members when GuildMember partials are off", async () => {
    const client = new Client({
      ...discordClientOptions({ messageContent: false, guildMembers: true }),
      partials: [Partials.Channel],
    });
    clients.push(client);
    const removed: string[] = [];
    client.on("guildMemberRemove", (member) => removed.push(member.id));
    const gateway = asGateway(client);
    gateway.guilds._add({
      id: GUILD_A,
      name: "Alpha",
      owner_id: USER_A,
      channels: [],
      roles: [{ id: GUILD_A, name: "@everyone", permissions: "0", position: 0, color: 0, hoist: false, managed: false, mentionable: false, flags: 0 }],
      emojis: [],
    });
    gateway.ws.status = Status.Ready;
    gateway.ws.handlePacket(
      { t: "GUILD_MEMBER_REMOVE", d: { guild_id: GUILD_A, user: memberPayload(FRIEND, "newbie").user } },
      { status: Status.Ready },
    );
    expect(removed).toEqual([]);
  });
});
