import { z } from "zod";
import { OVERVIEW_RANGES } from "./ranges.js";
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
    avatar: z.string().nullable(),
  }),
});

export const guildSummarySchema = z.object({
  id: snowflakeSchema,
  name: z.string(),
  icon: z.string().nullable(),
  canManage: z.boolean(),
  canEditSettings: z.boolean(),
  botInstalled: z.boolean(),
  status: z.enum(["pending_setup", "active", "removed", "not_installed"]),
  cargoVisible: z.boolean().default(false),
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

export const corporationItemSchema = z.object({
  companyId: z.string().min(1),
  name: z.string(),
  isCeo: z.boolean(),
  shares: z.number().int().nonnegative(),
  issuedShares: z.number().int().nonnegative().nullable(),
});

export const corporationsSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("ok"),
    items: z.array(corporationItemSchema),
    total: z.number().int().nonnegative(),
  }),
  z.object({
    status: z.literal("error"),
  }),
]);

export const overviewSchema = z.object({
  guildId: snowflakeSchema,
  guildName: z.string(),
  status: z.enum(["pending_setup", "active", "removed", "not_installed"]),
  botInstalled: z.boolean(),
  canManage: z.boolean(),
  canEditSettings: z.boolean(),
  balance: z.number().int().nullable(),
  currencyName: z.string(),
  currencySymbol: z.string(),
  transactions: z.array(transactionSchema),
  basis: z.literal("cash"),
  asOf: z.string().datetime(),
  moneyUnit: z.enum(["usd", "custom"]),
  features: z.object({ companiesEnabled: z.boolean() }),
  corporations: corporationsSchema,
  availableCash: z.number().int().nullable(),
});

export const overviewHistorySchema = z.object({
  guildId: snowflakeSchema,
  range: z.enum(OVERVIEW_RANGES),
  period: z.object({
    start: z.string().datetime().nullable(),
    end: z.string().datetime(),
    label: z.string(),
    detail: z.string(),
  }),
  basis: z.literal("cash"),
  asOf: z.string().datetime(),
  moneyUnit: z.enum(["usd", "custom"]),
  currencySymbol: z.string(),
  opening: z.number().int().nullable(),
  closing: z.number().int().nullable(),
  change: z.number().int().nullable(),
  changePercent: z.number().nullable(),
  coverage: z.enum(["complete", "partial", "none"]),
  points: z.array(z.object({ at: z.string().datetime(), value: z.number().int() })),
  breakdown: z.array(z.object({ key: z.string(), label: z.string(), amount: z.number().int() })),
});

export const settingsResponseSchema = z.object({
  guildId: snowflakeSchema,
  status: z.enum(["pending_setup", "active", "removed"]),
  settings: guildSettingsSchema,
});

const avatarHashSchema = z
  .string()
  .regex(/^(a_)?[0-9a-f]{32}$/i)
  .nullable();

export const memberIdentitySchema = z.object({
  userId: snowflakeSchema,
  name: z.string(),
  username: z.string().nullable().optional(),
  avatar: avatarHashSchema.optional(),
  guildAvatar: avatarHashSchema.optional(),
});

export const companyMemberSchema = z.object({
  userId: snowflakeSchema,
  name: z.string(),
  joinedAt: z.string(),
  avatar: avatarHashSchema,
  username: z.string().nullable().optional(),
  guildAvatar: avatarHashSchema.optional(),
  wage: z.number().int().nonnegative().nullable(),
});

export const companyPendingOfferSchema = z.object({
  id: z.string().regex(/^o[0-9a-f]{24}$/),
  recipientUserId: snowflakeSchema,
  name: z.string(),
  avatar: avatarHashSchema,
  username: z.string().nullable().optional(),
  guildAvatar: avatarHashSchema.optional(),
  wage: z.number().int().nonnegative(),
  expiresAt: z.string(),
});

export const shareHoldingSchema = z.object({
  holderType: z.enum(["user", "company"]),
  holderId: z.string(),
  holderName: z.string(),
  avatar: avatarHashSchema.default(null),
  username: z.string().nullable().optional(),
  guildAvatar: avatarHashSchema.optional(),
  shares: z.number().int().nonnegative(),
});

export const publicationStateSchema = z.enum([
  "not_published",
  "pending",
  "publishing",
  "published",
  "reconciling",
  "repair_required",
]);

export const companyListItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  ceoUserId: snowflakeSchema.nullable(),
  ceoName: z.string(),
  treasury: z.number().int(),
  memberCount: z.number().int().nonnegative(),
  joined: z.boolean(),
  isCeo: z.boolean(),
  founderShares: z.number().int().nonnegative(),
  intro: z.string().default(""),
  logoVersion: z.string().nullable().default(null),
  threadUrl: z.string().nullable().default(null),
  publicationState: publicationStateSchema.nullable().default(null),
  publicationError: z.string().nullable().default(null),
  listingStatus: z.enum(["private", "public"]).default("private"),
  succession: z
    .object({
      inProgress: z.boolean(),
      publicOutcome: z.string().nullable(),
    })
    .optional(),
  capabilities: z
    .object({
      governance: z.object({
        state: z.enum(["dark", "active", "paused"]),
        canMutate: z.boolean(),
      }),
    })
    .optional(),
});

export const companyListSchema = z.object({
  moneyUnit: z.enum(["usd", "custom"]),
  currencySymbol: z.string(),
  companies: z.array(companyListItemSchema),
});

export const forumListSchema = z.object({
  forums: z.array(
    z.object({
      id: snowflakeSchema,
      name: z.string(),
      suitable: z.boolean(),
      reason: z.string().nullable(),
    }),
  ),
});

export const publicationListSchema = z.object({
  publications: z.array(
    z.object({
      companyId: z.string(),
      name: z.string(),
      state: publicationStateSchema,
      threadUrl: z.string().nullable(),
      errorMessage: z.string().nullable(),
    }),
  ),
});

export const companyDetailSchema = companyListItemSchema.extend({
  founderUserId: snowflakeSchema,
  founderName: z.string(),
  ceoUsername: z.string().nullable().optional(),
  ceoAvatar: avatarHashSchema.optional(),
  ceoGuildAvatar: avatarHashSchema.optional(),
  issuedShares: z.number().int().nonnegative(),
  corporateEfficiency: z.number().min(0).max(1),
  members: z.array(companyMemberSchema),
  pendingOffers: z.array(companyPendingOfferSchema).default([]),
  holdings: z.array(shareHoldingSchema),
  moneyUnit: z.enum(["usd", "custom"]),
  currencySymbol: z.string(),
});

export const transactionListSchema = z.object({
  transactions: z.array(transactionSchema),
});

export const publicConfigSchema = z.object({
  inviteUrl: z.string().nullable(),
  origin: z.string(),
  privacyContact: z.string().nullable().optional(),
});

export const healthSchema = z.object({
  ok: z.boolean(),
  upstream: z.enum(["up", "down", "unconfigured"]),
});

export type GuildSummary = z.infer<typeof guildSummarySchema>;
export type Overview = z.infer<typeof overviewSchema>;
export type OverviewHistory = z.infer<typeof overviewHistorySchema>;
export type CorporationItem = z.infer<typeof corporationItemSchema>;
export type SettingsResponse = z.infer<typeof settingsResponseSchema>;
export type CompanyListItem = z.infer<typeof companyListItemSchema>;
export type CompanyDetail = z.infer<typeof companyDetailSchema>;
export type MemberIdentity = z.infer<typeof memberIdentitySchema>;
export type LedgerTransactionView = z.infer<typeof transactionSchema>;
export type PublicConfig = z.infer<typeof publicConfigSchema>;
export type Me = z.infer<typeof meSchema>;
