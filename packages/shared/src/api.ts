import { z } from "zod";
import { guildSettingsSchema, snowflakeSchema } from "./settings.js";

export const apiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
  }),
});

export type ApiErrorBody = z.infer<typeof apiErrorSchema>;

export const meSchema = z.object({
  user: z.object({
    id: snowflakeSchema,
    username: z.string(),
    globalName: z.string().nullable(),
  }),
});

export const guildSummarySchema = z.object({
  id: snowflakeSchema,
  name: z.string(),
  icon: z.string().nullable(),
  canManage: z.boolean(),
  botInstalled: z.boolean(),
  status: z.enum(["pending_setup", "active", "removed", "not_installed"]),
});

export const guildListSchema = z.object({
  guilds: z.array(guildSummarySchema),
});

export const transactionSchema = z.object({
  id: z.string(),
  at: z.string(),
  delta: z.number().int(),
  label: z.string(),
});

export const overviewSchema = z.object({
  guildId: snowflakeSchema,
  guildName: z.string(),
  status: z.enum(["pending_setup", "active", "removed", "not_installed"]),
  botInstalled: z.boolean(),
  canManage: z.boolean(),
  balance: z.number().int().nullable(),
  currencyName: z.string(),
  currencySymbol: z.string(),
  transactions: z.array(transactionSchema),
});

export const settingsResponseSchema = z.object({
  guildId: snowflakeSchema,
  status: z.enum(["pending_setup", "active", "removed"]),
  settings: guildSettingsSchema,
});

export const companyMemberSchema = z.object({
  userId: snowflakeSchema,
  name: z.string(),
  joinedAt: z.string(),
});

export const shareHoldingSchema = z.object({
  holderType: z.enum(["user", "company"]),
  holderId: z.string(),
  holderName: z.string(),
  shares: z.number().int().nonnegative(),
});

export const companyListItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  ceoUserId: snowflakeSchema,
  ceoName: z.string(),
  treasury: z.number().int(),
  memberCount: z.number().int().nonnegative(),
  joined: z.boolean(),
  isCeo: z.boolean(),
  founderShares: z.number().int().nonnegative(),
});

export const companyListSchema = z.object({
  companies: z.array(companyListItemSchema),
});

export const companyDetailSchema = companyListItemSchema.extend({
  founderUserId: snowflakeSchema,
  founderName: z.string(),
  issuedShares: z.number().int().nonnegative(),
  members: z.array(companyMemberSchema),
  holdings: z.array(shareHoldingSchema),
});

export const transactionListSchema = z.object({
  transactions: z.array(transactionSchema),
});

export const publicConfigSchema = z.object({
  inviteUrl: z.string().nullable(),
  origin: z.string(),
});

export const healthSchema = z.object({
  ok: z.boolean(),
  upstream: z.enum(["up", "down", "unconfigured"]),
});

export type GuildSummary = z.infer<typeof guildSummarySchema>;
export type Overview = z.infer<typeof overviewSchema>;
export type SettingsResponse = z.infer<typeof settingsResponseSchema>;
export type CompanyListItem = z.infer<typeof companyListItemSchema>;
export type CompanyDetail = z.infer<typeof companyDetailSchema>;
export type LedgerTransactionView = z.infer<typeof transactionSchema>;
export type PublicConfig = z.infer<typeof publicConfigSchema>;
export type Me = z.infer<typeof meSchema>;
