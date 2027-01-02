import { ChannelFlags, ChannelType, REST, type Client } from "discord.js";
import { inspectCargoChannel } from "./cargo/channel-inspect.js";
import { buildServer } from "./api/server.js";
import { createDiscordAdminChecker, fetchDiscordProfiles, fetchGuildNicknames, startBot } from "./bot/client.js";
import { CARGO_MEMBER_SEARCH_LIMIT, createMemberSearch, createRestMemberDirectory } from "./discord/member-search.js";
import { createGuildDirectory, createRestMemberLister } from "./discord/guild-directory.js";
import { createIdentityRefresh } from "./discord/identity-refresh.js";
import { lookupFromDirectory } from "./discord/membership.js";
import { createCargoPermissionChecker } from "./bot/cargo-permissions.js";
import { listVoiceChannelMembers } from "./bot/voice-members.js";
import { retireLegacyGuildCommands } from "./bot/legacy-commands.js";
import { loadConfig } from "./config.js";
import { activateGovernance, assertBuildCompatible } from "./db/compat.js";
import { openDatabase } from "./db/connection.js";
import { migrate } from "./db/migrate.js";
import { GOVERNANCE_COMPLETE } from "./governance/generation.js";
import { createServices } from "./domains/services.js";
import { AppError } from "./errors.js";
import { createDiscordForums } from "./publish/discord-forum.js";
import { createDeliveryWorker, type DeliveryWorker } from "./notifications/delivery.js";
import { createDiscordTransport } from "./notifications/discord-transport.js";
import { createPublisher, type Publisher } from "./publish/worker.js";
import { createCargoOutbox } from "./cargo/outbox.js";
import { createCommandSync } from "./cargo/command-sync.js";
import { createCargoDiscordSender, createDiscordCargoAdapter } from "./cargo/discord-posts.js";
import type { VoiceDirectory } from "./cargo/attendance-tracker.js";
import type { ForumAdapter } from "./publish/forum.js";

const config = loadConfig();
const sqlite = openDatabase(config.databasePath);
const backupDir = config.databasePath.replace(/[^/\\]+$/, "backups");
try {
  assertBuildCompatible(sqlite, config.migrationsDir);
  migrate(sqlite, config.migrationsDir, { backupDir, revision: process.env.CORPBOT_REVISION ?? null });
  activateGovernance(sqlite, process.env.GOVERNANCE_ENABLED === "true", GOVERNANCE_COMPLETE);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
const services = createServices(sqlite, { governanceEnabled: process.env.GOVERNANCE_ENABLED === "true", cargo: { publicWebOrigin: config.publicWebOrigin } });
const live: {
  botReady: boolean;
  shuttingDown: boolean;
  discord?: Client;
  forums?: ForumAdapter;
  publisher?: Publisher;
  notifier?: DeliveryWorker;
  publicationTimer?: ReturnType<typeof setInterval>;
  payrollTimer?: ReturnType<typeof setInterval>;
  notificationTimer?: ReturnType<typeof setInterval>;
  cargoTimer?: ReturnType<typeof setInterval>;
  cargoDailyTimer?: ReturnType<typeof setInterval>;
  identityTimer?: ReturnType<typeof setInterval>;
} = { botReady: false, shuttingDown: false };
const rest = new REST({ version: "10" }).setToken(config.discordBotToken);
const restDirectory = createRestMemberDirectory(rest);
const memberDirectory = rememberDirectory(restDirectory);
const guildDirectory = createGuildDirectory(sqlite);
guildDirectory.invalidateCompletedSyncs();
const listMembers = createRestMemberLister(rest);
const memberSearch = createMemberSearch({
  directory: memberDirectory,
  sqlite,
  memberNameStyle: (guildId) => services.universe.getSettings(guildId).memberName,
  guildDirectory,
});
const lookupMember = lookupFromDirectory(memberDirectory);
const identityRefresh = createIdentityRefresh({
  sqlite,
  universe: services.universe,
  lookup: (guildId, userId) => memberDirectory.get(guildId, userId),
});

function rememberDirectory(directory: ReturnType<typeof createRestMemberDirectory>) {
  const remember = (
    guildId: string,
    member: { userId: string; username: string; globalName: string | null; nickname: string | null; avatar: string | null; guildAvatar: string | null } | null,
  ) => {
    if (!member) return;
    try {
      services.universe.rememberUsers([
        { userId: member.userId, username: member.username, globalName: member.globalName, avatar: member.avatar },
      ]);
      services.universe.rememberNicknames(guildId, [{ userId: member.userId, nickname: member.nickname, guildAvatar: member.guildAvatar }]);
    } catch {
      // Identity cache writes must not fail the lookup that already succeeded.
    }
  };
  return {
    async search(guildId: string, query: string, limit: number) {
      const members = await directory.search(guildId, query, limit);
      for (const member of members) remember(guildId, member);
      return members;
    },
    async get(guildId: string, userId: string) {
      const member = await directory.get(guildId, userId);
      remember(guildId, member);
      return member;
    },
  };
}
const app = buildServer({
  services,
  sqlite,
  internalToken: config.internalToken,
  resolveAdmin: createDiscordAdminChecker(config.discordBotToken),
  resolveCargoCapabilities: createCargoPermissionChecker(config.discordBotToken).check,
  forums: {
    listForums: (guildId) => live.forums?.listForums(guildId) ?? Promise.resolve([]),
    getForum: (guildId, channelId) => {
      if (!live.forums) return Promise.reject(new AppError("UNAVAILABLE", "CorpBot can't reach Discord right now.", 503));
      return live.forums.getForum(guildId, channelId);
    },
    createPost: (forumId, message) => {
      if (!live.forums) throw new Error("Discord is not connected.");
      return live.forums.createPost(forumId, message);
    },
    editPost: (threadId, messageId, message, logo) => {
      if (!live.forums) throw new Error("Discord is not connected.");
      return live.forums.editPost(threadId, messageId, message, logo);
    },
    findByProfile: (forumId, profileUrl) => live.forums?.findByProfile(forumId, profileUrl) ?? Promise.resolve("unknown"),
    inspectThread: (threadId) => live.forums?.inspectThread(threadId) ?? Promise.resolve(null),
    readStarter: (threadId, messageId) => live.forums?.readStarter(threadId, messageId) ?? Promise.resolve(null),
  },
  onPublicationQueued: () => {
    void live.publisher?.sweep();
  },
  onNotificationQueued: () => {
    void live.notifier?.sweep();
  },
  botStatus: () => (live.botReady ? "ready" : "connecting"),
  lookupUsers: (userIds) => (live.discord ? fetchDiscordProfiles(live.discord, userIds) : Promise.resolve([])),
  lookupNicknames: (guildId, userIds) => (live.discord ? fetchGuildNicknames(live.discord, guildId, userIds) : Promise.resolve([])),
  lookupGuildIdentity: (guildId, userId) => memberDirectory.get(guildId, userId),
  identityRefresh,
  lookupMember,
  searchMembers: (guildId, query, limit) => memberSearch.searchWithNotice(guildId, query, limit),
  inspectCargoChannel: (guildId, channelId) =>
    live.discord ? inspectCargoChannel(live.discord, guildId, channelId) : Promise.reject(new Error("Discord is not connected.")),
  listCargoChannels: async (guildId) => {
    if (!live.discord) return [];
    const guild = await live.discord.guilds.fetch(guildId).catch(() => null);
    if (!guild) return [];
    const channels = await guild.channels.fetch();
    return [...channels.values()]
      .filter((channel): channel is NonNullable<typeof channel> => Boolean(channel))
      .map((channel) => ({
        id: channel.id,
        name: channel.name,
        type: channel.type,
        tags:
          channel.type === ChannelType.GuildForum && "availableTags" in channel
            ? channel.availableTags.map((tag) => ({ id: tag.id, name: tag.name }))
            : undefined,
        requiresTag: channel.type === ChannelType.GuildForum && "flags" in channel ? channel.flags.has(ChannelFlags.RequireTag) : undefined,
      }));
  },
  listCargoRoles: async (guildId) => {
    if (!live.discord) return [];
    const guild = await live.discord.guilds.fetch(guildId).catch(() => null);
    if (!guild) return [];
    const roles = await guild.roles.fetch();
    return [...roles.values()]
      .filter((role) => role.id !== guild.id)
      .sort((left, right) => right.position - left.position)
      .map((role) => ({ id: role.id, name: role.name }));
  },
  listCargoMembers: async (guildId, query = "") => {
    const found = await memberSearch.searchWithNotice(guildId, query, CARGO_MEMBER_SEARCH_LIMIT);
    return {
      members: found.members.map((member) => ({
        id: member.userId,
        name: member.displayName,
        username: member.username,
        avatar: member.avatar,
        guildAvatar: member.guildAvatar,
      })),
      notice: found.notice,
    };
  },
  readCargoReady: async (guildId, userId) => {
    if (!live.discord) return { voiceChannel: null, streaming: null };
    const guild = await live.discord.guilds.fetch(guildId).catch(() => null);
    if (!guild) return { voiceChannel: null, streaming: null };
    const member = await guild.members.fetch(userId).catch(() => null);
    if (!member) return { voiceChannel: null, streaming: null };
    return {
      voiceChannel: member.voice.channel?.name ?? null,
      streaming: member.voice.streaming ?? false,
    };
  },
  logger: true,
});

async function shutdown(code = 0): Promise<void> {
  if (live.shuttingDown) return;
  live.shuttingDown = true;
  live.botReady = false;
  if (live.publicationTimer) clearInterval(live.publicationTimer);
  if (live.payrollTimer) clearInterval(live.payrollTimer);
  if (live.notificationTimer) clearInterval(live.notificationTimer);
  if (live.cargoTimer) clearInterval(live.cargoTimer);
  if (live.cargoDailyTimer) clearInterval(live.cargoDailyTimer);
  if (live.identityTimer) clearInterval(live.identityTimer);
  await app.close();
  services.cargo.close();
  sqlite.close();
  process.exit(code);
}

process.on("SIGTERM", () => void shutdown(0));
process.on("SIGINT", () => void shutdown(0));

await app.listen({ host: config.host, port: config.port });
const bot = await startBot({
  token: config.discordBotToken,
  messageContent: config.messageContent,
  origin: config.publicWebOrigin,
  services,
  onGuildReady: (guildId) => {
    void retireLegacyGuildCommands(rest, config.discordClientId, guildId).catch((error: unknown) => {
      console.error("legacy command cleanup failed", error instanceof Error ? error.message : "error");
    });
  },
  onPublicationQueued: () => {
    void live.publisher?.sweep();
  },
  onNotificationQueued: () => {
    void live.notifier?.sweep();
  },
  lookupMember,
  directory: guildDirectory,
  listMembers,
});
live.discord = bot;
live.forums = createDiscordForums(bot);
live.publisher = createPublisher(sqlite, live.forums, { origin: config.publicWebOrigin });
live.publisher.resume();
void live.publisher.sweep();
live.publicationTimer = setInterval(() => {
  void live.publisher?.sweep();
}, 15_000);
services.payroll.sweep();
live.payrollTimer = setInterval(() => {
  services.payroll.sweep();
}, 15_000);
live.notifier = createDeliveryWorker(sqlite, {
  present: (guildId, notificationId) => services.notifications.presentById(guildId, notificationId),
  transport: createDiscordTransport(bot),
  origin: config.publicWebOrigin,
  holdCargo: (guildId) => !services.cargo.accessOn(guildId),
});
live.notifier.resume();
services.notifications.expireDue();
void live.notifier.sweep();
live.notificationTimer = setInterval(() => {
  services.notifications.expireDue();
  services.governance.sweep();
  void live.notifier?.sweep();
}, 15_000);
const cargoDirectory: VoiceDirectory = {
  async member(guildId, userId) {
    const guild = live.discord?.guilds.cache.get(guildId) ?? (await live.discord?.guilds.fetch(guildId).catch(() => null));
    if (!guild) return null;
    const member = await guild.members.fetch(userId).catch(() => null);
    if (!member) return null;
    return {
      channelId: member.voice.channelId,
      channelName: member.voice.channel?.name ?? null,
      streaming: member.voice.streaming ?? false,
      bot: member.user.bot,
    };
  },
  async channelMembers(guildId, channelId) {
    const guild = live.discord?.guilds.cache.get(guildId) ?? (await live.discord?.guilds.fetch(guildId).catch(() => null));
    if (!guild) return [];
    const channel = guild.channels.cache.get(channelId) ?? (await guild.channels.fetch(channelId).catch(() => null));
    if (!channel || channel.isThread() || !("members" in channel)) return [];
    return listVoiceChannelMembers(guild, channelId);
  },
  async afkChannelId(guildId) {
    const guild = live.discord?.guilds.cache.get(guildId) ?? (await live.discord?.guilds.fetch(guildId).catch(() => null));
    return guild?.afkChannelId ?? null;
  },
};
services.cargo.tracker.setDirectory(cargoDirectory);
void services.cargo.tracker.directoryReady([...bot.guilds.cache.keys()]).catch((error: unknown) => {
  console.error("cargo attendance snapshot failed", error instanceof Error ? error.message : "error");
});
const cargoOutbox = createCargoOutbox(
  sqlite,
  createCargoDiscordSender(sqlite, services.cargo.settings, live.discord ? createDiscordCargoAdapter(live.discord) : null),
);
const cargoCommands = createCommandSync(sqlite, services.cargo.settings, config.discordBotToken, config.discordClientId);
void cargoCommands.sweep();
void cargoOutbox.sweep();
services.cargo.retention.sweep();
services.cargo.runs.sweepOverdue();
void services.cargo.extraction.resumePending();
services.cargo.setDeliveryWake(() => {
  void cargoOutbox.sweep();
  void live.notifier?.sweep();
});
live.cargoTimer = setInterval(() => {
  void cargoCommands.sweep();
  void cargoOutbox.sweep();
  services.cargo.tracker.heartbeat();
  services.cargo.runs.sweepOverdue();
}, 30_000);
live.cargoDailyTimer = setInterval(() => {
  services.cargo.retention.sweep();
  services.cargo.runs.sweepOverdue();
}, 24 * 60 * 60 * 1000);
void identityRefresh.sweep();
live.identityTimer = setInterval(() => {
  void identityRefresh.sweep();
}, 30_000);
live.botReady = true;
bot.once("shardDisconnect", () => {
  live.botReady = false;
});
bot.on("shardReady", () => {
  live.botReady = true;
});

const stopBot = shutdown;
process.removeAllListeners("SIGTERM");
process.removeAllListeners("SIGINT");
process.on("SIGTERM", () => {
  void bot.destroy().finally(() => stopBot(0));
});
process.on("SIGINT", () => {
  void bot.destroy().finally(() => stopBot(0));
});
