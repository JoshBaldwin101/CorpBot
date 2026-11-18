import { isOverviewRange } from "@corpbot/shared";

const GUILD = "[0-9]{17,20}";
const COMPANY = "c[0-9a-f]{24}";

const routes: { method: string; pattern: RegExp }[] = [
  { method: "GET", pattern: /^\/api\/health$/ },
  { method: "GET", pattern: /^\/api\/config$/ },
  { method: "GET", pattern: /^\/api\/auth\/discord\/start$/ },
  { method: "GET", pattern: /^\/api\/auth\/discord\/callback$/ },
  { method: "POST", pattern: /^\/api\/auth\/logout$/ },
  { method: "GET", pattern: /^\/api\/me$/ },
  { method: "GET", pattern: /^\/api\/guilds$/ },
  { method: "GET", pattern: new RegExp(`^/api/guilds/${GUILD}/overview$`) },
  { method: "GET", pattern: new RegExp(`^/api/guilds/${GUILD}/overview/history$`) },
  { method: "GET", pattern: new RegExp(`^/api/guilds/${GUILD}/settings$`) },
  { method: "PATCH", pattern: new RegExp(`^/api/guilds/${GUILD}/settings$`) },
  { method: "GET", pattern: new RegExp(`^/api/guilds/${GUILD}/companies$`) },
  { method: "GET", pattern: new RegExp(`^/api/guilds/${GUILD}/companies/${COMPANY}$`) },
  { method: "GET", pattern: new RegExp(`^/api/guilds/${GUILD}/transactions$`) },
];

export function normalizeApiPath(pathname: string): string {
  const marker = "/.netlify/functions/api";
  if (pathname === marker || pathname.startsWith(`${marker}/`)) {
    return `/api${pathname.slice(marker.length)}`;
  }
  return pathname;
}

export function isAllowed(method: string, pathname: string): boolean {
  return routes.some((route) => route.method === method && route.pattern.test(pathname));
}

export function toPiPath(pathname: string, search: URLSearchParams): string | null {
  if (pathname === "/api/health") return "/healthz";
  if (pathname === "/api/me") return "/v1/me";
  if (pathname === "/api/guilds") return "/v1/guilds";
  const history = pathname.match(new RegExp(`^/api/guilds/(${GUILD})/overview/history$`));
  if (history) {
    const range = search.get("range") ?? "";
    if (!isOverviewRange(range)) return null;
    return `/v1/guilds/${history[1]}/overview/history?range=${range}`;
  }
  const guild = pathname.match(new RegExp(`^/api/guilds/(${GUILD})/(overview|settings|companies|transactions)$`));
  if (guild) {
    const query = guild[2] === "transactions" && /^[0-9]{1,2}$/.test(search.get("limit") ?? "") ? `?limit=${search.get("limit")}` : "";
    return `/v1/guilds/${guild[1]}/${guild[2]}${query}`;
  }
  const company = pathname.match(new RegExp(`^/api/guilds/(${GUILD})/companies/(${COMPANY})$`));
  if (company) return `/v1/guilds/${company[1]}/companies/${company[2]}`;
  return null;
}

const SETTING_KEYS = [
  "workEnabled",
  "workMin",
  "workMax",
  "workCooldownSeconds",
  "transfersEnabled",
  "companiesEnabled",
  "currencyName",
  "currencySymbol",
] as const;

export function settingsPatch(input: unknown): Record<string, unknown> | null {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return null;
  const source = input as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  for (const key of SETTING_KEYS) {
    if (key in source) patch[key] = source[key];
  }
  return patch;
}
