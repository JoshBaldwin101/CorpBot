import { REST, type Client } from "discord.js";
import { buildServer } from "./api/server.js";
import { createDiscordAdminChecker, fetchDiscordProfiles, fetchGuildMember, fetchGuildNicknames, startBot } from "./bot/client.js";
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
const services = createServices(sqlite, { governanceEnabled: process.env.GOVERNANCE_ENABLED === "true" });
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
} = { botReady: false, shuttingDown: false };
const rest = new REST({ version: "10" }).setToken(config.discordBotToken);
const app = buildServer({
  services,
  sqlite,
  internalToken: config.internalToken,
  resolveAdmin: createDiscordAdminChecker(config.discordBotToken),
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
  lookupMember: (guildId, userId) => (live.discord ? fetchGuildMember(live.discord, guildId, userId) : Promise.resolve({ status: "unknown" as const })),
  logger: true,
});

async function shutdown(code = 0): Promise<void> {
  if (live.shuttingDown) return;
  live.shuttingDown = true;
  live.botReady = false;
  if (live.publicationTimer) clearInterval(live.publicationTimer);
  if (live.payrollTimer) clearInterval(live.payrollTimer);
  if (live.notificationTimer) clearInterval(live.notificationTimer);
  await app.close();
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
});
live.notifier.resume();
services.notifications.expireDue();
void live.notifier.sweep();
live.notificationTimer = setInterval(() => {
  services.notifications.expireDue();
  services.governance.sweep();
  void live.notifier?.sweep();
}, 15_000);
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
