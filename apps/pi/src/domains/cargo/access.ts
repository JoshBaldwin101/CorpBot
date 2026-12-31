import type { SqliteDatabase } from "../../db/connection.js";
import { withImmediate } from "../../db/tx.js";
import { AppError } from "../../errors.js";
import { nowIso } from "../../ids.js";

export type CargoAccess = { mode: "off" } | { mode: "all" } | { mode: "pilot"; guildIds: string[] };

const ACCESS_KEY = "cargo_access";
const OFF_PREFIX = "cargo_access_off_at:";

export function readAccess(sqlite: SqliteDatabase): CargoAccess {
  const table = sqlite.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'app_meta'").get();
  if (!table) return { mode: "off" };
  const row = sqlite.prepare("SELECT value FROM app_meta WHERE key = ?").get(ACCESS_KEY) as { value: string } | undefined;
  if (!row || row.value === "off") return { mode: "off" };
  if (row.value === "all") return { mode: "all" };
  if (row.value.startsWith("pilot ")) {
    const guildIds = row.value
      .slice("pilot ".length)
      .split(/[,\s]+/)
      .map((item) => item.trim())
      .filter(Boolean);
    return { mode: "pilot", guildIds };
  }
  return { mode: "off" };
}

export function accessAllows(sqlite: SqliteDatabase, guildId: string): boolean {
  const access = readAccess(sqlite);
  if (access.mode === "all") return true;
  if (access.mode === "pilot") return access.guildIds.includes(guildId);
  return false;
}

export function requireAccess(sqlite: SqliteDatabase, guildId: string): void {
  if (!accessAllows(sqlite, guildId)) {
    throw new AppError("UNAVAILABLE", "Cargo runs are temporarily unavailable.", 503);
  }
}

export function accessOffAt(sqlite: SqliteDatabase, guildId: string): string | null {
  const row = sqlite.prepare("SELECT value FROM app_meta WHERE key = ?").get(`${OFF_PREFIX}${guildId}`) as { value: string } | undefined;
  return row?.value ?? null;
}

export function writeAccess(sqlite: SqliteDatabase, next: CargoAccess, now = nowIso()): CargoAccess {
  return withImmediate(sqlite, () => {
    const previous = readAccess(sqlite);
    const value = next.mode === "pilot" ? `pilot ${next.guildIds.join(" ")}` : next.mode;
    sqlite.prepare("INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(ACCESS_KEY, value);
    const previouslyOn = (guildId: string) =>
      previous.mode === "all" || (previous.mode === "pilot" && previous.guildIds.includes(guildId));
    const nowOn = (guildId: string) => next.mode === "all" || (next.mode === "pilot" && next.guildIds.includes(guildId));
    const guilds = sqlite.prepare("SELECT guild_id FROM guilds").all() as { guild_id: string }[];
    for (const guild of guilds) {
      if (previouslyOn(guild.guild_id) && !nowOn(guild.guild_id)) {
        sqlite
          .prepare("INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
          .run(`${OFF_PREFIX}${guild.guild_id}`, now);
      }
      if (!previouslyOn(guild.guild_id) && nowOn(guild.guild_id)) {
        sqlite.prepare("DELETE FROM app_meta WHERE key = ?").run(`${OFF_PREFIX}${guild.guild_id}`);
      }
    }
    return readAccess(sqlite);
  });
}

export function parseAccessArg(argv: string[]): CargoAccess {
  const mode = argv[0] ?? "";
  if (mode === "off") return { mode: "off" };
  if (mode === "all") return { mode: "all" };
  if (mode === "pilot") {
    const guildIds = argv.slice(1).filter((item) => /^[0-9]{17,20}$/.test(item));
    if (guildIds.length === 0) throw new Error("pilot needs at least one server id");
    return { mode: "pilot", guildIds };
  }
  throw new Error("Use cargo:access off | all | pilot <server ids>");
}
