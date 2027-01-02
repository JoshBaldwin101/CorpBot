import { createHash } from "node:crypto";
import { companyDetailSchema } from "@corpbot/shared";
import { afterEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/api/server.js";
import { createServices } from "../src/domains/services.js";
import { GUILD_A, GUILD_B, USER_A, USER_B, person, primeWork, tempApp } from "./helpers.js";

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
    expect((app.sqlite.prepare("SELECT avatar FROM discord_users WHERE user_id = ?").get(USER_A) as { avatar: string }).avatar).toBe(
      "a1b2c3d4e5f6789012345678abcdef01",
    );
    const auth = { authorization: "Bearer pi-test-token", "x-session-hash": hash };
    const me = await server.inject({ method: "GET", url: "/v1/me", headers: auth });
    expect(me.statusCode).toBe(200);
    expect(me.json().user.avatar).toBe("a1b2c3d4e5f6789012345678abcdef01");
    app.sqlite.prepare("UPDATE discord_users SET avatar = ? WHERE user_id = ?").run("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", USER_A);
    const refreshed = await server.inject({ method: "GET", url: "/v1/me", headers: auth });
    expect(refreshed.json().user.avatar).toBe("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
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
      payload: { workMin: 4, workMax: 4, workCooldownSeconds: 0, corporateRevenueRateBps: 1000 },
    });
    expect(saved.statusCode).toBe(200);
    expect(app.services.universe.getSettings(GUILD_A).workMin).toBe(4);
    expect(app.services.universe.getSettings(GUILD_A).corporateRevenueRateBps).toBe(1000);
    app.services.sessions.revoke(hash);
    expect((await server.inject({ method: "GET", url: "/v1/me", headers: auth })).statusCode).toBe(401);
    await server.close();
    await denied.close();
  });

  it("fills a member avatar from Discord and does not ask again once it is known", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 9, 0);
    const created = app.services.companies.create({
      guildId: GUILD_A,
      founder: { userId: USER_B, username: "ensign", globalName: "Ensign" },
      name: "Atreides",
      idempotencyKey: "atreides",
    });
    app.services.sessions.create({
      tokenHash: hash,
      userId: USER_A,
      username: "ada",
      globalName: "Ada",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      guilds: [{ id: GUILD_A, name: "Alpha", icon: null, owner: false, permissions: "0" }],
    });
    const avatar = "c1b2c3d4e5f6789012345678abcdef01";
    let lookups = 0;
    const server = buildServer({
      services: app.services,
      sqlite: app.sqlite,
      internalToken: "pi-test-token",
      resolveAdmin: async () => false,
      lookupUsers: async (userIds) => {
        lookups += 1;
        expect(userIds).toEqual([USER_B]);
        return [{ userId: USER_B, username: "ensign", globalName: "Ensign", avatar }];
      },
    });
    const headers = { authorization: "Bearer pi-test-token", "x-session-hash": hash };
    const first = await server.inject({ method: "GET", url: `/v1/guilds/${GUILD_A}/corporations/${created.companyId}`, headers });
    expect(first.statusCode).toBe(200);
    expect(first.json().corporateEfficiency).toBe(1);
    expect(first.json().members).toEqual([
      expect.objectContaining({ userId: USER_B, name: "Ensign", avatar }),
    ]);
    expect(lookups).toBe(1);
    expect((app.sqlite.prepare("SELECT avatar FROM discord_users WHERE user_id = ?").get(USER_B) as { avatar: string }).avatar).toBe(avatar);
    app.services.economy.work({ guildId: GUILD_A, person: person(USER_B, "ensign"), idempotencyKey: "ensign-wage" });
    const second = await server.inject({ method: "GET", url: `/v1/guilds/${GUILD_A}/corporations/${created.companyId}`, headers });
    expect(second.json().members[0].avatar).toBe(avatar);
    expect(lookups).toBe(1);
    await server.close();
  });

  it("keeps a fired shareholder's Discord avatar on the holdings list", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 9, 0);
    const created = app.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_A, "ada"),
      name: "Atreides",
      idempotencyKey: "atreides-fired-shareholder",
    });
    app.services.companies.join({ guildId: GUILD_A, person: person(USER_B, "ensign"), company: "Atreides", idempotencyKey: "join-ensign" });
    const shareClass = app.sqlite
      .prepare("SELECT id FROM company_share_classes WHERE guild_id = ? AND company_id = ?")
      .get(GUILD_A, created.companyId) as { id: string };
    app.sqlite
      .prepare("UPDATE share_holdings SET shares = 998 WHERE guild_id = ? AND company_id = ? AND holder_user_id = ?")
      .run(GUILD_A, created.companyId, USER_A);
    app.sqlite
      .prepare(
        `INSERT INTO share_holdings (
          guild_id, id, company_id, share_class_id, holder_type, holder_user_id, holder_company_id, shares
        ) VALUES (?, 'h-ensign', ?, ?, 'user', ?, NULL, 2)`,
      )
      .run(GUILD_A, created.companyId, shareClass.id, USER_B);
    const avatar = "c1b2c3d4e5f6789012345678abcdef01";
    app.sqlite.prepare("UPDATE discord_users SET avatar = ? WHERE user_id = ?").run(avatar, USER_B);
    app.services.companies.fire({ guildId: GUILD_A, actorUserId: USER_A, companyId: created.companyId, userId: USER_B });
    app.services.sessions.create({
      tokenHash: hash,
      userId: USER_A,
      username: "ada",
      globalName: "Ada",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      guilds: [{ id: GUILD_A, name: "Alpha", icon: null, owner: false, permissions: "0" }],
    });
    const server = buildServer({
      services: app.services,
      sqlite: app.sqlite,
      internalToken: "pi-test-token",
      resolveAdmin: async () => false,
    });
    const response = await server.inject({
      method: "GET",
      url: `/v1/guilds/${GUILD_A}/corporations/${created.companyId}`,
      headers: { authorization: "Bearer pi-test-token", "x-session-hash": hash },
    });
    expect(response.statusCode).toBe(200);
    expect(companyDetailSchema.safeParse(response.json()).success).toBe(true);
    expect(response.json().members.map((member: { userId: string }) => member.userId)).toEqual([USER_A]);
    expect(response.json().holdings).toEqual(
      expect.arrayContaining([expect.objectContaining({ holderType: "user", holderId: USER_B, avatar, shares: 2 })]),
    );
    await server.close();
  });

  it("fills a shareholder avatar from Discord after they are no longer a member", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 9, 0);
    const created = app.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_A, "ada"),
      name: "Atreides",
      idempotencyKey: "atreides-shareholder-avatar",
    });
    app.services.companies.join({ guildId: GUILD_A, person: person(USER_B, "ensign"), company: "Atreides", idempotencyKey: "join-ensign-lookup" });
    const shareClass = app.sqlite
      .prepare("SELECT id FROM company_share_classes WHERE guild_id = ? AND company_id = ?")
      .get(GUILD_A, created.companyId) as { id: string };
    app.sqlite
      .prepare("UPDATE share_holdings SET shares = 998 WHERE guild_id = ? AND company_id = ? AND holder_user_id = ?")
      .run(GUILD_A, created.companyId, USER_A);
    app.sqlite
      .prepare(
        `INSERT INTO share_holdings (
          guild_id, id, company_id, share_class_id, holder_type, holder_user_id, holder_company_id, shares
        ) VALUES (?, 'h-ensign-lookup', ?, ?, 'user', ?, NULL, 2)`,
      )
      .run(GUILD_A, created.companyId, shareClass.id, USER_B);
    app.sqlite.prepare("UPDATE discord_users SET avatar = NULL WHERE user_id = ?").run(USER_A);
    app.sqlite.prepare("UPDATE discord_users SET avatar = NULL WHERE user_id = ?").run(USER_B);
    app.services.companies.fire({ guildId: GUILD_A, actorUserId: USER_A, companyId: created.companyId, userId: USER_B });
    app.services.sessions.create({
      tokenHash: hash,
      userId: USER_A,
      username: "ada",
      globalName: "Ada",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      guilds: [{ id: GUILD_A, name: "Alpha", icon: null, owner: false, permissions: "0" }],
    });
    const avatar = "c1b2c3d4e5f6789012345678abcdef01";
    const lookedUp: string[][] = [];
    const server = buildServer({
      services: app.services,
      sqlite: app.sqlite,
      internalToken: "pi-test-token",
      resolveAdmin: async () => false,
      lookupUsers: async (userIds) => {
        lookedUp.push(userIds);
        return userIds.map((userId) => ({
          userId,
          username: userId === USER_B ? "ensign" : "ada",
          globalName: userId === USER_B ? "Ensign" : "Ada",
          avatar: userId === USER_B ? avatar : null,
        }));
      },
    });
    const response = await server.inject({
      method: "GET",
      url: `/v1/guilds/${GUILD_A}/corporations/${created.companyId}`,
      headers: { authorization: "Bearer pi-test-token", "x-session-hash": hash },
    });
    expect(response.statusCode).toBe(200);
    expect(lookedUp.flat()).toEqual(expect.arrayContaining([USER_A, USER_B]));
    expect(response.json().holdings).toEqual(
      expect.arrayContaining([expect.objectContaining({ holderType: "user", holderId: USER_B, avatar, shares: 2 })]),
    );
    await server.close();
  });

  it("records a member with no custom Discord picture and does not look them up again", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 9, 0);
    const created = app.services.companies.create({
      guildId: GUILD_A,
      founder: { userId: USER_B, username: "ensign", globalName: "Ensign" },
      name: "Atreides",
      idempotencyKey: "atreides",
    });
    app.services.sessions.create({
      tokenHash: hash,
      userId: USER_A,
      username: "ada",
      globalName: "Ada",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      guilds: [{ id: GUILD_A, name: "Alpha", icon: null, owner: false, permissions: "0" }],
    });
    let lookups = 0;
    const server = buildServer({
      services: app.services,
      sqlite: app.sqlite,
      internalToken: "pi-test-token",
      resolveAdmin: async () => false,
      lookupUsers: async () => {
        lookups += 1;
        return [{ userId: USER_B, username: "ensign", globalName: "Ensign", avatar: null }];
      },
    });
    const headers = { authorization: "Bearer pi-test-token", "x-session-hash": hash };
    const url = `/v1/guilds/${GUILD_A}/corporations/${created.companyId}`;
    const first = await server.inject({ method: "GET", url, headers });
    expect(first.statusCode).toBe(200);
    expect(first.json().members[0].avatar).toBeNull();
    expect((app.sqlite.prepare("SELECT avatar FROM discord_users WHERE user_id = ?").get(USER_B) as { avatar: string }).avatar).toBe("");
    await server.inject({ method: "GET", url, headers });
    expect(lookups).toBe(1);
    await server.close();
  });

  it("names members from the guild preference", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 9, 0);
    const created = app.services.companies.create({
      guildId: GUILD_A,
      founder: { userId: USER_B, username: "ensign", globalName: "Ensign" },
      name: "Atreides",
      idempotencyKey: "atreides-names",
    });
    app.services.sessions.create({
      tokenHash: hash,
      userId: USER_A,
      username: "ada",
      globalName: "Ada",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      guilds: [{ id: GUILD_A, name: "Alpha", icon: null, owner: false, permissions: "0" }],
    });
    let nicknameLookups = 0;
    const server = buildServer({
      services: app.services,
      sqlite: app.sqlite,
      internalToken: "pi-test-token",
      resolveAdmin: async () => false,
      lookupUsers: async () => [],
      lookupNicknames: async (guildId, userIds) => {
        nicknameLookups += 1;
        expect(guildId).toBe(GUILD_A);
        expect(userIds).toContain(USER_B);
        return [{ userId: USER_B, nickname: nicknameLookups === 1 ? "Duke" : null }];
      },
    });
    const headers = { authorization: "Bearer pi-test-token", "x-session-hash": hash };
    const url = `/v1/guilds/${GUILD_A}/corporations/${created.companyId}`;
    const displayName = await server.inject({ method: "GET", url, headers });
    expect(displayName.json().members[0].name).toBe("Ensign");
    expect(displayName.json().ceoName).toBe("Ensign");
    expect(nicknameLookups).toBe(1);

    app.services.universe.updateSettings(GUILD_A, USER_A, { memberName: "username" });
    const username = await server.inject({ method: "GET", url, headers });
    expect(username.json().members[0].name).toBe("ensign");
    expect(username.json().founderName).toBe("ensign");
    expect(nicknameLookups).toBe(1);

    app.services.universe.updateSettings(GUILD_A, USER_A, { memberName: "nickname" });
    const nickname = await server.inject({ method: "GET", url, headers });
    expect(nickname.json().members[0].name).toBe("Duke");
    expect(nickname.json().ceoName).toBe("Duke");
    expect(nicknameLookups).toBe(1);

    app.sqlite.prepare("UPDATE universe_members SET identity_refreshed_at = ? WHERE guild_id = ? AND user_id = ?").run("2020-01-01T00:00:00.000Z", GUILD_A, USER_B);
    app.sqlite.prepare("UPDATE discord_users SET profile_refreshed_at = ? WHERE user_id = ?").run("2020-01-01T00:00:00.000Z", USER_B);
    const cleared = await server.inject({ method: "GET", url, headers });
    expect(cleared.json().members[0].name).toBe("Ensign");
    expect(nicknameLookups).toBe(2);
    await server.close();
  });

  it("shows wages only to the chief executive and lets that office change them", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 0, 0);
    const created = app.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_A, "ada"),
      name: "Payroll Co",
      idempotencyKey: "payroll-co",
    });
    app.services.companies.join({ guildId: GUILD_A, person: person(USER_B, "bea"), company: "Payroll Co", idempotencyKey: "join-bea" });
    const ceoHash = hash;
    const memberHash = createHash("sha256").update("member-session").digest("hex");
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const guilds = [{ id: GUILD_A, name: "Alpha", icon: null, owner: false, permissions: "0" }];
    app.services.sessions.create({ tokenHash: ceoHash, userId: USER_A, username: "ada", globalName: "Ada", expiresAt, guilds });
    app.services.sessions.create({ tokenHash: memberHash, userId: USER_B, username: "bea", globalName: "Bea", expiresAt, guilds });
    const server = buildServer({
      services: app.services,
      sqlite: app.sqlite,
      internalToken: "pi-test-token",
      resolveAdmin: async () => false,
    });
    const ceo = { authorization: "Bearer pi-test-token", "x-session-hash": ceoHash };
    const member = { authorization: "Bearer pi-test-token", "x-session-hash": memberHash };
    const url = `/v1/guilds/${GUILD_A}/corporations/${created.companyId}`;
    const hidden = await server.inject({ method: "GET", url, headers: member });
    expect(companyDetailSchema.safeParse(hidden.json()).success).toBe(true);
    expect(hidden.json().members.every((person: { wage: number | null }) => person.wage === null)).toBe(true);
    const visible = await server.inject({ method: "GET", url, headers: ceo });
    expect(visible.json().members.map((person: { wage: number | null }) => person.wage)).toEqual([0, 0]);
    const denied = await server.inject({
      method: "PATCH",
      url: `${url}/members/${USER_B}/wage`,
      headers: member,
      payload: { wage: 25 },
    });
    expect(denied.statusCode).toBe(403);
    const saved = await server.inject({
      method: "PATCH",
      url: `${url}/members/${USER_B}/wage`,
      headers: ceo,
      payload: { wage: 25 },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual({ companyId: created.companyId, userId: USER_B, wage: 25 });
    expect((await server.inject({ method: "GET", url, headers: ceo })).json().members.find((person: { userId: string }) => person.userId === USER_B).wage).toBe(25);
    const wageNotice = app.services.notifications.list({ guildId: GUILD_A, userId: USER_B }).notifications[0];
    expect(wageNotice?.kind).toBe("wage_changed");
    expect(wageNotice?.interactive).toBe(false);
    expect(wageNotice?.summary).toBe("Your daily wage at Payroll Co changed from 0 CR to 25 CR (+25 CR).");
    expect(wageNotice?.details.map((detail) => detail.label)).toEqual(["Corporation", "Previous daily wage", "New daily wage", "Change"]);
    expect((await server.inject({ method: "PATCH", url: `${url}/members/${USER_B}/wage`, headers: ceo, payload: { wage: 1.5 } })).statusCode).toBe(422);
    expect((await server.inject({ method: "PATCH", url: `${url}/members/200000000000000009/wage`, headers: ceo, payload: { wage: 1 } })).statusCode).toBe(404);
    const deniedFire = await server.inject({ method: "POST", url: `${url}/members/${USER_B}/fire`, headers: member, payload: {} });
    expect(deniedFire.statusCode).toBe(403);
    const self = await server.inject({ method: "POST", url: `${url}/members/${USER_A}/fire`, headers: ceo, payload: {} });
    expect(self.statusCode).toBe(409);
    const fired = await server.inject({ method: "POST", url: `${url}/members/${USER_B}/fire`, headers: ceo, payload: {} });
    expect(fired.statusCode).toBe(200);
    expect(fired.json()).toEqual({ companyId: created.companyId, userId: USER_B, name: "Payroll Co" });
    expect(
      (await server.inject({ method: "GET", url, headers: ceo })).json().members.map((person: { userId: string }) => person.userId),
    ).toEqual([USER_A]);
    const membership = app.sqlite
      .prepare("SELECT status, left_at FROM company_memberships WHERE guild_id = ? AND company_id = ? AND user_id = ?")
      .get(GUILD_A, created.companyId, USER_B) as { status: string; left_at: string | null };
    expect(membership).toMatchObject({ status: "left" });
    expect(membership.left_at).toBeTruthy();
    const notice = app.services.notifications.list({ guildId: GUILD_A, userId: USER_B }).notifications[0];
    expect(notice?.kind).toBe("membership_ended");
    expect(notice?.interactive).toBe(false);
    expect(notice?.summary).toBe("You no longer work at Payroll Co.");
    expect(
      (app.sqlite.prepare("SELECT status FROM notification_deliveries WHERE guild_id = ? AND notification_id = ?").get(GUILD_A, notice?.id) as { status: string })
        .status,
    ).toBe("pending");
    expect((await server.inject({ method: "POST", url: `${url}/members/${USER_B}/fire`, headers: ceo, payload: {} })).statusCode).toBe(404);
    await server.close();
  });

  it("lets a member leave from the roster and keeps the chief executive in office", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 0, 0);
    const created = app.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_A, "ada"),
      name: "Payroll Co",
      idempotencyKey: "payroll-co",
    });
    app.services.companies.join({ guildId: GUILD_A, person: person(USER_B, "bea"), company: "Payroll Co", idempotencyKey: "join-bea" });
    const ceoHash = hash;
    const memberHash = createHash("sha256").update("member-session").digest("hex");
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const guilds = [{ id: GUILD_A, name: "Alpha", icon: null, owner: false, permissions: "0" }];
    app.services.sessions.create({ tokenHash: ceoHash, userId: USER_A, username: "ada", globalName: "Ada", expiresAt, guilds });
    app.services.sessions.create({ tokenHash: memberHash, userId: USER_B, username: "bea", globalName: "Bea", expiresAt, guilds });
    const server = buildServer({
      services: app.services,
      sqlite: app.sqlite,
      internalToken: "pi-test-token",
      resolveAdmin: async () => false,
    });
    const ceo = { authorization: "Bearer pi-test-token", "x-session-hash": ceoHash };
    const member = { authorization: "Bearer pi-test-token", "x-session-hash": memberHash };
    const url = `/v1/guilds/${GUILD_A}/corporations/${created.companyId}`;
    const forSomeoneElse = await server.inject({ method: "POST", url: `${url}/members/${USER_A}/leave`, headers: member, payload: {} });
    expect(forSomeoneElse.statusCode).toBe(403);
    const chief = await server.inject({ method: "POST", url: `${url}/members/${USER_A}/leave`, headers: ceo, payload: {} });
    expect(chief.statusCode).toBe(409);
    const left = await server.inject({ method: "POST", url: `${url}/members/${USER_B}/leave`, headers: member, payload: {} });
    expect(left.statusCode).toBe(200);
    expect(left.json()).toEqual({ companyId: created.companyId, name: "Payroll Co", left: true });
    expect(
      (await server.inject({ method: "GET", url, headers: ceo })).json().members.map((person: { userId: string }) => person.userId),
    ).toEqual([USER_A]);
    const membership = app.sqlite
      .prepare("SELECT status, left_at FROM company_memberships WHERE guild_id = ? AND company_id = ? AND user_id = ?")
      .get(GUILD_A, created.companyId, USER_B) as { status: string; left_at: string | null };
    expect(membership).toMatchObject({ status: "left" });
    expect(membership.left_at).toBeTruthy();
    expect((await server.inject({ method: "POST", url: `${url}/members/${USER_B}/leave`, headers: member, payload: {} })).statusCode).toBe(404);
    await server.close();
  });

  it("lets the chief executive edit the profile and send a job offer from the website", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 0, 0);
    const created = app.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_A, "ada"),
      name: "Payroll Co",
      idempotencyKey: "payroll-co",
    });
    app.services.universe.ensurePersonUnlocked(GUILD_A, USER_B, "bea", "Bea");
    const ceoHash = hash;
    const memberHash = createHash("sha256").update("member-session").digest("hex");
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const guilds = [{ id: GUILD_A, name: "Alpha", icon: null, owner: false, permissions: "0" }];
    app.services.sessions.create({ tokenHash: ceoHash, userId: USER_A, username: "ada", globalName: "Ada", expiresAt, guilds });
    app.services.sessions.create({ tokenHash: memberHash, userId: USER_B, username: "bea", globalName: "Bea", expiresAt, guilds });
    const server = buildServer({
      services: app.services,
      sqlite: app.sqlite,
      internalToken: "pi-test-token",
      resolveAdmin: async () => false,
      lookupMember: async (_guildId, userId) =>
        userId === USER_A
          ? { status: "member", isBot: false, username: "ada", globalName: "Ada" }
          : userId === USER_B
            ? { status: "member", isBot: false, username: "bea", globalName: "Bea" }
            : { status: "absent" },
      searchMembers: async (_guildId, query) =>
        "bea".startsWith(query.toLowerCase()) || query === USER_B
          ? [{ userId: USER_B, username: "bea", globalName: "Bea", nickname: null, displayName: "Bea", avatar: null }]
          : [],
    });
    const ceo = { authorization: "Bearer pi-test-token", "x-session-hash": ceoHash };
    const member = { authorization: "Bearer pi-test-token", "x-session-hash": memberHash };
    const url = `/v1/guilds/${GUILD_A}/corporations/${created.companyId}`;
    expect((await server.inject({ method: "PATCH", url: `${url}/profile`, headers: member, payload: { intro: "Nope" } })).statusCode).toBe(403);
    const saved = await server.inject({ method: "PATCH", url: `${url}/profile`, headers: ceo, payload: { intro: "Harbor lights" } });
    expect(saved.statusCode).toBe(200);
    expect(app.services.companies.detail(GUILD_A, created.companyId, USER_A).intro).toBe("Harbor lights");
    expect((await server.inject({ method: "GET", url: `${url}/people-search?q=be`, headers: member })).statusCode).toBe(403);
    const found = await server.inject({ method: "GET", url: `${url}/people-search?q=be`, headers: ceo });
    expect(found.statusCode).toBe(200);
    expect(found.json().members.some((row: { userId: string }) => row.userId === USER_B)).toBe(true);
    expect((await server.inject({ method: "POST", url: `${url}/offers`, headers: member, payload: { recipientUserId: USER_B, wage: 4, requestId: "offer-web-1" } })).statusCode).toBe(403);
    const offered = await server.inject({
      method: "POST",
      url: `${url}/offers`,
      headers: ceo,
      payload: { recipientUserId: USER_B, wage: 4, requestId: "offer-web-1" },
    });
    expect(offered.statusCode).toBe(200);
    expect(app.services.companies.detail(GUILD_A, created.companyId, USER_A).pendingOffers).toHaveLength(1);
    await server.close();
  });

  it("returns Discord avatars from member search", async () => {
    const app = tempApp();
    apps.push(app);
    const governed = createServices(app.sqlite, { governanceEnabled: true });
    primeWork(governed, GUILD_A, 9, 0);
    governed.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: "search-seed" });
    const created = governed.companies.create({
      guildId: GUILD_A,
      founder: person(USER_A, "ada"),
      name: "Search Co",
      idempotencyKey: "search-co",
    });
    governed.universe.ensurePersonUnlocked(GUILD_A, USER_B, "ensign", "Ensign");
    const avatar = "c1b2c3d4e5f6789012345678abcdef01";
    app.sqlite.prepare("UPDATE discord_users SET avatar = ? WHERE user_id = ?").run(avatar, USER_B);
    app.services.sessions.create({
      tokenHash: hash,
      userId: USER_A,
      username: "ada",
      globalName: "Ada",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      guilds: [{ id: GUILD_A, name: "Alpha", icon: null, owner: false, permissions: "0" }],
    });
    const server = buildServer({
      services: governed,
      sqlite: app.sqlite,
      internalToken: "pi-test-token",
      resolveAdmin: async () => false,
      searchMembers: async () => [
        { userId: USER_B, username: "ensign", globalName: "Ensign", nickname: null, displayName: "Ensign", avatar },
      ],
    });
    const found = await server.inject({
      method: "GET",
      url: `/v1/guilds/${GUILD_A}/corporations/${created.companyId}/member-search?q=ens`,
      headers: { authorization: "Bearer pi-test-token", "x-session-hash": hash },
    });
    expect(found.statusCode).toBe(200);
    expect(found.json().members).toEqual([
      expect.objectContaining({ userId: USER_B, username: "ensign", globalName: "Ensign", avatar }),
    ]);
    await server.close();
  });

  it("does not use the local economy roster for member search", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 9, 0);
    app.services.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: "search-live" });
    const created = app.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_A, "ada"),
      name: "Live Search Co",
      idempotencyKey: "live-search-co",
    });
    app.services.universe.ensurePersonUnlocked(GUILD_A, USER_B, "ensign", "Ensign");
    app.services.sessions.create({
      tokenHash: hash,
      userId: USER_A,
      username: "ada",
      globalName: "Ada",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      guilds: [{ id: GUILD_A, name: "Alpha", icon: null, owner: false, permissions: "0" }],
    });
    const newcomer = "200000000000000021";
    const server = buildServer({
      services: app.services,
      sqlite: app.sqlite,
      internalToken: "pi-test-token",
      resolveAdmin: async () => false,
      searchMembers: async (_guildId, query) =>
        query.toLowerCase().startsWith("new")
          ? [{ userId: newcomer, username: "newbie", globalName: "New Bee", nickname: null, displayName: "New Bee", avatar: null }]
          : [],
    });
    const headers = { authorization: "Bearer pi-test-token", "x-session-hash": hash };
    const localOnly = await server.inject({
      method: "GET",
      url: `/v1/guilds/${GUILD_A}/corporations/${created.companyId}/people-search?q=ens`,
      headers,
    });
    expect(localOnly.statusCode).toBe(200);
    expect(localOnly.json().members).toEqual([]);
    const live = await server.inject({
      method: "GET",
      url: `/v1/guilds/${GUILD_A}/corporations/${created.companyId}/people-search?q=new`,
      headers,
    });
    expect(live.statusCode).toBe(200);
    expect(live.json().members).toEqual([expect.objectContaining({ userId: newcomer, username: "newbie" })]);
    expect(app.sqlite.prepare("SELECT COUNT(*) AS count FROM universe_members WHERE user_id = ?").get(newcomer)).toEqual({ count: 0 });
    await server.close();
  });

  it("reads cached member identity on company detail without a new avatar lookup", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 9, 0);
    const created = app.services.companies.create({
      guildId: GUILD_A,
      founder: { userId: USER_B, username: "ensign", globalName: "Ensign" },
      name: "Atreides",
      idempotencyKey: "identity-cache",
    });
    app.sqlite.prepare("UPDATE discord_users SET username = ?, avatar = ?, profile_refreshed_at = ? WHERE user_id = ?").run("ensign", "c1b2c3d4e5f6789012345678abcdef01", new Date().toISOString(), USER_B);
    app.sqlite
      .prepare("UPDATE universe_members SET guild_avatar = ?, identity_refreshed_at = ? WHERE guild_id = ? AND user_id = ?")
      .run("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", new Date().toISOString(), GUILD_A, USER_B);
    app.services.sessions.create({
      tokenHash: hash,
      userId: USER_A,
      username: "ada",
      globalName: "Ada",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      guilds: [{ id: GUILD_A, name: "Alpha", icon: null, owner: false, permissions: "0" }],
    });
    let lookups = 0;
    const server = buildServer({
      services: app.services,
      sqlite: app.sqlite,
      internalToken: "pi-test-token",
      resolveAdmin: async () => false,
      lookupUsers: async () => {
        lookups += 1;
        return [];
      },
    });
    const headers = { authorization: "Bearer pi-test-token", "x-session-hash": hash };
    const detail = await server.inject({ method: "GET", url: `/v1/guilds/${GUILD_A}/corporations/${created.companyId}`, headers });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().members[0]).toEqual(
      expect.objectContaining({
        userId: USER_B,
        username: "ensign",
        avatar: "c1b2c3d4e5f6789012345678abcdef01",
        guildAvatar: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      }),
    );
    expect(lookups).toBe(0);
    await server.close();
  });
});
