import { createHash } from "node:crypto";
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/api/server.js";
import { commandDefinitions } from "../src/bot/definitions.js";
import { executeCommand } from "../src/bot/execute.js";
import { parseNotificationAction } from "../src/bot/preview.js";
import { renderNotificationDm } from "../src/notifications/discord.js";
import { createAttestation } from "../src/governance/attestation.js";
import { GUILD_A, GUILD_B, USER_A, USER_B, person, primeWork, tempApp } from "./helpers.js";

const USER_C = "200000000000000003";
const apps: { close(): void }[] = [];

afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

function jobAccept(userId = USER_B) {
  return createAttestation({
    guildId: GUILD_A,
    subjectUserId: userId,
    purpose: "job_recipient",
    lookup: { status: "member", isBot: false, username: userId },
  });
}

function open() {
  const app = tempApp();
  apps.push(app);
  primeWork(app.services, GUILD_A, 0, 0);
  return app;
}

function found(app: ReturnType<typeof open>, name = "Ada Co") {
  return app.services.companies.create({
    guildId: GUILD_A,
    founder: person(USER_A, "ada"),
    name,
    idempotencyKey: `found-${name}`,
  });
}

function offer(app: ReturnType<typeof open>, company: string, wage = 25, key = `offer-${company}-${wage}`, recipient = person(USER_B, "bea")) {
  return app.services.jobOffers.send({
    guildId: GUILD_A,
    actor: person(USER_A, "ada"),
    company,
    recipient,
    wage,
    idempotencyKey: key,
  });
}

function membership(app: ReturnType<typeof open>, companyId: string, userId: string) {
  return app.sqlite
    .prepare("SELECT wage, status FROM company_memberships WHERE guild_id = ? AND company_id = ? AND user_id = ? AND status = 'active'")
    .get(GUILD_A, companyId, userId) as { wage: number; status: string } | undefined;
}

function offerRow(app: ReturnType<typeof open>, offerId: string) {
  return app.sqlite.prepare("SELECT * FROM job_offers WHERE guild_id = ? AND id = ?").get(GUILD_A, offerId) as {
    status: string;
    offered_by_user_id: string;
    wage: number;
  };
}

function corporationField(view: Parameters<typeof renderNotificationDm>[0]) {
  const rendered = renderNotificationDm(view, { origin: "http://localhost:5173", guildName: "Alpha" });
  return rendered.embeds[0]?.fields?.find((field) => field.name === "Corporation")?.value;
}

function outcomes(app: ReturnType<typeof open>, userId = USER_A) {
  return app.sqlite
    .prepare("SELECT id, recipient_user_id, resolution FROM notifications WHERE guild_id = ? AND recipient_user_id = ? AND kind = 'job_offer_outcome'")
    .all(GUILD_A, userId) as { id: string; recipient_user_id: string; resolution: string | null }[];
}

describe("job offers", () => {
  it("validates the sender, the wage, and an open offer, and refuses self-join", () => {
    const app = open();
    const company = found(app);
    expect(() => offer(app, company.name, -1)).toThrow(/whole amount/);
    expect(() => offer(app, company.name, 1.5)).toThrow(/whole amount/);
    expect(() => offer(app, company.name, Number.MAX_SAFE_INTEGER + 1)).toThrow(/whole amount/);
    expect(() =>
      app.services.jobOffers.send({
        guildId: GUILD_A,
        actor: person(USER_B, "bea"),
        company: company.name,
        recipient: person(USER_C, "cy"),
        wage: 1,
        idempotencyKey: "not-ceo",
      }),
    ).toThrow(/chief executive/);
    expect(() => offer(app, company.name, 5, "bot", person(USER_C, "bot", true))).toThrow(/Bots cannot/);
    expect(() => offer(app, company.name, 5, "self", person(USER_A, "ada"))).toThrow(/chief executive already/);
    app.services.companies.join({ guildId: GUILD_A, person: person(USER_B, "bea"), company: company.name, idempotencyKey: "join-bea" });
    expect(() => offer(app, company.name, 5, "member")).toThrow(/already work/);
    app.services.companies.leave({ guildId: GUILD_A, person: person(USER_B, "bea"), company: company.name, idempotencyKey: "leave-bea" });
    const sent = offer(app, company.name, 0, "zero");
    expect(sent.wage).toBe(0);
    expect(offer(app, company.name, 0, "zero")).toEqual(sent);
    expect(() => offer(app, company.name, 0, "again")).toThrow(/open offer/);
    expect(() => app.sqlite.prepare("UPDATE job_offers SET wage = -1 WHERE guild_id = ? AND id = ?").run(GUILD_A, sent.offerId)).toThrow(/CHECK/);
    app.services.companies.join({ guildId: GUILD_A, person: person(USER_B, "bea"), company: company.name, idempotencyKey: "join-during-offer" });
    expect(() => app.services.notifications.respond({ guildId: GUILD_A, userId: USER_B, id: sent.notificationId, action: "accept", via: "web", attestation: jobAccept() })).toThrow(
      /already work/,
    );
    expect(offerRow(app, sent.offerId).status).toBe("pending");

    const joined = executeCommand(app.services, {
      name: "corporation",
      subcommand: "join",
      guildId: GUILD_A,
      user: person(USER_C, "cy"),
      options: { corporation: company.name },
      idempotencyKey: "join-cy",
      origin: "http://localhost",
    });
    expect(joined.ephemeral).toBe(true);
    expect(joined.content).toBe("Corporations are invite only. A chief executive has to offer the job.");
    expect(membership(app, company.companyId, USER_C)).toBeUndefined();
    expect(membership(app, company.companyId, USER_B)?.status).toBe("active");
  });

  it("accepts a zero wage atomically and pays nobody for it", () => {
    const app = open();
    const company = found(app);
    const sent = offer(app, company.name, 0, "free");
    const view = app.services.notifications.get(GUILD_A, USER_B, sent.notificationId);
    expect(view.details.find((detail) => detail.label === "Daily wage")?.display).toBe("0 CR");
    expect(view.readAt).toBeNull();
    const rendered = renderNotificationDm(view, { origin: "http://localhost:5173", guildName: "Alpha" });
    const wage = rendered.embeds[0]?.fields?.find((field) => field.name === "Daily wage");
    expect(wage?.value).toBe("0 CR");
    expect(view.details.find((detail) => detail.label === "Offered by")?.display).toBe("ada");
    const offeredBy = rendered.embeds[0]?.fields?.find((field) => field.name === "Offered by");
    expect(offeredBy?.value).toBe(`<@${USER_A}>`);
    expect(view.details.find((detail) => detail.label === "Corporation")?.channelId).toBeNull();
    const accepted = app.services.notifications.respond({ guildId: GUILD_A, userId: USER_B, id: sent.notificationId, action: "accept", via: "web", attestation: jobAccept() });
    expect(accepted.outcome?.resolution).toBe("accepted");
    expect(accepted.readAt).toBeNull();
    expect(membership(app, company.companyId, USER_B)?.wage).toBe(0);
    expect(outcomes(app)).toHaveLength(1);
    expect(outcomes(app)[0]?.recipient_user_id).toBe(USER_A);
    app.sqlite
      .prepare(
        `INSERT INTO payroll_cursors (guild_id, last_period) VALUES (?, '2000-01-01')
         ON CONFLICT(guild_id) DO UPDATE SET last_period = '2000-01-01'`,
      )
      .run(GUILD_A);
    app.services.payroll.sweep(new Date("2000-01-02T00:00:00.000Z"));
    const lines = app.sqlite.prepare("SELECT COUNT(*) AS count FROM payroll_lines WHERE guild_id = ? AND user_id = ?").get(GUILD_A, USER_B) as {
      count: number;
    };
    expect(lines.count).toBe(0);
    expect(() => app.services.notifications.respond({ guildId: GUILD_A, userId: USER_B, id: sent.notificationId, action: "decline", via: "discord" })).toThrow(
      /already accepted/,
    );
  });

  it("links the corporation to its page and, once published, its discord thread", () => {
    const app = open();
    const company = found(app);
    const sent = offer(app, company.name, 12, "link");
    const before = app.services.notifications.get(GUILD_A, USER_B, sent.notificationId);
    const corporation = before.details.find((detail) => detail.label === "Corporation");
    expect(corporation?.display).toBe(company.name);
    expect(corporation?.companyId).toBe(company.companyId);
    expect(corporation?.channelId).toBeNull();
    expect(before.details.find((detail) => detail.label === "Daily wage")?.companyId).toBeNull();
    expect(corporationField(before)).toBe(company.name);

    const stored = app.sqlite.prepare("SELECT payload_json FROM notifications WHERE guild_id = ? AND id = ?").get(GUILD_A, sent.notificationId) as {
      payload_json: string;
    };
    const payload = JSON.parse(stored.payload_json) as { details: { companyId?: string }[] };
    for (const detail of payload.details) delete detail.companyId;
    app.sqlite.prepare("UPDATE notifications SET payload_json = ? WHERE guild_id = ? AND id = ?").run(JSON.stringify(payload), GUILD_A, sent.notificationId);
    expect(app.services.notifications.get(GUILD_A, USER_B, sent.notificationId).details.find((detail) => detail.label === "Corporation")?.companyId).toBe(
      company.companyId,
    );

    const threadId = "400000000000000099";
    app.sqlite
      .prepare(
        `INSERT INTO corporation_publications (
          guild_id, company_id, forum_channel_id, state, thread_id, published_revision, attempts, updated_at
        ) VALUES (?, ?, '300000000000000001', 'published', ?, 1, 0, ?)`,
      )
      .run(GUILD_A, company.companyId, threadId, "2026-12-13T00:00:00.000Z");
    const linked = app.services.notifications.get(GUILD_A, USER_B, sent.notificationId);
    expect(linked.details.find((detail) => detail.label === "Corporation")?.channelId).toBe(threadId);
    expect(corporationField(linked)).toBe(`${company.name}\n<#${threadId}>`);

    app.services.notifications.respond({ guildId: GUILD_A, userId: USER_B, id: sent.notificationId, action: "accept", via: "web", attestation: jobAccept() });
    const outcomeId = outcomes(app)[0]?.id;
    expect(outcomeId).toBeTruthy();
    const outcome = app.services.notifications.get(GUILD_A, USER_A, outcomeId ?? "");
    expect(outcome.details.find((detail) => detail.label === "Corporation")?.companyId).toBe(company.companyId);
    expect(corporationField(outcome)).toBe(`${company.name}\n<#${threadId}>`);

    app.services.companies.fire({ guildId: GUILD_A, actorUserId: USER_A, companyId: company.companyId, userId: USER_B });
    const fired = app.sqlite
      .prepare("SELECT id FROM notifications WHERE guild_id = ? AND recipient_user_id = ? AND kind = 'membership_ended'")
      .get(GUILD_A, USER_B) as { id: string };
    const removal = app.services.notifications.get(GUILD_A, USER_B, fired.id);
    expect(removal.details.find((detail) => detail.label === "Corporation")?.companyId).toBe(company.companyId);
    expect(corporationField(removal)).toBe(`${company.name}\n<#${threadId}>`);

    app.sqlite.prepare("UPDATE companies SET status = 'dissolved' WHERE guild_id = ? AND id = ?").run(GUILD_A, company.companyId);
    const dissolved = app.services.notifications.get(GUILD_A, USER_B, fired.id);
    expect(dissolved.details.find((detail) => detail.label === "Corporation")?.companyId).toBeNull();
    expect(corporationField(dissolved)).toBe(`${company.name}\n<#${threadId}>`);
  });

  it("rolls back a rejected acceptance and still lets a former member accept", () => {
    const app = open();
    const company = found(app);
    const blocked = offer(app, company.name, 4, "cap");
    app.services.universe.updateSettings(GUILD_A, USER_A, { memberCap: 1 });
    expect(() => app.services.notifications.respond({ guildId: GUILD_A, userId: USER_B, id: blocked.notificationId, action: "accept", via: "web", attestation: jobAccept() })).toThrow(
      /limit is 1/,
    );
    expect(offerRow(app, blocked.offerId).status).toBe("pending");
    expect(membership(app, company.companyId, USER_B)).toBeUndefined();
    expect(outcomes(app)).toHaveLength(0);
    app.services.universe.updateSettings(GUILD_A, USER_A, { memberCap: 100 });
    app.sqlite.prepare("UPDATE companies SET status = 'dissolved' WHERE guild_id = ? AND id = ?").run(GUILD_A, company.companyId);
    expect(() => app.services.notifications.respond({ guildId: GUILD_A, userId: USER_B, id: blocked.notificationId, action: "accept", via: "web", attestation: jobAccept() })).toThrow(
      /no longer active/,
    );
    expect(offerRow(app, blocked.offerId).status).toBe("pending");
    app.sqlite.prepare("UPDATE companies SET status = 'active' WHERE guild_id = ? AND id = ?").run(GUILD_A, company.companyId);
    app.services.companies.join({ guildId: GUILD_A, person: person(USER_B, "bea"), company: company.name, idempotencyKey: "joined" });
    app.services.companies.leave({ guildId: GUILD_A, person: person(USER_B, "bea"), company: company.name, idempotencyKey: "left" });
    const accepted = app.services.notifications.respond({ guildId: GUILD_A, userId: USER_B, id: blocked.notificationId, action: "accept", via: "discord", attestation: jobAccept() });
    expect(accepted.outcome?.via).toBe("discord");
    expect(accepted.readAt).toBeNull();
    expect(membership(app, company.companyId, USER_B)?.status).toBe("active");
  });

  it("notifies the original sender after the chief executive changes", () => {
    const app = open();
    const company = found(app);
    const sent = offer(app, company.name, 8, "lead");
    app.services.universe.ensurePersonUnlocked(GUILD_A, USER_C, "cy", "Cy");
    app.sqlite.prepare("UPDATE companies SET ceo_user_id = ? WHERE guild_id = ? AND id = ?").run(USER_C, GUILD_A, company.companyId);
    app.services.notifications.respond({ guildId: GUILD_A, userId: USER_B, id: sent.notificationId, action: "decline", via: "web" });
    expect(outcomes(app, USER_A)).toHaveLength(1);
    expect(outcomes(app, USER_C)).toHaveLength(0);
    const notice = app.services.notifications.summary(GUILD_A, USER_A).notifications[0];
    expect(notice?.kind).toBe("job_offer_outcome");
    expect(notice?.interactive).toBe(false);
    expect(notice?.actions).toEqual([]);
  });

  it("commits a lazy expiry instead of rolling it back", () => {
    const app = open();
    const company = found(app);
    const sent = offer(app, company.name, 3, "aging");
    const past = "2000-01-01T00:00:00.000Z";
    app.sqlite.prepare("UPDATE notifications SET expires_at = ? WHERE guild_id = ? AND id = ?").run(past, GUILD_A, sent.notificationId);
    app.sqlite.prepare("UPDATE job_offers SET expires_at = ? WHERE guild_id = ? AND id = ?").run(past, GUILD_A, sent.offerId);
    app.sqlite
      .prepare("UPDATE notification_deliveries SET status = 'sent', rendered_revision = 1, discord_message_id = 'm', discord_channel_id = 'c' WHERE notification_id = ?")
      .run(sent.notificationId);
    expect(() => app.services.notifications.respond({ guildId: GUILD_A, userId: USER_B, id: sent.notificationId, action: "accept", via: "web", attestation: jobAccept() })).toThrow(
      /expired/,
    );
    expect(offerRow(app, sent.offerId).status).toBe("expired");
    const row = app.sqlite.prepare("SELECT resolution, resolved_via, state_revision, read_at FROM notifications WHERE id = ?").get(sent.notificationId) as {
      resolution: string;
      resolved_via: string;
      state_revision: number;
      read_at: string | null;
    };
    expect(row).toMatchObject({ resolution: "expired", resolved_via: "system", read_at: null });
    expect(row.state_revision).toBeGreaterThan(1);
    const delivery = app.sqlite.prepare("SELECT rendered_revision, status FROM notification_deliveries WHERE notification_id = ?").get(sent.notificationId) as {
      rendered_revision: number;
      status: string;
    };
    expect(delivery.status).toBe("sent");
    expect(delivery.rendered_revision).toBeLessThan(row.state_revision);
    expect(outcomes(app)).toHaveLength(1);
    expect(() => app.services.notifications.respond({ guildId: GUILD_A, userId: USER_B, id: sent.notificationId, action: "accept", via: "discord", attestation: jobAccept() })).toThrow(
      /already expired/,
    );
    expect(app.services.notifications.expireDue()).toBe(0);
    expect(outcomes(app)).toHaveLength(1);

    const listed = offer(app, company.companyId, 2, "list-expire");
    app.sqlite.prepare("UPDATE notifications SET expires_at = ? WHERE id = ?").run(past, listed.notificationId);
    app.sqlite.prepare("UPDATE job_offers SET expires_at = ? WHERE id = ?").run(past, listed.offerId);
    const page = app.services.notifications.list({ guildId: GUILD_A, userId: USER_B, filter: "all" });
    expect(page.notifications.find((item) => item.id === listed.notificationId)?.outcome?.resolution).toBe("expired");
    expect(outcomes(app)).toHaveLength(2);
  });

  it("isolates recipients and guilds, pages, and keeps read separate from resolution", () => {
    const app = open();
    primeWork(app.services, GUILD_B, 0, 0);
    app.services.universe.ensurePersonUnlocked(GUILD_B, USER_B, "bea", "Bea");
    const company = found(app);
    const first = offer(app, company.name, 1, "one");
    const other = found(app, "Other Co");
    offer(app, other.name, 2, "two");
    expect(() =>
      app.services.notifications.create({
        guildId: GUILD_B,
        recipientUserId: USER_B,
        kind: "note",
        interactive: false,
        title: "Elsewhere",
        summary: "Other server",
        icon: "info",
        payload: {},
        dedupeKey: "elsewhere",
      }),
    ).not.toThrow();
    const page = app.services.notifications.list({ guildId: GUILD_A, userId: USER_B, filter: "interactive", limit: 1 });
    expect(page.notifications).toHaveLength(1);
    expect(page.nextCursor).toBeTruthy();
    const rest = app.services.notifications.list({ guildId: GUILD_A, userId: USER_B, filter: "interactive", limit: 1, cursor: page.nextCursor ?? "" });
    expect(rest.notifications).toHaveLength(1);
    expect(rest.nextCursor).toBeNull();
    expect(app.services.notifications.list({ guildId: GUILD_A, userId: USER_A }).notifications.every((item) => item.kind !== "job_offer")).toBe(true);
    expect(() => app.services.notifications.get(GUILD_A, USER_A, first.notificationId)).toThrow(/not in this server/);
    expect(app.services.notifications.list({ guildId: GUILD_B, userId: USER_B }).notifications.map((item) => item.title)).toEqual(["Elsewhere"]);
    const read = app.services.notifications.markRead(GUILD_A, USER_B, first.notificationId);
    expect(read.readAt).toBeTruthy();
    expect(read.outcome).toBeNull();
    expect(app.services.notifications.markRead(GUILD_A, USER_B, first.notificationId).readAt).toBe(read.readAt);
  });

  it("lets only one of two simultaneous responses win", async () => {
    const app = open();
    const company = found(app);
    const sent = offer(app, company.name, 9, "race");
    const results = await Promise.all([
      race(app.dbPath, sent.notificationId, "accept"),
      race(app.dbPath, sent.notificationId, "decline"),
    ]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok).every((result) => result.status === 409)).toBe(true);
    const status = offerRow(app, sent.offerId).status;
    expect(status === "accepted" || status === "declined").toBe(true);
    expect(outcomes(app)).toHaveLength(1);
    if (status === "accepted") expect(membership(app, company.companyId, USER_B)?.wage).toBe(9);
    else expect(membership(app, company.companyId, USER_B)).toBeUndefined();
  });

  it("lets the chief executive rescind an offer and send another one", () => {
    const app = open();
    const company = found(app);
    const sent = offer(app, company.name, 11, "rescind");
    const ceo = app.services.companies.detail(GUILD_A, company.companyId, USER_A);
    expect(ceo.pendingOffers).toEqual([
      expect.objectContaining({
        id: sent.offerId,
        recipientUserId: USER_B,
        name: "bea",
        wage: 11,
        expiresAt: sent.expiresAt,
        avatar: null,
      }),
    ]);
    expect(app.services.companies.detail(GUILD_A, company.companyId, USER_B).pendingOffers).toEqual([]);
    expect(app.services.companies.detail(GUILD_A, company.companyId, USER_C).pendingOffers).toEqual([]);

    const missing = "o0123456789abcdef01234567";
    expect(() =>
      app.services.jobOffers.rescind({ guildId: GUILD_A, actorUserId: USER_B, companyId: company.companyId, offerId: sent.offerId }),
    ).toThrow(/chief executive/);
    expect(() =>
      app.services.jobOffers.rescind({ guildId: GUILD_A, actorUserId: USER_B, companyId: company.companyId, offerId: missing }),
    ).toThrow(/chief executive/);
    expect(() =>
      app.services.jobOffers.rescind({ guildId: GUILD_A, actorUserId: USER_A, companyId: company.companyId, offerId: missing }),
    ).toThrow(/not in this server/);
    const other = found(app, "Other Co");
    const otherOffer = offer(app, other.name, 2, "other-offer");
    expect(() =>
      app.services.jobOffers.rescind({ guildId: GUILD_A, actorUserId: USER_A, companyId: company.companyId, offerId: otherOffer.offerId }),
    ).toThrow(/not in this server/);
    expect(offerRow(app, otherOffer.offerId).status).toBe("pending");

    const rescinded = app.services.jobOffers.rescind({
      guildId: GUILD_A,
      actorUserId: USER_A,
      companyId: company.companyId,
      offerId: sent.offerId,
    });
    expect(rescinded).toEqual({ offerId: sent.offerId, companyId: company.companyId, recipientUserId: USER_B });
    expect(offerRow(app, sent.offerId).status).toBe("rescinded");
    expect(app.services.companies.detail(GUILD_A, company.companyId, USER_A).pendingOffers).toEqual([]);
    const row = app.sqlite
      .prepare("SELECT resolution, resolved_via, state_revision, summary, payload_json FROM notifications WHERE guild_id = ? AND id = ?")
      .get(GUILD_A, sent.notificationId) as {
      resolution: string;
      resolved_via: string;
      state_revision: number;
      summary: string;
      payload_json: string;
    };
    expect(row).toMatchObject({
      resolution: "rescinded",
      resolved_via: "web",
      summary: "Ada Co withdrew this job offer.",
    });
    expect(row.state_revision).toBe(2);
    expect(JSON.parse(row.payload_json).body).toBe("Ada Co withdrew this job offer.");
    const view = app.services.notifications.get(GUILD_A, USER_B, sent.notificationId);
    expect(view.outcome).toMatchObject({ resolution: "rescinded", label: "Rescinded", via: "web" });
    expect(view.actions).toEqual([]);
    const rendered = renderNotificationDm(view, { origin: "http://localhost:5173", guildName: "Alpha" });
    expect(rendered.embeds[0]?.description).toBe("Rescinded. Ada Co withdrew this job offer.");
    expect(JSON.stringify(rendered.components)).not.toContain("ntf:accept");
    expect(JSON.stringify(rendered.components)).not.toContain("ntf:decline");

    const notice = app.services.notifications.list({ guildId: GUILD_A, userId: USER_B, filter: "informational" }).notifications[0];
    expect(notice).toMatchObject({
      kind: "job_offer_outcome",
      title: "Job offer withdrawn",
      summary: "Ada Co has withdrawn its job offer.",
      interactive: false,
    });
    expect(notice?.body).toBe("Ada Co has withdrawn its job offer. No response is needed.");
    expect(notice?.details.map((detail) => detail.label)).toEqual(["Corporation", "Daily wage"]);
    expect(
      (
        app.sqlite.prepare("SELECT COUNT(*) AS count FROM notifications WHERE guild_id = ? AND dedupe_key = ?").get(GUILD_A, `job_offer_rescinded:${sent.offerId}`) as {
          count: number;
        }
      ).count,
    ).toBe(1);
    expect(() =>
      app.services.jobOffers.rescind({ guildId: GUILD_A, actorUserId: USER_A, companyId: company.companyId, offerId: sent.offerId }),
    ).toThrow(/no longer open/);
    expect(
      (
        app.sqlite.prepare("SELECT COUNT(*) AS count FROM notifications WHERE guild_id = ? AND dedupe_key = ?").get(GUILD_A, `job_offer_rescinded:${sent.offerId}`) as {
          count: number;
        }
      ).count,
    ).toBe(1);
    expect(() => app.services.notifications.respond({ guildId: GUILD_A, userId: USER_B, id: sent.notificationId, action: "accept", via: "web", attestation: jobAccept() })).toThrow(
      /already rescinded/,
    );
    expect(() => app.services.notifications.respond({ guildId: GUILD_A, userId: USER_B, id: sent.notificationId, action: "decline", via: "discord" })).toThrow(
      /already rescinded/,
    );
    expect(membership(app, company.companyId, USER_B)).toBeUndefined();
    expect(outcomes(app)).toHaveLength(0);

    app.sqlite.prepare("UPDATE notifications SET expires_at = ? WHERE guild_id = ? AND id = ?").run("2000-01-01T00:00:00.000Z", GUILD_A, sent.notificationId);
    expect(app.services.notifications.expireDue()).toBe(0);
    expect(offerRow(app, sent.offerId).status).toBe("rescinded");
    expect(outcomes(app)).toHaveLength(0);

    const again = offer(app, company.name, 11, "rescind-again");
    expect(again.offerId).not.toBe(sent.offerId);
    expect(app.services.companies.detail(GUILD_A, company.companyId, USER_A).pendingOffers.map((item) => item.id)).toEqual([again.offerId]);
  });

  it("refuses to rescind an offer that was accepted, declined, or has expired", () => {
    const app = open();
    const company = found(app);
    const accepted = offer(app, company.name, 4, "accepted");
    app.services.notifications.respond({ guildId: GUILD_A, userId: USER_B, id: accepted.notificationId, action: "accept", via: "web", attestation: jobAccept() });
    expect(() =>
      app.services.jobOffers.rescind({ guildId: GUILD_A, actorUserId: USER_A, companyId: company.companyId, offerId: accepted.offerId }),
    ).toThrow(/no longer open/);
    expect(membership(app, company.companyId, USER_B)?.wage).toBe(4);

    const declined = offer(app, company.name, 5, "declined", person(USER_C, "cy"));
    app.services.notifications.respond({ guildId: GUILD_A, userId: USER_C, id: declined.notificationId, action: "decline", via: "web" });
    expect(() =>
      app.services.jobOffers.rescind({ guildId: GUILD_A, actorUserId: USER_A, companyId: company.companyId, offerId: declined.offerId }),
    ).toThrow(/no longer open/);

    const aging = offer(app, company.name, 6, "aging-rescind", person("200000000000000004", "dee"));
    const past = "2000-01-01T00:00:00.000Z";
    app.sqlite.prepare("UPDATE job_offers SET expires_at = ? WHERE guild_id = ? AND id = ?").run(past, GUILD_A, aging.offerId);
    app.sqlite.prepare("UPDATE notifications SET expires_at = ? WHERE guild_id = ? AND id = ?").run(past, GUILD_A, aging.notificationId);
    expect(() =>
      app.services.jobOffers.rescind({ guildId: GUILD_A, actorUserId: USER_A, companyId: company.companyId, offerId: aging.offerId }),
    ).toThrow(/expired/);
    expect(offerRow(app, aging.offerId).status).toBe("pending");
    expect(app.services.notifications.expireDue()).toBeGreaterThan(0);
    expect(offerRow(app, aging.offerId).status).toBe("expired");
    expect(() =>
      app.services.jobOffers.rescind({ guildId: GUILD_A, actorUserId: USER_A, companyId: company.companyId, offerId: aging.offerId }),
    ).toThrow(/no longer open/);
    expect(app.services.companies.detail(GUILD_A, company.companyId, USER_A).pendingOffers).toEqual([]);
  });

  it("lets only one of a simultaneous accept and rescind win", async () => {
    const app = open();
    const company = found(app);
    const sent = offer(app, company.name, 9, "rescind-race");
    const results = await Promise.all([
      race(app.dbPath, sent.notificationId, "accept"),
      rescindRace(app.dbPath, company.companyId, sent.offerId),
    ]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok).every((result) => result.status === 409)).toBe(true);
    const status = offerRow(app, sent.offerId).status;
    const joined = membership(app, company.companyId, USER_B);
    expect(status === "accepted" || status === "rescinded").toBe(true);
    expect(Boolean(joined)).toBe(status === "accepted");
    const resolution = (
      app.sqlite.prepare("SELECT resolution FROM notifications WHERE guild_id = ? AND id = ?").get(GUILD_A, sent.notificationId) as { resolution: string }
    ).resolution;
    expect(resolution).toBe(status);
    if (status === "accepted") expect(joined?.wage).toBe(9);
  });
});

describe("notification commands and api", () => {
  it("parses button ids and offers through the slash command", () => {
    expect(parseNotificationAction(`ntf:accept:${GUILD_A}:n0123456789abcdef01234567`)).toEqual({
      action: "accept",
      guildId: GUILD_A,
      notificationId: "n0123456789abcdef01234567",
    });
    expect(parseNotificationAction("pay:ok:abc")).toBeNull();
    const corporation = commandDefinitions.find((command) => command.name === "corporation") as {
      options?: { name: string }[];
    };
    expect(corporation.options?.some((option) => option.name === "manage")).toBe(true);
    expect(corporation.options?.some((option) => option.name === "offer-employment")).toBe(false);
    const app = open();
    const company = found(app);
    const sent = app.services.jobOffers.send({
      guildId: GUILD_A,
      actor: person(USER_A, "ada"),
      company: company.companyId,
      recipient: person(USER_B, "bea"),
      wage: 0,
      idempotencyKey: "slash-zero",
    });
    expect(sent.wage).toBe(0);
    const reply = executeCommand(app.services, {
      name: "corporation",
      subcommand: "offer-employment",
      guildId: GUILD_A,
      user: person(USER_A, "ada"),
      options: { corporation: company.companyId, wage: 0, user: person(USER_B, "bea") },
      idempotencyKey: "slash-zero-retired",
      origin: "http://localhost",
    });
    expect(reply.ephemeral).toBe(true);
    expect(reply.content).toContain("/corporation manage");
    expect(() => app.services.notifications.respond({ guildId: GUILD_A, userId: USER_C, id: "n0123456789abcdef01234567", action: "accept", via: "web", attestation: jobAccept() })).toThrow(
      /not in this server/,
    );
  });

  it("requires a session and hides another member's notifications", async () => {
    const app = open();
    const company = found(app);
    const sent = offer(app, company.name, 6, "api");
    const hash = createHash("sha256").update("bea-session").digest("hex");
    app.services.sessions.create({
      tokenHash: hash,
      userId: USER_B,
      username: "bea",
      globalName: "Bea",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      guilds: [{ id: GUILD_A, name: "Alpha", icon: null, owner: false, permissions: "0" }],
    });
    const server = buildServer({
      services: app.services,
      sqlite: app.sqlite,
      internalToken: "pi-test-token",
      resolveAdmin: async () => false,
      lookupMember: async () => ({ status: "member", isBot: false, pending: false, username: "bea", globalName: "Bea" }),
    });
    const headers = { authorization: "Bearer pi-test-token", "x-session-hash": hash };
    expect((await server.inject({ method: "GET", url: `/v1/guilds/${GUILD_A}/notifications` })).statusCode).toBe(401);
    expect((await server.inject({ method: "GET", url: `/v1/guilds/${GUILD_B}/notifications`, headers })).statusCode).toBe(403);
    const listed = await server.inject({ method: "GET", url: `/v1/guilds/${GUILD_A}/notifications?filter=interactive`, headers });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().notifications[0].id).toBe(sent.notificationId);
    const denied = createHash("sha256").update("ada-session").digest("hex");
    app.services.sessions.create({
      tokenHash: denied,
      userId: USER_A,
      username: "ada",
      globalName: "Ada",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      guilds: [{ id: GUILD_A, name: "Alpha", icon: null, owner: true, permissions: "0" }],
    });
    expect(
      (await server.inject({ method: "GET", url: `/v1/guilds/${GUILD_A}/notifications/${sent.notificationId}`, headers: { ...headers, "x-session-hash": denied } }))
        .statusCode,
    ).toBe(404);
    const accepted = await server.inject({
      method: "POST",
      url: `/v1/guilds/${GUILD_A}/notifications/${sent.notificationId}/respond`,
      headers,
      payload: { action: "accept" },
    });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json().outcome.resolution).toBe("accepted");
    const read = await server.inject({ method: "POST", url: `/v1/guilds/${GUILD_A}/notifications/${sent.notificationId}/read`, headers, payload: {} });
    expect(read.statusCode).toBe(200);
    expect(read.json().readAt).toBeTruthy();
    expect((await server.inject({ method: "GET", url: `/v1/guilds/${GUILD_A}/notifications/summary`, headers })).json().unreadCount).toBe(0);
    await server.close();
  });

  it("rescinds an offer only for the chief executive and wakes delivery", async () => {
    const app = open();
    const company = found(app);
    const sent = offer(app, company.name, 7, "http-rescind");
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const guilds = [{ id: GUILD_A, name: "Alpha", icon: null, owner: false, permissions: "0" }];
    const ceoHash = createHash("sha256").update("ceo-rescind").digest("hex");
    const memberHash = createHash("sha256").update("member-rescind").digest("hex");
    app.services.sessions.create({ tokenHash: ceoHash, userId: USER_A, username: "ada", globalName: "Ada", expiresAt, guilds });
    app.services.sessions.create({ tokenHash: memberHash, userId: USER_B, username: "bea", globalName: "Bea", expiresAt, guilds });
    let queued = 0;
    const server = buildServer({
      services: app.services,
      sqlite: app.sqlite,
      internalToken: "pi-test-token",
      resolveAdmin: async () => false,
      onNotificationQueued() {
        queued += 1;
      },
    });
    const ceo = { authorization: "Bearer pi-test-token", "x-session-hash": ceoHash };
    const member = { authorization: "Bearer pi-test-token", "x-session-hash": memberHash };
    const url = `/v1/guilds/${GUILD_A}/corporations/${company.companyId}/offers/${sent.offerId}/rescind`;
    expect((await server.inject({ method: "POST", url, headers: member, payload: {} })).statusCode).toBe(403);
    expect(
      (
        await server.inject({
          method: "POST",
          url: `/v1/guilds/${GUILD_A}/corporations/${company.companyId}/offers/o0123456789abcdef01234567/rescind`,
          headers: ceo,
          payload: {},
        })
      ).statusCode,
    ).toBe(404);
    const rescinded = await server.inject({ method: "POST", url, headers: ceo, payload: {} });
    expect(rescinded.statusCode).toBe(200);
    expect(rescinded.json()).toEqual({ offerId: sent.offerId, companyId: company.companyId, recipientUserId: USER_B });
    expect(queued).toBe(1);
    expect(offerRow(app, sent.offerId).status).toBe("rescinded");
    expect((await server.inject({ method: "POST", url, headers: ceo, payload: {} })).statusCode).toBe(409);
    const detail = await server.inject({ method: "GET", url: `/v1/guilds/${GUILD_A}/corporations/${company.companyId}`, headers: ceo });
    expect(detail.json().pendingOffers).toEqual([]);
    const hidden = await server.inject({ method: "GET", url: `/v1/guilds/${GUILD_A}/corporations/${company.companyId}`, headers: member });
    expect(hidden.json().pendingOffers).toEqual([]);
    await server.close();
  });
});

function rescindRace(dbPath: string, companyId: string, offerId: string): Promise<{ ok: boolean; status?: number }> {
  return new Promise((resolve, reject) => {
    let message: { ok: boolean; status?: number } | undefined;
    const child = fork(fileURLToPath(new URL("./offer-race-worker.ts", import.meta.url)), [], {
      execArgv: ["--import", "tsx"],
      stdio: ["inherit", "inherit", "inherit", "ipc"],
    });
    child.on("message", (value: { ok: boolean; status?: number }) => {
      message = value;
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (!message) reject(new Error(`worker exited ${code} without a result`));
      else resolve(message);
    });
    child.send({ dbPath, guildId: GUILD_A, mode: "rescind", actorUserId: USER_A, companyId, offerId });
  });
}

function race(dbPath: string, notificationId: string, action: "accept" | "decline"): Promise<{ ok: boolean; status?: number }> {
  return new Promise((resolve, reject) => {
    let message: { ok: boolean; status?: number } | undefined;
    const child = fork(fileURLToPath(new URL("./notification-race-worker.ts", import.meta.url)), [], {
      execArgv: ["--import", "tsx"],
      stdio: ["inherit", "inherit", "inherit", "ipc"],
    });
    child.on("message", (value: { ok: boolean; status?: number }) => {
      message = value;
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (!message) reject(new Error(`worker exited ${code} without a result`));
      else resolve(message);
    });
    child.send({ dbPath, guildId: GUILD_A, userId: USER_B, notificationId, action });
  });
}
