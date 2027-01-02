import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/api/server.js";
import { writeAccess } from "../src/domains/cargo/access.js";
import { GUILD_A, GUILD_B, USER_A, USER_B, eligibleLookup, primeWork, tempApp } from "./helpers.js";
import { withImmediate } from "../src/db/tx.js";

const hashA = createHash("sha256").update("session-a").digest("hex");
const hashB = createHash("sha256").update("session-b").digest("hex");
const apps: ReturnType<typeof tempApp>[] = [];

afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

describe("cargo api", () => {
  it("hides another server's voyage and accepts a raw photo upload", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 10);
    primeWork(app.services, GUILD_B, 10);
    withImmediate(app.sqlite, () => {
      app.services.universe.ensurePersonUnlocked(GUILD_A, USER_B, "Bea");
    });
    writeAccess(app.sqlite, { mode: "pilot", guildIds: [GUILD_A] });
    const settings = app.services.cargo.settings.get(GUILD_A);
    app.services.cargo.settings.update(GUILD_A, USER_A, settings.revision, { enabled: true, reviewerRoleId: "300000000000000001" });
    const from = app.services.cargo.settings.addPort(GUILD_A, "Oconomowoc", "OCO");
    const to = app.services.cargo.settings.addPort(GUILD_A, "Milwaukee", "MKE");
    const server = buildServer({
      services: app.services,
      sqlite: app.sqlite,
      internalToken: "pi-test-token",
      resolveAdmin: async () => true,
      resolveCargoCapabilities: async (_guild, userId) => ({
        owner: userId === USER_A,
        administrator: userId === USER_A,
        manageGuild: userId === USER_A,
        reviewer: userId === USER_A,
      }),
      lookupMember: eligibleLookup(),
    });
    const auth = { authorization: "Bearer pi-test-token" };
    await server.inject({
      method: "POST",
      url: "/v1/sessions",
      headers: auth,
      payload: {
        tokenHash: hashB,
        userId: USER_B,
        username: "bea",
        globalName: "Bea",
        avatar: null,
        expiresAt: "2099-01-01T00:00:00.000Z",
        guilds: [{ id: GUILD_A, name: "A", icon: null, owner: false, permissions: "0" }],
      },
    });
    await server.inject({
      method: "POST",
      url: "/v1/sessions",
      headers: auth,
      payload: {
        tokenHash: hashA,
        userId: USER_A,
        username: "ada",
        globalName: "Ada",
        avatar: null,
        expiresAt: "2099-01-01T00:00:00.000Z",
        guilds: [
          { id: GUILD_A, name: "A", icon: null, owner: true, permissions: "8" },
          { id: GUILD_B, name: "B", icon: null, owner: true, permissions: "8" },
        ],
      },
    });
    const started = await server.inject({
      method: "POST",
      url: `/v1/guilds/${GUILD_A}/cargo/runs`,
      headers: { ...auth, "x-session-hash": hashB },
      payload: {
        requestId: "start-api-1",
        vesselName: "Kestrel",
        propulsion: "steam",
        registrationStatus: "registered",
        fromPortId: from.id,
        toPortId: to.id,
        cargo: ["coal"],
      },
    });
    expect(started.statusCode).toBe(200);
    const runId = (started.json() as { run: { id: string } }).run.id;
    const uploaded = await server.inject({
      method: "POST",
      url: `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/evidence?category=before_loading&requestId=upload-api-1`,
      headers: { ...auth, "x-session-hash": hashB, "content-type": "application/octet-stream" },
      payload: png,
    });
    expect(uploaded.statusCode).toBe(200);
    const evidenceId = (uploaded.json() as { evidenceId: string }).evidenceId;
    const image = await server.inject({
      method: "GET",
      url: `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/evidence/${evidenceId}?size=thumb`,
      headers: { ...auth, "x-session-hash": hashB },
    });
    expect(image.statusCode).toBe(200);
    expect(image.headers["cache-control"]).toBe("private, no-store");
    const other = await server.inject({
      method: "GET",
      url: `/v1/guilds/${GUILD_B}/cargo/runs/${runId}`,
      headers: { ...auth, "x-session-hash": hashA },
    });
    expect(other.statusCode).toBe(404);
    await server.close();
  });

  it("returns cached reviewer identity from sqlite and keeps player payloads free of other owners", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 10);
    withImmediate(app.sqlite, () => {
      app.services.universe.ensurePersonUnlocked(GUILD_A, USER_B, "Bea");
    });
    writeAccess(app.sqlite, { mode: "pilot", guildIds: [GUILD_A] });
    const settings = app.services.cargo.settings.get(GUILD_A);
    app.services.cargo.settings.update(GUILD_A, USER_A, settings.revision, { enabled: true, reviewerRoleId: "300000000000000001" });
    const from = app.services.cargo.settings.addPort(GUILD_A, "Oconomowoc", "OCO");
    const to = app.services.cargo.settings.addPort(GUILD_A, "Milwaukee", "MKE");
    const server = buildServer({
      services: app.services,
      sqlite: app.sqlite,
      internalToken: "pi-test-token",
      resolveAdmin: async () => true,
      resolveCargoCapabilities: async (_guild, userId) => ({
        owner: userId === USER_A,
        administrator: userId === USER_A,
        manageGuild: userId === USER_A,
        reviewer: userId === USER_A,
      }),
      lookupMember: eligibleLookup(),
      lookupUsers: async () => {
        throw new Error("Cargo identity reads must not fetch Discord users.");
      },
      lookupGuildIdentity: async () => {
        throw new Error("Cargo identity reads must not fetch Discord members.");
      },
    });
    const auth = { authorization: "Bearer pi-test-token" };
    await server.inject({
      method: "POST",
      url: "/v1/sessions",
      headers: auth,
      payload: {
        tokenHash: hashB,
        userId: USER_B,
        username: "bea",
        globalName: "Bea",
        avatar: null,
        expiresAt: "2099-01-01T00:00:00.000Z",
        guilds: [{ id: GUILD_A, name: "A", icon: null, owner: false, permissions: "0" }],
      },
    });
    await server.inject({
      method: "POST",
      url: "/v1/sessions",
      headers: auth,
      payload: {
        tokenHash: hashA,
        userId: USER_A,
        username: "ada",
        globalName: "Ada",
        avatar: null,
        expiresAt: "2099-01-01T00:00:00.000Z",
        guilds: [{ id: GUILD_A, name: "A", icon: null, owner: true, permissions: "8" }],
      },
    });
    app.sqlite.prepare("UPDATE discord_users SET username = ?, avatar = ? WHERE user_id = ?").run("bea", "c1b2c3d4e5f6789012345678abcdef01", USER_B);
    app.sqlite.prepare("UPDATE universe_members SET guild_avatar = ? WHERE guild_id = ? AND user_id = ?").run("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", GUILD_A, USER_B);
    const started = await server.inject({
      method: "POST",
      url: `/v1/guilds/${GUILD_A}/cargo/runs`,
      headers: { ...auth, "x-session-hash": hashB },
      payload: {
        requestId: "start-identity-1",
        vesselName: "Kestrel",
        propulsion: "steam",
        registrationStatus: "registered",
        fromPortId: from.id,
        toPortId: to.id,
        cargo: ["coal"],
      },
    });
    expect(started.statusCode).toBe(200);
    const runId = (started.json() as { run: { id: string } }).run.id;
    const before = app.sqlite
      .prepare("SELECT guild_avatar, identity_viewed_at, identity_refreshed_at FROM universe_members WHERE guild_id = ? AND user_id = ?")
      .get(GUILD_A, USER_B);
    const queue = await server.inject({
      method: "GET",
      url: `/v1/guilds/${GUILD_A}/cargo/runs?scope=live`,
      headers: { ...auth, "x-session-hash": hashA },
    });
    expect(queue.statusCode).toBe(200);
    expect(queue.json().runs[0]).toEqual(
      expect.objectContaining({
        ownerUserId: USER_B,
        ownerUsername: "bea",
        ownerAvatar: "c1b2c3d4e5f6789012345678abcdef01",
        ownerGuildAvatar: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      }),
    );
    const voyage = await server.inject({
      method: "GET",
      url: `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`,
      headers: { ...auth, "x-session-hash": hashA },
    });
    expect(voyage.json().run).toEqual(
      expect.objectContaining({
        ownerUserId: USER_B,
        ownerAvatar: "c1b2c3d4e5f6789012345678abcdef01",
        ownerGuildAvatar: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      }),
    );
    const player = await server.inject({
      method: "GET",
      url: `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`,
      headers: { ...auth, "x-session-hash": hashB },
    });
    expect(player.json().run.ownerUserId).toBeUndefined();
    expect(
      app.sqlite
        .prepare("SELECT guild_avatar, identity_viewed_at, identity_refreshed_at FROM universe_members WHERE guild_id = ? AND user_id = ?")
        .get(GUILD_A, USER_B),
    ).toEqual(before);
    await server.close();
  });
});
