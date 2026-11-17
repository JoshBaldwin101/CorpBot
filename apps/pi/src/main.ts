import { buildServer } from "./api/server.js";
import { createDiscordAdminChecker, startBot } from "./bot/client.js";
import { loadConfig } from "./config.js";
import { openDatabase } from "./db/connection.js";
import { migrate } from "./db/migrate.js";
import { createServices } from "./domains/services.js";

const config = loadConfig();
const sqlite = openDatabase(config.databasePath);
migrate(sqlite, config.migrationsDir);
const services = createServices(sqlite);
let botReady = false;
const app = buildServer({
  services,
  sqlite,
  internalToken: config.internalToken,
  resolveAdmin: createDiscordAdminChecker(config.discordBotToken),
  botStatus: () => (botReady ? "ready" : "connecting"),
  logger: true,
});

let shuttingDown = false;

async function shutdown(code = 0): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  botReady = false;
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
});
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
