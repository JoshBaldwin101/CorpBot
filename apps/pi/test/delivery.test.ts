import { afterEach, describe, expect, it } from "vitest";
import { createDeliveryWorker, type DmTransport, type ListedDm } from "../src/notifications/delivery.js";
import { refersToNotification, type OutboundDm } from "../src/notifications/discord.js";
import { createAttestation } from "../src/governance/attestation.js";
import { GUILD_A, USER_A, USER_B, person, primeWork, tempApp } from "./helpers.js";

const apps: { close(): void }[] = [];

afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

function open() {
  const app = tempApp();
  apps.push(app);
  primeWork(app.services, GUILD_A, 0, 0);
  return app;
}

function company(app: ReturnType<typeof open>) {
  return app.services.companies.create({
    guildId: GUILD_A,
    founder: person(USER_A, "ada"),
    name: "Ada Co",
    idempotencyKey: "found",
  });
}

function offer(app: ReturnType<typeof open>, name: string) {
  return app.services.jobOffers.send({
    guildId: GUILD_A,
    actor: person(USER_A, "ada"),
    company: name,
    recipient: person(USER_B, "bea"),
    wage: 5,
    idempotencyKey: "offer",
  });
}

function delivery(app: ReturnType<typeof open>, notificationId: string) {
  return app.sqlite.prepare("SELECT * FROM notification_deliveries WHERE guild_id = ? AND notification_id = ?").get(GUILD_A, notificationId) as {
    id: string;
    status: string;
    attempts: number;
    rendered_revision: number;
    discord_message_id: string | null;
    discord_channel_id: string | null;
    next_attempt_at: string | null;
    sync_attempts: number;
  };
}

async function waitFor<T>(read: () => T | undefined): Promise<T> {
  const started = Date.now();
  while (Date.now() - started < 2_000) {
    const value = read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("timed out waiting for delivery");
}

function worker(app: ReturnType<typeof open>, transport: DmTransport) {
  return createDeliveryWorker(app.sqlite, {
    present: (guildId, notificationId) => app.services.notifications.presentById(guildId, notificationId),
    transport,
    origin: "http://localhost:5173",
  });
}

function fake(sendImpl?: DmTransport["send"], editImpl?: DmTransport["edit"]) {
  const messages: ListedDm[] = [];
  const calls: { nonce: string; body: OutboundDm }[] = [];
  const edits: OutboundDm[] = [];
  const transport: DmTransport = {
    botUserId: "bot",
    async openChannel() {
      return "channel";
    },
    async listRecent() {
      return messages;
    },
    send: sendImpl ?? (async (_channel, body, nonce) => {
      calls.push({ nonce, body });
      const id = `m${calls.length}`;
      messages.push({ id, authorId: "bot", embeds: body.embeds, components: body.components });
      return id;
    }),
    edit: editImpl ?? (async (_channel, messageId, body) => {
      edits.push(body);
      const found = messages.find((message) => message.id === messageId);
      if (found) {
        found.embeds = body.embeds;
        found.components = body.components;
      }
    }),
  };
  return { transport, messages, calls, edits };
}

describe("discord delivery", () => {
  it("sends, retries transient failures, and keeps a closed DM on the website", async () => {
    const app = open();
    const sent = offer(app, company(app).name);
    const closed = fake(async () => {
      throw Object.assign(new Error("Cannot send messages to this user"), { code: 50007 });
    });
    await worker(app, closed.transport).sweep();
    expect(delivery(app, sent.notificationId).status).toBe("failed");
    expect(app.services.notifications.get(GUILD_A, USER_B, sent.notificationId).title).toBe("Job Offer");

    app.sqlite.prepare("UPDATE notification_deliveries SET status = 'pending', attempts = 0, last_error = NULL WHERE notification_id = ?").run(sent.notificationId);
    let tries = 0;
    const flaky = fake(async (_channel, body, nonce) => {
      tries += 1;
      if (tries === 1) throw new Error("socket hang up");
      flaky.calls.push({ nonce, body });
      return "m-ok";
    });
    const first = new Date("2026-01-01T00:00:00.000Z");
    await worker(app, flaky.transport).sweep(first);
    expect(delivery(app, sent.notificationId).status).toBe("pending");
    expect(delivery(app, sent.notificationId).attempts).toBe(1);
    await worker(app, flaky.transport).sweep(new Date(first.getTime() + 1_000));
    expect(flaky.calls).toHaveLength(0);
    await worker(app, flaky.transport).sweep(new Date(first.getTime() + 31_000));
    expect(flaky.calls[0]?.nonce).toBe(delivery(app, sent.notificationId).id);
    expect(delivery(app, sent.notificationId).status).toBe("sent");
  });

  it("reconciles both kinds from the footer or link and resends with the same nonce when nothing is there", async () => {
    const app = open();
    const sent = offer(app, company(app).name);
    const note = app.services.notifications.create({
      guildId: GUILD_A,
      recipientUserId: USER_A,
      kind: "note",
      interactive: false,
      title: "Update",
      summary: "Something changed.",
      icon: "info",
      payload: { body: "Something changed.", source: "Ada Co" },
      dedupeKey: "note-1",
    });
    app.sqlite
      .prepare(
        `UPDATE notification_deliveries
         SET status = 'sending', attempts = 1, lease_owner = 'old', lease_expires_at = ?, discord_channel_id = 'channel'
         WHERE notification_id = ?`,
      )
      .run("2000-01-01T00:00:00.000Z", sent.notificationId);
    app.sqlite
      .prepare(
        `UPDATE notification_deliveries
         SET status = 'sending', attempts = 1, lease_owner = 'held', lease_expires_at = ?, discord_channel_id = 'channel'
         WHERE notification_id = ?`,
      )
      .run("2999-01-01T00:00:00.000Z", note.id);
    const interactive = fake();
    interactive.messages.push({
      id: "already",
      authorId: "bot",
      embeds: [{ footer: { text: `Alpha · ref ${sent.notificationId}` } }],
      components: [{ type: 1, components: [{ type: 2, style: 3, custom_id: `ntf:accept:${GUILD_A}:${sent.notificationId}` }] }],
    });
    await worker(app, interactive.transport).sweep();
    expect(interactive.calls).toHaveLength(0);
    expect(delivery(app, sent.notificationId).discord_message_id).toBe("already");
    expect(refersToNotification(interactive.edits.at(-1) ?? { embeds: [], components: [] }, sent.notificationId)).toBe(true);

    app.sqlite.prepare("UPDATE notification_deliveries SET lease_expires_at = ? WHERE notification_id = ?").run("2000-01-01T00:00:00.000Z", note.id);
    const quiet = fake();
    quiet.messages.push({
      id: "info-msg",
      authorId: "bot",
      embeds: [{ description: "Something changed." }],
      components: [{ type: 1, components: [{ type: 2, style: 5, url: `http://localhost:5173/app/${GUILD_A}/notifications/${note.id}` }] }],
    });
    await worker(app, quiet.transport).sweep();
    expect(quiet.calls).toHaveLength(0);
    expect(delivery(app, note.id).status).toBe("sent");
    expect(delivery(app, note.id).discord_message_id).toBe("info-msg");
    const edited = quiet.edits.at(-1);
    expect(edited?.embeds[0]?.footer?.text).toContain(`ref ${note.id}`);
    expect(JSON.stringify(edited?.components)).toContain(`/notifications/${note.id}`);
    expect(JSON.stringify(edited?.components)).not.toContain("ntf:accept");

    app.sqlite
      .prepare("UPDATE notification_deliveries SET status = 'pending', attempts = 0, discord_message_id = NULL, rendered_revision = 0 WHERE notification_id = ?")
      .run(note.id);
    const missing = fake();
    await worker(app, missing.transport).sweep();
    expect(missing.calls).toHaveLength(1);
    expect(missing.calls[0]?.nonce).toBe(delivery(app, note.id).id);
  });

  it("skips a resolved notification and syncs one resolved while the DM is in flight", async () => {
    const app = open();
    const sent = offer(app, company(app).name);
    app.services.notifications.respond({ guildId: GUILD_A, userId: USER_B, id: sent.notificationId, action: "decline", via: "web" });
    const skipped = fake();
    await worker(app, skipped.transport).sweep();
    expect(skipped.calls.some((call) => refersToNotification(call.body, sent.notificationId))).toBe(false);
    expect(delivery(app, sent.notificationId).status).toBe("skipped");

    const fresh = app.services.jobOffers.send({
      guildId: GUILD_A,
      actor: person(USER_A, "ada"),
      company: company(app).name,
      recipient: person("200000000000000004", "dee"),
      wage: 1,
      idempotencyKey: "second",
    });
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const racing = fake(async () => {
      app.services.notifications.respond({ guildId: GUILD_A, userId: "200000000000000004", id: fresh.notificationId, action: "decline", via: "discord" });
      await gate;
      return "racing-msg";
    });
    const sweep = worker(app, racing.transport).sweep();
    const mid = await waitFor(() => {
      const row = delivery(app, fresh.notificationId);
      return row.status === "sending" ? row : undefined;
    });
    expect(mid.status).toBe("sending");
    release?.();
    await sweep;
    const done = delivery(app, fresh.notificationId);
    const revision = app.sqlite.prepare("SELECT state_revision AS revision FROM notifications WHERE id = ?").get(fresh.notificationId) as { revision: number };
    expect(done.status).toBe("sent");
    expect(done.rendered_revision).toBe(revision.revision);
    expect(JSON.stringify(racing.edits.at(-1)?.components ?? [])).not.toContain("ntf:accept");
    expect(refersToNotification(racing.edits.at(-1) ?? { embeds: [], components: [] }, fresh.notificationId)).toBe(true);
  });

  it("recovers an expired sending lease and gives up on a sync edit only after retries", async () => {
    const app = open();
    const sent = offer(app, company(app).name);
    const future = new Date(Date.now() + 60_000).toISOString();
    app.sqlite
      .prepare("UPDATE notification_deliveries SET status = 'sending', lease_owner = 'live', lease_expires_at = ?, attempts = 1 WHERE notification_id = ?")
      .run(future, sent.notificationId);
    const held = fake();
    await worker(app, held.transport).sweep();
    expect(held.calls).toHaveLength(0);
    const notifier = worker(app, held.transport);
    notifier.resume(new Date(Date.now() + 120_000));
    await notifier.sweep(new Date(Date.now() + 120_000));
    expect(held.calls).toHaveLength(1);

    app.services.notifications.respond({
      guildId: GUILD_A,
      userId: USER_B,
      id: sent.notificationId,
      action: "accept",
      via: "web",
      attestation: createAttestation({
        guildId: GUILD_A,
        subjectUserId: USER_B,
        purpose: "job_recipient",
        lookup: { status: "member", isBot: false },
      }),
    });
    let edits = 0;
    const stubborn = fake(undefined, async () => {
      edits += 1;
      throw new Error("edit failed");
    });
    const start = new Date("2026-02-01T00:00:00.000Z");
    for (let attempt = 0; attempt < 7; attempt += 1) {
      await worker(app, stubborn.transport).sweep(new Date(start.getTime() + attempt * 86_400_000));
    }
    expect(edits).toBe(6);
    expect(delivery(app, sent.notificationId).sync_attempts).toBe(6);
    expect(delivery(app, sent.notificationId).rendered_revision).toBeLessThan(
      (app.sqlite.prepare("SELECT state_revision AS revision FROM notifications WHERE id = ?").get(sent.notificationId) as { revision: number }).revision,
    );
  });

  it("edits a sent offer when it is rescinded and skips one that was never sent", async () => {
    const app = open();
    const created = company(app);
    const sent = offer(app, created.name);
    const posted = fake();
    await worker(app, posted.transport).sweep();
    expect(delivery(app, sent.notificationId).status).toBe("sent");
    expect(JSON.stringify(posted.calls.at(-1)?.body.components ?? [])).toContain("ntf:accept");

    app.services.jobOffers.rescind({ guildId: GUILD_A, actorUserId: USER_A, companyId: created.companyId, offerId: sent.offerId });
    const edited = fake();
    await worker(app, edited.transport).sweep();
    const revision = app.sqlite.prepare("SELECT state_revision AS revision FROM notifications WHERE id = ?").get(sent.notificationId) as { revision: number };
    expect(delivery(app, sent.notificationId).rendered_revision).toBe(revision.revision);
    expect(JSON.stringify(edited.edits.at(-1)?.components ?? [])).not.toContain("ntf:accept");
    expect(JSON.stringify(edited.edits.at(-1)?.components ?? [])).not.toContain("ntf:decline");
    expect(edited.edits.at(-1)?.embeds[0]?.description).toContain("withdrew this job offer");

    const fresh = app.services.jobOffers.send({
      guildId: GUILD_A,
      actor: person(USER_A, "ada"),
      company: created.name,
      recipient: person("200000000000000004", "dee"),
      wage: 1,
      idempotencyKey: "unsent",
    });
    app.services.jobOffers.rescind({ guildId: GUILD_A, actorUserId: USER_A, companyId: created.companyId, offerId: fresh.offerId });
    const skipped = fake();
    await worker(app, skipped.transport).sweep();
    expect(delivery(app, fresh.notificationId).status).toBe("skipped");
    expect(skipped.calls.some((call) => refersToNotification(call.body, fresh.notificationId))).toBe(false);
    const notice = app.sqlite
      .prepare("SELECT id FROM notifications WHERE guild_id = ? AND recipient_user_id = ? AND dedupe_key = ?")
      .get(GUILD_A, "200000000000000004", `job_offer_rescinded:${fresh.offerId}`) as { id: string };
    expect(delivery(app, notice.id).status).toBe("sent");
    expect(skipped.calls.some((call) => refersToNotification(call.body, notice.id))).toBe(true);
  });

  it("does not consume cargo DM attempts while access holds delivery", async () => {
    const app = open();
    app.services.universe.ensurePersonUnlocked(GUILD_A, USER_B, "bea");
    const created = app.services.notifications.create({
      guildId: GUILD_A,
      recipientUserId: USER_B,
      kind: "cargo_update",
      interactive: false,
      title: "Cargo run overdue",
      summary: "Cargo run #1 has been at sea for 30 days or more.",
      icon: "info",
      payload: {},
      dedupeKey: "cargo-overdue:hold-attempts",
    });
    let held = true;
    const fakeTransport = fake();
    const deliveryWorker = createDeliveryWorker(app.sqlite, {
      present: (guildId, notificationId) => app.services.notifications.presentById(guildId, notificationId),
      transport: fakeTransport.transport,
      origin: "http://localhost:5173",
      holdCargo: () => held,
    });
    for (let i = 0; i < 7; i += 1) {
      await deliveryWorker.sweep();
      app.sqlite.prepare("UPDATE notification_deliveries SET next_attempt_at = ? WHERE notification_id = ?").run("2020-01-01T00:00:00.000Z", created.id);
    }
    expect(delivery(app, created.id).status).toBe("pending");
    expect(delivery(app, created.id).attempts).toBe(0);
    expect(fakeTransport.calls).toHaveLength(0);
    held = false;
    await deliveryWorker.sweep();
    expect(delivery(app, created.id).status).toBe("sent");
  });
});
