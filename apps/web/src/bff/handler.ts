import { discordAvatarHash, discordInviteUrl } from "@corpbot/shared";
import { isAllowed, normalizeApiPath, settingsPatch, toPiPath } from "./allowlist.js";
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

export type OauthTxn = { state: string; verifier: string; exp: number; origin: string };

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
  });
}

async function health(deps: BffDeps): Promise<Response> {
  if (!deps.env.piBaseUrl || !deps.env.piToken) return json(503, { ok: false, upstream: "unconfigured" });
  const upstream = await piFetch(deps, "/healthz", { method: "GET" });
  if (upstream.status === 200) return json(200, { ok: true, upstream: "up" });
  return json(503, { ok: false, upstream: "down" });
}

function startLogin(request: Request, deps: BffDeps): Response {
  const origin = originFrom(request, deps.env);
  if (!origin || !deps.env.discordClientId || !deps.env.discordClientSecret || !deps.env.sessionSecret) {
    return json(503, unavailable("Sign-in is not configured."));
  }
  const state = randomToken(16);
  const verifier = randomToken(32);
  const txn: OauthTxn = { state, verifier, exp: deps.now() + 10 * 60 * 1000, origin };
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
  return redirect(`${txn.origin}/app`, [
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
  if (request.method === "PATCH") {
    const denied = assertMutation(request, deps.env);
    if (denied) return denied;
  }
  const hash = currentSessionHash(request);
  if (!hash) return json(401, { error: { code: "UNAUTHENTICATED", message: "Sign in required." } });
  const path = toPiPath(pathname, search);
  if (!path) return json(404, { error: { code: "NOT_FOUND", message: "Not found." } });
  let body: unknown;
  if (request.method === "PATCH") {
    const text = await request.text();
    if (text.length > 65_536) return json(413, { error: { code: "INVALID", message: "That request is too large." } });
    try {
      body = settingsPatch(text ? JSON.parse(text) : {});
    } catch {
      return json(422, { error: { code: "INVALID", message: "That request is not valid." } });
    }
    if (!body) return json(422, { error: { code: "INVALID", message: "Settings must be an object." } });
  }
  const upstream = await piFetch(deps, path, { method: request.method, sessionHash: hash, body });
  return json(upstream.status, upstream.body ?? { error: { code: "UNAVAILABLE", message: "The ledger is unreachable." } });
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

async function piFetch(
  deps: BffDeps,
  path: string,
  init: { method: string; body?: unknown; sessionHash?: string },
): Promise<{ status: number; body: unknown }> {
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
  const timer = setTimeout(() => controller.abort(), 8000);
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
      return { status: response.status, body: text ? JSON.parse(text) : null };
    } catch {
      return { status: 503, body: unavailable("The ledger is unreachable.") };
    }
  } catch {
    return { status: 503, body: unavailable("The ledger is unreachable.") };
  } finally {
    clearTimeout(timer);
  }
}
