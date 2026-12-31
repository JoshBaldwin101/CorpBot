import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export type PiConfig = {
  discordBotToken: string;
  discordClientId: string;
  internalToken: string;
  publicWebOrigin: string;
  databasePath: string;
  host: string;
  port: number;
  messageContent: boolean;
  registerGuildId: string | null;
  migrationsDir: string;
  openaiApiKey: string | null;
  openaiCargoModel: string;
};

export function envFilePath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.CORPBOT_ENV_FILE?.trim();
  return override || defaultEnvPath();
}

export function loadEnvFile(filePath = envFilePath()): void {
  if (!existsSync(filePath)) {
    if (process.env.CORPBOT_ENV_FILE?.trim()) throw new Error(`Environment file does not exist: ${filePath}`);
    return;
  }
  let text: string;
  try {
    text = readFileSync(filePath, "utf8");
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? String(error.code) : "error";
    throw new Error(`Environment file could not be read (${code}): ${filePath}`);
  }
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const index = trimmed.indexOf("=");
    if (index <= 0) continue;
    const key = trimmed.slice(0, index).trim();
    let value = trimmed.slice(index + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

export function defaultEnvPath(): string {
  return fileURLToPath(new URL("../../../.env", import.meta.url));
}

export function loadDatabasePath(env: NodeJS.ProcessEnv = process.env): string {
  loadEnvFile();
  return env.DATABASE_PATH || "./data/corpbot.sqlite";
}

export function loadBotConfig(env: NodeJS.ProcessEnv = process.env): {
  discordBotToken: string;
  discordClientId: string;
  registerGuildId: string | null;
} {
  loadEnvFile();
  const discordBotToken = env.DISCORD_BOT_TOKEN || env.DISCORD_TOKEN || "";
  const discordClientId = env.DISCORD_CLIENT_ID || "";
  const missing: string[] = [];
  if (!discordBotToken) missing.push("DISCORD_BOT_TOKEN");
  if (!discordClientId) missing.push("DISCORD_CLIENT_ID");
  if (missing.length > 0) throw new Error(`Missing required environment: ${missing.join(", ")}`);
  return { discordBotToken, discordClientId, registerGuildId: env.REGISTER_GUILD_ID || null };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): PiConfig {
  loadEnvFile();
  const discordBotToken = env.DISCORD_BOT_TOKEN || env.DISCORD_TOKEN || "";
  const discordClientId = env.DISCORD_CLIENT_ID || "";
  const internalToken = env.PI_INTERNAL_API_TOKEN || "";
  const missing: string[] = [];
  if (!discordBotToken) missing.push("DISCORD_BOT_TOKEN");
  if (!discordClientId) missing.push("DISCORD_CLIENT_ID");
  if (!internalToken) missing.push("PI_INTERNAL_API_TOKEN");
  if (missing.length > 0) throw new Error(`Missing required environment: ${missing.join(", ")}`);
  const port = Number(env.PORT || "8787");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT must be a valid TCP port");
  return {
    discordBotToken,
    discordClientId,
    internalToken,
    publicWebOrigin: (env.PUBLIC_WEB_ORIGIN || "https://corpbot.app").replace(/\/$/, ""),
    databasePath: env.DATABASE_PATH || "./data/corpbot.sqlite",
    host: env.HOST || "127.0.0.1",
    port,
    messageContent: env.DISCORD_MESSAGE_CONTENT !== "false",
    registerGuildId: env.REGISTER_GUILD_ID || null,
    migrationsDir: fileURLToPath(new URL("../migrations", import.meta.url)),
    openaiApiKey: env.OPENAI_API_KEY?.trim() || null,
    openaiCargoModel: env.OPENAI_CARGO_MODEL?.trim() || "gpt-6-luna",
  };
}
