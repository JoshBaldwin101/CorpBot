import { discordAvatarHash, discordInviteUrl } from "@corpbot/shared";
import { emptyObject, governanceAction, isAllowed, jobOfferCreate, normalizeApiPath, notificationResponse, profilePatch, publicationAction, settingsPatch, toPiPath, wagePatch } from "./allowlist.js";
import {
  clearCookie,
  codeChallenge,
  json,
  randomToken,
  readBffEnv,
  readCookies,
  redirect,
  sessionCookieName,
  sessionHash,
  signJson,
  unavailable,
  verifyJson,
  writeCookie,
  type BffEnv,
} from "./http.js";

export type OauthTxn = { state: string; verifier: string; exp: number; origin: string; next?: string };

export type BffDeps = {
  env: BffEnv;
  fetchImpl: typeof fetch;
  now: () => number;
};

const SESSION_SECONDS = 60 * 60 * 24 * 14;

export function defaultDeps(): BffDeps {
  return { env: readBffEnv(), fetchImpl: fetch, now: () => Date.now() };
}

export async function handleApi(request: Request, deps: BffDeps = defaultDeps()): Promise<Response> {
  const url = new URL(request.url);
  const pathname = normalizeApiPath(url.pathname);
  if (!isAllowed(request.method, pathname)) {
    return json(404, { error: { code: "NOT_FOUND", message: "Not found." } });
  }
  if (pathname === "/api/config") return publicConfig(deps.env);
  if (pathname === "/api/health") return health(deps);
  if (pathname === "/api/auth/discord/start") return startLogin(request, deps);
  if (pathname === "/api/auth/discord/callback") return finishLogin(request, deps);
  if (pathname === "/api/auth/logout") return logout(request, deps);
  return proxy(request, pathname, url.searchParams, deps);
}

function publicConfig(env: BffEnv): Response {
  return json(200, {
    inviteUrl: env.discordClientId ? discordInviteUrl(env.discordClientId) : null,
    origin: env.origins[0] ?? "",
    privacyContact: env.privacyContact || null,
  });
}

async function health(deps: BffDeps): Promise<Response> {
  if (!deps.env.piBaseUrl || !deps.env.piToken) return json(503, { ok: false, upstream: "unconfigured" });
  const upstream = await piFetch(deps, "/healthz", { method: "GET" });
  if (upstream.status === 200) return json(200, { ok: true, upstream: "up" });
  return json(503, { ok: false, upstream: "down" });
}

function startLogin(request: Request, deps: BffDeps): Response {
  const url = new URL(request.url);
  const origin = originFrom(request, deps.env);
  if (!origin || !deps.env.discordClientId || !deps.env.discordClientSecret || !deps.env.sessionSecret) {
    return json(503, unavailable("Sign-in is not configured."));
  }
  const state = randomToken(16);
  const verifier = randomToken(32);
  const next = safeNext(url.searchParams.get("next"));
  const txn: OauthTxn = { state, verifier, exp: deps.now() + 10 * 60 * 1000, origin, ...(next ? { next } : {}) };
  const authorize = new URL("https://discord.com/oauth2/authorize");
  authorize.searchParams.set("response_type", "code");
  authorize.searchParams.set("client_id", deps.env.discordClientId);
  authorize.searchParams.set("scope", "identify guilds");
  authorize.searchParams.set("state", state);
  authorize.searchParams.set("code_challenge", codeChallenge(verifier));
  authorize.searchParams.set("code_challenge_method", "S256");
  authorize.searchParams.set("redirect_uri", `${origin}/api/auth/discord/callback`);
  authorize.searchParams.set("prompt", "consent");
  const secure = origin.startsWith("https:");
  return redirect(authorize.toString(), [writeCookie("corpbot_oauth", signJson(txn, deps.env.sessionSecret), { maxAge: 600, httpOnly: true, secure })]);
}

async function finishLogin(request: Request, deps: BffDeps): Promise<Response> {
  const url = new URL(request.url);
  const cookies = readCookies(request.headers.get("cookie"));
  const txn = verifyJson<OauthTxn>(cookies.corpbot_oauth ?? "", deps.env.sessionSecret);
  const fallback = txn?.origin && deps.env.origins.includes(txn.origin) ? txn.origin : (deps.env.origins[0] ?? "/");
  const secure = typeof fallback === "string" && fallback.startsWith("https:");
  const fail = (reason: string) => redirect(`${fallback}/?error=${reason}`, [clearCookie("corpbot_oauth", secure)]);
  if (!txn || txn.exp < deps.now() || txn.state !== url.searchParams.get("state") || !deps.env.origins.includes(txn.origin)) {
    return fail("signin");
  }
  const code = url.searchParams.get("code");
  if (!code) return fail("signin");
  const tokenResponse = await deps.fetchImpl("https://discord.com/api/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: deps.env.discordClientId,
      client_secret: deps.env.discordClientSecret,
      grant_type: "authorization_code",
      code,
      redirect_uri: `${txn.origin}/api/auth/discord/callback`,
      code_verifier: txn.verifier,
    }),
  });
  if (!tokenResponse.ok) return fail("signin");
  const token = (await tokenResponse.json()) as { access_token?: string };
  if (!token.access_token) return fail("signin");
  const auth = { authorization: `Bearer ${token.access_token}` };
  const [userResponse, guildResponse] = await Promise.all([
    deps.fetchImpl("https://discord.com/api/v10/users/@me", { headers: auth }),
    deps.fetchImpl("https://discord.com/api/v10/users/@me/guilds", { headers: auth }),
  ]);
  if (!userResponse.ok || !guildResponse.ok) return fail("signin");
  const user = (await userResponse.json()) as { id?: string; username?: string; global_name?: string | null; avatar?: unknown };
  const guilds = (await guildResponse.json()) as { id?: string; name?: string; icon?: string | null; owner?: boolean; permissions?: string }[];
  if (!user.id || !user.username || !Array.isArray(guilds)) return fail("signin");
  const raw = randomToken(32);
  const created = await piFetch(deps, "/v1/sessions", {
    method: "POST",
    body: {
      tokenHash: sessionHash(raw),
      userId: user.id,
      username: user.username,
      globalName: user.global_name ?? null,
      avatar: discordAvatarHash(user.avatar),
      expiresAt: new Date(deps.now() + SESSION_SECONDS * 1000).toISOString(),
      guilds: guilds
        .filter((guild) => typeof guild.id === "string" && typeof guild.permissions === "string")
        .map((guild) => ({
          id: guild.id,
          name: guild.name ?? "Server",
          icon: guild.icon ?? null,
          owner: Boolean(guild.owner),
          permissions: guild.permissions,
        })),
    },
  });
  if (created.status !== 200) return fail("upstream");
  return redirect(`${txn.origin}${safeNext(txn.next ?? null) ?? "/app"}`, [
    clearCookie("corpbot_oauth", secure),
    writeCookie(sessionCookieName(secure), raw, { maxAge: SESSION_SECONDS, httpOnly: true, secure }),
    writeCookie("corpbot_csrf", randomToken(18), { maxAge: SESSION_SECONDS, httpOnly: false, secure }),
  ]);
}

async function logout(request: Request, deps: BffDeps): Promise<Response> {
  const denied = assertMutation(request, deps.env);
  if (denied) return denied;
  const secure = new URL(request.url).protocol === "https:";
  const hash = currentSessionHash(request);
  if (hash) await piFetch(deps, "/v1/sessions/current", { method: "DELETE", sessionHash: hash });
  return json(200, { ok: true }, [clearCookie(sessionCookieName(true), true), clearCookie(sessionCookieName(false), false), clearCookie("corpbot_csrf", secure)]);
}

async function proxy(request: Request, pathname: string, search: URLSearchParams, deps: BffDeps): Promise<Response> {
  if (request.method === "PATCH" || request.method === "POST" || request.method === "DELETE") {
    const denied = assertMutation(request, deps.env);
    if (denied) return denied;
  }
  const hash = currentSessionHash(request);
  if (!hash) return json(401, { error: { code: "UNAUTHENTICATED", message: "Sign in required." } });
  const path = toPiPath(pathname, search);
  if (!path) return json(404, { error: { code: "NOT_FOUND", message: "Not found." } });
  if (pathname.endsWith("/logo")) return proxyLogo(deps, path, hash);
  if (/\/cargo\/runs\/v[0-9a-f]{24}\/evidence\/ev[0-9a-f]{24}$/.test(pathname) && request.method === "GET") {
    return proxyCargoImage(deps, path, hash);
  }
  if (
    request.method === "POST" &&
    (/\/cargo\/runs\/v[0-9a-f]{24}\/evidence$/.test(pathname) || /\/cargo\/runs\/v[0-9a-f]{24}\/findings\/fd[0-9a-f]{24}\/attachments$/.test(pathname))
  ) {
    return proxyCargoUpload(request, deps, path, hash);
  }
  let body: unknown;
  if (request.method === "PATCH" || request.method === "POST") {
    const text = await request.text();
    const profileRoute = /\/corporations\/c[0-9a-f]{24}\/profile$/.test(pathname);
    if (text.length > (profileRoute ? 36_000_000 : 65_536)) return json(413, { error: { code: "INVALID", message: "That request is too large." } });
    const wageRoute = /\/members\/[0-9]{17,20}\/wage$/.test(pathname);
    const rosterRoute = /\/members\/[0-9]{17,20}\/(?:fire|leave)$/.test(pathname) || /\/offers\/o[0-9a-f]{24}\/rescind$/.test(pathname);
    const jobOfferRoute = /\/corporations\/c[0-9a-f]{24}\/offers$/.test(pathname);
    const respondRoute = /\/notifications\/n[0-9a-f]{24}\/respond$/.test(pathname);
    const governanceRoute = /\/corporations\/c[0-9a-f]{24}\/(?:share-offers(?:\/so[0-9a-f]{24}\/rescind)?|succession\/(?:start|vote)|resign)$/.test(pathname);
    const readRoute = /\/notifications\/n[0-9a-f]{24}\/read$/.test(pathname);
    try {
      const parsed = text ? JSON.parse(text) : {};
      body = wageRoute
        ? wagePatch(parsed)
        : rosterRoute
          ? emptyObject(parsed)
          : jobOfferRoute
            ? jobOfferCreate(parsed)
            : profileRoute
              ? profilePatch(parsed)
              : respondRoute
                ? notificationResponse(parsed)
                : readRoute
                  ? {}
                  : governanceRoute
                    ? governanceAction(parsed)
                    : pathname.includes("/cargo/")
                      ? cargoBody(parsed)
                      : request.method === "POST"
                        ? publicationAction(parsed)
                        : settingsPatch(parsed);
    } catch {
      return json(422, { error: { code: "INVALID", message: "That request is not valid." } });
    }
    if (!body) {
      const message = wageRoute
        ? "That wage is not valid."
        : rosterRoute
          ? "That request is not valid."
          : jobOfferRoute
            ? "That job offer is not valid."
            : profileRoute
              ? "That profile change is not valid."
              : respondRoute
                ? "That response is not available."
                : request.method === "POST"
                  ? "That publication action is not valid."
                  : "Settings must be an object.";
      return json(422, { error: { code: "INVALID", message } });
    }
  }
  const upstream = await piFetch(deps, path, { method: request.method, sessionHash: hash, body, timeoutMs: profileRouteTimeout(pathname) });
  const response = json(upstream.status, upstream.body ?? { error: { code: "UNAVAILABLE", message: "The ledger is unreachable." } });
  if (upstream.retryAfter) response.headers.set("Retry-After", upstream.retryAfter);
  return response;
}

function safeNext(value: string | null): string | null {
  if (!value || !value.startsWith("/app")) return null;
  if (value.includes("\\") || value.includes("//") || value.includes("?") || value.includes("#")) return null;
  if (!/^\/app(?:\/[0-9]{17,20}(?:\/(?:corporations|companies|settings|notifications|add-server|cargo)(?:\/[A-Za-z0-9]+)?)?)?$/.test(value)) return null;
  return value;
}

async function proxyLogo(deps: BffDeps, path: string, sessionHash: string): Promise<Response> {
  const upstream = await piFetchRaw(deps, path, sessionHash);
  if (!upstream) return json(503, unavailable("The ledger is unreachable."));
  const type = upstream.contentType;
  if (!upstream.ok || !type.startsWith("image/")) {
    return json(upstream.status, upstream.jsonBody ?? { error: { code: "NOT_FOUND", message: "That corporation has no logo." } });
  }
  return new Response(new Uint8Array(upstream.bytes), {
    status: 200,
    headers: {
      "content-type": type,
      "cache-control": "private, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
    },
  });
}

function assertMutation(request: Request, env: BffEnv): Response | null {
  const origin = request.headers.get("origin");
  if (!origin || !env.origins.includes(origin)) {
    return json(403, { error: { code: "FORBIDDEN", message: "That origin is not allowed." } });
  }
  const cookies = readCookies(request.headers.get("cookie"));
  const header = request.headers.get("x-csrf-token");
  if (!cookies.corpbot_csrf || !header || cookies.corpbot_csrf !== header) {
    return json(403, { error: { code: "FORBIDDEN", message: "Refresh the page and try again." } });
  }
  return null;
}

function currentSessionHash(request: Request): string | null {
  const cookies = readCookies(request.headers.get("cookie"));
  const raw = cookies["__Host-corpbot_session"] || cookies.corpbot_session;
  return raw ? sessionHash(raw) : null;
}

function originFrom(request: Request, env: BffEnv): string | null {
  const header = request.headers.get("origin");
  if (header && env.origins.includes(header)) return header;
  const url = new URL(request.url);
  const derived = `${url.protocol}//${url.host}`;
  return env.origins.includes(derived) ? derived : null;
}

async function piFetchRaw(
  deps: BffDeps,
  path: string,
  sessionHash: string,
  timeoutMs = 8000,
): Promise<{ ok: boolean; status: number; contentType: string; bytes: Uint8Array; jsonBody: unknown } | null> {
  if (!deps.env.piBaseUrl || !deps.env.piToken) return null;
  const headers: Record<string, string> = { authorization: `Bearer ${deps.env.piToken}`, "x-session-hash": sessionHash };
  if (deps.env.cfId && deps.env.cfSecret) {
    headers["CF-Access-Client-Id"] = deps.env.cfId;
    headers["CF-Access-Client-Secret"] = deps.env.cfSecret;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await deps.fetchImpl(`${deps.env.piBaseUrl}${path}`, { method: "GET", headers, signal: controller.signal, redirect: "manual" });
    if (response.status >= 300 && response.status < 400) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    const contentType = response.headers.get("content-type") ?? "";
    let jsonBody: unknown = null;
    if (!contentType.startsWith("image/")) {
      try {
        jsonBody = bytes.length ? JSON.parse(new TextDecoder().decode(bytes)) : null;
      } catch {
        return null;
      }
    }
    return { ok: response.ok, status: response.status, contentType, bytes, jsonBody };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function profileRouteTimeout(pathname: string): number {
  if (/\/cargo\/runs\/v[0-9a-f]{24}\/(?:evidence|findings\/fd[0-9a-f]{24}\/attachments)$/.test(pathname)) return 30_000;
  if (/\/cargo\/runs\/v[0-9a-f]{24}\/evidence\/ev[0-9a-f]{24}$/.test(pathname)) return 15_000;
  return /\/corporations\/c[0-9a-f]{24}\/profile$/.test(pathname) ? 30_000 : 8000;
}

function cargoBody(input: unknown): Record<string, unknown> | null {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return null;
  return input as Record<string, unknown>;
}

async function proxyCargoImage(deps: BffDeps, path: string, sessionHash: string): Promise<Response> {
  const upstream = await piFetchRaw(deps, path, sessionHash, 15_000);
  if (!upstream) return json(503, unavailable("The ledger is unreachable."));
  const type = upstream.contentType;
  if (!upstream.ok || !type.startsWith("image/")) {
    return json(upstream.status, upstream.jsonBody ?? { error: { code: "NOT_FOUND", message: "Image unavailable." } });
  }
  return new Response(new Uint8Array(upstream.bytes), {
    status: 200,
    headers: {
      "content-type": type,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

async function proxyCargoUpload(request: Request, deps: BffDeps, path: string, sessionHash: string): Promise<Response> {
  if (!deps.env.piBaseUrl || !deps.env.piToken) return json(503, unavailable("The ledger is not configured."));
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength > 4_100_000) return json(413, { error: { code: "INVALID", message: "That request is too large." } });
  const headers: Record<string, string> = {
    authorization: `Bearer ${deps.env.piToken}`,
    "content-type": "application/octet-stream",
    "x-session-hash": sessionHash,
  };
  if (deps.env.cfId && deps.env.cfSecret) {
    headers["CF-Access-Client-Id"] = deps.env.cfId;
    headers["CF-Access-Client-Secret"] = deps.env.cfSecret;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const response = await deps.fetchImpl(`${deps.env.piBaseUrl}${path}`, { method: "POST", headers, body: bytes, signal: controller.signal, redirect: "manual" });
    const text = await response.text();
    try {
      const proxied = json(response.status, text ? JSON.parse(text) : null);
      const retryAfter = response.headers.get("retry-after");
      if (retryAfter) proxied.headers.set("Retry-After", retryAfter);
      return proxied;
    } catch {
      return json(503, unavailable("The ledger is unreachable."));
    }
  } catch {
    return json(503, unavailable("The ledger is unreachable."));
  } finally {
    clearTimeout(timer);
  }
}

async function piFetch(
  deps: BffDeps,
  path: string,
  init: { method: string; body?: unknown; sessionHash?: string; timeoutMs?: number },
): Promise<{ status: number; body: unknown; retryAfter?: string }> {
  if (!deps.env.piBaseUrl || !deps.env.piToken) {
    return { status: 503, body: unavailable("The ledger is not configured.") };
  }
  const headers: Record<string, string> = { authorization: `Bearer ${deps.env.piToken}`, accept: "application/json" };
  if (init.body !== undefined) headers["content-type"] = "application/json";
  if (deps.env.cfId && deps.env.cfSecret) {
    headers["CF-Access-Client-Id"] = deps.env.cfId;
    headers["CF-Access-Client-Secret"] = deps.env.cfSecret;
  }
  if (init.sessionHash) headers["x-session-hash"] = init.sessionHash;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? 8000);
  try {
    const response = await deps.fetchImpl(`${deps.env.piBaseUrl}${path}`, {
      method: init.method,
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: controller.signal,
      redirect: "manual",
    });
    if (response.status >= 300 && response.status < 400) {
      return { status: 503, body: unavailable("The ledger is unreachable.") };
    }
    const text = await response.text();
    try {
      return { status: response.status, body: text ? JSON.parse(text) : null, retryAfter: response.headers.get("retry-after") ?? undefined };
    } catch {
      return { status: 503, body: unavailable("The ledger is unreachable.") };
    }
  } catch {
    return { status: 503, body: unavailable("The ledger is unreachable.") };
  } finally {
    clearTimeout(timer);
  }
}
