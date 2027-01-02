import {
  DEFAULT_GUILD_SETTINGS,
  discordAvatarHash,
  parseGuildSettings,
  parseGuildSettingsPatch,
  snowflakeSchema,
  type GuildSettings,
  type MemberNameStyle,
} from "@corpbot/shared";
import { eq } from "drizzle-orm";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type { SqliteDatabase } from "../db/connection.js";
import { guildSettings, schema } from "../db/schema.js";
import { withImmediate } from "../db/tx.js";
import { AppError } from "../errors.js";
import { newId, nowIso } from "../ids.js";

export type Orm = BetterSQLite3Database<typeof schema>;

type GuildRow = { guild_id: string; status: "pending_setup" | "active" | "removed"; name: string | null };

export type DiscordProfile = {
  userId: string;
  username: string;
  globalName?: string | null;
  avatar?: string | null;
};

export type GuildNickname = {
  userId: string;
  nickname: string | null;
  guildAvatar?: string | null;
};

export type GuildAvatar = {
  userId: string;
  guildAvatar: string | null;
};

export type StoredMemberIdentity = {
  userId: string;
  name: string;
  username: string | null;
  avatar: string | null;
  guildAvatar: string | null;
};

export function createUniverse(sqlite: SqliteDatabase) {
  const orm: Orm = drizzle(sqlite, { schema });

  function requireGuildId(guildId: string): void {
    if (!snowflakeSchema.safeParse(guildId).success) {
      throw new AppError("INVALID", "That server isn't available.", 422);
    }
  }

  function getGuild(guildId: string): GuildRow | undefined {
    return sqlite.prepare("SELECT guild_id, status, name FROM guilds WHERE guild_id = ?").get(guildId) as GuildRow | undefined;
  }

  function settingsFromRow(row: typeof guildSettings.$inferSelect): GuildSettings {
    const parsed = parseGuildSettings({
      workEnabled: row.workEnabled,
      workMin: row.workMin,
      workMax: row.workMax,
      workCooldownSeconds: row.workCooldownSeconds,
      transfersEnabled: row.transfersEnabled,
      companiesEnabled: row.companiesEnabled,
      currencyName: row.currencyName,
      currencySymbol: row.currencySymbol,
      filingFee: row.filingFee,
      minStartingCapital: row.minStartingCapital,
      corporationCap: row.corporationCap,
      memberCap: row.memberCap,
      corporateRevenueRateBps: row.corporateRevenueRateBps,
      forumChannelId: row.forumChannelId,
      memberName: row.memberName as GuildSettings["memberName"],
      payCycle: row.payCycle,
    });
    if (!parsed.ok) throw new AppError("INVALID", parsed.message, 422);
    return parsed.value;
  }

  function getSettingsUnlocked(guildId: string): GuildSettings {
    const row = orm.select().from(guildSettings).where(eq(guildSettings.guildId, guildId)).get();
    if (!row) throw new AppError("NOT_FOUND", "This server is not set up.", 404);
    return settingsFromRow(row);
  }

  function ensureUniverseUnlocked(guildId: string, name?: string | null): { created: boolean } {
    requireGuildId(guildId);
    const existing = getGuild(guildId);
    const timestamp = nowIso();
    if (!existing) {
      sqlite
        .prepare("INSERT INTO guilds (guild_id, status, installed_at, removed_at, name) VALUES (?, 'pending_setup', ?, NULL, ?)")
        .run(guildId, timestamp, name ?? null);
      const defaults = DEFAULT_GUILD_SETTINGS;
      sqlite
        .prepare(
          `INSERT INTO guild_settings (
            guild_id, work_enabled, work_min, work_max, work_cooldown_seconds, transfers_enabled, companies_enabled,
            currency_name, currency_symbol, filing_fee, min_starting_capital, corporation_cap, member_cap,
            corporate_revenue_rate_bps, forum_channel_id, member_name, pay_cycle, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          guildId,
          defaults.workEnabled ? 1 : 0,
          defaults.workMin,
          defaults.workMax,
          defaults.workCooldownSeconds,
          defaults.transfersEnabled ? 1 : 0,
          defaults.companiesEnabled ? 1 : 0,
          defaults.currencyName,
          defaults.currencySymbol,
          defaults.filingFee,
          defaults.minStartingCapital,
          defaults.corporationCap,
          defaults.memberCap,
          defaults.corporateRevenueRateBps,
          defaults.forumChannelId,
          defaults.memberName,
          defaults.payCycle,
          timestamp,
        );
      sqlite
        .prepare("INSERT INTO payroll_cursors (guild_id, last_period) VALUES (?, ?) ON CONFLICT(guild_id) DO NOTHING")
        .run(guildId, timestamp.slice(0, 10));
      const insertAccount = sqlite.prepare(
        "INSERT INTO accounts (guild_id, id, kind, owner_user_id, owner_company_id, balance) VALUES (?, ?, ?, NULL, NULL, 0)",
      );
      insertAccount.run(guildId, "sys_issue", "system_issuance");
      insertAccount.run(guildId, "sys_sink", "system_sink");
      return { created: true };
    }
    if (existing.status === "removed") {
      sqlite
        .prepare("UPDATE guilds SET status = 'active', removed_at = NULL, name = COALESCE(?, name) WHERE guild_id = ?")
        .run(name ?? null, guildId);
    } else if (name) {
      sqlite.prepare("UPDATE guilds SET name = ? WHERE guild_id = ?").run(name, guildId);
    }
    return { created: false };
  }

  function ensureMembershipUnlocked(guildId: string, userId: string): void {
    if (!snowflakeSchema.safeParse(userId).success) {
      throw new AppError("INVALID", "That account isn't available.", 422);
    }
    const timestamp = nowIso();
    sqlite
      .prepare(
        `INSERT INTO discord_users (user_id, username, global_name, updated_at)
         VALUES (?, ?, NULL, ?)
         ON CONFLICT(user_id) DO NOTHING`,
      )
      .run(userId, userId, timestamp);
    sqlite
      .prepare(
        `INSERT INTO universe_members (guild_id, user_id, created_at) VALUES (?, ?, ?)
         ON CONFLICT(guild_id, user_id) DO NOTHING`,
      )
      .run(guildId, userId, timestamp);
    sqlite
      .prepare(
        `INSERT INTO accounts (guild_id, id, kind, owner_user_id, owner_company_id, balance)
         VALUES (?, ?, 'user_wallet', ?, NULL, 0)
         ON CONFLICT(guild_id, id) DO NOTHING`,
      )
      .run(guildId, walletId(userId), userId);
  }

  function ensurePersonUnlocked(guildId: string, userId: string, username: string, globalName?: string | null): void {
    if (!snowflakeSchema.safeParse(userId).success) {
      throw new AppError("INVALID", "That account isn't available.", 422);
    }
    const timestamp = nowIso();
    sqlite
      .prepare(
        `INSERT INTO discord_users (user_id, username, global_name, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           username = excluded.username,
           global_name = excluded.global_name,
           updated_at = excluded.updated_at`,
      )
      .run(userId, username, globalName ?? null, timestamp);
    sqlite
      .prepare(
        `INSERT INTO universe_members (guild_id, user_id, created_at) VALUES (?, ?, ?)
         ON CONFLICT(guild_id, user_id) DO NOTHING`,
      )
      .run(guildId, userId, timestamp);
    sqlite
      .prepare(
        `INSERT INTO accounts (guild_id, id, kind, owner_user_id, owner_company_id, balance)
         VALUES (?, ?, 'user_wallet', ?, NULL, 0)
         ON CONFLICT(guild_id, id) DO NOTHING`,
      )
      .run(guildId, walletId(userId), userId);
  }

  function rememberUsers(users: DiscordProfile[]): void {
    const statement = sqlite.prepare(
      `INSERT INTO discord_users (user_id, username, global_name, avatar, updated_at, profile_refreshed_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         username = CASE WHEN ? = 1 THEN excluded.username ELSE discord_users.username END,
         global_name = CASE WHEN ? = 1 THEN excluded.global_name ELSE discord_users.global_name END,
         avatar = CASE WHEN ? = 1 THEN excluded.avatar ELSE discord_users.avatar END,
         updated_at = excluded.updated_at,
         profile_refreshed_at = excluded.profile_refreshed_at`,
    );
    const timestamp = nowIso();
    const write = sqlite.transaction((rows: DiscordProfile[]) => {
      for (const user of rows) {
        if (!snowflakeSchema.safeParse(user.userId).success) continue;
        const usernameKnown = typeof user.username === "string" && user.username.trim().length > 0;
        const username = usernameKnown ? user.username.trim().slice(0, 64) : "Member";
        const globalNameKnown = user.globalName !== undefined;
        const globalName = globalNameKnown ? user.globalName?.trim().slice(0, 64) || null : null;
        const avatarKnown = user.avatar !== undefined;
        if (!usernameKnown && !globalNameKnown && !avatarKnown) continue;
        statement.run(
          user.userId,
          username,
          globalName,
          avatarKnown ? (discordAvatarHash(user.avatar) ?? "") : null,
          timestamp,
          timestamp,
          usernameKnown ? 1 : 0,
          globalNameKnown ? 1 : 0,
          avatarKnown ? 1 : 0,
        );
      }
    });
    write(users);
  }

  function unknownAvatarIds(userIds: string[]): string[] {
    const ids = [...new Set(userIds)].filter((userId) => snowflakeSchema.safeParse(userId).success).slice(0, 50);
    if (ids.length === 0) return [];
    const rows = sqlite
      .prepare(`SELECT user_id, avatar FROM discord_users WHERE user_id IN (${ids.map(() => "?").join(",")})`)
      .all(...ids) as { user_id: string; avatar: string | null }[];
    const stored = new Map(rows.map((row) => [row.user_id, row.avatar]));
    return ids.filter((userId) => !stored.has(userId) || stored.get(userId) === null);
  }

  function rememberNicknames(guildId: string, rows: GuildNickname[]): void {
    if (!snowflakeSchema.safeParse(guildId).success) return;
    const timestamp = nowIso();
    const statement = sqlite.prepare(
      "UPDATE universe_members SET nickname = ?, identity_refreshed_at = ?, identity_retry_at = NULL, identity_fail_count = 0 WHERE guild_id = ? AND user_id = ?",
    );
    const write = sqlite.transaction((items: GuildNickname[]) => {
      for (const row of items) {
        if (!snowflakeSchema.safeParse(row.userId).success) continue;
        statement.run(cleanNickname(row.nickname), timestamp, guildId, row.userId);
      }
    });
    write(rows);
    rememberGuildAvatars(
      guildId,
      rows.filter((row) => row.guildAvatar !== undefined).map((row) => ({ userId: row.userId, guildAvatar: row.guildAvatar ?? null })),
    );
  }

  function rememberGuildAvatars(guildId: string, rows: GuildAvatar[]): void {
    if (!snowflakeSchema.safeParse(guildId).success) return;
    const timestamp = nowIso();
    const statement = sqlite.prepare(
      "UPDATE universe_members SET guild_avatar = ?, identity_refreshed_at = ?, identity_retry_at = NULL, identity_fail_count = 0 WHERE guild_id = ? AND user_id = ?",
    );
    const write = sqlite.transaction((items: GuildAvatar[]) => {
      for (const row of items) {
        if (!snowflakeSchema.safeParse(row.userId).success) continue;
        statement.run(discordAvatarHash(row.guildAvatar) ?? "", timestamp, guildId, row.userId);
      }
    });
    write(rows);
  }

  return {
    orm,
    getGuild,
    getSettingsUnlocked,
    ensureUniverseUnlocked,
    ensurePersonUnlocked,
    ensureMembershipUnlocked,
    rememberUsers,
    rememberNicknames,
    rememberGuildAvatars,
    unknownAvatarIds,
    ensureUniverse(guildId: string, name?: string | null) {
      return withImmediate(sqlite, () => ensureUniverseUnlocked(guildId, name));
    },
    getSettings(guildId: string) {
      requireGuildId(guildId);
      return getSettingsUnlocked(guildId);
    },
    markRemoved(guildId: string) {
      requireGuildId(guildId);
      sqlite
        .prepare("UPDATE guilds SET status = 'removed', removed_at = ? WHERE guild_id = ? AND status <> 'removed'")
        .run(nowIso(), guildId);
    },
    updateSettings(guildId: string, actorUserId: string, patch: unknown): GuildSettings {
      requireGuildId(guildId);
      return withImmediate(sqlite, () => {
        const guild = getGuild(guildId);
        if (!guild) throw new AppError("NOT_FOUND", "CorpBot is not in this server.", 404);
        if (guild.status === "removed") throw new AppError("FORBIDDEN", "CorpBot is not active in this server.", 403);
        const current = getSettingsUnlocked(guildId);
        const parsed = parseGuildSettingsPatch(current, patch);
        if (!parsed.ok) throw new AppError("INVALID", parsed.message, 422);
        const next = parsed.value;
        const timestamp = nowIso();
        sqlite
          .prepare(
            `UPDATE guild_settings SET
              work_enabled = ?, work_min = ?, work_max = ?, work_cooldown_seconds = ?,
              transfers_enabled = ?, companies_enabled = ?, currency_name = ?, currency_symbol = ?,
              filing_fee = ?, min_starting_capital = ?, corporation_cap = ?, member_cap = ?, corporate_revenue_rate_bps = ?,
              forum_channel_id = ?, member_name = ?, pay_cycle = ?, updated_at = ?
             WHERE guild_id = ?`,
          )
          .run(
            next.workEnabled ? 1 : 0,
            next.workMin,
            next.workMax,
            next.workCooldownSeconds,
            next.transfersEnabled ? 1 : 0,
            next.companiesEnabled ? 1 : 0,
            next.currencyName,
            next.currencySymbol,
            next.filingFee,
            next.minStartingCapital,
            next.corporationCap,
            next.memberCap,
            next.corporateRevenueRateBps,
            next.forumChannelId,
            next.memberName,
            next.payCycle,
            timestamp,
            guildId,
          );
        sqlite.prepare("UPDATE guilds SET status = 'active' WHERE guild_id = ? AND status = 'pending_setup'").run(guildId);
        sqlite
          .prepare(
            `INSERT INTO audit_events (guild_id, id, actor_user_id, action, subject_type, subject_id, detail_json, created_at)
             VALUES (?, ?, ?, 'settings.update', 'guild_settings', ?, ?, ?)`,
          )
          .run(guildId, newId("a"), actorUserId, guildId, JSON.stringify({ before: current, after: next }), timestamp);
        return next;
      });
    },
  };
}

export type UniverseDomain = ReturnType<typeof createUniverse>;

export function walletId(userId: string): string {
  return `w${userId}`;
}

type StoredName = { username: string | null; global_name: string | null; nickname: string | null };

export function displayUser(sqlite: SqliteDatabase, userId: string, scope?: { guildId: string; style?: MemberNameStyle }): string {
  const style = scope?.style ?? (scope ? storedMemberName(sqlite, scope.guildId) : "display_name");
  const row = scope
    ? (sqlite
        .prepare(
          `SELECT u.username AS username, u.global_name AS global_name, m.nickname AS nickname
           FROM discord_users u
           LEFT JOIN universe_members m ON m.user_id = u.user_id AND m.guild_id = ?
           WHERE u.user_id = ?`,
        )
        .get(scope.guildId, userId) as StoredName | undefined)
    : (sqlite.prepare("SELECT username, global_name, NULL AS nickname FROM discord_users WHERE user_id = ?").get(userId) as StoredName | undefined);
  return formatStoredName(row, style);
}

export function readMemberIdentity(sqlite: SqliteDatabase, userId: string, guildId: string): StoredMemberIdentity {
  return createMemberIdentityLookup(sqlite, guildId).get(userId);
}

export function readMemberIdentities(sqlite: SqliteDatabase, guildId: string, userIds: string[]): Map<string, StoredMemberIdentity> {
  const lookup = createMemberIdentityLookup(sqlite, guildId);
  lookup.preload(userIds);
  const identities = new Map<string, StoredMemberIdentity>();
  for (const userId of userIds) identities.set(userId, lookup.get(userId));
  return identities;
}

export type MemberIdentityLookup = {
  get(userId: string): StoredMemberIdentity;
  preload(userIds: Array<string | null | undefined>): void;
};

export function createMemberIdentityLookup(sqlite: SqliteDatabase, guildId: string): MemberIdentityLookup {
  const cache = new Map<string, StoredMemberIdentity>();
  let style: MemberNameStyle | null = null;

  function memberStyle(): MemberNameStyle {
    if (!style) style = storedMemberName(sqlite, guildId);
    return style;
  }

  function fallback(userId: string): StoredMemberIdentity {
    return { userId, name: "Member", username: null, avatar: null, guildAvatar: null };
  }

  function store(userId: string, row: IdentityRow | undefined): StoredMemberIdentity {
    const username = row?.username?.trim() || "";
    const identity: StoredMemberIdentity = {
      userId,
      name: formatStoredName(row, memberStyle()),
      username: username && username !== userId ? username : null,
      avatar: discordAvatarHash(row?.avatar),
      guildAvatar: discordAvatarHash(row?.guild_avatar),
    };
    cache.set(userId, identity);
    return identity;
  }

  function preload(userIds: Array<string | null | undefined>): void {
    const missing = [...new Set(userIds.filter((userId): userId is string => Boolean(userId && snowflakeSchema.safeParse(userId).success && !cache.has(userId))))];
    for (let index = 0; index < missing.length; index += 200) {
      const chunk = missing.slice(index, index + 200);
      const rows = sqlite
        .prepare(
          `SELECT u.user_id AS user_id, u.username AS username, u.global_name AS global_name, u.avatar AS avatar,
                  m.nickname AS nickname, m.guild_avatar AS guild_avatar
           FROM discord_users u
           LEFT JOIN universe_members m ON m.user_id = u.user_id AND m.guild_id = ?
           WHERE u.user_id IN (${chunk.map(() => "?").join(",")})`,
        )
        .all(guildId, ...chunk) as Array<IdentityRow & { user_id: string }>;
      const found = new Set(rows.map((row) => row.user_id));
      for (const row of rows) store(row.user_id, row);
      for (const userId of chunk) {
        if (!found.has(userId)) cache.set(userId, fallback(userId));
      }
    }
  }

  return {
    preload,
    get(userId: string) {
      const cached = cache.get(userId);
      if (cached) return cached;
      if (!snowflakeSchema.safeParse(userId).success) return fallback(userId);
      preload([userId]);
      return cache.get(userId) ?? fallback(userId);
    },
  };
}

type IdentityRow = {
  username: string | null;
  global_name: string | null;
  nickname: string | null;
  avatar: string | null;
  guild_avatar: string | null;
};

function storedMemberName(sqlite: SqliteDatabase, guildId: string): MemberNameStyle {
  const row = sqlite.prepare("SELECT member_name FROM guild_settings WHERE guild_id = ?").get(guildId) as { member_name: string } | undefined;
  if (row?.member_name === "nickname" || row?.member_name === "username") return row.member_name;
  return "display_name";
}

function formatStoredName(row: StoredName | undefined, style: MemberNameStyle): string {
  const username = row?.username?.trim() || "";
  const displayName = row?.global_name?.trim() || "";
  const nickname = row?.nickname?.trim() || "";
  if (style === "username") return username || "Member";
  if (style === "nickname") return nickname || displayName || username || "Member";
  return displayName || username || "Member";
}

function cleanNickname(value: string | null): string | null {
  const trimmed = value?.trim().slice(0, 32) ?? "";
  return trimmed || null;
}
