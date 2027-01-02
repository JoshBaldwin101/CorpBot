import { z } from "zod";
import { cargoRunIdSchema } from "./cargo.js";
import { snowflakeSchema } from "./settings.js";

export { cargoRunIdSchema };

export const NOTIFICATION_FILTERS = ["all", "unread", "informational", "interactive"] as const;

export const notificationFilterSchema = z.enum(NOTIFICATION_FILTERS);

export type NotificationFilter = z.infer<typeof notificationFilterSchema>;

export function isNotificationFilter(value: string): value is NotificationFilter {
  return (NOTIFICATION_FILTERS as readonly string[]).includes(value);
}

export const notificationIdSchema = z.string().regex(/^n[0-9a-f]{24}$/);

export const companyIdSchema = z.string().regex(/^c[0-9a-f]{24}$/);

const avatarHashSchema = z
  .string()
  .regex(/^(a_)?[0-9a-f]{32}$/i)
  .nullable();

export const notificationDetailSchema = z.object({
  label: z.string(),
  type: z.enum(["text", "money", "user", "datetime"]),
  value: z.string(),
  display: z.string(),
  companyId: companyIdSchema.nullable().optional(),
  channelId: snowflakeSchema.nullable().optional(),
  voyageId: cargoRunIdSchema.nullable().optional(),
  username: z.string().nullable().optional(),
  avatar: avatarHashSchema.optional(),
  guildAvatar: avatarHashSchema.optional(),
});

export const notificationActionSchema = z.object({
  id: z.string(),
  label: z.string(),
  style: z.enum(["accept", "decline"]),
});

export const notificationOutcomeSchema = z.object({
  resolution: z.string(),
  label: z.string(),
  resolvedAt: z.string(),
  via: z.enum(["discord", "web", "system"]),
});

export const notificationViewSchema = z.object({
  id: notificationIdSchema,
  guildId: snowflakeSchema,
  kind: z.string(),
  interactive: z.boolean(),
  title: z.string(),
  summary: z.string(),
  icon: z.string(),
  source: z.string().nullable(),
  body: z.string().nullable(),
  details: z.array(notificationDetailSchema),
  actions: z.array(notificationActionSchema),
  outcome: notificationOutcomeSchema.nullable(),
  createdAt: z.string(),
  expiresAt: z.string().nullable(),
  readAt: z.string().nullable(),
  subjectType: z.string().nullable(),
  subjectId: z.string().nullable(),
  stateRevision: z.number().int().positive(),
});

export const notificationListSchema = z.object({
  notifications: z.array(notificationViewSchema),
  nextCursor: z.string().nullable(),
  unreadCount: z.number().int().nonnegative(),
});

export const notificationSummarySchema = z.object({
  unreadCount: z.number().int().nonnegative(),
  notifications: z.array(notificationViewSchema),
});

export type NotificationDetail = z.infer<typeof notificationDetailSchema>;
export type NotificationAction = z.infer<typeof notificationActionSchema>;
export type NotificationOutcome = z.infer<typeof notificationOutcomeSchema>;
export type NotificationView = z.infer<typeof notificationViewSchema>;
export type NotificationList = z.infer<typeof notificationListSchema>;
export type NotificationSummary = z.infer<typeof notificationSummarySchema>;

export function encodeNotificationCursor(createdAt: string, id: string): string {
  return btoa(`${createdAt}\n${id}`).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export function decodeNotificationCursor(cursor: string): { createdAt: string; id: string } | null {
  if (!cursor || cursor.length > 200 || !/^[A-Za-z0-9_-]+$/.test(cursor)) return null;
  try {
    const padded = cursor.replaceAll("-", "+").replaceAll("_", "/") + "===".slice((cursor.length + 3) % 4);
    const decoded = atob(padded);
    const split = decoded.indexOf("\n");
    if (split <= 0) return null;
    const createdAt = decoded.slice(0, split);
    const id = decoded.slice(split + 1);
    if (!notificationIdSchema.safeParse(id).success) return null;
    if (Number.isNaN(Date.parse(createdAt))) return null;
    return { createdAt, id };
  } catch {
    return null;
  }
}
