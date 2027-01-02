import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/api/server.js";
import { createIdentityRefresh, IDENTITY_LOOKUP_HANG_MS, IDENTITY_TTL_MS } from "../src/discord/identity-refresh.js";
import { GUILD_A, USER_A, USER_B, person, primeWork, tempApp } from "./helpers.js";

const hash = createHash("sha256").update("identity-refresh").digest("hex");
const apps: { close(): void }[] = [];
const OLD_AVATAR = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const NEW_AVATAR = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const GUILD_AVATAR = "cccccccccccccccccccccccccccccccc";

afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

function hoursAgo(hours: number): string {
  return new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
}

describe("identity refresh", () => {
  it("refreshes Ensign's avatar after a Discord change without requiring Ensign to interact", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 9, 0);
    const created = app.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_A, "josh"),
      name: "Josh Corp",
      idempotencyKey: "josh-corp-ensign",
    });
    app.services.companies.join({ guildId: GUILD_A, person: person(USER_B, "ensign"), company: "Josh Corp", idempotencyKey: "join-ensign" });
    app.sqlite
      .prepare("UPDATE discord_users SET username = ?, global_name = ?, avatar = ?, profile_refreshed_at = ? WHERE user_id = ?")
      .run("ensign", "Ensign", OLD_AVATAR, hoursAgo(2), USER_B);
    app.sqlite
      .prepare("UPDATE universe_members SET guild_avatar = ?, identity_refreshed_at = ? WHERE guild_id = ? AND user_id = ?")
      .run("", hoursAgo(2), GUILD_A, USER_B);
    app.services.sessions.create({
      tokenHash: hash,
      userId: USER_A,
      username: "josh",
      globalName: "Josh",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      guilds: [{ id: GUILD_A, name: "Alpha", icon: null, owner: false, permissions: "0" }],
    });
    let lookups = 0;
    const server = buildServer({
      services: app.services,
      sqlite: app.sqlite,
      internalToken: "pi-test-token",
      resolveAdmin: async () => false,
      lookupGuildIdentity: async (_guildId, userId) => {
        lookups += 1;
        if (userId !== USER_B) {
          return { userId, username: "josh", globalName: "Josh", nickname: null, avatar: null, guildAvatar: null };
        }
        return { userId, username: "ensign", globalName: "Ensign", nickname: null, avatar: NEW_AVATAR, guildAvatar: GUILD_AVATAR };
      },
    });
    const response = await server.inject({
      method: "GET",
      url: `/v1/guilds/${GUILD_A}/corporations/${created.companyId}`,
      headers: { authorization: "Bearer pi-test-token", "x-session-hash": hash },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().members).toEqual(
      expect.arrayContaining([expect.objectContaining({ userId: USER_B, avatar: NEW_AVATAR, guildAvatar: GUILD_AVATAR })]),
    );
    expect(lookups).toBeGreaterThan(0);
    await server.close();
  });

  it("does not let an unrelated person write postpone a needed refresh", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 4);
    app.services.universe.rememberUsers([{ userId: USER_B, username: "ensign", globalName: "Ensign", avatar: OLD_AVATAR }]);
    app.sqlite.prepare("UPDATE discord_users SET profile_refreshed_at = ? WHERE user_id = ?").run(hoursAgo(2), USER_B);
    app.sqlite
      .prepare("UPDATE universe_members SET guild_avatar = ?, identity_refreshed_at = ? WHERE guild_id = ? AND user_id = ?")
      .run("", hoursAgo(2), GUILD_A, USER_B);
    app.services.universe.ensurePersonUnlocked(GUILD_A, USER_B, "ensign", "Ensign");
    const refresh = createIdentityRefresh({
      sqlite: app.sqlite,
      universe: app.services.universe,
      lookup: async () => ({ userId: USER_B, username: "ensign", globalName: "Ensign", nickname: null, avatar: NEW_AVATAR, guildAvatar: null }),
    });
    expect(refresh.staleIds(GUILD_A, [USER_B])).toEqual([USER_B]);
    await refresh.refreshShown(GUILD_A, [USER_B]);
    expect(app.sqlite.prepare("SELECT avatar FROM discord_users WHERE user_id = ?").get(USER_B)).toEqual({ avatar: NEW_AVATAR });
  });

  it("deduplicates concurrent lookups and backs off a departed member", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 4);
    app.services.universe.ensurePersonUnlocked(GUILD_A, USER_B, "ensign", "Ensign");
    let lookups = 0;
    const refresh = createIdentityRefresh({
      sqlite: app.sqlite,
      universe: app.services.universe,
      lookup: async () => {
        lookups += 1;
        await new Promise((resolve) => setTimeout(resolve, 20));
        return null;
      },
    });
    await Promise.all([refresh.lookupOnce(GUILD_A, USER_B), refresh.lookupOnce(GUILD_A, USER_B)]);
    expect(lookups).toBe(1);
    await refresh.refreshShown(GUILD_A, [USER_B]);
    const failed = app.sqlite
      .prepare("SELECT identity_fail_count AS fails, identity_retry_at AS retryAt FROM universe_members WHERE guild_id = ? AND user_id = ?")
      .get(GUILD_A, USER_B) as { fails: number; retryAt: string };
    expect(failed.fails).toBeGreaterThan(0);
    expect(Date.parse(failed.retryAt)).toBeGreaterThan(Date.now());
    const before = lookups;
    await refresh.refreshShown(GUILD_A, [USER_B]);
    expect(lookups).toBe(before);
  });

  it("returns cached company identity quickly when Discord is unavailable", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 9, 0);
    const created = app.services.companies.create({
      guildId: GUILD_A,
      founder: { userId: USER_B, username: "ensign", globalName: "Ensign" },
      name: "Atreides",
      idempotencyKey: "atreides-outage",
    });
    app.sqlite
      .prepare("UPDATE discord_users SET avatar = ?, profile_refreshed_at = ? WHERE user_id = ?")
      .run(OLD_AVATAR, hoursAgo(2), USER_B);
    app.sqlite
      .prepare("UPDATE universe_members SET guild_avatar = ?, identity_refreshed_at = ? WHERE guild_id = ? AND user_id = ?")
      .run("", hoursAgo(2), GUILD_A, USER_B);
    app.services.sessions.create({
      tokenHash: hash,
      userId: USER_A,
      username: "josh",
      globalName: "Josh",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      guilds: [{ id: GUILD_A, name: "Alpha", icon: null, owner: false, permissions: "0" }],
    });
    const server = buildServer({
      services: app.services,
      sqlite: app.sqlite,
      internalToken: "pi-test-token",
      resolveAdmin: async () => false,
      lookupGuildIdentity: async () => {
        await new Promise((resolve) => setTimeout(resolve, 4_000));
        return null;
      },
    });
    const started = Date.now();
    const response = await server.inject({
      method: "GET",
      url: `/v1/guilds/${GUILD_A}/corporations/${created.companyId}`,
      headers: { authorization: "Bearer pi-test-token", "x-session-hash": hash },
    });
    expect(Date.now() - started).toBeLessThan(3_500);
    expect(response.statusCode).toBe(200);
    expect(response.json().members[0].avatar).toBe(OLD_AVATAR);
    await server.close();
  });

  it("sweeps a stale active member and ignores a historical inactive member", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 9, 0);
    app.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_A, "josh"),
      name: "Josh Corp",
      idempotencyKey: "josh-corp-sweep",
    });
    app.sqlite.prepare("INSERT INTO discord_users (user_id, username, global_name, avatar, updated_at) VALUES (?, 'ghost', 'Ghost', ?, ?)").run(
      "200000000000000099",
      OLD_AVATAR,
      hoursAgo(5),
    );
    app.sqlite
      .prepare("INSERT INTO universe_members (guild_id, user_id, created_at, guild_avatar, identity_refreshed_at) VALUES (?, ?, ?, ?, ?)")
      .run(GUILD_A, "200000000000000099", hoursAgo(5), "", hoursAgo(5));
    app.sqlite.prepare("UPDATE discord_users SET avatar = ?, profile_refreshed_at = ? WHERE user_id = ?").run(OLD_AVATAR, hoursAgo(2), USER_A);
    app.sqlite
      .prepare("UPDATE universe_members SET guild_avatar = ?, identity_refreshed_at = ? WHERE guild_id = ? AND user_id = ?")
      .run("", hoursAgo(2), GUILD_A, USER_A);
    const seen: string[] = [];
    const refresh = createIdentityRefresh({
      sqlite: app.sqlite,
      universe: app.services.universe,
      lookup: async (_guildId, userId) => {
        seen.push(userId);
        return { userId, username: "josh", globalName: "Josh", nickname: null, avatar: NEW_AVATAR, guildAvatar: null };
      },
    });
    await refresh.sweep();
    expect(seen).toContain(USER_A);
    expect(seen).not.toContain("200000000000000099");
    expect(IDENTITY_TTL_MS).toBe(60 * 60 * 1000);
  });

  it("uses one 2.5s budget for a parallel identity batch", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 4);
    const ids = [USER_A, USER_B, "200000000000000003", "200000000000000004", "200000000000000005"];
    for (const userId of ids) {
      app.services.universe.ensurePersonUnlocked(GUILD_A, userId, `user${userId.slice(-1)}`, `User ${userId.slice(-1)}`);
      app.sqlite.prepare("UPDATE discord_users SET avatar = ?, profile_refreshed_at = ? WHERE user_id = ?").run(OLD_AVATAR, hoursAgo(2), userId);
      app.sqlite
        .prepare("UPDATE universe_members SET guild_avatar = ?, identity_refreshed_at = ? WHERE guild_id = ? AND user_id = ?")
        .run("", hoursAgo(2), GUILD_A, userId);
    }
    const refresh = createIdentityRefresh({
      sqlite: app.sqlite,
      universe: app.services.universe,
      lookup: async (_guildId, userId) => {
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        return { userId, username: "ensign", globalName: "Ensign", nickname: null, avatar: NEW_AVATAR, guildAvatar: null };
      },
    });
    const started = Date.now();
    await refresh.refreshShown(GUILD_A, ids);
    expect(Date.now() - started).toBeLessThan(3_200);
  });

  it("does not overlap sweeper runs or drop queued overflow", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 4);
    const ids = ["200000000000000011", "200000000000000012", "200000000000000013", "200000000000000014", "200000000000000015", "200000000000000016"];
    for (const userId of ids) {
      app.services.universe.ensurePersonUnlocked(GUILD_A, userId, `m${userId.slice(-2)}`, `M ${userId.slice(-2)}`);
      app.sqlite.prepare("UPDATE discord_users SET avatar = ?, profile_refreshed_at = ? WHERE user_id = ?").run(OLD_AVATAR, hoursAgo(2), userId);
      app.sqlite
        .prepare("UPDATE universe_members SET guild_avatar = ?, identity_refreshed_at = ?, identity_viewed_at = ? WHERE guild_id = ? AND user_id = ?")
        .run("", hoursAgo(2), new Date().toISOString(), GUILD_A, userId);
    }
    let active = 0;
    let maxActive = 0;
    const refresh = createIdentityRefresh({
      sqlite: app.sqlite,
      universe: app.services.universe,
      lookup: async (_guildId, userId) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 40));
        active -= 1;
        return { userId, username: "member", globalName: "Member", nickname: null, avatar: NEW_AVATAR, guildAvatar: null };
      },
    });
    await refresh.refreshShown(GUILD_A, ids);
    expect(refresh.queuedCount()).toBe(1);
    const first = refresh.sweep();
    const overlapped = await refresh.sweep();
    expect(overlapped).toBe(0);
    await first;
    expect(maxActive).toBeLessThanOrEqual(5);
    expect(refresh.queuedCount()).toBe(0);
  });

  it("reuses an in-flight lookup after the request budget expires", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 4);
    app.services.universe.ensurePersonUnlocked(GUILD_A, USER_B, "ensign", "Ensign");
    app.sqlite.prepare("UPDATE discord_users SET avatar = ?, profile_refreshed_at = ? WHERE user_id = ?").run(OLD_AVATAR, hoursAgo(2), USER_B);
    app.sqlite
      .prepare("UPDATE universe_members SET guild_avatar = ?, identity_refreshed_at = ? WHERE guild_id = ? AND user_id = ?")
      .run("", hoursAgo(2), GUILD_A, USER_B);
    let lookups = 0;
    const refresh = createIdentityRefresh({
      sqlite: app.sqlite,
      universe: app.services.universe,
      lookup: async (_guildId, userId) => {
        lookups += 1;
        await new Promise((resolve) => setTimeout(resolve, 2_800));
        return { userId, username: "ensign", globalName: "Ensign", nickname: null, avatar: NEW_AVATAR, guildAvatar: null };
      },
    });
    await refresh.refreshShown(GUILD_A, [USER_B]);
    expect(lookups).toBe(1);
    await refresh.refreshShown(GUILD_A, [USER_B]);
    expect(lookups).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(app.sqlite.prepare("SELECT avatar FROM discord_users WHERE user_id = ?").get(USER_B)).toEqual({ avatar: NEW_AVATAR });
  });

  it("shows a completed background refresh on the next Dashboard read", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 9, 0);
    const created = app.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_A, "josh"),
      name: "Josh Corp",
      idempotencyKey: "josh-corp-background",
    });
    app.sqlite.prepare("UPDATE discord_users SET avatar = ?, profile_refreshed_at = ? WHERE user_id = ?").run(OLD_AVATAR, hoursAgo(2), USER_A);
    app.sqlite
      .prepare("UPDATE universe_members SET guild_avatar = ?, identity_refreshed_at = ? WHERE guild_id = ? AND user_id = ?")
      .run("", hoursAgo(2), GUILD_A, USER_A);
    app.services.sessions.create({
      tokenHash: hash,
      userId: USER_A,
      username: "josh",
      globalName: "Josh",
      avatar: OLD_AVATAR,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      guilds: [{ id: GUILD_A, name: "Alpha", icon: null, owner: false, permissions: "0" }],
    });
    const server = buildServer({
      services: app.services,
      sqlite: app.sqlite,
      internalToken: "pi-test-token",
      resolveAdmin: async () => false,
      lookupGuildIdentity: async (_guildId, userId) => {
        await new Promise((resolve) => setTimeout(resolve, 3_000));
        return { userId, username: "josh", globalName: "Josh", nickname: null, avatar: NEW_AVATAR, guildAvatar: null };
      },
    });
    const headers = { authorization: "Bearer pi-test-token", "x-session-hash": hash };
    const first = await server.inject({ method: "GET", url: `/v1/guilds/${GUILD_A}/corporations/${created.companyId}`, headers });
    expect(first.json().ceoAvatar).toBe(OLD_AVATAR);
    await new Promise((resolve) => setTimeout(resolve, 800));
    const me = await server.inject({ method: "GET", url: "/v1/me", headers });
    expect(me.json().user.avatar).toBe(NEW_AVATAR);
    const second = await server.inject({ method: "GET", url: `/v1/guilds/${GUILD_A}/corporations/${created.companyId}`, headers });
    expect(second.json().ceoAvatar).toBe(NEW_AVATAR);
    await server.close();
  });

  it("expires a hung lookup so the in-flight slot cannot stick", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 4);
    app.services.universe.ensurePersonUnlocked(GUILD_A, USER_B, "ensign", "Ensign");
    let lookups = 0;
    const refresh = createIdentityRefresh({
      sqlite: app.sqlite,
      universe: app.services.universe,
      hangMs: 40,
      lookup: async () => {
        lookups += 1;
        await new Promise(() => {});
        return null;
      },
    });
    const started = Date.now();
    await expect(refresh.lookupOnce(GUILD_A, USER_B)).rejects.toThrow(/hung/);
    expect(Date.now() - started).toBeLessThan(250);
    expect(refresh.inflightCount()).toBe(0);
    const retry = refresh.lookupOnce(GUILD_A, USER_B);
    expect(lookups).toBe(2);
    expect(refresh.inflightCount()).toBe(1);
    await expect(retry).rejects.toThrow(/hung/);
    expect(IDENTITY_LOOKUP_HANG_MS).toBe(10_000);
  });

  it("does not wait out the request budget again for a lookup that already overran", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 4);
    app.services.universe.ensurePersonUnlocked(GUILD_A, USER_B, "ensign", "Ensign");
    app.sqlite.prepare("UPDATE discord_users SET avatar = ?, profile_refreshed_at = ? WHERE user_id = ?").run(OLD_AVATAR, hoursAgo(2), USER_B);
    app.sqlite
      .prepare("UPDATE universe_members SET guild_avatar = ?, identity_refreshed_at = ? WHERE guild_id = ? AND user_id = ?")
      .run("", hoursAgo(2), GUILD_A, USER_B);
    let lookups = 0;
    const refresh = createIdentityRefresh({
      sqlite: app.sqlite,
      universe: app.services.universe,
      lookupMs: 40,
      hangMs: 250,
      lookup: async () => {
        lookups += 1;
        await new Promise(() => {});
        return null;
      },
    });
    const firstStarted = Date.now();
    await refresh.refreshShown(GUILD_A, [USER_B]);
    expect(Date.now() - firstStarted).toBeGreaterThanOrEqual(35);
    expect(Date.now() - firstStarted).toBeLessThan(150);
    const secondStarted = Date.now();
    await refresh.refreshShown(GUILD_A, [USER_B]);
    expect(Date.now() - secondStarted).toBeLessThan(30);
    expect(lookups).toBe(1);
    expect(refresh.inflightCount()).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 280));
    expect(refresh.inflightCount()).toBe(0);
  });
});
