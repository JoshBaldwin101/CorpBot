import { REST, type Client } from "discord.js";
import { buildServer } from "./api/server.js";
import { createDiscordAdminChecker, fetchDiscordProfiles, fetchGuildNicknames, startBot } from "./bot/client.js";
import { retireLegacyGuildCommands } from "./bot/legacy-commands.js";
import { loadConfig } from "./config.js";
import { openDatabase } from "./db/connection.js";
import { migrate } from "./db/migrate.js";
import { createServices } from "./domains/services.js";
import { AppError } from "./errors.js";
import { createDiscordForums } from "./publish/discord-forum.js";
import { createDeliveryWorker, type DeliveryWorker } from "./notifications/delivery.js";
import { createDiscordTransport } from "./notifications/discord-transport.js";
import { createPublisher, type Publisher } from "./publish/worker.js";
import type { ForumAdapter } from "./publish/forum.js";

const config = loadConfig();
const sqlite = openDatabase(config.databasePath);
migrate(sqlite, config.migrationsDir);
const services = createServices(sqlite);
let botReady = false;
let discord: Client | undefined;
let forums: ForumAdapter | undefined;
let publisher: Publisher | undefined;
let notifier: DeliveryWorker | undefined;
const rest = new REST({ version: "10" }).setToken(config.discordBotToken);
const app = buildServer({
  services,
  sqlite,
  internalToken: config.internalToken,
  resolveAdmin: createDiscordAdminChecker(config.discordBotToken),
  forums: {
    listForums: (guildId) => forums?.listForums(guildId) ?? Promise.resolve([]),
    getForum: (guildId, channelId) => {
      if (!forums) return Promise.reject(new AppError("UNAVAILABLE", "CorpBot can't reach Discord right now.", 503));
      return forums.getForum(guildId, channelId);
    },
    createPost: (forumId, message) => {
      if (!forums) throw new Error("Discord is not connected.");
      return forums.createPost(forumId, message);
    },
    editPost: (threadId, messageId, message, logo) => {
      if (!forums) throw new Error("Discord is not connected.");
      return forums.editPost(threadId, messageId, message, logo);
    },
    findByProfile: (forumId, profileUrl) => forums?.findByProfile(forumId, profileUrl) ?? Promise.resolve("unknown"),
    inspectThread: (threadId) => forums?.inspectThread(threadId) ?? Promise.resolve(null),
    readStarter: (threadId, messageId) => forums?.readStarter(threadId, messageId) ?? Promise.resolve(null),
  },
  onPublicationQueued: () => {
    void publisher?.sweep();
  },
  onNotificationQueued: () => {
    void notifier?.sweep();
  },
  botStatus: () => (botReady ? "ready" : "connecting"),
  lookupUsers: (userIds) => (discord ? fetchDiscordProfiles(discord, userIds) : Promise.resolve([])),
  lookupNicknames: (guildId, userIds) => (discord ? fetchGuildNicknames(discord, guildId, userIds) : Promise.resolve([])),
  logger: true,
});

let shuttingDown = false;
let publicationTimer: ReturnType<typeof setInterval> | undefined;
let payrollTimer: ReturnType<typeof setInterval> | undefined;
let notificationTimer: ReturnType<typeof setInterval> | undefined;

async function shutdown(code = 0): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  botReady = false;
  if (publicationTimer) clearInterval(publicationTimer);
  if (payrollTimer) clearInterval(payrollTimer);
  if (notificationTimer) clearInterval(notificationTimer);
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
    void publisher?.sweep();
  },
  onNotificationQueued: () => {
    void notifier?.sweep();
  },
});
discord = bot;
forums = createDiscordForums(bot);
publisher = createPublisher(sqlite, forums, { origin: config.publicWebOrigin });
publisher.resume();
void publisher.sweep();
publicationTimer = setInterval(() => {
  void publisher?.sweep();
}, 15_000);
services.payroll.sweep();
payrollTimer = setInterval(() => {
  services.payroll.sweep();
}, 15_000);
notifier = createDeliveryWorker(sqlite, {
  present: (guildId, notificationId) => services.notifications.presentById(guildId, notificationId),
  transport: createDiscordTransport(bot),
  origin: config.publicWebOrigin,
});
notifier.resume();
services.notifications.expireDue();
void notifier.sweep();
notificationTimer = setInterval(() => {
  services.notifications.expireDue();
  void notifier?.sweep();
}, 15_000);
botReady = true;
bot.once("shardDisconnect", () => {
  botReady = false;
});
bot.on("shardReady", () => {
  botReady = true;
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
