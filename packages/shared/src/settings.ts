import { z } from "zod";

export const MAX_MONEY = Number.MAX_SAFE_INTEGER;

export const snowflakeSchema = z.string().regex(/^[0-9]{17,20}$/);

export const memberNameSchema = z.enum(["display_name", "nickname", "username"], {
  errorMap: () => ({ message: "Choose a display name, a server nickname, or a username." }),
});

export const payCycleSchema = z.enum(["daily"], {
  errorMap: () => ({ message: "Choose a daily pay cycle." }),
});

export type MemberNameStyle = z.infer<typeof memberNameSchema>;

export const FOUNDING_SHARES = 1000;

export const guildSettingsSchema = z
  .object({
    workEnabled: z.boolean(),
    workMin: z.number().int().min(0).max(1_000_000),
    workMax: z.number().int().min(0).max(1_000_000),
    workCooldownSeconds: z.number().int().min(0).max(604_800),
    transfersEnabled: z.boolean(),
    companiesEnabled: z.boolean(),
    currencyName: z.string().trim().min(1).max(32),
    currencySymbol: z.string().trim().min(1).max(8),
    filingFee: z.number().int().min(0).max(MAX_MONEY),
    minStartingCapital: z.number().int().min(0).max(MAX_MONEY),
    corporationCap: z.number().int().min(0).max(1_000_000),
    memberCap: z.number().int().min(1).max(1_000_000),
    corporateRevenueRateBps: z.number().int().min(0).max(10_000),
    forumChannelId: snowflakeSchema.nullable(),
    memberName: memberNameSchema,
    payCycle: payCycleSchema,
  })
  .superRefine((value, ctx) => {
    if (!Number.isSafeInteger(value.filingFee + value.minStartingCapital)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Filing fee and minimum capital are too large together.",
      });
    }
  });

export type GuildSettings = z.infer<typeof guildSettingsSchema>;

export const DEFAULT_GUILD_SETTINGS: GuildSettings = {
  workEnabled: true,
  workMin: 10,
  workMax: 25,
  workCooldownSeconds: 3600,
  transfersEnabled: true,
  companiesEnabled: true,
  currencyName: "Credits",
  currencySymbol: "CR",
  filingFee: 0,
  minStartingCapital: 0,
  corporationCap: 100,
  memberCap: 100,
  corporateRevenueRateBps: 0,
  forumChannelId: null,
  memberName: "display_name",
  payCycle: "daily",
};

export function parseGuildSettings(
  input: unknown,
): { ok: true; value: GuildSettings } | { ok: false; message: string } {
  const parsed = guildSettingsSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? "Those settings are not valid." };
  }
  if (parsed.data.workMin > parsed.data.workMax) {
    return { ok: false, message: "Minimum payout cannot exceed maximum." };
  }
  return { ok: true, value: parsed.data };
}

export function parseGuildSettingsPatch(
  current: GuildSettings,
  patch: unknown,
): { ok: true; value: GuildSettings } | { ok: false; message: string } {
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) {
    return { ok: false, message: "Settings must be an object." };
  }
  return parseGuildSettings({ ...current, ...patch });
}
