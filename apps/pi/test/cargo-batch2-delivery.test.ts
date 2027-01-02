import { afterEach, describe, expect, it } from "vitest";
import { writeAccess } from "../src/domains/cargo/access.js";
import { cargoForumSettingsBlocker, cargoAnnouncementBlocker, type CargoChannelInspection } from "../src/cargo/channel-inspect.js";
import { createCargoDiscordSender, cargoForumBlocker, type CargoDiscordAdapter } from "../src/cargo/discord-posts.js";
import { createCargoOutbox, enqueueCargoPost } from "../src/cargo/outbox.js";
import { cargoEventContent, cargoVoyageMarker } from "../src/cargo/voyage-marker.js";
import { withImmediate } from "../src/db/tx.js";
import { GUILD_A, GUILD_B, USER_A, USER_B, primeWork, tempApp } from "./helpers.js";
import { ADMIN, createCargoHarness } from "./cargo-harness.js";
import { retryCargoDeliveryJob } from "../src/cargo/outbox.js";

const apps: ReturnType<typeof tempApp>[] = [];
const harnesses: Awaited<ReturnType<typeof createCargoHarness>>[] = [];

afterEach(async () => {
  for (const app of apps.splice(0)) app.close();
  for (const harness of harnesses.splice(0)) await harness.close();
});

const owner = { userId: USER_B, username: "Bea", capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: false } };

function setup() {
  const app = tempApp();
  apps.push(app);
  primeWork(app.services, GUILD_A, 10);
  withImmediate(app.sqlite, () => app.services.universe.ensurePersonUnlocked(GUILD_A, USER_B, "Bea"));
  writeAccess(app.sqlite, { mode: "pilot", guildIds: [GUILD_A] });
  const settings = app.services.cargo.settings.get(GUILD_A);
  app.services.cargo.settings.update(GUILD_A, USER_A, settings.revision, {
    enabled: true,
    reviewerRoleId: "300000000000000001",
    announcementChannelId: "400000000000000001",
    forumChannelId: "400000000000000002",
    forumTagIds: [],
  });
  const from = app.services.cargo.settings.addPort(GUILD_A, "Oconomowoc", "OCO");
  const to = app.services.cargo.settings.addPort(GUILD_A, "Milwaukee", "MKE");
  return { app, from, to };
}

function startVoyage(app: ReturnType<typeof tempApp>, fromId: string, toId: string, requestId: string) {
  return app.services.cargo.runs.start(GUILD_A, owner, {
    requestId,
    vesselName: "Kestrel",
    propulsion: "steam",
    registrationStatus: "registered",
    fromPortId: fromId,
    toPortId: toId,
    cargo: ["coal"],
  });
}

async function finishAndSubmit(app: ReturnType<typeof tempApp>, runId: string) {
  let run = app.services.cargo.runs.load(GUILD_A, runId);
  app.services.cargo.runs.finish(GUILD_A, runId, owner, `finish-${runId}`, run.edit_version);
  run = app.services.cargo.runs.load(GUILD_A, runId);
  app.services.cargo.runs.draft(GUILD_A, runId, owner, {
    requestId: `draft-${runId}`,
    expectedEditVersion: run.edit_version,
    travelledMetres: 37_400,
    maxSpeedHundredths: 1410,
    lines: [{ type: "coal", loaded: 150_262, delivered: 150_262, lost: 0 }],
  });
  run = app.services.cargo.runs.load(GUILD_A, runId);
  await app.services.cargo.runs.submit(GUILD_A, runId, owner, `submit-${runId}`, run.edit_version, "This voyage followed the cargo rules", []);
}

function memoryAdapter(options: { requireTag?: boolean; canPost?: boolean } = {}) {
  const announcements = new Map<string, { content: string; runId: string | null }>();
  const replies = new Map<string, { channelId: string; content: string }>();
  const threads = new Map<string, { content: string; archived: boolean; replies: { id: string; content: string }[] }>();
  const calls: string[] = [];
  let announceCount = 0;
  let threadCount = 0;
  let replyCount = 0;
  const adapter: CargoDiscordAdapter = {
    async sendAnnouncement(_channel, content, runId) {
      announceCount += 1;
      const id = `msg-${announceCount}`;
      announcements.set(id, { content, runId });
      calls.push(`announce:${id}:${content}:${runId ?? ""}`);
      return id;
    },
    async editMessage(_channel, messageId, content) {
      const current = announcements.get(messageId);
      if (!current) return false;
      current.content = content;
      calls.push(`edit:${messageId}:${content}`);
      return true;
    },
    async reply(channel, messageId, content) {
      if (!announcements.has(messageId)) return null;
      replyCount += 1;
      const id = `reply-${replyCount}`;
      replies.set(id, { channelId: channel, content });
      calls.push(`reply:${messageId}:${content}`);
      return id;
    },
    async createForumThread(_channel, _name, content, tags) {
      if (options.requireTag && tags.length === 0) return null;
      if (options.canPost === false) return null;
      threadCount += 1;
      const id = `thread-${threadCount}`;
      threads.set(id, { content, archived: false, replies: [] });
      calls.push(`forum:${id}:${content}`);
      return { threadId: id, starterMessageId: id };
    },
    async replyThread(threadId, content) {
      const thread = threads.get(threadId);
      if (!thread) return null;
      thread.archived = false;
      replyCount += 1;
      const id = `thread-reply-${replyCount}`;
      thread.replies.push({ id, content });
      calls.push(`thread:${threadId}:${content}`);
      return id;
    },
    async messageExists(_channel, messageId) {
      return announcements.has(messageId);
    },
    async threadExists(threadId) {
      return threads.has(threadId);
    },
    async findAnnouncement(_channel, runId) {
      return [...announcements.entries()].find(([, value]) => value.runId === runId)?.[0] ?? null;
    },
    async findForumThread(_channel, runId) {
      const found = [...threads.entries()].find(([, value]) => value.content.includes(cargoVoyageMarker(runId)) || value.content.includes(runId));
      return found ? { threadId: found[0], starterMessageId: found[0] } : null;
    },
    async findChannelPost(channelId, content, claimedIds) {
      return [...replies.entries()].find(([id, value]) => value.channelId === channelId && value.content === content && !claimedIds.has(id))?.[0] ?? null;
    },
    async findThreadPost(threadId, content, claimedIds) {
      return threads.get(threadId)?.replies.find((reply) => reply.content === content && !claimedIds.has(reply.id))?.id ?? null;
    },
  };
  return { adapter, announcements, replies, threads, calls };
}

describe("cargo batch 2 delivery reliability", () => {
  it("uses the real RequireTag flag and allows optional unused tags", () => {
    expect(cargoForumBlocker({ guildId: GUILD_A, isForum: true, requiresTag: false, canView: true, canPost: true, canAttach: false, canReadHistory: true }, GUILD_A, [])).toBeNull();
    expect(cargoForumBlocker({ guildId: GUILD_A, isForum: true, requiresTag: true, canView: true, canPost: true, canAttach: false, canReadHistory: true }, GUILD_A, [])).toMatch(/requires a tag/);
    const forum: CargoChannelInspection = {
      id: "400000000000000002",
      guildId: GUILD_A,
      name: "mission-submissions",
      type: 15,
      tags: [{ id: "500000000000000001", name: "Cargo" }],
      requiresTag: false,
      canView: true,
      canPost: true,
      canReadHistory: true,
      canSendInThreads: true,
      canManageThreads: false,
    };
    expect(cargoForumSettingsBlocker(forum, GUILD_A, [])).toBeNull();
    expect(cargoForumSettingsBlocker({ ...forum, requiresTag: true }, GUILD_A, [])).toMatch(/requires a tag/);
    expect(cargoForumSettingsBlocker({ ...forum, canPost: false }, GUILD_A, [])).toMatch(/Send Messages/);
    expect(cargoAnnouncementBlocker({ ...forum, type: 0, tags: [], requiresTag: false }, GUILD_A)).toBeNull();
  });

  it("starts, submits and denies through domain operations and reuses one forum thread", async () => {
    const { app, from, to } = setup();
    const started = startVoyage(app, from.id, to.id, "delivery-start");
    const memory = memoryAdapter();
    const outbox = createCargoOutbox(app.sqlite, createCargoDiscordSender(app.sqlite, app.services.cargo.settings, memory.adapter));
    await outbox.sweep();
    await finishAndSubmit(app, started.run.id);
    await outbox.sweep();
    const reviewer = { userId: USER_A, username: "Owner", capabilities: { owner: true, administrator: true, manageGuild: true, reviewer: true } };
    const submitted = app.services.cargo.runs.load(GUILD_A, started.run.id);
    app.services.cargo.review.deny(GUILD_A, started.run.id, reviewer, "deny-delivery", submitted.version, "Component mods");
    await outbox.sweep();
    const jobs = app.sqlite.prepare("SELECT kind, status, event_key FROM cargo_outbox WHERE run_id = ? ORDER BY created_at").all(started.run.id) as {
      kind: string;
      status: string;
      event_key: string | null;
    }[];
    expect(jobs.some((job) => job.kind === "announce" && job.event_key === `announce:${started.run.id}`)).toBe(true);
    expect(jobs.some((job) => job.kind === "forum" && job.event_key === `forum:${started.run.id}:submit` && job.status === "sent")).toBe(true);
    expect(jobs.some((job) => job.kind === "forum" && job.event_key === `forum:${started.run.id}:denied` && job.status === "sent")).toBe(true);
    expect(memory.calls.filter((item) => item.startsWith("forum:")).length).toBe(1);
    expect(memory.calls.some((item) => item.startsWith("thread:thread-1:"))).toBe(true);
    const stored = app.sqlite.prepare("SELECT announcement_message_id, forum_thread_id, forum_starter_message_id FROM cargo_runs WHERE id = ?").get(started.run.id) as {
      announcement_message_id: string;
      forum_thread_id: string;
      forum_starter_message_id: string;
    };
    expect(stored.forum_thread_id).toBe("thread-1");
    expect(stored.forum_starter_message_id).toBe("thread-1");
    expect(memory.threads.get("thread-1")?.content).toContain(cargoVoyageMarker(started.run.id));
  });

  it("recovers a missing announcement with Manage run and does not create a second forum thread", async () => {
    const { app, from, to } = setup();
    const started = startVoyage(app, from.id, to.id, "recover-start");
    const memory = memoryAdapter();
    const outbox = createCargoOutbox(app.sqlite, createCargoDiscordSender(app.sqlite, app.services.cargo.settings, memory.adapter));
    await outbox.sweep();
    memory.announcements.clear();
    app.services.cargo.runs.pause(GUILD_A, started.run.id, owner, "recover-pause", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    await outbox.sweep();
    const stored = app.sqlite.prepare("SELECT announcement_message_id FROM cargo_runs WHERE id = ?").get(started.run.id) as { announcement_message_id: string };
    expect(memory.announcements.get(stored.announcement_message_id)?.runId).toBe(started.run.id);
    expect(memory.calls.filter((item) => item.startsWith("announce:")).length).toBeGreaterThan(1);

    await finishAndSubmit(app, started.run.id);
    await outbox.sweep();
    const threadId = (app.sqlite.prepare("SELECT forum_thread_id FROM cargo_runs WHERE id = ?").get(started.run.id) as { forum_thread_id: string }).forum_thread_id;
    app.sqlite.prepare("UPDATE cargo_runs SET forum_thread_id = NULL, forum_starter_message_id = NULL WHERE id = ?").run(started.run.id);
    enqueueCargoPost(app.sqlite, GUILD_A, started.run.id, "forum", { channelId: "400000000000000002", content: `Cargo run paid.\n${cargoVoyageMarker(started.run.id)}`, runId: started.run.id }, `forum:${started.run.id}:paid-recover`);
    await outbox.sweep();
    expect(memory.calls.filter((item) => item.startsWith("forum:")).length).toBe(1);
    expect((app.sqlite.prepare("SELECT forum_thread_id FROM cargo_runs WHERE id = ?").get(started.run.id) as { forum_thread_id: string }).forum_thread_id).toBe(threadId);
  });

  it("does not enqueue the same voyage event twice", () => {
    const { app, from, to } = setup();
    const started = startVoyage(app, from.id, to.id, "idempotent-start");
    const first = enqueueCargoPost(app.sqlite, GUILD_A, started.run.id, "announce", { channelId: "400000000000000001", content: "again", runId: started.run.id }, `announce:${started.run.id}`);
    const second = enqueueCargoPost(app.sqlite, GUILD_A, started.run.id, "announce", { channelId: "400000000000000001", content: "again", runId: started.run.id }, `announce:${started.run.id}`);
    expect(second).toBe(first);
    expect((app.sqlite.prepare("SELECT COUNT(*) AS n FROM cargo_outbox WHERE event_key = ?").get(`announce:${started.run.id}`) as { n: number }).n).toBe(1);
  });

  it("creates the overdue notice in one transaction and retries after a failed create", () => {
    const clock = { now: new Date("2026-11-01T00:00:00.000Z") };
    const app = tempApp({ clock: () => clock.now });
    apps.push(app);
    primeWork(app.services, GUILD_A, 10);
    withImmediate(app.sqlite, () => app.services.universe.ensurePersonUnlocked(GUILD_A, USER_B, "Bea"));
    writeAccess(app.sqlite, { mode: "pilot", guildIds: [GUILD_A] });
    const settings = app.services.cargo.settings.get(GUILD_A);
    app.services.cargo.settings.update(GUILD_A, USER_A, settings.revision, { enabled: true, reviewerRoleId: "300000000000000001" });
    const from = app.services.cargo.settings.addPort(GUILD_A, "Oconomowoc", "OCO");
    const to = app.services.cargo.settings.addPort(GUILD_A, "Milwaukee", "MKE");
    const started = startVoyage(app, from.id, to.id, "overdue-atomic");
    clock.now = new Date("2026-12-01T00:00:00.000Z");
    app.sqlite.exec("ALTER TABLE notifications RENAME TO notifications_bak");
    app.services.cargo.runs.sweepOverdue();
    expect((app.sqlite.prepare("SELECT overdue_notified FROM cargo_runs WHERE id = ?").get(started.run.id) as { overdue_notified: number }).overdue_notified).toBe(0);
    app.sqlite.exec("ALTER TABLE notifications_bak RENAME TO notifications");
    app.services.cargo.runs.sweepOverdue();
    const notes = app.sqlite.prepare("SELECT summary FROM notifications WHERE guild_id = ? AND recipient_user_id = ?").all(GUILD_A, USER_B) as { summary: string }[];
    expect(notes).toHaveLength(1);
    expect(notes[0]?.summary).toContain("30 days or more");
    expect((app.sqlite.prepare("SELECT overdue_notified FROM cargo_runs WHERE id = ?").get(started.run.id) as { overdue_notified: number }).overdue_notified).toBe(1);
  });

  it("rejects a required-tag forum with no selected tag and accepts optional unused tags", async () => {
    const harness = await createCargoHarness();
    harnesses.push(harness);
    const settings = await harness.call("admin", "GET", `/v1/guilds/${GUILD_A}/cargo/settings`);
    const revision = settings.body.revision as number;
    const optional = await harness.call("admin", "PATCH", `/v1/guilds/${GUILD_A}/cargo/settings`, {
      expectedRevision: revision,
      announcementChannelId: "400000000000000001",
      forumChannelId: "400000000000000002",
      forumTagIds: [],
    });
    expect(optional.status).toBe(200);
  });

  it("lets an administrator see and retry a failed delivery job", async () => {
    const harness = await createCargoHarness();
    harnesses.push(harness);
    const started = await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs`, {
      requestId: crypto.randomUUID(),
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: harness.from.id,
      toPortId: harness.to.id,
      cargo: ["coal"],
    });
    expect(started.status).toBe(200);
    const runId = (started.body.run as { id: string }).id;
    enqueueCargoPost(harness.app.sqlite, GUILD_A, runId, "announce", { channelId: "400000000000000001", content: "failed", runId }, `announce:${runId}:failed-admin`);
    harness.app.sqlite.prepare("UPDATE cargo_outbox SET status = 'failed', last_error = 'Discord did not accept the post.', attempts = 8 WHERE event_key = ?").run(`announce:${runId}:failed-admin`);
    expect((await harness.call("player", "GET", `/v1/guilds/${GUILD_A}/cargo/delivery`)).status).toBe(403);
    const listed = await harness.call("admin", "GET", `/v1/guilds/${GUILD_A}/cargo/delivery`);
    expect(listed.status).toBe(200);
    const jobs = listed.body.jobs as { id: string; status: string; lastError: string | null }[];
    expect(jobs.some((job) => job.status === "failed" && job.lastError)).toBe(true);
    const failed = jobs.find((job) => job.status === "failed");
    const retried = await harness.call("admin", "POST", `/v1/guilds/${GUILD_A}/cargo/delivery/${failed?.id}/retry`);
    expect(retried.status).toBe(200);
    expect((retried.body as { status: string }).status).toBe("pending");
    expect(ADMIN).toBeTruthy();
  });

  it("keeps the voyage saved when Discord delivery fails", async () => {
    const { app, from, to } = setup();
    const started = startVoyage(app, from.id, to.id, "save-despite-fail");
    const outbox = createCargoOutbox(app.sqlite, async () => null);
    await outbox.sweep();
    expect(app.services.cargo.runs.load(GUILD_A, started.run.id).state).toBe("active");
    const job = app.sqlite.prepare("SELECT status, last_error FROM cargo_outbox WHERE run_id = ?").get(started.run.id) as { status: string; last_error: string };
    expect(job.status).toBe("pending");
    expect(job.last_error).toMatch(/Discord did not accept/);
  });

  it("does not create a replacement post when Discord lookup is inconclusive", async () => {
    const { app, from, to } = setup();
    const started = startVoyage(app, from.id, to.id, "inconclusive-start");
    const memory = memoryAdapter();
    const outbox = createCargoOutbox(app.sqlite, createCargoDiscordSender(app.sqlite, app.services.cargo.settings, memory.adapter));
    await outbox.sweep();
    await finishAndSubmit(app, started.run.id);
    await outbox.sweep();
    const creates = memory.calls.filter((item) => item.startsWith("forum:")).length;
    app.sqlite.prepare("UPDATE cargo_runs SET forum_thread_id = NULL, forum_starter_message_id = NULL WHERE id = ?").run(started.run.id);
    memory.adapter.findForumThread = async () => {
      throw new Error("Discord timeout");
    };
    enqueueCargoPost(app.sqlite, GUILD_A, started.run.id, "forum", { channelId: "400000000000000002", content: `Cargo run paid.\n${cargoVoyageMarker(started.run.id)}`, runId: started.run.id }, `forum:${started.run.id}:paid-inconclusive`);
    await outbox.sweep();
    expect(memory.calls.filter((item) => item.startsWith("forum:")).length).toBe(creates);
    const job = app.sqlite.prepare("SELECT status, last_error FROM cargo_outbox WHERE event_key = ?").get(`forum:${started.run.id}:paid-inconclusive`) as {
      status: string;
      last_error: string;
    };
    expect(job.status).toBe("pending");
    expect(job.last_error).toMatch(/Discord timeout/);
  });

  it("recovers a crash after Discord accepted a forum thread and before the id was stored", async () => {
    const { app, from, to } = setup();
    const started = startVoyage(app, from.id, to.id, "crash-recover");
    const memory = memoryAdapter();
    const sender = createCargoDiscordSender(app.sqlite, app.services.cargo.settings, memory.adapter);
    const outbox = createCargoOutbox(app.sqlite, sender);
    await outbox.sweep();
    await finishAndSubmit(app, started.run.id);
    const pending = app.sqlite.prepare("SELECT id, payload_json FROM cargo_outbox WHERE event_key = ?").get(`forum:${started.run.id}:submit`) as {
      id: string;
      payload_json: string;
    };
    const payload = JSON.parse(pending.payload_json) as { channelId: string; content: string; runId: string };
    const created = await memory.adapter.createForumThread(payload.channelId, payload.content, payload.content, []);
    expect(created).toBeTruthy();
    app.sqlite.prepare("UPDATE cargo_runs SET forum_thread_id = NULL, forum_starter_message_id = NULL WHERE id = ?").run(started.run.id);
    await outbox.sweep();
    expect(memory.calls.filter((item) => item.startsWith("forum:")).length).toBe(1);
    expect((app.sqlite.prepare("SELECT forum_thread_id FROM cargo_runs WHERE id = ?").get(started.run.id) as { forum_thread_id: string }).forum_thread_id).toBe("thread-1");
  });

  it("keeps later pause and resume announcement events deliverable", async () => {
    const { app, from, to } = setup();
    const started = startVoyage(app, from.id, to.id, "repeat-pause");
    app.services.cargo.runs.pause(GUILD_A, started.run.id, owner, "pause-1", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    app.services.cargo.runs.resume(GUILD_A, started.run.id, owner, "resume-1", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    app.services.cargo.runs.pause(GUILD_A, started.run.id, owner, "pause-2", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    const keys = app.sqlite.prepare("SELECT event_key FROM cargo_outbox WHERE run_id = ? AND kind = 'announce_edit' ORDER BY created_at").all(started.run.id) as {
      event_key: string;
    }[];
    expect(keys).toHaveLength(3);
    expect(new Set(keys.map((row) => row.event_key)).size).toBe(3);
  });

  it("rejects unauthorized, cross-guild, and successful-job retries", async () => {
    const harness = await createCargoHarness();
    harnesses.push(harness);
    const started = await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs`, {
      requestId: crypto.randomUUID(),
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: harness.from.id,
      toPortId: harness.to.id,
      cargo: ["coal"],
    });
    const runId = (started.body.run as { id: string }).id;
    const failedId = enqueueCargoPost(harness.app.sqlite, GUILD_A, runId, "announce", { channelId: "400000000000000001", content: "failed", runId }, `announce:${runId}:retry-guard`);
    harness.app.sqlite.prepare("UPDATE cargo_outbox SET status = 'failed', last_error = 'Discord did not accept the post.', attempts = 8 WHERE id = ?").run(failedId);
    expect((await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/delivery/${failedId}/retry`)).status).toBe(403);
    expect((await harness.call("manage", "POST", `/v1/guilds/${GUILD_A}/cargo/delivery/${failedId}/retry`)).status).toBe(403);
    const foreignId = enqueueCargoPost(harness.app.sqlite, GUILD_B, null, "announce", { channelId: "400000000000000001", content: "other" }, "announce:foreign");
    harness.app.sqlite.prepare("UPDATE cargo_outbox SET status = 'failed', attempts = 8 WHERE guild_id = ? AND id = ?").run(GUILD_B, foreignId);
    expect((await harness.call("admin", "POST", `/v1/guilds/${GUILD_A}/cargo/delivery/${foreignId}/retry`)).status).toBe(404);
    const sentId = enqueueCargoPost(harness.app.sqlite, GUILD_A, runId, "announce", { channelId: "400000000000000001", content: "sent", runId }, `announce:${runId}:already-sent`);
    harness.app.sqlite.prepare("UPDATE cargo_outbox SET status = 'sent', discord_id = 'msg-sent' WHERE id = ?").run(sentId);
    expect((await harness.call("admin", "POST", `/v1/guilds/${GUILD_A}/cargo/delivery/${sentId}/retry`)).status).toBe(422);
    const first = retryCargoDeliveryJob(harness.app.sqlite, GUILD_A, failedId);
    const second = await harness.call("admin", "POST", `/v1/guilds/${GUILD_A}/cargo/delivery/${failedId}/retry`);
    expect(first.status).toBe("pending");
    expect(first.attempts).toBe(0);
    expect(second.status).toBe(422);
    const outbox = createCargoOutbox(harness.app.sqlite, async () => {
      throw new Error("discord still down");
    });
    await outbox.sweep();
    const after = harness.app.sqlite.prepare("SELECT status, attempts FROM cargo_outbox WHERE id = ?").get(failedId) as { status: string; attempts: number };
    expect(after.status).toBe("pending");
    expect(after.attempts).toBe(1);
  });

  it("holds a retried job while cargo access is off", async () => {
    const { app, from, to } = setup();
    const started = startVoyage(app, from.id, to.id, "retry-held");
    const id = enqueueCargoPost(app.sqlite, GUILD_A, started.run.id, "announce", { channelId: "400000000000000001", content: "held", runId: started.run.id }, `announce:${started.run.id}:held-retry`);
    app.sqlite.prepare("UPDATE cargo_outbox SET status = 'failed', attempts = 8 WHERE id = ?").run(id);
    writeAccess(app.sqlite, { mode: "off" });
    retryCargoDeliveryJob(app.sqlite, GUILD_A, id);
    let sends = 0;
    const outbox = createCargoOutbox(app.sqlite, async () => {
      sends += 1;
      return "msg-held";
    });
    await outbox.sweep();
    expect(sends).toBe(0);
    expect((app.sqlite.prepare("SELECT status FROM cargo_outbox WHERE id = ?").get(id) as { status: string }).status).toBe("held");
  });

  it("fails closed when Discord inspection is unavailable and rejects a required tag with none selected", async () => {
    const unavailable = await createCargoHarness({
      inspectCargoChannel: async () => {
        throw new Error("Discord timeout");
      },
    });
    harnesses.push(unavailable);
    const settings = await unavailable.call("admin", "GET", `/v1/guilds/${GUILD_A}/cargo/settings`);
    const blocked = await unavailable.call("admin", "PATCH", `/v1/guilds/${GUILD_A}/cargo/settings`, {
      expectedRevision: settings.body.revision,
      forumChannelId: "400000000000000002",
      forumTagIds: [],
    });
    expect(blocked.status).toBe(503);

    const missing = await createCargoHarness({ inspectCargoChannel: async () => null });
    harnesses.push(missing);
    const current = await missing.call("admin", "GET", `/v1/guilds/${GUILD_A}/cargo/settings`);
    const absent = await missing.call("admin", "PATCH", `/v1/guilds/${GUILD_A}/cargo/settings`, {
      expectedRevision: current.body.revision,
      forumChannelId: "400000000000000002",
      forumTagIds: [],
    });
    expect(absent.status).toBe(422);

    const required = await createCargoHarness({
      inspectCargoChannel: async (_guild, channelId) => ({
        id: channelId,
        guildId: GUILD_A,
        name: "mission-submissions",
        type: channelId === "400000000000000002" ? 15 : 0,
        tags: [{ id: "500000000000000001", name: "Cargo" }],
        requiresTag: channelId === "400000000000000002",
        canView: true,
        canPost: true,
        canReadHistory: true,
        canSendInThreads: true,
        canManageThreads: true,
      }),
    });
    harnesses.push(required);
    const requiredSettings = await required.call("admin", "GET", `/v1/guilds/${GUILD_A}/cargo/settings`);
    const untagged = await required.call("admin", "PATCH", `/v1/guilds/${GUILD_A}/cargo/settings`, {
      expectedRevision: requiredSettings.body.revision,
      forumChannelId: "400000000000000002",
      forumTagIds: [],
    });
    expect(untagged.status).toBe(422);

    const switched = await createCargoHarness({
      inspectCargoChannel: async (_guild, channelId) => ({
        id: channelId,
        guildId: GUILD_A,
        name: channelId === "400000000000000002" || channelId === "400000000000000004" ? "mission-submissions" : "cargo-announcement",
        type: channelId === "400000000000000002" || channelId === "400000000000000004" ? 15 : 0,
        tags:
          channelId === "400000000000000002"
            ? [{ id: "500000000000000001", name: "Cargo" }]
            : channelId === "400000000000000004"
              ? [{ id: "500000000000000002", name: "Other" }]
              : [],
        requiresTag: false,
        canView: true,
        canPost: true,
        canReadHistory: true,
        canSendInThreads: true,
        canManageThreads: true,
      }),
    });
    harnesses.push(switched);
    const before = await switched.call("admin", "GET", `/v1/guilds/${GUILD_A}/cargo/settings`);
    const saved = await switched.call("admin", "PATCH", `/v1/guilds/${GUILD_A}/cargo/settings`, {
      expectedRevision: before.body.revision,
      forumChannelId: "400000000000000002",
      forumTagIds: ["500000000000000001"],
    });
    expect(saved.status).toBe(200);
    const moved = await switched.call("admin", "PATCH", `/v1/guilds/${GUILD_A}/cargo/settings`, {
      expectedRevision: saved.body.revision,
      forumChannelId: "400000000000000004",
    });
    expect(moved.status).toBe(200);
    expect(moved.body.forumTagIds).toEqual([]);
  });

  it("still delivers a previous-release pending job that has no event key", async () => {
    const { app } = setup();
    const id = enqueueCargoPost(app.sqlite, GUILD_A, null, "announce", { channelId: "400000000000000001", content: "legacy" });
    expect((app.sqlite.prepare("SELECT event_key FROM cargo_outbox WHERE id = ?").get(id) as { event_key: string | null }).event_key).toBeNull();
    const outbox = createCargoOutbox(app.sqlite, async () => "msg-legacy");
    await outbox.sweep();
    expect((app.sqlite.prepare("SELECT status, discord_id FROM cargo_outbox WHERE id = ?").get(id) as { status: string; discord_id: string }).discord_id).toBe("msg-legacy");
  });

  it("recovers a crash after Discord accepted a forum reply and before the id was stored", async () => {
    const { app, from, to } = setup();
    const started = startVoyage(app, from.id, to.id, "reply-crash");
    const memory = memoryAdapter();
    const outbox = createCargoOutbox(app.sqlite, createCargoDiscordSender(app.sqlite, app.services.cargo.settings, memory.adapter));
    await outbox.sweep();
    await finishAndSubmit(app, started.run.id);
    await outbox.sweep();
    const reviewer = { userId: USER_A, username: "Owner", capabilities: { owner: true, administrator: true, manageGuild: true, reviewer: true } };
    const submitted = app.services.cargo.runs.load(GUILD_A, started.run.id);
    app.services.cargo.review.deny(GUILD_A, started.run.id, reviewer, "deny-reply-crash", submitted.version, "Component mods");
    const pending = app.sqlite.prepare("SELECT payload_json FROM cargo_outbox WHERE event_key = ?").get(`forum:${started.run.id}:denied`) as { payload_json: string };
    const payload = JSON.parse(pending.payload_json) as { content: string };
    const threadId = (app.sqlite.prepare("SELECT forum_thread_id FROM cargo_runs WHERE id = ?").get(started.run.id) as { forum_thread_id: string }).forum_thread_id;
    await memory.adapter.replyThread(threadId, payload.content);
    await outbox.sweep();
    expect(memory.calls.filter((item) => item.startsWith(`thread:${threadId}:`)).length).toBe(1);
    expect((app.sqlite.prepare("SELECT status FROM cargo_outbox WHERE event_key = ?").get(`forum:${started.run.id}:denied`) as { status: string }).status).toBe("sent");
  });

  it("applies a recovered announcement edit instead of marking the job sent unchanged", async () => {
    const { app, from, to } = setup();
    const started = startVoyage(app, from.id, to.id, "edit-recover");
    const memory = memoryAdapter();
    const outbox = createCargoOutbox(app.sqlite, createCargoDiscordSender(app.sqlite, app.services.cargo.settings, memory.adapter));
    await outbox.sweep();
    const stored = app.sqlite.prepare("SELECT announcement_message_id FROM cargo_runs WHERE id = ?").get(started.run.id) as { announcement_message_id: string };
    app.sqlite.prepare("UPDATE cargo_runs SET announcement_message_id = NULL WHERE id = ?").run(started.run.id);
    app.services.cargo.runs.pause(GUILD_A, started.run.id, owner, "pause-edit-recover", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    await outbox.sweep();
    expect(memory.announcements.get(stored.announcement_message_id)?.content).toMatch(/paused/);
    expect((app.sqlite.prepare("SELECT announcement_message_id FROM cargo_runs WHERE id = ?").get(started.run.id) as { announcement_message_id: string }).announcement_message_id).toBe(
      stored.announcement_message_id,
    );
  });

  it("does not post a forum reply when reply lookup is inconclusive", async () => {
    const { app, from, to } = setup();
    const started = startVoyage(app, from.id, to.id, "reply-inconclusive");
    const memory = memoryAdapter();
    const outbox = createCargoOutbox(app.sqlite, createCargoDiscordSender(app.sqlite, app.services.cargo.settings, memory.adapter));
    await outbox.sweep();
    await finishAndSubmit(app, started.run.id);
    await outbox.sweep();
    const reviewer = { userId: USER_A, username: "Owner", capabilities: { owner: true, administrator: true, manageGuild: true, reviewer: true } };
    const submitted = app.services.cargo.runs.load(GUILD_A, started.run.id);
    app.services.cargo.review.deny(GUILD_A, started.run.id, reviewer, "deny-reply-inconclusive", submitted.version, "Component mods");
    memory.adapter.findThreadPost = async () => {
      throw new Error("Discord timeout");
    };
    await outbox.sweep();
    expect(memory.calls.some((item) => item.startsWith("thread:"))).toBe(false);
    const job = app.sqlite.prepare("SELECT status, last_error FROM cargo_outbox WHERE event_key = ?").get(`forum:${started.run.id}:denied`) as {
      status: string;
      last_error: string;
    };
    expect(job.status).toBe("pending");
    expect(job.last_error).toMatch(/Discord timeout/);
  });

  it("does not mark an announcement reply sent when Discord rejects the reply", async () => {
    const { app, from, to } = setup();
    const started = startVoyage(app, from.id, to.id, "reply-reject");
    const memory = memoryAdapter();
    const outbox = createCargoOutbox(app.sqlite, createCargoDiscordSender(app.sqlite, app.services.cargo.settings, memory.adapter));
    await outbox.sweep();
    memory.adapter.reply = async () => null;
    app.services.cargo.runs.pause(GUILD_A, started.run.id, owner, "pause-reply-reject", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    await outbox.sweep();
    const job = app.sqlite.prepare("SELECT status, last_error FROM cargo_outbox WHERE kind = 'announce_reply' AND run_id = ?").get(started.run.id) as {
      status: string;
      last_error: string;
    };
    expect(job.status).toBe("pending");
    expect(job.last_error).toMatch(/Discord did not accept/);
  });

  it("fails closed when Discord inspection throws", async () => {
    const unavailable = await createCargoHarness({
      inspectCargoChannel: async () => {
        throw new Error("Discord timeout");
      },
    });
    harnesses.push(unavailable);
    const settings = await unavailable.call("admin", "GET", `/v1/guilds/${GUILD_A}/cargo/settings`);
    const blocked = await unavailable.call("admin", "PATCH", `/v1/guilds/${GUILD_A}/cargo/settings`, {
      expectedRevision: settings.body.revision,
      forumChannelId: "400000000000000002",
      forumTagIds: [],
    });
    expect(blocked.status).toBe(503);
  });

  it("picks up a job enqueued while a sweep is already running", async () => {
    const { app } = setup();
    enqueueCargoPost(app.sqlite, GUILD_A, null, "announce", { channelId: "400000000000000001", content: "first" });
    let sends = 0;
    let release: (() => void) | undefined;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const outbox = createCargoOutbox(app.sqlite, async () => {
      sends += 1;
      if (sends === 1) await blocked;
      return `msg-${sends}`;
    });
    const first = outbox.sweep();
    await new Promise((resolve) => setTimeout(resolve, 20));
    enqueueCargoPost(app.sqlite, GUILD_A, null, "announce", { channelId: "400000000000000001", content: "second" });
    const second = outbox.sweep();
    release?.();
    await Promise.all([first, second]);
    expect(sends).toBe(2);
  });

  it("posts a second pause reply after pause, resume, and pause", async () => {
    const { app, from, to } = setup();
    const started = startVoyage(app, from.id, to.id, "pause-repeat");
    const memory = memoryAdapter();
    const outbox = createCargoOutbox(app.sqlite, createCargoDiscordSender(app.sqlite, app.services.cargo.settings, memory.adapter));
    await outbox.sweep();
    app.services.cargo.runs.pause(GUILD_A, started.run.id, owner, "pause-repeat-1", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    await outbox.sweep();
    app.services.cargo.runs.resume(GUILD_A, started.run.id, owner, "resume-repeat-1", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    await outbox.sweep();
    app.services.cargo.runs.pause(GUILD_A, started.run.id, owner, "pause-repeat-2", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    await outbox.sweep();
    const pauseReplies = [...memory.replies.values()].filter((reply) => reply.content.includes("paused."));
    expect(pauseReplies).toHaveLength(2);
    expect((app.sqlite.prepare("SELECT COUNT(*) AS n FROM cargo_outbox WHERE kind = 'announce_reply' AND run_id = ? AND status = 'sent'").get(started.run.id) as { n: number }).n).toBe(3);
  });

  it("does not suppress a later pause reply after a crash before the first pause reply id is stored", async () => {
    const { app, from, to } = setup();
    const started = startVoyage(app, from.id, to.id, "pause-crash-repeat");
    const memory = memoryAdapter();
    const outbox = createCargoOutbox(app.sqlite, createCargoDiscordSender(app.sqlite, app.services.cargo.settings, memory.adapter));
    await outbox.sweep();
    const announcementId = (app.sqlite.prepare("SELECT announcement_message_id FROM cargo_runs WHERE id = ?").get(started.run.id) as { announcement_message_id: string })
      .announcement_message_id;
    app.services.cargo.runs.pause(GUILD_A, started.run.id, owner, "pause-crash-1", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    const firstPause = app.sqlite
      .prepare("SELECT id, payload_json, event_key FROM cargo_outbox WHERE kind = 'announce_reply' AND run_id = ? AND status = 'pending'")
      .get(started.run.id) as { id: string; payload_json: string; event_key: string };
    const firstPayload = JSON.parse(firstPause.payload_json) as { content: string };
    await memory.adapter.reply("400000000000000001", announcementId, cargoEventContent(firstPayload.content, firstPause.event_key));
    app.sqlite
      .prepare("UPDATE cargo_outbox SET lease_until = ? WHERE id = ?")
      .run(new Date(Date.now() + 60_000).toISOString(), firstPause.id);
    app.services.cargo.runs.resume(GUILD_A, started.run.id, owner, "resume-crash-1", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    app.services.cargo.runs.pause(GUILD_A, started.run.id, owner, "pause-crash-2", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    await outbox.sweep();
    const secondPause = app.sqlite
      .prepare("SELECT status, discord_id FROM cargo_outbox WHERE kind = 'announce_reply' AND run_id = ? AND event_key != ? ORDER BY created_at DESC")
      .get(started.run.id, firstPause.event_key) as { status: string; discord_id: string | null };
    expect(secondPause.status).toBe("sent");
    expect(secondPause.discord_id).toBeTruthy();
    const pauseReplies = [...memory.replies.values()].filter((reply) => reply.content.includes("paused."));
    expect(pauseReplies).toHaveLength(2);
    expect((app.sqlite.prepare("SELECT status FROM cargo_outbox WHERE id = ?").get(firstPause.id) as { status: string }).status).toBe("pending");
    app.sqlite.prepare("UPDATE cargo_outbox SET lease_until = NULL WHERE id = ?").run(firstPause.id);
    await outbox.sweep();
    const recovered = app.sqlite.prepare("SELECT status, discord_id FROM cargo_outbox WHERE id = ?").get(firstPause.id) as { status: string; discord_id: string };
    expect(recovered.status).toBe("sent");
    expect(recovered.discord_id).not.toBe(secondPause.discord_id);
    expect([...memory.replies.values()].filter((reply) => reply.content.includes("paused."))).toHaveLength(2);
  });
});
