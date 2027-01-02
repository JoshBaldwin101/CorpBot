import { canEditGuildSettings, canManageGuild, discordAvatarHash, snowflakeSchema } from "@corpbot/shared";
import type { SqliteDatabase } from "../db/connection.js";
import { AppError } from "../errors.js";
import { nowIso } from "../ids.js";
import type { UniverseDomain } from "./universe.js";

export type SessionGuild = {
  id: string;
  name: string;
  icon: string | null;
  owner: boolean;
  permissions: string;
};

export type SessionView = {
  tokenHash: string;
  userId: string;
  username: string;
  globalName: string | null;
  avatar: string | null;
  expiresAt: string;
  guilds: SessionGuild[];
};

type SessionRow = {
  token_hash: string;
  user_id: string;
  username: string | null;
  global_name: string | null;
  avatar: string | null;
  expires_at: string;
  revoked_at: string | null;
  guilds_json: string;
};

export function createSessions(sqlite: SqliteDatabase, universe: UniverseDomain) {
  function parseGuilds(json: string): SessionGuild[] {
    const parsed = JSON.parse(json) as SessionGuild[];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((guild) => snowflakeSchema.safeParse(guild.id).success).slice(0, 200);
  }

  function toView(row: SessionRow): SessionView {
    return {
      tokenHash: row.token_hash,
      userId: row.user_id,
      username: row.username ?? "Member",
      globalName: row.global_name,
      avatar: row.avatar,
      expiresAt: row.expires_at,
      guilds: parseGuilds(row.guilds_json),
    };
  }

  return {
    create(input: {
      tokenHash: string;
      userId: string;
      username: string;
      globalName: string | null;
      avatar?: string | null;
      expiresAt: string;
      guilds: SessionGuild[];
    }): SessionView {
      if (!/^[a-f0-9]{64}$/.test(input.tokenHash)) throw new AppError("INVALID", "Sign in again.", 422);
      if (!snowflakeSchema.safeParse(input.userId).success) throw new AppError("INVALID", "Sign in again.", 422);
      const guilds = input.guilds.filter((guild) => snowflakeSchema.safeParse(guild.id).success).slice(0, 200);
      const timestamp = nowIso();
      const avatarKnown = input.avatar !== undefined;
      sqlite
        .prepare(
          `INSERT INTO discord_users (user_id, username, global_name, avatar, updated_at, profile_refreshed_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET
             username = excluded.username,
             global_name = excluded.global_name,
             avatar = CASE WHEN ? = 1 THEN excluded.avatar ELSE discord_users.avatar END,
             updated_at = excluded.updated_at,
             profile_refreshed_at = excluded.profile_refreshed_at`,
        )
        .run(
          input.userId,
          input.username,
          input.globalName,
          avatarKnown ? (discordAvatarHash(input.avatar) ?? "") : null,
          timestamp,
          timestamp,
          avatarKnown ? 1 : 0,
        );
      sqlite
        .prepare(
          `INSERT INTO web_sessions (token_hash, user_id, issued_at, expires_at, revoked_at, username, global_name, avatar, guilds_json)
           VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
        )
        .run(input.tokenHash, input.userId, timestamp, input.expiresAt, input.username, input.globalName, input.avatar ?? null, JSON.stringify(guilds));
      return {
        tokenHash: input.tokenHash,
        userId: input.userId,
        username: input.username,
        globalName: input.globalName,
        avatar: input.avatar ?? null,
        expiresAt: input.expiresAt,
        guilds,
      };
    },
    resolve(tokenHash: string, now = new Date()): SessionView | undefined {
      const row = sqlite.prepare("SELECT * FROM web_sessions WHERE token_hash = ?").get(tokenHash) as SessionRow | undefined;
      if (!row || row.revoked_at) return undefined;
      if (Date.parse(row.expires_at) <= now.getTime()) return undefined;
      return toView(row);
    },
    revoke(tokenHash: string): void {
      sqlite
        .prepare("UPDATE web_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL")
        .run(nowIso(), tokenHash);
    },
    visibleGuilds(session: SessionView) {
      return session.guilds.map((guild) => {
        const row = universe.getGuild(guild.id);
        const installed = Boolean(row && row.status !== "removed");
        return {
          id: guild.id,
          name: row?.name || guild.name,
          icon: guild.icon,
          canManage: canManageGuild(guild.owner, guild.permissions),
          canEditSettings: canEditGuildSettings(guild.owner, guild.permissions),
          botInstalled: installed,
          status: row?.status ?? "not_installed",
          cargoVisible: false,
        };
      });
    },
  };
}

export type SessionsDomain = ReturnType<typeof createSessions>;
