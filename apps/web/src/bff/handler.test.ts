import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { isAllowed, publicationAction, toPiPath } from "./allowlist.js";
import { handleApi, type BffDeps, type OauthTxn } from "./handler.js";
import { readCookies, signJson, verifyJson, type BffEnv } from "./http.js";

const env: BffEnv = {
  piBaseUrl: "https://api.corpbot.app",
  piToken: "pi-token",
  cfId: "cf-id",
  cfSecret: "cf-secret",
  discordClientId: "100000000000000001",
  discordClientSecret: "oauth-secret",
  sessionSecret: "session-secret",
  origins: ["https://corpbot.app", "http://localhost:8888"],
  privacyContact: "",
};

function deps(fetchImpl: typeof fetch, now = () => Date.parse("2026-01-01T00:00:00.000Z")): BffDeps {
  return { env, fetchImpl, now };
}

describe("bff boundary", () => {
  it("rejects paths that are not on the allowlist without calling upstream", async () => {
    let called = false;
    const fetchImpl: typeof fetch = async () => {
      called = true;
      return new Response("{}");
    };
    expect(isAllowed("POST", "/api/health")).toBe(false);
    const response = await handleApi(new Request("https://corpbot.app/api/v1/sessions"), deps(fetchImpl));
    expect(response.status).toBe(404);
    expect(called).toBe(false);
    const sneaky = await handleApi(new Request("https://corpbot.app/api/guilds/not-a-guild/overview"), deps(fetchImpl));
    expect(sneaky.status).toBe(404);
    expect(called).toBe(false);
  });

  it("rejects a mismatched, expired, or missing oauth state before token exchange", async () => {
    const calls: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      calls.push(String(input));
      return new Response("{}");
    };
    const txn: OauthTxn = { state: "expected", verifier: "verifier", exp: Date.parse("2026-01-01T00:05:00.000Z"), origin: "https://corpbot.app" };
    const cookie = `corpbot_oauth=${encodeURIComponent(signJson(txn, env.sessionSecret))}`;
    const mismatch = await handleApi(
      new Request("https://corpbot.app/api/auth/discord/callback?code=abc&state=other", { headers: { cookie } }),
      deps(fetchImpl),
    );
    expect(mismatch.status).toBe(302);
    expect(mismatch.headers.get("location")).toContain("error=signin");
    const expired = await handleApi(
      new Request("https://corpbot.app/api/auth/discord/callback?code=abc&state=expected", { headers: { cookie } }),
      deps(fetchImpl, () => Date.parse("2026-01-01T00:20:00.000Z")),
    );
    expect(expired.status).toBe(302);
    expect(calls).toEqual([]);
  });

  it("requires origin and csrf on mutations and strips unexpected settings fields", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), init: init ?? {} });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };
    const authed = { cookie: "corpbot_session=raw-session; corpbot_csrf=csrf-1" };
    const open = await handleApi(
      new Request("https://corpbot.app/api/auth/logout", { method: "POST", headers: authed }),
      deps(fetchImpl),
    );
    expect(open.status).toBe(403);
    expect(calls).toHaveLength(0);
    const wrongOrigin = await handleApi(
      new Request("https://corpbot.app/api/guilds/100000000000000001/settings", {
        method: "PATCH",
        headers: { ...authed, origin: "https://evil.example", "x-csrf-token": "csrf-1", "content-type": "application/json" },
        body: JSON.stringify({ workMin: 4 }),
      }),
      deps(fetchImpl),
    );
    expect(wrongOrigin.status).toBe(403);
    const saved = await handleApi(
      new Request("https://corpbot.app/api/guilds/100000000000000001/settings", {
        method: "PATCH",
        headers: { ...authed, origin: "https://corpbot.app", "x-csrf-token": "csrf-1", "content-type": "application/json" },
        body: JSON.stringify({ workMin: 4, corporateRevenueRateBps: 1000, evil: "no" }),
      }),
      deps(fetchImpl),
    );
    expect(saved.status).toBe(200);
    const call = calls[0];
    expect(call?.url).toBe("https://api.corpbot.app/v1/guilds/100000000000000001/settings");
    const headers = new Headers(call?.init.headers);
    expect(headers.get("authorization")).toBe("Bearer pi-token");
    expect(headers.get("cf-access-client-id")).toBe("cf-id");
    expect(headers.get("x-session-hash")).toBe(createHash("sha256").update("raw-session").digest("hex"));
    expect(headers.get("x-session-hash")).not.toBe("raw-session");
    expect(JSON.parse(String(call?.init.body))).toEqual({ workMin: 4, corporateRevenueRateBps: 1000 });
  });

  it("exchanges a valid callback without putting the discord token in the browser cookie", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      calls.push({ url, init });
      if (url === "https://discord.com/api/oauth2/token") return new Response(JSON.stringify({ access_token: "discord-access" }));
      if (url === "https://discord.com/api/v10/users/@me") {
        return new Response(JSON.stringify({ id: "200000000000000001", username: "ada", global_name: "Ada", avatar: "a1b2c3d4e5f6789012345678abcdef01" }));
      }
      if (url === "https://discord.com/api/v10/users/@me/guilds") {
        return new Response(JSON.stringify([{ id: "100000000000000001", name: "Alpha", icon: null, owner: true, permissions: "8" }]));
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };
    const txn: OauthTxn = { state: "expected", verifier: "verifier", exp: Date.parse("2026-01-01T00:05:00.000Z"), origin: "https://corpbot.app" };
    const response = await handleApi(
      new Request("https://corpbot.app/api/auth/discord/callback?code=abc&state=expected", {
        headers: { cookie: `corpbot_oauth=${encodeURIComponent(signJson(txn, env.sessionSecret))}` },
      }),
      deps(fetchImpl),
    );
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("https://corpbot.app/app");
    const setCookies = response.headers.getSetCookie?.() ?? [];
    const joined = setCookies.join(";");
    expect(joined).toContain("__Host-corpbot_session=");
    expect(joined).not.toContain("discord-access");
    expect(joined).not.toContain("oauth-secret");
    const session = readCookies(setCookies.find((cookie) => cookie.startsWith("__Host-corpbot_session=")) ?? "");
    expect(session["__Host-corpbot_session"]).toBeTruthy();
    expect(calls.map((call) => call.url)).toEqual([
      "https://discord.com/api/oauth2/token",
      "https://discord.com/api/v10/users/@me",
      "https://discord.com/api/v10/users/@me/guilds",
      "https://api.corpbot.app/v1/sessions",
    ]);
    const sessionCall = calls.find((call) => call.url === "https://api.corpbot.app/v1/sessions");
    const sessionBody = JSON.parse(String(sessionCall?.init?.body));
    expect(sessionBody.avatar).toBe("a1b2c3d4e5f6789012345678abcdef01");
    expect(sessionBody.guilds).toEqual([{ id: "100000000000000001", name: "Alpha", icon: null, owner: true, permissions: "8" }]);
  });

  it("forwards a validated overview history range and drops anything else", async () => {
    const calls: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      calls.push(String(input));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };
    const headers = { cookie: "corpbot_session=raw-session" };
    const history = await handleApi(
      new Request("https://corpbot.app/api/guilds/100000000000000001/overview/history?range=1W", { headers }),
      deps(fetchImpl),
    );
    expect(history.status).toBe(200);
    expect(calls).toEqual(["https://api.corpbot.app/v1/guilds/100000000000000001/overview/history?range=1W"]);
    const rejected = await handleApi(
      new Request("https://corpbot.app/api/guilds/100000000000000001/overview/history?range=2D", { headers }),
      deps(fetchImpl),
    );
    expect(rejected.status).toBe(404);
    expect(calls).toHaveLength(1);
    expect(isAllowed("POST", "/api/guilds/100000000000000001/overview/history")).toBe(false);
  });

  it("keeps a corporation path through sign-in and serves a logo without sniffing", async () => {
    const next = "/app/100000000000000001/corporations/c0123456789abcdef01234567";
    const start = await handleApi(new Request(`https://corpbot.app/api/auth/discord/start?next=${encodeURIComponent(next)}`), deps(async () => new Response("{}")));
    const started = readCookies(start.headers.getSetCookie?.().find((cookie) => cookie.startsWith("corpbot_oauth=")) ?? "");
    expect(verifyJson<OauthTxn>(started.corpbot_oauth ?? "", env.sessionSecret)?.next).toBe(next);
    const rejected = await handleApi(
      new Request("https://corpbot.app/api/auth/discord/start?next=https://evil.example/app"),
      deps(async () => new Response("{}")),
    );
    const dropped = readCookies(rejected.headers.getSetCookie?.().find((cookie) => cookie.startsWith("corpbot_oauth=")) ?? "");
    expect(verifyJson<OauthTxn>(dropped.corpbot_oauth ?? "", env.sessionSecret)?.next).toBeUndefined();

    const png = Uint8Array.from([137, 80, 78, 71]);
    const logo = await handleApi(
      new Request("https://corpbot.app/api/guilds/100000000000000001/corporations/c0123456789abcdef01234567/logo?v=l0123456789abcdef01234567", {
        headers: { cookie: "corpbot_session=raw-session" },
      }),
      deps(async () => new Response(png, { status: 200, headers: { "content-type": "image/png" } })),
    );
    expect(logo.status).toBe(200);
    expect(logo.headers.get("content-type")).toBe("image/png");
    expect(logo.headers.get("cache-control")).toContain("immutable");
    expect(logo.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await logo.arrayBuffer())).toEqual(png);
    expect(toPiPath("/api/guilds/100000000000000001/corporations", new URLSearchParams("q=Acme"))).toBe(
      "/v1/guilds/100000000000000001/corporations?q=Acme",
    );
    expect(publicationAction({ action: "retry", note: "no" })).toEqual({ action: "retry" });
    expect(publicationAction({ action: "delete" })).toBeNull();
  });

  it("forwards a wage edit and refuses a wage that is not a whole amount", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), init: init ?? {} });
      return new Response(JSON.stringify({ wage: 25 }), { status: 200 });
    };
    const path = "/api/guilds/100000000000000001/corporations/c0123456789abcdef01234567/members/200000000000000002/wage";
    expect(isAllowed("PATCH", path)).toBe(true);
    expect(toPiPath(path, new URLSearchParams())).toBe(
      "/v1/guilds/100000000000000001/corporations/c0123456789abcdef01234567/members/200000000000000002/wage",
    );
    const authed = { cookie: "corpbot_session=raw-session; corpbot_csrf=csrf-1", origin: "https://corpbot.app", "x-csrf-token": "csrf-1", "content-type": "application/json" };
    const saved = await handleApi(
      new Request(`https://corpbot.app${path}`, { method: "PATCH", headers: authed, body: JSON.stringify({ wage: 25, evil: "no" }) }),
      deps(fetchImpl),
    );
    expect(saved.status).toBe(200);
    expect(calls[0]?.url).toBe("https://api.corpbot.app/v1/guilds/100000000000000001/corporations/c0123456789abcdef01234567/members/200000000000000002/wage");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ wage: 25 });
    const rejected = await handleApi(
      new Request(`https://corpbot.app${path}`, { method: "PATCH", headers: authed, body: JSON.stringify({ wage: -1 }) }),
      deps(fetchImpl),
    );
    expect(rejected.status).toBe(422);
    expect(calls).toHaveLength(1);
  });

  it("forwards a firing and drops extra fields", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), init: init ?? {} });
      return new Response(JSON.stringify({ companyId: "c0123456789abcdef01234567", userId: "200000000000000002", name: "Payroll Co" }), { status: 200 });
    };
    const path = "/api/guilds/100000000000000001/corporations/c0123456789abcdef01234567/members/200000000000000002/fire";
    expect(isAllowed("POST", path)).toBe(true);
    expect(toPiPath(path, new URLSearchParams())).toBe(
      "/v1/guilds/100000000000000001/corporations/c0123456789abcdef01234567/members/200000000000000002/fire",
    );
    const authed = { cookie: "corpbot_session=raw-session; corpbot_csrf=csrf-1", origin: "https://corpbot.app", "x-csrf-token": "csrf-1", "content-type": "application/json" };
    const fired = await handleApi(
      new Request(`https://corpbot.app${path}`, { method: "POST", headers: authed, body: JSON.stringify({ evil: "no" }) }),
      deps(fetchImpl),
    );
    expect(fired.status).toBe(200);
    expect(calls[0]?.url).toBe("https://api.corpbot.app/v1/guilds/100000000000000001/corporations/c0123456789abcdef01234567/members/200000000000000002/fire");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({});
    const rejected = await handleApi(
      new Request(`https://corpbot.app${path}`, { method: "POST", headers: authed, body: "null" }),
      deps(fetchImpl),
    );
    expect(rejected.status).toBe(422);
    expect(calls).toHaveLength(1);
  });

  it("forwards leaving a corporation and drops extra fields", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), init: init ?? {} });
      return new Response(JSON.stringify({ companyId: "c0123456789abcdef01234567", name: "Payroll Co", left: true }), { status: 200 });
    };
    const path = "/api/guilds/100000000000000001/corporations/c0123456789abcdef01234567/members/200000000000000002/leave";
    expect(isAllowed("POST", path)).toBe(true);
    expect(toPiPath(path, new URLSearchParams())).toBe(
      "/v1/guilds/100000000000000001/corporations/c0123456789abcdef01234567/members/200000000000000002/leave",
    );
    const authed = { cookie: "corpbot_session=raw-session; corpbot_csrf=csrf-1", origin: "https://corpbot.app", "x-csrf-token": "csrf-1", "content-type": "application/json" };
    const left = await handleApi(
      new Request(`https://corpbot.app${path}`, { method: "POST", headers: authed, body: JSON.stringify({ evil: "no" }) }),
      deps(fetchImpl),
    );
    expect(left.status).toBe(200);
    expect(calls[0]?.url).toBe("https://api.corpbot.app/v1/guilds/100000000000000001/corporations/c0123456789abcdef01234567/members/200000000000000002/leave");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({});
    const rejected = await handleApi(
      new Request(`https://corpbot.app${path}`, { method: "POST", headers: authed, body: "null" }),
      deps(fetchImpl),
    );
    expect(rejected.status).toBe(422);
    expect(calls).toHaveLength(1);
  });

  it("forwards a rescinded offer and drops extra fields", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), init: init ?? {} });
      return new Response(JSON.stringify({ offerId: "o0123456789abcdef01234567", companyId: "c0123456789abcdef01234567", recipientUserId: "200000000000000002" }), {
        status: 200,
      });
    };
    const path = "/api/guilds/100000000000000001/corporations/c0123456789abcdef01234567/offers/o0123456789abcdef01234567/rescind";
    expect(isAllowed("POST", path)).toBe(true);
    expect(toPiPath(path, new URLSearchParams())).toBe(
      "/v1/guilds/100000000000000001/corporations/c0123456789abcdef01234567/offers/o0123456789abcdef01234567/rescind",
    );
    const authed = { cookie: "corpbot_session=raw-session; corpbot_csrf=csrf-1", origin: "https://corpbot.app", "x-csrf-token": "csrf-1", "content-type": "application/json" };
    const rescinded = await handleApi(new Request(`https://corpbot.app${path}`, { method: "POST", headers: authed, body: JSON.stringify({ evil: "no" }) }), deps(fetchImpl));
    expect(rescinded.status).toBe(200);
    expect(calls[0]?.url).toBe("https://api.corpbot.app/v1/guilds/100000000000000001/corporations/c0123456789abcdef01234567/offers/o0123456789abcdef01234567/rescind");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({});
    const rejected = await handleApi(new Request(`https://corpbot.app${path}`, { method: "POST", headers: authed, body: "null" }), deps(fetchImpl));
    expect(rejected.status).toBe(422);
    expect(calls).toHaveLength(1);
  });
});
