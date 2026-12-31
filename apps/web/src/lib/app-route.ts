import { companyIdSchema, notificationIdSchema, snowflakeSchema } from "@corpbot/shared";

export type AppRoute =
  | { kind: "app" }
  | { kind: "guild"; guildId: string }
  | { kind: "not-found" };

const GUILD = "[0-9]{17,20}";
const COMPANY = "c[0-9a-f]{24}";
const NOTIFICATION = "n[0-9a-f]{24}";
const RUN = "v[0-9a-f]{24}";

const APP_PATHS = [/^\/app$/, /^\/app\/preferences$/, /^\/app\/add-server$/];

const GUILD_PATHS = [
  new RegExp(`^/app/(${GUILD})$`),
  new RegExp(`^/app/(${GUILD})/(?:corporations|companies|notifications|settings)$`),
  new RegExp(`^/app/(${GUILD})/(?:corporations|companies)/${COMPANY}$`),
  new RegExp(`^/app/(${GUILD})/notifications/${NOTIFICATION}$`),
  new RegExp(`^/app/(${GUILD})/cargo$`),
  new RegExp(`^/app/(${GUILD})/cargo/(?:start|${RUN})$`),
];

export function isGuildId(value: string): boolean {
  return snowflakeSchema.safeParse(value).success;
}

export function isCompanyId(value: string): boolean {
  return companyIdSchema.safeParse(value).success;
}

export function isNotificationId(value: string): boolean {
  return notificationIdSchema.safeParse(value).success;
}

export function normalizePath(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith("/")) return pathname.slice(0, -1);
  return pathname;
}

export function classifyAppPath(pathname: string): AppRoute {
  const path = normalizePath(pathname);
  if (APP_PATHS.some((pattern) => pattern.test(path))) return { kind: "app" };
  for (const pattern of GUILD_PATHS) {
    const match = pattern.exec(path);
    const guildId = match?.[1];
    if (guildId) return { kind: "guild", guildId };
  }
  return { kind: "not-found" };
}
