import { REST, Routes } from "discord.js";
import type { SqliteDatabase } from "../db/connection.js";
import { accessAllows } from "../domains/cargo/access.js";
import type { CargoSettingsDomain } from "../domains/cargo/settings.js";
import { cargoCommandDefinition, cargoCommandHash } from "../bot/cargo-definition.js";

export function cargoCommandWanted(sqlite: SqliteDatabase, settings: CargoSettingsDomain, guildId: string): boolean {
  const row = settings.get(guildId);
  if (row.enabled) return true;
  const unfinished = sqlite
    .prepare("SELECT 1 AS ok FROM cargo_runs WHERE guild_id = ? AND state IN ('active', 'paused', 'ended', 'submitted') LIMIT 1")
    .get(guildId);
  return Boolean(unfinished);
}

export type CommandRest = {
  post: (route: string, options: { body: unknown }) => Promise<{ id: string }>;
  delete: (route: string) => Promise<unknown>;
  get?: (route: string) => Promise<unknown>;
};

export function createCommandSync(
  sqlite: SqliteDatabase,
  settings: CargoSettingsDomain,
  token: string,
  clientId: string,
  restClient?: CommandRest,
) {
  const rest = restClient ?? (new REST({ version: "10" }).setToken(token) as unknown as CommandRest);

  async function commandMissing(guildId: string, commandId: string): Promise<boolean> {
    if (!rest.get) return false;
    try {
      await rest.get(Routes.applicationGuildCommand(clientId, guildId, commandId));
      return false;
    } catch (error) {
      const code = typeof error === "object" && error && "code" in error ? Number(error.code) : 0;
      return code === 10063;
    }
  }

  async function syncGuild(guildId: string): Promise<void> {
    if (!accessAllows(sqlite, guildId)) return;
    const wanted = cargoCommandWanted(sqlite, settings, guildId);
    const current = settings.get(guildId);
    const hash = cargoCommandHash();
    if (wanted && current.commandId && current.commandHash === hash) {
      if (!(await commandMissing(guildId, current.commandId))) return;
      settings.saveCommand(guildId, null, null);
    }
    if (!wanted && !current.commandId) return;
    try {
      if (wanted) {
        const latest = settings.get(guildId);
        if (latest.commandId && latest.commandHash !== hash) {
          await rest.delete(Routes.applicationGuildCommand(clientId, guildId, latest.commandId)).catch((error: unknown) => {
            const code = typeof error === "object" && error && "code" in error ? Number(error.code) : 0;
            if (code !== 10063) throw error;
          });
        }
        const created = await rest.post(Routes.applicationGuildCommands(clientId, guildId), { body: cargoCommandDefinition });
        settings.saveCommand(guildId, created.id, hash);
      } else if (current.commandId) {
        await rest.delete(Routes.applicationGuildCommand(clientId, guildId, current.commandId)).catch((error: unknown) => {
          const code = typeof error === "object" && error && "code" in error ? Number(error.code) : 0;
          if (code !== 10063) throw error;
        });
        settings.saveCommand(guildId, null, null);
      }
    } catch (error) {
      console.error("cargo command sync failed", error instanceof Error ? error.message : "error");
    }
  }

  async function sweep(): Promise<void> {
    const guilds = sqlite.prepare("SELECT guild_id FROM cargo_settings").all() as { guild_id: string }[];
    for (const guild of guilds) await syncGuild(guild.guild_id);
  }

  return { syncGuild, sweep };
}
