import { decodeNotificationCursor, isNotificationFilter, isOverviewRange } from "@corpbot/shared";

const GUILD = "[0-9]{17,20}";
const COMPANY = "c[0-9a-f]{24}";
const NOTIFICATION = "n[0-9a-f]{24}";
const OFFER = "o[0-9a-f]{24}";
const RUN = "v[0-9a-f]{24}";
const EVIDENCE = "ev[0-9a-f]{24}";
const FINDING = "fd[0-9a-f]{24}";
const REQUEST = "er[0-9a-f]{24}";
const PORT = "pt[0-9a-f]{24}";
const VESSEL = "vs[0-9a-f]{24}";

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
  { method: "GET", pattern: new RegExp(`^/api/guilds/${GUILD}/corporations$`) },
  { method: "GET", pattern: new RegExp(`^/api/guilds/${GUILD}/corporations/${COMPANY}$`) },
  { method: "GET", pattern: new RegExp(`^/api/guilds/${GUILD}/corporations/${COMPANY}/logo$`) },
  { method: "PATCH", pattern: new RegExp(`^/api/guilds/${GUILD}/corporations/${COMPANY}/members/${GUILD}/wage$`) },
  { method: "POST", pattern: new RegExp(`^/api/guilds/${GUILD}/corporations/${COMPANY}/members/${GUILD}/fire$`) },
  { method: "POST", pattern: new RegExp(`^/api/guilds/${GUILD}/corporations/${COMPANY}/members/${GUILD}/leave$`) },
  { method: "POST", pattern: new RegExp(`^/api/guilds/${GUILD}/corporations/${COMPANY}/offers/${OFFER}/rescind$`) },
  { method: "POST", pattern: new RegExp(`^/api/guilds/${GUILD}/corporations/${COMPANY}/offers$`) },
  { method: "PATCH", pattern: new RegExp(`^/api/guilds/${GUILD}/corporations/${COMPANY}/profile$`) },
  { method: "GET", pattern: new RegExp(`^/api/guilds/${GUILD}/corporations/${COMPANY}/people-search$`) },
  { method: "GET", pattern: new RegExp(`^/api/guilds/${GUILD}/forums$`) },
  { method: "GET", pattern: new RegExp(`^/api/guilds/${GUILD}/publications$`) },
  { method: "POST", pattern: new RegExp(`^/api/guilds/${GUILD}/corporations/${COMPANY}/publication$`) },
  { method: "GET", pattern: new RegExp(`^/api/guilds/${GUILD}/transactions$`) },
  { method: "GET", pattern: new RegExp(`^/api/guilds/${GUILD}/notifications/summary$`) },
  { method: "GET", pattern: new RegExp(`^/api/guilds/${GUILD}/notifications$`) },
  { method: "GET", pattern: new RegExp(`^/api/guilds/${GUILD}/notifications/${NOTIFICATION}$`) },
  { method: "POST", pattern: new RegExp(`^/api/guilds/${GUILD}/notifications/${NOTIFICATION}/read$`) },
  { method: "POST", pattern: new RegExp(`^/api/guilds/${GUILD}/notifications/${NOTIFICATION}/respond$`) },
  { method: "GET", pattern: new RegExp(`^/api/guilds/${GUILD}/corporations/${COMPANY}/governance$`) },
  { method: "GET", pattern: new RegExp(`^/api/guilds/${GUILD}/corporations/${COMPANY}/share-offers$`) },
  { method: "POST", pattern: new RegExp(`^/api/guilds/${GUILD}/corporations/${COMPANY}/share-offers$`) },
  { method: "POST", pattern: new RegExp(`^/api/guilds/${GUILD}/corporations/${COMPANY}/share-offers/so[0-9a-f]{24}/rescind$`) },
  { method: "POST", pattern: new RegExp(`^/api/guilds/${GUILD}/corporations/${COMPANY}/succession/start$`) },
  { method: "POST", pattern: new RegExp(`^/api/guilds/${GUILD}/corporations/${COMPANY}/succession/vote$`) },
  { method: "POST", pattern: new RegExp(`^/api/guilds/${GUILD}/corporations/${COMPANY}/resign$`) },
  { method: "GET", pattern: new RegExp(`^/api/guilds/${GUILD}/corporations/${COMPANY}/member-search$`) },
  { method: "GET", pattern: new RegExp(`^/api/guilds/${GUILD}/cargo/me$`) },
  { method: "GET", pattern: new RegExp(`^/api/guilds/${GUILD}/cargo/ports$`) },
  { method: "GET", pattern: new RegExp(`^/api/guilds/${GUILD}/cargo/vessels$`) },
  { method: "POST", pattern: new RegExp(`^/api/guilds/${GUILD}/cargo/vessels$`) },
  { method: "PATCH", pattern: new RegExp(`^/api/guilds/${GUILD}/cargo/vessels/${VESSEL}$`) },
  { method: "POST", pattern: new RegExp(`^/api/guilds/${GUILD}/cargo/vessels/${VESSEL}/archive$`) },
  { method: "GET", pattern: new RegExp(`^/api/guilds/${GUILD}/cargo/runs$`) },
  { method: "POST", pattern: new RegExp(`^/api/guilds/${GUILD}/cargo/runs$`) },
  { method: "GET", pattern: new RegExp(`^/api/guilds/${GUILD}/cargo/runs/${RUN}$`) },
  { method: "POST", pattern: new RegExp(`^/api/guilds/${GUILD}/cargo/runs/${RUN}/(?:pause|resume|finish|submit|loss|cancel|approve|deny|record-loss|close|reverse|correct|distance-bonus|verify-attendance|verify-calculator|notes|findings|evidence-requests|streamer)$`) },
  { method: "PATCH", pattern: new RegExp(`^/api/guilds/${GUILD}/cargo/runs/${RUN}/draft$`) },
  { method: "POST", pattern: new RegExp(`^/api/guilds/${GUILD}/cargo/runs/${RUN}/evidence$`) },
  { method: "PATCH", pattern: new RegExp(`^/api/guilds/${GUILD}/cargo/runs/${RUN}/evidence/${EVIDENCE}$`) },
  { method: "DELETE", pattern: new RegExp(`^/api/guilds/${GUILD}/cargo/runs/${RUN}/evidence/${EVIDENCE}$`) },
  { method: "POST", pattern: new RegExp(`^/api/guilds/${GUILD}/cargo/runs/${RUN}/evidence/${EVIDENCE}/read$`) },
  { method: "GET", pattern: new RegExp(`^/api/guilds/${GUILD}/cargo/runs/${RUN}/evidence/${EVIDENCE}$`) },
  { method: "GET", pattern: new RegExp(`^/api/guilds/${GUILD}/cargo/runs/${RUN}/attendance$`) },
  { method: "GET", pattern: new RegExp(`^/api/guilds/${GUILD}/cargo/runs/${RUN}/reversal$`) },
  { method: "POST", pattern: new RegExp(`^/api/guilds/${GUILD}/cargo/runs/${RUN}/findings/${FINDING}/(?:dismiss|confirm|except|reopen|attachments)$`) },
  { method: "POST", pattern: new RegExp(`^/api/guilds/${GUILD}/cargo/runs/${RUN}/evidence-requests/${REQUEST}/(?:reply|clarify|resolve|withdraw)$`) },
  { method: "GET", pattern: new RegExp(`^/api/guilds/${GUILD}/cargo/settings$`) },
  { method: "GET", pattern: new RegExp(`^/api/guilds/${GUILD}/cargo/channels$`) },
  { method: "GET", pattern: new RegExp(`^/api/guilds/${GUILD}/cargo/roles$`) },
  { method: "GET", pattern: new RegExp(`^/api/guilds/${GUILD}/cargo/members$`) },
  { method: "GET", pattern: new RegExp(`^/api/guilds/${GUILD}/cargo/ready$`) },
  { method: "PATCH", pattern: new RegExp(`^/api/guilds/${GUILD}/cargo/settings$`) },
  { method: "POST", pattern: new RegExp(`^/api/guilds/${GUILD}/cargo/ports$`) },
  { method: "PATCH", pattern: new RegExp(`^/api/guilds/${GUILD}/cargo/ports/${PORT}$`) },
  { method: "POST", pattern: new RegExp(`^/api/guilds/${GUILD}/cargo/rulesets$`) },
  { method: "POST", pattern: new RegExp(`^/api/guilds/${GUILD}/cargo/settings/repair$`) },
  { method: "GET", pattern: new RegExp(`^/api/guilds/${GUILD}/cargo/delivery$`) },
  { method: "POST", pattern: new RegExp(`^/api/guilds/${GUILD}/cargo/delivery/k[0-9a-f]{24}/retry$`) },
  { method: "POST", pattern: new RegExp(`^/api/guilds/${GUILD}/cargo/consent$`) },
  { method: "DELETE", pattern: new RegExp(`^/api/guilds/${GUILD}/cargo/consent$`) },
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
  const cargo = pathname.match(new RegExp(`^/api/guilds/(${GUILD})/cargo(/.*)?$`));
  if (cargo) {
    const rest = cargo[2] ?? "";
    const query = search.toString();
    return `/v1/guilds/${cargo[1]}/cargo${rest}${query ? `?${query}` : ""}`;
  }
  const summary = pathname.match(new RegExp(`^/api/guilds/(${GUILD})/notifications/summary$`));
  if (summary) return `/v1/guilds/${summary[1]}/notifications/summary`;
  const notificationRead = pathname.match(new RegExp(`^/api/guilds/(${GUILD})/notifications/(${NOTIFICATION})/read$`));
  if (notificationRead) return `/v1/guilds/${notificationRead[1]}/notifications/${notificationRead[2]}/read`;
  const notificationRespond = pathname.match(new RegExp(`^/api/guilds/(${GUILD})/notifications/(${NOTIFICATION})/respond$`));
  if (notificationRespond) return `/v1/guilds/${notificationRespond[1]}/notifications/${notificationRespond[2]}/respond`;
  const notification = pathname.match(new RegExp(`^/api/guilds/(${GUILD})/notifications/(${NOTIFICATION})$`));
  if (notification) return `/v1/guilds/${notification[1]}/notifications/${notification[2]}`;
  const notificationList = pathname.match(new RegExp(`^/api/guilds/(${GUILD})/notifications$`));
  if (notificationList) return notificationListPath(notificationList[1] ?? "", search);
  const history = pathname.match(new RegExp(`^/api/guilds/(${GUILD})/overview/history$`));
  if (history) {
    const range = search.get("range") ?? "";
    if (!isOverviewRange(range)) return null;
    return `/v1/guilds/${history[1]}/overview/history?range=${range}`;
  }
  const guild = pathname.match(new RegExp(`^/api/guilds/(${GUILD})/(overview|settings|companies|corporations|transactions|forums|publications)$`));
  if (guild) {
    const resource = guild[2] === "companies" ? "corporations" : guild[2];
    if (resource === "transactions" && /^[0-9]{1,2}$/.test(search.get("limit") ?? "")) {
      return `/v1/guilds/${guild[1]}/transactions?limit=${search.get("limit")}`;
    }
    if (resource === "corporations") {
      const name = searchParam(search, "q");
      return `/v1/guilds/${guild[1]}/corporations${name ? `?q=${encodeURIComponent(name)}` : ""}`;
    }
    return `/v1/guilds/${guild[1]}/${resource}`;
  }
  const wage = pathname.match(new RegExp(`^/api/guilds/(${GUILD})/corporations/(${COMPANY})/members/(${GUILD})/wage$`));
  if (wage) return `/v1/guilds/${wage[1]}/corporations/${wage[2]}/members/${wage[3]}/wage`;
  const fire = pathname.match(new RegExp(`^/api/guilds/(${GUILD})/corporations/(${COMPANY})/members/(${GUILD})/fire$`));
  if (fire) return `/v1/guilds/${fire[1]}/corporations/${fire[2]}/members/${fire[3]}/fire`;
  const leave = pathname.match(new RegExp(`^/api/guilds/(${GUILD})/corporations/(${COMPANY})/members/(${GUILD})/leave$`));
  if (leave) return `/v1/guilds/${leave[1]}/corporations/${leave[2]}/members/${leave[3]}/leave`;
  const rescind = pathname.match(new RegExp(`^/api/guilds/(${GUILD})/corporations/(${COMPANY})/offers/(${OFFER})/rescind$`));
  if (rescind) return `/v1/guilds/${rescind[1]}/corporations/${rescind[2]}/offers/${rescind[3]}/rescind`;
  const jobOffer = pathname.match(new RegExp(`^/api/guilds/(${GUILD})/corporations/(${COMPANY})/offers$`));
  if (jobOffer) return `/v1/guilds/${jobOffer[1]}/corporations/${jobOffer[2]}/offers`;
  const profile = pathname.match(new RegExp(`^/api/guilds/(${GUILD})/corporations/(${COMPANY})/profile$`));
  if (profile) return `/v1/guilds/${profile[1]}/corporations/${profile[2]}/profile`;
  const peopleSearch = pathname.match(new RegExp(`^/api/guilds/(${GUILD})/corporations/(${COMPANY})/people-search$`));
  if (peopleSearch) {
    const q = searchParam(search, "q");
    return `/v1/guilds/${peopleSearch[1]}/corporations/${peopleSearch[2]}/people-search${q ? `?q=${encodeURIComponent(q)}` : ""}`;
  }
  const company = pathname.match(new RegExp(`^/api/guilds/(${GUILD})/(?:companies|corporations)/(${COMPANY})$`));
  if (company) return `/v1/guilds/${company[1]}/corporations/${company[2]}`;
  const logo = pathname.match(new RegExp(`^/api/guilds/(${GUILD})/corporations/(${COMPANY})/logo$`));
  if (logo) return `/v1/guilds/${logo[1]}/corporations/${logo[2]}/logo`;
  const governance = pathname.match(
    new RegExp(`^/api/guilds/(${GUILD})/corporations/(${COMPANY})/(governance|share-offers|succession/start|succession/vote|resign|member-search)$`),
  );
  if (governance) {
    if (governance[3] === "member-search") {
      const q = searchParam(search, "q");
      return `/v1/guilds/${governance[1]}/corporations/${governance[2]}/member-search${q ? `?q=${encodeURIComponent(q)}` : ""}`;
    }
    return `/v1/guilds/${governance[1]}/corporations/${governance[2]}/${governance[3]}`;
  }
  const shareRescind = pathname.match(new RegExp(`^/api/guilds/(${GUILD})/corporations/(${COMPANY})/share-offers/(so[0-9a-f]{24})/rescind$`));
  if (shareRescind) return `/v1/guilds/${shareRescind[1]}/corporations/${shareRescind[2]}/share-offers/${shareRescind[3]}/rescind`;
  const publication = pathname.match(new RegExp(`^/api/guilds/(${GUILD})/corporations/(${COMPANY})/publication$`));
  if (publication) return `/v1/guilds/${publication[1]}/corporations/${publication[2]}/publication`;
  return null;
}

function notificationListPath(guildId: string, search: URLSearchParams): string | null {
  const filter = search.get("filter") ?? "all";
  if (!isNotificationFilter(filter)) return null;
  const parts = [`filter=${filter}`];
  const limit = search.get("limit");
  if (limit !== null) {
    if (!/^[0-9]{1,2}$/.test(limit)) return null;
    const size = Number(limit);
    if (size < 1 || size > 50) return null;
    parts.push(`limit=${size}`);
  }
  const cursor = search.get("cursor");
  if (cursor !== null) {
    if (!decodeNotificationCursor(cursor)) return null;
    parts.push(`cursor=${encodeURIComponent(cursor)}`);
  }
  return `/v1/guilds/${guildId}/notifications?${parts.join("&")}`;
}

function searchParam(search: URLSearchParams, key: string): string {
  const value = (search.get(key) ?? "").trim();
  if (!value || value.length > 40) return "";
  if (/^<@!?\d{17,20}>$/.test(value) || /^\d{17,20}$/.test(value)) return value;
  if ([...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) return "";
  return value;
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
  "filingFee",
  "minStartingCapital",
  "corporationCap",
  "memberCap",
  "corporateRevenueRateBps",
  "forumChannelId",
  "memberName",
  "payCycle",
] as const;

export function emptyObject(input: unknown): Record<string, never> | null {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return null;
  return {};
}

export function profilePatch(input: unknown): { intro?: string; removeLogo?: boolean; logo?: string } | null {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return null;
  const source = input as Record<string, unknown>;
  const patch: { intro?: string; removeLogo?: boolean; logo?: string } = {};
  if (source.intro !== undefined) {
    if (typeof source.intro !== "string" || source.intro.length > 300) return null;
    patch.intro = source.intro;
  }
  if (source.removeLogo !== undefined) {
    if (typeof source.removeLogo !== "boolean") return null;
    patch.removeLogo = source.removeLogo;
  }
  if (source.logo !== undefined) {
    if (typeof source.logo !== "string" || source.logo.length < 1 || source.logo.length > 34_000_000) return null;
    patch.logo = source.logo;
  }
  if (patch.logo && patch.removeLogo) return null;
  if (patch.intro === undefined && patch.removeLogo !== true && patch.logo === undefined) return null;
  return patch;
}

export function jobOfferCreate(input: unknown): { recipientUserId: string; wage: number; requestId: string } | null {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return null;
  const source = input as Record<string, unknown>;
  if (typeof source.requestId !== "string" || source.requestId.length < 8 || source.requestId.length > 80) return null;
  if (typeof source.recipientUserId !== "string" || !/^[0-9]{17,20}$/.test(source.recipientUserId)) return null;
  if (typeof source.wage !== "number" || !Number.isSafeInteger(source.wage) || source.wage < 0) return null;
  return { recipientUserId: source.recipientUserId, wage: source.wage, requestId: source.requestId };
}

export function wagePatch(input: unknown): { wage: number } | null {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return null;
  const wage = (input as { wage?: unknown }).wage;
  if (typeof wage !== "number" || !Number.isSafeInteger(wage) || wage < 0) return null;
  return { wage };
}

export function governanceAction(input: unknown): Record<string, unknown> | null {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return null;
  const source = input as Record<string, unknown>;
  if ("attestation" in source) return null;
  if (typeof source.requestId !== "string" || source.requestId.length < 8 || source.requestId.length > 80) return null;
  const body: Record<string, unknown> = { requestId: source.requestId };
  if (source.recipientUserId !== undefined) {
    if (typeof source.recipientUserId !== "string" || !/^[0-9]{17,20}$/.test(source.recipientUserId)) return null;
    body.recipientUserId = source.recipientUserId;
  }
  if (source.shares !== undefined) {
    if (typeof source.shares !== "number" || !Number.isSafeInteger(source.shares) || source.shares < 1) return null;
    body.shares = source.shares;
  }
  if (source.price !== undefined) {
    if (typeof source.price !== "number" || !Number.isSafeInteger(source.price) || source.price < 0) return null;
    body.price = source.price;
  }
  if (source.basisProcessId !== undefined) {
    if (source.basisProcessId !== null && typeof source.basisProcessId !== "string") return null;
    body.basisProcessId = source.basisProcessId;
  }
  if (source.processId !== undefined) {
    if (typeof source.processId !== "string" || source.processId.length < 1) return null;
    body.processId = source.processId;
  }
  if (source.roundId !== undefined) {
    if (typeof source.roundId !== "string" || source.roundId.length < 1) return null;
    body.roundId = source.roundId;
  }
  if (source.candidateUserId !== undefined) {
    if (typeof source.candidateUserId !== "string" || !/^[0-9]{17,20}$/.test(source.candidateUserId)) return null;
    body.candidateUserId = source.candidateUserId;
  }
  if (source.clear !== undefined) {
    if (typeof source.clear !== "boolean") return null;
    body.clear = source.clear;
  }
  if (source.leadershipVersion !== undefined) {
    if (typeof source.leadershipVersion !== "number" || !Number.isSafeInteger(source.leadershipVersion) || source.leadershipVersion < 0) return null;
    body.leadershipVersion = source.leadershipVersion;
  }
  return body;
}

export function notificationResponse(input: unknown): { action: "accept" | "decline" } | null {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return null;
  const action = (input as { action?: unknown }).action;
  if (action !== "accept" && action !== "decline") return null;
  return { action };
}

export function publicationAction(input: unknown): { action: "publish" | "retry" | "link"; threadId?: string; messageId?: string } | null {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return null;
  const source = input as Record<string, unknown>;
  if (source.action !== "publish" && source.action !== "retry" && source.action !== "link") return null;
  const action: { action: "publish" | "retry" | "link"; threadId?: string; messageId?: string } = { action: source.action };
  if (source.threadId !== undefined) {
    if (typeof source.threadId !== "string" || !/^[0-9]{17,20}$/.test(source.threadId)) return null;
    action.threadId = source.threadId;
  }
  if (source.messageId !== undefined) {
    if (typeof source.messageId !== "string" || !/^[0-9]{17,20}$/.test(source.messageId)) return null;
    action.messageId = source.messageId;
  }
  return action;
}

export function settingsPatch(input: unknown): Record<string, unknown> | null {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return null;
  const source = input as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  for (const key of SETTING_KEYS) {
    if (key in source) patch[key] = source[key];
  }
  return patch;
}
