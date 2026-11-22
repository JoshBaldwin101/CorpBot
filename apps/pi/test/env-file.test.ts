import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadBotConfig, loadEnvFile } from "../src/config.js";

const keys = ["CORPBOT_ENV_FILE", "DISCORD_BOT_TOKEN", "DISCORD_TOKEN", "DISCORD_CLIENT_ID", "REGISTER_GUILD_ID", "FROM_FILE", "ALREADY"] as const;
const saved = new Map<string, string | undefined>();

afterEach(() => {
  for (const key of keys) {
    const value = saved.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  saved.clear();
});

describe("production env file", () => {
  it("loads missing keys from CORPBOT_ENV_FILE and keeps values already set", () => {
    remember();
    const dir = mkdtempSync(join(tmpdir(), "corpbot-env-"));
    const file = join(dir, "corpbot.env");
    writeFileSync(file, 'DISCORD_BOT_TOKEN="from-file"\nDISCORD_CLIENT_ID=client-from-file\nFROM_FILE=loaded\nALREADY=from-file\n# comment\n');
    process.env.CORPBOT_ENV_FILE = file;
    process.env.ALREADY = "kept";
    delete process.env.DISCORD_BOT_TOKEN;
    delete process.env.DISCORD_TOKEN;
    delete process.env.DISCORD_CLIENT_ID;
    delete process.env.REGISTER_GUILD_ID;
    try {
      loadEnvFile();
      expectPresent("DISCORD_BOT_TOKEN", "from-file");
      expectPresent("FROM_FILE", "loaded");
      expectPresent("ALREADY", "kept");
      const config = loadBotConfig();
      if (config.discordBotToken !== "from-file" || config.discordClientId !== "client-from-file") {
        throw new Error("bot config did not use the env file");
      }
      expect(config.registerGuildId).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails when the configured env file is missing without quoting its contents", () => {
    remember();
    const file = join(tmpdir(), "corpbot-missing-env");
    process.env.CORPBOT_ENV_FILE = file;
    expect(() => loadEnvFile()).toThrow(`Environment file does not exist: ${file}`);
  });
});

function remember(): void {
  for (const key of keys) saved.set(key, process.env[key]);
}

function expectPresent(key: string, value: string): void {
  if (process.env[key] !== value) throw new Error(`${key} was not loaded from the env file`);
}
