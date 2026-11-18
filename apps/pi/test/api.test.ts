import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/api/server.js";
import { GUILD_A, GUILD_B, USER_A, person, primeWork, tempApp } from "./helpers.js";

const hash = createHash("sha256").update("session-token").digest("hex");
const apps: { close(): void }[] = [];

afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

describe("pi api", () => {
  it("hides internals, requires the bearer token, and enforces admin checks", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 9, 0);
    app.services.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: "wage" });
    const server = buildServer({
      services: app.services,
      sqlite: app.sqlite,
      internalToken: "pi-test-token",
      resolveAdmin: async (_guildId, userId) => userId === USER_A,
      botStatus: () => "ready",
    });
    const health = await server.inject({ method: "GET", url: "/healthz" });
    expect(health.statusCode).toBe(200);
    expect(health.body).not.toContain("sqlite");
    expect(health.body).not.toContain("pi-test-token");
    expect((await server.inject({ method: "GET", url: "/v1/me" })).statusCode).toBe(401);

    const created = await server.inject({
      method: "POST",
      url: "/v1/sessions",
      headers: { authorization: "Bearer pi-test-token" },
      payload: {
        tokenHash: hash,
        userId: USER_A,
        username: "ada",
        globalName: "Ada",
        avatar: "a1b2c3d4e5f6789012345678abcdef01",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        guilds: [{ id: GUILD_A, name: "Alpha", icon: null, owner: false, permissions: "0" }],
      },
    });
    expect(created.statusCode).toBe(200);
    const auth = { authorization: "Bearer pi-test-token", "x-session-hash": hash };
    const me = await server.inject({ method: "GET", url: "/v1/me", headers: auth });
    expect(me.statusCode).toBe(200);
    expect(me.json().user.avatar).toBe("a1b2c3d4e5f6789012345678abcdef01");
    const overview = await server.inject({ method: "GET", url: `/v1/guilds/${GUILD_A}/overview`, headers: auth });
    expect(overview.statusCode).toBe(200);
    expect(overview.json().balance).toBe(9);
    expect((await server.inject({ method: "GET", url: `/v1/guilds/${GUILD_B}/overview`, headers: auth })).statusCode).toBe(403);
    const denied = buildServer({
      services: app.services,
      sqlite: app.sqlite,
      internalToken: "pi-test-token",
      resolveAdmin: async () => false,
    });
    expect((await denied.inject({ method: "PATCH", url: `/v1/guilds/${GUILD_A}/settings`, headers: auth, payload: { workMin: 1 } })).statusCode).toBe(403);
    const saved = await server.inject({
      method: "PATCH",
      url: `/v1/guilds/${GUILD_A}/settings`,
      headers: auth,
      payload: { workMin: 4, workMax: 4, workCooldownSeconds: 0 },
    });
    expect(saved.statusCode).toBe(200);
    expect(app.services.universe.getSettings(GUILD_A).workMin).toBe(4);
    app.services.sessions.revoke(hash);
    expect((await server.inject({ method: "GET", url: "/v1/me", headers: auth })).statusCode).toBe(401);
    await server.close();
    await denied.close();
  });
});
