import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, type SqliteDatabase } from "../src/db/connection.js";
import { defaultMigrationsDir, migrate } from "../src/db/migrate.js";
import { createServices, type Services } from "../src/domains/services.js";
import { walletId } from "../src/domains/universe.js";

export const GUILD_A = "100000000000000001";
export const GUILD_B = "100000000000000002";
export const USER_A = "200000000000000001";
export const USER_B = "200000000000000002";

export function person(userId: string, username: string, isBot = false) {
  return { userId, username, globalName: username, isBot };
}

export function tempApp() {
  const dir = mkdtempSync(join(tmpdir(), "corpbot-"));
  const dbPath = join(dir, "corpbot.sqlite");
  const sqlite = openDatabase(dbPath);
  migrate(sqlite, defaultMigrationsDir());
  const services = createServices(sqlite);
  return {
    dir,
    dbPath,
    sqlite,
    services,
    close() {
      sqlite.close();
      for (let attempt = 0; attempt < 8; attempt += 1) {
        try {
          rmSync(dir, { recursive: true, force: true });
          return;
        } catch (error) {
          if (attempt === 7) throw error;
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
        }
      }
    },
  };
}

export function primeWork(services: Services, guildId: string, award: number, cooldown = 0) {
  services.universe.ensureUniverse(guildId, `Server ${guildId}`);
  services.universe.updateSettings(guildId, USER_A, {
    workEnabled: true,
    workMin: award,
    workMax: award,
    workCooldownSeconds: cooldown,
    transfersEnabled: true,
    companiesEnabled: true,
    currencyName: "Credits",
    currencySymbol: "CR",
  });
}

export function walletBalance(sqlite: SqliteDatabase, guildId: string, userId: string): number {
  const row = sqlite.prepare("SELECT balance FROM accounts WHERE guild_id = ? AND id = ?").get(guildId, walletId(userId)) as
    | { balance: number }
    | undefined;
  return row?.balance ?? 0;
}
