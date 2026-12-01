import { OVERVIEW_RANGES, isOverviewRange, type ChartTimeFormat, type OverviewRange } from "@corpbot/shared";
import { z } from "zod";
import type { GuildStorage } from "./guilds.js";

export const CHART_STYLES = ["linear", "stepped"] as const;
export const TIME_FORMATS = ["12h", "24h"] as const;

const chartStyleSchema = z.enum(CHART_STYLES);
const timeFormatSchema = z.enum(TIME_FORMATS);
const defaultGuildSchema = z.string().trim().min(1);
const defaultRangeSchema = z.enum(OVERVIEW_RANGES);

export const preferencesSchema = z.object({
  defaultGuild: defaultGuildSchema,
  chartStyle: chartStyleSchema,
  defaultRange: defaultRangeSchema,
  timeFormat: timeFormatSchema,
});

export type ChartStyle = z.infer<typeof chartStyleSchema>;
export type TimeFormat = ChartTimeFormat;
export type Preferences = {
  defaultGuild: string;
  chartStyle: ChartStyle;
  defaultRange: OverviewRange;
  timeFormat: TimeFormat;
};

export const DEFAULT_PREFERENCES: Preferences = {
  defaultGuild: "last",
  chartStyle: "linear",
  defaultRange: "1D",
  timeFormat: "12h",
};

function storageKey(userId: string): string {
  return `corpbot.prefs.${userId}`;
}

export function normalizePreferences(input: unknown): Preferences {
  const parsed = preferencesSchema.safeParse(input);
  if (parsed.success) return parsed.data;
  const source =
    typeof input === "object" && input !== null && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  const defaultGuild = defaultGuildSchema.safeParse(source.defaultGuild);
  const chartStyle = chartStyleSchema.safeParse(source.chartStyle);
  const defaultRange = defaultRangeSchema.safeParse(source.defaultRange);
  const timeFormat = timeFormatSchema.safeParse(source.timeFormat);
  return {
    defaultGuild: defaultGuild.success ? defaultGuild.data : DEFAULT_PREFERENCES.defaultGuild,
    chartStyle: chartStyle.success ? chartStyle.data : DEFAULT_PREFERENCES.chartStyle,
    defaultRange:
      defaultRange.success && isOverviewRange(defaultRange.data) ? defaultRange.data : DEFAULT_PREFERENCES.defaultRange,
    timeFormat: timeFormat.success ? timeFormat.data : DEFAULT_PREFERENCES.timeFormat,
  };
}

export function loadPreferences(userId: string, storage: GuildStorage): Preferences {
  const raw = storage.getItem(storageKey(userId));
  if (!raw) return { ...DEFAULT_PREFERENCES };
  try {
    return normalizePreferences(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}

export function savePreferences(userId: string, preferences: Preferences, storage: GuildStorage): void {
  storage.setItem(storageKey(userId), JSON.stringify(normalizePreferences(preferences)));
}
