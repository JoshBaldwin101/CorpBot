import { DEFAULT_GUILD_SETTINGS } from "@corpbot/shared";
import type { SqliteDatabase } from "../db/connection.js";
import { AppError } from "../errors.js";
import { createCompanies } from "./companies.js";
import { createEconomy } from "./economy.js";
import { createSessions, type SessionView } from "./sessions.js";
import { createUniverse } from "./universe.js";

export function createServices(sqlite: SqliteDatabase) {
  const universe = createUniverse(sqlite);
  const economy = createEconomy(sqlite, universe);
  const companies = createCompanies(sqlite, universe);
  const sessions = createSessions(sqlite, universe);

  function requireKnownGuild(session: SessionView, guildId: string) {
    const known = session.guilds.find((guild) => guild.id === guildId);
    if (!known) throw new AppError("FORBIDDEN", "That server is not available to this session.", 403);
    return known;
  }

  return {
    universe,
    economy,
    companies,
    sessions,
    overview(session: SessionView, guildId: string) {
      const known = requireKnownGuild(session, guildId);
      const guild = universe.getGuild(guildId);
      const installed = Boolean(guild && guild.status !== "removed");
      const settings = installed ? universe.getSettings(guildId) : DEFAULT_GUILD_SETTINGS;
      const wallet = installed
        ? (sqlite.prepare("SELECT balance FROM accounts WHERE guild_id = ? AND owner_user_id = ? AND kind = 'user_wallet'").get(guildId, session.userId) as
            | { balance: number }
            | undefined)
        : undefined;
      return {
        guildId,
        guildName: guild?.name || known.name,
        status: guild?.status ?? "not_installed",
        botInstalled: installed,
        canManage: sessions.visibleGuilds(session).find((item) => item.id === guildId)?.canManage ?? false,
        balance: installed ? (wallet?.balance ?? 0) : null,
        currencyName: settings.currencyName,
        currencySymbol: settings.currencySymbol,
        transactions: installed ? economy.history(guildId, session.userId, 12) : [],
      };
    },
    transactions(session: SessionView, guildId: string, limit?: number) {
      requireKnownGuild(session, guildId);
      const guild = universe.getGuild(guildId);
      if (!guild || guild.status === "removed") return [];
      return economy.history(guildId, session.userId, limit ?? 20);
    },
  };
}

export type Services = ReturnType<typeof createServices>;
