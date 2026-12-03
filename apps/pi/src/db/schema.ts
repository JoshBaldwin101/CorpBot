import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const guildSettings = sqliteTable("guild_settings", {
  guildId: text("guild_id").primaryKey(),
  workEnabled: integer("work_enabled", { mode: "boolean" }).notNull(),
  workMin: integer("work_min").notNull(),
  workMax: integer("work_max").notNull(),
  workCooldownSeconds: integer("work_cooldown_seconds").notNull(),
  transfersEnabled: integer("transfers_enabled", { mode: "boolean" }).notNull(),
  companiesEnabled: integer("companies_enabled", { mode: "boolean" }).notNull(),
  currencyName: text("currency_name").notNull(),
  currencySymbol: text("currency_symbol").notNull(),
  filingFee: integer("filing_fee").notNull(),
  minStartingCapital: integer("min_starting_capital").notNull(),
  corporationCap: integer("corporation_cap").notNull(),
  memberCap: integer("member_cap").notNull(),
  corporateRevenueRateBps: integer("corporate_revenue_rate_bps").notNull(),
  forumChannelId: text("forum_channel_id"),
  memberName: text("member_name").notNull(),
  payCycle: text("pay_cycle").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const schema = { guildSettings };
