import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/api/server.js";
import { createAttestation } from "../src/governance/attestation.js";
import { membershipFailure, requireEligibleMembers } from "../src/discord/membership.js";
import { writeAccess } from "../src/domains/cargo/access.js";
import { replyToCargoComponent, replyToCargoSlash } from "../src/bot/cargo.js";
import { GUILD_A, GUILD_B, USER_A, USER_B, eligibleLookup, person, primeWork, tempApp } from "./helpers.js";

const NEWCOMER = "200000000000000021";
const PENDING = "200000000000000022";
const BOT = "200000000000000023";
const apps: { close(): void }[] = [];
const hash = createHash("sha256").update("membership-session").digest("hex");

afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

function attest(userId: string, purpose: "job_recipient" | "share_buyer" | "ceo_recipient", lookup: { status: "member" | "absent" | "unknown"; pending?: boolean; isBot?: boolean }) {
  return createAttestation({
    guildId: GUILD_A,
    subjectUserId: userId,
    purpose,
    lookup: { username: userId, isBot: false, pending: false, ...lookup },
  });
}

describe("transaction-time membership", () => {
  it("classifies pending, departed, bot and unknown lookups", () => {
    expect(membershipFailure({ status: "member", pending: true }, "recipient")?.message).toMatch(/finished joining/);
    expect(membershipFailure({ status: "absent" }, "recipient")?.message).toMatch(/not in this server/);
    expect(membershipFailure({ status: "member", isBot: true }, "recipient")?.message).toMatch(/Bots cannot/);
    expect(membershipFailure({ status: "unknown" }, "recipient")?.status).toBe(503);
    expect(membershipFailure({ status: "member" }, "recipient")).toBeNull();
  });

  it("looks up each participant once per action", async () => {
    const seen: string[] = [];
    await requireEligibleMembers(
      async (_guildId, userId) => {
        seen.push(userId);
        return { status: "member", isBot: false, pending: false };
      },
      GUILD_A,
      [
        { userId: USER_A, role: "actor" },
        { userId: USER_A, role: "streamer" },
      ],
    );
    expect(seen).toEqual([USER_A]);
  });

  it("lets a never-seen member receive a job offer and refuses pending, departed and bot accounts", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 5);
    app.services.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: "wage" });
    const company = app.services.companies.create({ guildId: GUILD_A, founder: person(USER_A, "ada"), name: "Offer Co", idempotencyKey: "offer-co" });
    app.services.sessions.create({
      tokenHash: hash,
      userId: USER_A,
      username: "ada",
      globalName: "Ada",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      guilds: [{ id: GUILD_A, name: "Alpha", icon: null, owner: false, permissions: "0" }],
    });
    const headers = { authorization: "Bearer pi-test-token", "x-session-hash": hash };
    const members = new Map<string, { status: "member" | "absent" | "unknown"; pending?: boolean; isBot?: boolean }>([
      [USER_A, { status: "member" }],
      [NEWCOMER, { status: "member" }],
      [PENDING, { status: "member", pending: true }],
      [USER_B, { status: "absent" }],
      [BOT, { status: "member", isBot: true }],
    ]);
    const server = buildServer({
      services: app.services,
      sqlite: app.sqlite,
      internalToken: "pi-test-token",
      resolveAdmin: async () => false,
      lookupMember: async (_guildId, userId) => ({ username: userId, ...(members.get(userId) ?? { status: "absent" as const }) }),
    });
    const offer = (recipientUserId: string, requestId: string) =>
      server.inject({
        method: "POST",
        url: `/v1/guilds/${GUILD_A}/corporations/${company.companyId}/offers`,
        headers,
        payload: { recipientUserId, wage: 3, requestId },
      });
    expect((await offer(NEWCOMER, "offer-newcomer")).statusCode).toBe(200);
    expect(app.sqlite.prepare("SELECT COUNT(*) AS count FROM universe_members WHERE user_id = ?").get(NEWCOMER)).toEqual({ count: 1 });
    expect((await offer(PENDING, "offer-pending")).statusCode).toBe(403);
    expect((await offer(USER_B, "offer-gone")).statusCode).toBe(404);
    expect((await offer(BOT, "offer-bot")).statusCode).toBe(422);
    members.set(PENDING, { status: "member", pending: false });
    expect((await offer(PENDING, "offer-screened")).statusCode).toBe(200);
    await server.close();
  });

  it("refuses a departed recipient accepting an outstanding job offer and leaves the offer pending", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 5);
    app.services.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: "wage" });
    const company = app.services.companies.create({ guildId: GUILD_A, founder: person(USER_A, "ada"), name: "Leave Co", idempotencyKey: "leave-co" });
    const recipientHash = createHash("sha256").update("departed-recipient").digest("hex");
    app.services.sessions.create({
      tokenHash: hash,
      userId: USER_A,
      username: "ada",
      globalName: "Ada",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      guilds: [{ id: GUILD_A, name: "Alpha", icon: null, owner: false, permissions: "0" }],
    });
    app.services.sessions.create({
      tokenHash: recipientHash,
      userId: USER_B,
      username: "bea",
      globalName: "Bea",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      guilds: [{ id: GUILD_A, name: "Alpha", icon: null, owner: false, permissions: "0" }],
    });
    const members = new Map<string, { status: "member" | "absent" }>([
      [USER_A, { status: "member" }],
      [USER_B, { status: "member" }],
    ]);
    const server = buildServer({
      services: app.services,
      sqlite: app.sqlite,
      internalToken: "pi-test-token",
      resolveAdmin: async () => false,
      lookupMember: async (_guildId, userId) => ({ username: userId, ...(members.get(userId) ?? { status: "absent" as const }) }),
    });
    const sent = await server.inject({
      method: "POST",
      url: `/v1/guilds/${GUILD_A}/corporations/${company.companyId}/offers`,
      headers: { authorization: "Bearer pi-test-token", "x-session-hash": hash },
      payload: { recipientUserId: USER_B, wage: 3, requestId: "offer-then-leave" },
    });
    expect(sent.statusCode).toBe(200);
    const offerId = (sent.json() as { offerId: string }).offerId;
    const notification = app.sqlite.prepare("SELECT id FROM notifications WHERE guild_id = ? AND recipient_user_id = ? AND kind = 'job_offer'").get(GUILD_A, USER_B) as {
      id: string;
    };
    members.set(USER_B, { status: "absent" });
    const accept = await server.inject({
      method: "POST",
      url: `/v1/guilds/${GUILD_A}/notifications/${notification.id}/respond`,
      headers: { authorization: "Bearer pi-test-token", "x-session-hash": recipientHash },
      payload: { action: "accept" },
    });
    expect(accept.statusCode).toBe(404);
    expect(app.sqlite.prepare("SELECT status FROM job_offers WHERE id = ?").get(offerId)).toEqual({ status: "pending" });
    expect(app.sqlite.prepare("SELECT COUNT(*) AS count FROM company_memberships WHERE guild_id = ? AND user_id = ?").get(GUILD_A, USER_B)).toEqual({
      count: 0,
    });
    await server.close();
  });

  it("keeps a pending job offer when acceptance cannot confirm membership", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 5);
    app.services.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: "wage" });
    const company = app.services.companies.create({ guildId: GUILD_A, founder: person(USER_A, "ada"), name: "Accept Co", idempotencyKey: "accept-co" });
    const sent = app.services.jobOffers.send({
      guildId: GUILD_A,
      actor: person(USER_A, "ada"),
      company: company.companyId,
      recipient: person(USER_B, "bea"),
      wage: 4,
      idempotencyKey: "job-1",
    });
    expect(() =>
      app.services.notifications.respond({
        guildId: GUILD_A,
        userId: USER_B,
        id: sent.notificationId,
        action: "accept",
        via: "web",
        attestation: attest(USER_B, "job_recipient", { status: "unknown" }),
      }),
    ).toThrow(/confirm/);
    expect(app.sqlite.prepare("SELECT status FROM job_offers WHERE id = ?").get(sent.offerId)).toEqual({ status: "pending" });
    expect(() =>
      app.services.notifications.respond({
        guildId: GUILD_A,
        userId: USER_B,
        id: sent.notificationId,
        action: "accept",
        via: "web",
        attestation: attest(USER_B, "job_recipient", { status: "absent" }),
      }),
    ).toThrow(/not in this server/);
    expect(app.sqlite.prepare("SELECT status FROM job_offers WHERE id = ?").get(sent.offerId)).toEqual({ status: "pending" });
    app.services.notifications.respond({
      guildId: GUILD_A,
      userId: USER_B,
      id: sent.notificationId,
      action: "decline",
      via: "web",
    });
    expect(app.sqlite.prepare("SELECT status FROM job_offers WHERE id = ?").get(sent.offerId)).toEqual({ status: "declined" });
  });

  it("does not move money or shares when membership cannot be confirmed", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 9, 0);
    app.services.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: "ada-wage" });
    app.services.economy.work({ guildId: GUILD_A, person: person(USER_B, "bea"), idempotencyKey: "bea-wage" });
    const preview = app.services.payments.pay({
      guildId: GUILD_A,
      actor: person(USER_A, "ada"),
      amount: 2,
      recipient: person(USER_B, "bea"),
      idempotencyKey: "pay-1",
    });
    expect(preview.kind).toBe("preview");
    const before = app.sqlite.prepare("SELECT balance FROM accounts WHERE guild_id = ? AND owner_user_id = ?").get(GUILD_A, USER_A) as { balance: number };
    const lookup = eligibleLookup({ [USER_B]: { status: "unknown" } });
    await expect(requireEligibleMembers(lookup, GUILD_A, [{ userId: USER_B, role: "recipient" }])).rejects.toMatchObject({ status: 503 });
    expect(app.sqlite.prepare("SELECT balance FROM accounts WHERE guild_id = ? AND owner_user_id = ?").get(GUILD_A, USER_A)).toEqual(before);
    expect(app.services.payments.inspect(GUILD_A, preview.kind === "preview" ? preview.intentId : "")?.state).toBe("open");
    const confirmed = app.services.payments.confirm({
      guildId: GUILD_A,
      userId: USER_A,
      intentId: preview.kind === "preview" ? preview.intentId : "",
    });
    expect(confirmed.announced).toBe(true);
    const replay = app.services.payments.confirm({
      guildId: GUILD_A,
      userId: USER_A,
      intentId: preview.kind === "preview" ? preview.intentId : "",
    });
    expect(replay.content).toBe(confirmed.content);
  });

  it("validates cargo streamers and keeps guild membership isolated", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 5);
    primeWork(app.services, GUILD_B, 5);
    writeAccess(app.sqlite, { mode: "pilot", guildIds: [GUILD_A, GUILD_B] });
    app.services.cargo.settings.update(GUILD_A, USER_A, app.services.cargo.settings.get(GUILD_A).revision, { enabled: true });
    const from = app.services.cargo.settings.addPort(GUILD_A, "Oconomowoc", "OCO");
    const to = app.services.cargo.settings.addPort(GUILD_A, "Milwaukee", "MKE");
    app.services.sessions.create({
      tokenHash: hash,
      userId: USER_A,
      username: "ada",
      globalName: "Ada",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      guilds: [
        { id: GUILD_A, name: "Alpha", icon: null, owner: true, permissions: "8" },
        { id: GUILD_B, name: "Beta", icon: null, owner: true, permissions: "8" },
      ],
    });
    const lookups: string[] = [];
    const server = buildServer({
      services: app.services,
      sqlite: app.sqlite,
      internalToken: "pi-test-token",
      resolveAdmin: async () => true,
      resolveCargoCapabilities: async () => ({ owner: true, administrator: true, manageGuild: true, reviewer: false }),
      lookupMember: async (guildId, userId) => {
        lookups.push(`${guildId}:${userId}`);
        if (guildId === GUILD_B) return { status: "absent" };
        if (userId === PENDING) return { status: "member", pending: true, isBot: false };
        return { status: "member", pending: false, isBot: false, username: userId };
      },
    });
    const headers = { authorization: "Bearer pi-test-token", "x-session-hash": hash };
    const body = {
      requestId: "start-01",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: from.id,
      toPortId: to.id,
      cargo: ["coal"],
      streamerUserId: PENDING,
    };
    const blocked = await server.inject({ method: "POST", url: `/v1/guilds/${GUILD_A}/cargo/runs`, headers, payload: body });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error.message).toMatch(/finished joining/);
    expect(app.sqlite.prepare("SELECT COUNT(*) AS count FROM cargo_runs").get()).toEqual({ count: 0 });
    const started = await server.inject({
      method: "POST",
      url: `/v1/guilds/${GUILD_A}/cargo/runs`,
      headers,
      payload: { ...body, requestId: "start-02", streamerUserId: NEWCOMER },
    });
    expect(started.statusCode).toBe(200);
    expect(lookups.every((entry) => entry.startsWith(`${GUILD_A}:`))).toBe(true);
    await server.close();
  });

  it("fails closed when membership lookup is missing", async () => {
    await expect(requireEligibleMembers(undefined, GUILD_A, [{ userId: USER_A, role: "actor" }])).rejects.toMatchObject({ status: 503 });
    await expect(
      requireEligibleMembers(async () => {
        throw new Error("discord down");
      }, GUILD_A, [{ userId: USER_A, role: "actor" }]),
    ).rejects.toMatchObject({ status: 503 });

    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 5);
    writeAccess(app.sqlite, { mode: "pilot", guildIds: [GUILD_A] });
    app.services.cargo.settings.update(GUILD_A, USER_A, app.services.cargo.settings.get(GUILD_A).revision, { enabled: true });
    const from = app.services.cargo.settings.addPort(GUILD_A, "Oconomowoc", "OCO");
    const to = app.services.cargo.settings.addPort(GUILD_A, "Milwaukee", "MKE");
    app.services.sessions.create({
      tokenHash: hash,
      userId: USER_A,
      username: "ada",
      globalName: "Ada",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      guilds: [{ id: GUILD_A, name: "Alpha", icon: null, owner: true, permissions: "8" }],
    });
    const server = buildServer({
      services: app.services,
      sqlite: app.sqlite,
      internalToken: "pi-test-token",
      resolveAdmin: async () => true,
      resolveCargoCapabilities: async () => ({ owner: true, administrator: true, manageGuild: true, reviewer: false }),
    });
    const blocked = await server.inject({
      method: "POST",
      url: `/v1/guilds/${GUILD_A}/cargo/runs`,
      headers: { authorization: "Bearer pi-test-token", "x-session-hash": hash },
      payload: {
        requestId: "start-missing",
        vesselName: "Kestrel",
        propulsion: "steam",
        registrationStatus: "registered",
        fromPortId: from.id,
        toPortId: to.id,
        cargo: ["coal"],
      },
    });
    expect(blocked.statusCode).toBe(503);
    expect(app.sqlite.prepare("SELECT COUNT(*) AS count FROM cargo_runs").get()).toEqual({ count: 0 });
    await server.close();

    const replies: unknown[] = [];
    await replyToCargoSlash(
      {
        guildId: GUILD_A,
        user: { id: USER_A, username: "Ada" },
        options: {
          getSubcommand: () => "start",
          getString: (name: string) => ({ vessel: "Kestrel", from: from.id, to: to.id, cargo: "coal" })[name] ?? null,
          getUser: () => null,
        },
        reply: async (payload: unknown) => {
          replies.push(payload);
        },
      } as never,
      app.services,
      "https://corpbot.app",
    );
    expect(JSON.stringify(replies[0])).toMatch(/could not confirm/);
    await replyToCargoComponent(
      {
        customId: "cg:go:missing",
        guildId: GUILD_A,
        user: { id: USER_A, username: "Ada" },
        isStringSelectMenu: () => false,
        isButton: () => true,
        isModalSubmit: () => false,
        isUserSelectMenu: () => false,
        reply: async (payload: unknown) => {
          replies.push(payload);
        },
      } as never,
      app.services,
      "https://corpbot.app",
    );
    expect(app.sqlite.prepare("SELECT COUNT(*) AS count FROM cargo_runs").get()).toEqual({ count: 0 });
  });
});
