import { afterEach, describe, expect, it } from "vitest";
import { writeAccess } from "../src/domains/cargo/access.js";
import { CARGO_ANNOUNCEMENT_GREEN, CARGO_ANNOUNCEMENT_GREY, CARGO_ANNOUNCEMENT_RED_ORANGE, renderCargoAnnouncement } from "../src/cargo/announcement.js";
import { cargoDiscordPost, cargoDiscordPreview, createCargoDiscordSender, type CargoDiscordAdapter, type CargoDiscordMessage } from "../src/cargo/discord-posts.js";
import { createCargoOutbox, enqueueCargoPost } from "../src/cargo/outbox.js";
import { withImmediate } from "../src/db/tx.js";
import { GUILD_A, USER_A, USER_B, plantEvidenceFile, plantRequiredPhotos, primeWork, tempApp, walletBalance } from "./helpers.js";

const REVIEWER = "200000000000000003";
const ADMIN = "200000000000000004";
const apps: ReturnType<typeof tempApp>[] = [];

afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

const owner = { userId: USER_B, username: "Bea", capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: false } };
const reviewer = { userId: REVIEWER, username: "Rae", capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: true } };
const admin = { userId: ADMIN, username: "Ada", capabilities: { owner: false, administrator: true, manageGuild: true, reviewer: false } };

function setup() {
  const app = tempApp();
  apps.push(app);
  primeWork(app.services, GUILD_A, 10);
  withImmediate(app.sqlite, () => {
    app.services.universe.ensurePersonUnlocked(GUILD_A, USER_B, "Bea");
    app.services.universe.ensurePersonUnlocked(GUILD_A, REVIEWER, "Rae");
    app.services.universe.ensurePersonUnlocked(GUILD_A, ADMIN, "Ada");
  });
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
  if (run.state === "active" || run.state === "paused") {
    app.services.cargo.runs.finish(GUILD_A, runId, owner, `finish-${runId}`, run.edit_version);
    run = app.services.cargo.runs.load(GUILD_A, runId);
  }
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

async function preparePayable(app: ReturnType<typeof tempApp>, runId: string) {
  await finishAndSubmit(app, runId);
  const run = app.services.cargo.runs.load(GUILD_A, runId);
  app.services.cargo.review.verifyAttendance(GUILD_A, runId, reviewer, run.version, "Checked the recording");
  app.sqlite
    .prepare(
      `INSERT INTO cargo_evidence (
        guild_id, id, run_id, path, thumb_path, source_hash, byte_size, width, height, category, uploader_user_id,
        finding_id, evidence_request_id, reviewer_only, resized, removed, reading_status, reading_attempts, purge_at, created_at
      ) VALUES (?, ?, ?, ?, 'y', 'hash', 10, 10, 10, 'distance_calculator', ?, NULL, NULL, 0, 0, 0, 'none', 0, NULL, ?)`,
    )
    .run(GUILD_A, `ev${runId.slice(1, 25)}`, runId, plantEvidenceFile(app.dir, `${runId}-calc.png`), USER_B, new Date().toISOString());
  plantRequiredPhotos(app.sqlite, app.dir, GUILD_A, runId, USER_B);
  await app.services.cargo.evidence.validateCalculator(GUILD_A, runId);
  return app.services.cargo.runs.refreshDerived(GUILD_A, runId);
}

function memoryAdapter() {
  const announcements = new Map<string, { content: string; runId: string | null; buttonLabel: string | null; embed: ReturnType<typeof cargoDiscordPost>["embeds"] }>();
  const replies = new Map<string, { channelId: string; content: string }>();
  const threads = new Map<string, { content: string; replies: { id: string; content: string }[] }>();
  const calls: string[] = [];
  let announceCount = 0;
  let threadCount = 0;
  let replyCount = 0;
  const adapter: CargoDiscordAdapter = {
    async sendAnnouncement(_channel, message: CargoDiscordMessage, runId) {
      announceCount += 1;
      const id = `msg-${announceCount}`;
      const post = cargoDiscordPost(message);
      announcements.set(id, { content: cargoDiscordPreview(message), runId, buttonLabel: post.buttonLabel ?? null, embed: post.embeds });
      calls.push(`announce:${id}:${cargoDiscordPreview(message)}:${runId ?? ""}`);
      return id;
    },
    async editMessage(_channel, messageId, message: CargoDiscordMessage, runId) {
      const current = announcements.get(messageId);
      if (!current) return false;
      const post = cargoDiscordPost(message);
      current.content = cargoDiscordPreview(message);
      current.buttonLabel = post.buttonLabel ?? current.buttonLabel;
      current.embed = post.embeds;
      if (runId) current.runId = runId;
      calls.push(`edit:${messageId}:${current.content}`);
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
    async createForumThread(_channel, _name, content) {
      threadCount += 1;
      const id = `thread-${threadCount}`;
      threads.set(id, { content, replies: [] });
      calls.push(`forum:${id}:${content}`);
      return { threadId: id, starterMessageId: id };
    },
    async replyThread(threadId, content) {
      const thread = threads.get(threadId);
      if (!thread) return null;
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
      const found = [...threads.entries()].find(([, value]) => value.content.includes(runId));
      return found ? { threadId: found[0], starterMessageId: found[0] } : null;
    },
  };
  return { adapter, announcements, replies, threads, calls };
}

function storedAnnouncement(app: ReturnType<typeof tempApp>, runId: string, memory: ReturnType<typeof memoryAdapter>) {
  const stored = app.sqlite.prepare("SELECT announcement_message_id FROM cargo_runs WHERE id = ?").get(runId) as { announcement_message_id: string };
  return memory.announcements.get(stored.announcement_message_id);
}

function expectPublicAnnouncement(
  app: ReturnType<typeof tempApp>,
  runId: string,
  memory: ReturnType<typeof memoryAdapter>,
  status: string,
  number = 1,
  button: "Manage run" | "View run" = "Manage run",
) {
  const posted = storedAnnouncement(app, runId, memory);
  const embed = posted?.embed?.[0];
  expect(embed?.author?.name).toBe("Bea");
  expect(embed?.author?.icon_url).toMatch(/^https:\/\/cdn\.discordapp\.com\//);
  expect(embed?.title).toBe("Oconomowoc → Milwaukee");
  expect(embed?.description).toBe(`Kestrel · Steam\n\n${status}`);
  expect(embed?.footer?.text).toBe(`Voyage #${number}`);
  expect(posted?.buttonLabel).toBe(button);
  const visible = `${posted?.content ?? ""}\n${JSON.stringify(embed ?? {})}`;
  expect(visible).not.toContain(runId);
  expect(visible).not.toContain("announce_edit");
  expect(visible).not.toContain("CorpBot cargo");
  expect(visible).not.toContain("Component mods");
  expect(visible).not.toContain("Paid in error");
  expect(visible).not.toContain("605");
  expect(visible).not.toContain("/cargo/");
}

describe("cargo batch 3 announcement lifecycle", () => {
  it("keeps one announcement current through pause, resume, finish, submit, pay, and reverse", async () => {
    const { app, from, to } = setup();
    const started = startVoyage(app, from.id, to.id, "life-start");
    const memory = memoryAdapter();
    const outbox = createCargoOutbox(app.sqlite, createCargoDiscordSender(app.sqlite, app.services.cargo.settings, memory.adapter));
    await outbox.sweep();
    expectPublicAnnouncement(app, started.run.id, memory, "Underway");
    expect(memory.announcements.get("msg-1")?.runId).toBe(started.run.id);

    app.services.cargo.runs.pause(GUILD_A, started.run.id, owner, "life-pause", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    await outbox.sweep();
    expectPublicAnnouncement(app, started.run.id, memory, "Paused");

    app.services.cargo.runs.resume(GUILD_A, started.run.id, owner, "life-resume", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    await outbox.sweep();
    expectPublicAnnouncement(app, started.run.id, memory, "Underway");

    const payable = await preparePayable(app, started.run.id);
    await outbox.sweep();
    expectPublicAnnouncement(app, started.run.id, memory, "Awaiting review", 1, "View run");

    await app.services.cargo.review.approve(GUILD_A, started.run.id, reviewer, "life-pay", payable.version, app.services.cargo.runs.quoteHash(payable));
    await outbox.sweep();
    expectPublicAnnouncement(app, started.run.id, memory, "Paid", 1, "View run");
    expect(walletBalance(app.sqlite, GUILD_A, USER_B)).toBe(605);

    const paid = app.services.cargo.runs.load(GUILD_A, started.run.id);
    const preview = app.services.cargo.review.reversalPreview(GUILD_A, started.run.id, admin);
    app.services.cargo.review.reverse(GUILD_A, started.run.id, admin, "life-reverse", paid.version, preview.balance, "Paid in error");
    await outbox.sweep();
    expectPublicAnnouncement(app, started.run.id, memory, "Payment reversed", 1, "View run");

    expect(memory.calls.filter((item) => item.startsWith("announce:")).length).toBe(1);
    expect(memory.replies.size).toBe(0);
    expect((app.sqlite.prepare("SELECT COUNT(*) AS n FROM cargo_outbox WHERE run_id = ? AND kind = 'announce_reply'").get(started.run.id) as { n: number }).n).toBe(0);
    const stored = app.sqlite.prepare("SELECT announcement_message_id FROM cargo_runs WHERE id = ?").get(started.run.id) as { announcement_message_id: string };
    expect(stored.announcement_message_id).toBe("msg-1");
    expect(memory.announcements.get("msg-1")?.runId).toBe(started.run.id);
  });

  it("closes the announcement on immediate cancel and marks later review outcomes", async () => {
    const { app, from, to } = setup();
    const memory = memoryAdapter();
    const outbox = createCargoOutbox(app.sqlite, createCargoDiscordSender(app.sqlite, app.services.cargo.settings, memory.adapter));

    const early = startVoyage(app, from.id, to.id, "cancel-early");
    await outbox.sweep();
    app.services.cargo.runs.cancel(
      GUILD_A,
      early.run.id,
      owner,
      "cancel-early",
      app.services.cargo.runs.load(GUILD_A, early.run.id).edit_version,
      "Wrong ship",
      "The ship never left port and no cargo was lost.",
    );
    await outbox.sweep();
    expect(app.services.cargo.runs.load(GUILD_A, early.run.id).state).toBe("cancelled");
    expectPublicAnnouncement(app, early.run.id, memory, "Cancelled", early.run.number, "View run");
    expect(memory.threads.size).toBe(0);

    const denied = startVoyage(app, from.id, to.id, "deny-start");
    await finishAndSubmit(app, denied.run.id);
    const submitted = app.services.cargo.runs.load(GUILD_A, denied.run.id);
    app.services.cargo.review.deny(GUILD_A, denied.run.id, reviewer, "deny-1", submitted.version, "Component mods");
    await outbox.sweep();
    expectPublicAnnouncement(app, denied.run.id, memory, "Payment denied", denied.run.number, "View run");

    const lost = startVoyage(app, from.id, to.id, "loss-start");
    app.services.cargo.runs.reportLoss(GUILD_A, lost.run.id, owner, "loss-1", app.services.cargo.runs.load(GUILD_A, lost.run.id).edit_version, "sunk");
    await outbox.sweep();
    expectPublicAnnouncement(app, lost.run.id, memory, "Loss reported", lost.run.number, "View run");
    const lossRow = app.services.cargo.runs.load(GUILD_A, lost.run.id);
    app.services.cargo.review.recordLoss(GUILD_A, lost.run.id, reviewer, "loss-record", lossRow.version, "Hull failed");
    await outbox.sweep();
    expectPublicAnnouncement(app, lost.run.id, memory, "Loss recorded", lost.run.number, "View run");

    const late = startVoyage(app, from.id, to.id, "cancel-late");
    app.sqlite.prepare("UPDATE cargo_runs SET started_at = ? WHERE guild_id = ? AND id = ?").run(new Date(Date.now() - 11 * 60 * 1000).toISOString(), GUILD_A, late.run.id);
    app.services.cargo.runs.cancel(
      GUILD_A,
      late.run.id,
      owner,
      "cancel-late",
      app.services.cargo.runs.load(GUILD_A, late.run.id).edit_version,
      "Changed plans",
      "The ship never left port and no cargo was lost.",
    );
    await outbox.sweep();
    expect(app.services.cargo.runs.load(GUILD_A, late.run.id).outcome).toBe("cancel_request");
    expectPublicAnnouncement(app, late.run.id, memory, "Cancellation requested", late.run.number, "View run");
    const cancelRow = app.services.cargo.runs.load(GUILD_A, late.run.id);
    app.services.cargo.review.close(GUILD_A, late.run.id, reviewer, "cancel-close", cancelRow.version, "Closed after review");
    await outbox.sweep();
    expectPublicAnnouncement(app, late.run.id, memory, "Cancelled", late.run.number, "View run");
    expect(memory.replies.size).toBe(0);
  });

  it("renders the live voyage when a delayed start or retry would otherwise restore an older status", async () => {
    const { app, from, to } = setup();
    const started = startVoyage(app, from.id, to.id, "stale-start");
    app.services.cargo.runs.pause(GUILD_A, started.run.id, owner, "stale-pause", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    const memory = memoryAdapter();
    const outbox = createCargoOutbox(app.sqlite, createCargoDiscordSender(app.sqlite, app.services.cargo.settings, memory.adapter));
    await outbox.sweep();
    expectPublicAnnouncement(app, started.run.id, memory, "Paused");
  });

  it("does not let a retried pause edit overwrite a later resume", async () => {
    const { app, from, to } = setup();
    const started = startVoyage(app, from.id, to.id, "retry-start");
    const memory = memoryAdapter();
    const sender = createCargoDiscordSender(app.sqlite, app.services.cargo.settings, memory.adapter);
    let failNextEdit = false;
    const outbox = createCargoOutbox(app.sqlite, async (guildId, kind, payload) => {
      if (failNextEdit && kind === "announce_edit") {
        failNextEdit = false;
        return null;
      }
      return sender(guildId, kind, payload);
    });
    await outbox.sweep();
    failNextEdit = true;
    app.services.cargo.runs.pause(GUILD_A, started.run.id, owner, "retry-pause", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    await outbox.sweep();
    expectPublicAnnouncement(app, started.run.id, memory, "Underway");
    app.services.cargo.runs.resume(GUILD_A, started.run.id, owner, "retry-resume", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    await outbox.sweep();
    expectPublicAnnouncement(app, started.run.id, memory, "Underway");
    const pauseJob = app.sqlite
      .prepare("SELECT id FROM cargo_outbox WHERE run_id = ? AND kind = 'announce_edit' AND status = 'pending'")
      .get(started.run.id) as { id: string };
    app.sqlite.prepare("UPDATE cargo_outbox SET lease_until = NULL WHERE id = ?").run(pauseJob.id);
    await outbox.sweep();
    expectPublicAnnouncement(app, started.run.id, memory, "Underway");
    expect(memory.calls.filter((item) => item.startsWith("announce:")).length).toBe(1);
  });

  it("applies the newest status after rapid successive changes and a retried older edit", async () => {
    const { app, from, to } = setup();
    const started = startVoyage(app, from.id, to.id, "rapid-start");
    const memory = memoryAdapter();
    const sender = createCargoDiscordSender(app.sqlite, app.services.cargo.settings, memory.adapter);
    const outbox = createCargoOutbox(app.sqlite, sender);
    await outbox.sweep();
    app.services.cargo.runs.pause(GUILD_A, started.run.id, owner, "rapid-pause", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    app.services.cargo.runs.resume(GUILD_A, started.run.id, owner, "rapid-resume", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    app.services.cargo.runs.finish(GUILD_A, started.run.id, owner, "rapid-finish", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    await outbox.sweep();
    expectPublicAnnouncement(app, started.run.id, memory, "Finished");

    const stale = app.sqlite
      .prepare("SELECT payload_json FROM cargo_outbox WHERE run_id = ? AND kind = 'announce_edit' ORDER BY created_at LIMIT 1")
      .get(started.run.id) as { payload_json: string };
    await sender(GUILD_A, "announce_edit", JSON.parse(stale.payload_json) as Record<string, unknown>);
    expectPublicAnnouncement(app, started.run.id, memory, "Finished");
    expect(memory.replies.size).toBe(0);
    expect(memory.calls.filter((item) => item.startsWith("announce:")).length).toBe(1);
  });

  it("recovers a deleted announcement once with Manage run and keeps the historical association until then", async () => {
    const { app, from, to } = setup();
    const started = startVoyage(app, from.id, to.id, "recover-life");
    const memory = memoryAdapter();
    const outbox = createCargoOutbox(app.sqlite, createCargoDiscordSender(app.sqlite, app.services.cargo.settings, memory.adapter));
    await outbox.sweep();
    const original = (app.sqlite.prepare("SELECT announcement_message_id FROM cargo_runs WHERE id = ?").get(started.run.id) as { announcement_message_id: string })
      .announcement_message_id;
    app.services.cargo.runs.pause(GUILD_A, started.run.id, owner, "recover-pause", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    await outbox.sweep();
    expect((app.sqlite.prepare("SELECT announcement_message_id FROM cargo_runs WHERE id = ?").get(started.run.id) as { announcement_message_id: string }).announcement_message_id).toBe(
      original,
    );

    memory.announcements.delete(original);
    app.services.cargo.runs.resume(GUILD_A, started.run.id, owner, "recover-resume", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    await outbox.sweep();
    const recovered = (app.sqlite.prepare("SELECT announcement_message_id FROM cargo_runs WHERE id = ?").get(started.run.id) as { announcement_message_id: string })
      .announcement_message_id;
    expect(recovered).not.toBe(original);
    expect(memory.announcements.get(recovered)?.runId).toBe(started.run.id);
    expectPublicAnnouncement(app, started.run.id, memory, "Underway");
    expect(memory.announcements.size).toBe(1);

    await finishAndSubmit(app, started.run.id);
    const submitted = app.services.cargo.runs.load(GUILD_A, started.run.id);
    app.services.cargo.review.deny(GUILD_A, started.run.id, reviewer, "recover-deny", submitted.version, "Component mods");
    await outbox.sweep();
    expect((app.sqlite.prepare("SELECT announcement_message_id FROM cargo_runs WHERE id = ?").get(started.run.id) as { announcement_message_id: string }).announcement_message_id).toBe(
      recovered,
    );
    expectPublicAnnouncement(app, started.run.id, memory, "Payment denied", 1, "View run");
  });

  it("keeps the voyage and payment when Discord announcement delivery fails", async () => {
    const { app, from, to } = setup();
    const started = startVoyage(app, from.id, to.id, "fail-start");
    const payable = await preparePayable(app, started.run.id);
    const outbox = createCargoOutbox(app.sqlite, async () => null);
    await outbox.sweep();
    expect(app.services.cargo.runs.load(GUILD_A, started.run.id).state).toBe("submitted");
    await app.services.cargo.review.approve(GUILD_A, started.run.id, reviewer, "fail-pay", payable.version, app.services.cargo.runs.quoteHash(payable));
    await outbox.sweep();
    expect(app.services.cargo.runs.load(GUILD_A, started.run.id).state).toBe("paid");
    expect(walletBalance(app.sqlite, GUILD_A, USER_B)).toBe(605);
    const failed = app.sqlite.prepare("SELECT status FROM cargo_outbox WHERE run_id = ? AND status != 'sent'").all(started.run.id) as { status: string }[];
    expect(failed.length).toBeGreaterThan(0);
  });

  it("skips leftover pause replies and reuses a stored historical announcement id", async () => {
    const { app, from, to } = setup();
    const started = startVoyage(app, from.id, to.id, "legacy-start");
    const memory = memoryAdapter();
    const outbox = createCargoOutbox(app.sqlite, createCargoDiscordSender(app.sqlite, app.services.cargo.settings, memory.adapter));
    await outbox.sweep();
    const stored = (app.sqlite.prepare("SELECT announcement_message_id FROM cargo_runs WHERE id = ?").get(started.run.id) as { announcement_message_id: string })
      .announcement_message_id;
    enqueueCargoPost(
      app.sqlite,
      GUILD_A,
      started.run.id,
      "announce_reply",
      { channelId: "400000000000000001", content: `#${started.run.number} paused.`, runId: started.run.id },
      `announce_reply:${started.run.id}:legacy`,
    );
    app.sqlite.prepare("UPDATE cargo_runs SET announcement_message_id = ? WHERE id = ?").run(stored, started.run.id);
    app.services.cargo.runs.pause(GUILD_A, started.run.id, owner, "legacy-pause", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    await outbox.sweep();
    expect(memory.replies.size).toBe(0);
    expect((app.sqlite.prepare("SELECT announcement_message_id FROM cargo_runs WHERE id = ?").get(started.run.id) as { announcement_message_id: string }).announcement_message_id).toBe(
      stored,
    );
    expectPublicAnnouncement(app, started.run.id, memory, "Paused");
    expect(renderCargoAnnouncement(app.sqlite, GUILD_A, started.run.id)?.buttonLabel).toBe("Manage run");
  });

  it("converts a historical plain-text announcement and recovers a View run button", async () => {
    const { app, from, to } = setup();
    const started = startVoyage(app, from.id, to.id, "plain-start");
    const memory = memoryAdapter();
    const outbox = createCargoOutbox(app.sqlite, createCargoDiscordSender(app.sqlite, app.services.cargo.settings, memory.adapter));
    await outbox.sweep();
    const stored = (app.sqlite.prepare("SELECT announcement_message_id FROM cargo_runs WHERE id = ?").get(started.run.id) as { announcement_message_id: string })
      .announcement_message_id;
    memory.announcements.set(stored, {
      content: `#${started.run.number} Oconomowoc to Milwaukee · Kestrel · Bea · underway`,
      runId: started.run.id,
      buttonLabel: "Manage run",
      embed: undefined,
    });
    await finishAndSubmit(app, started.run.id);
    await outbox.sweep();
    expectPublicAnnouncement(app, started.run.id, memory, "Awaiting review", 1, "View run");
    expect((app.sqlite.prepare("SELECT announcement_message_id FROM cargo_runs WHERE id = ?").get(started.run.id) as { announcement_message_id: string }).announcement_message_id).toBe(
      stored,
    );

    app.sqlite.prepare("UPDATE cargo_runs SET announcement_message_id = NULL WHERE id = ?").run(started.run.id);
    const submitted = app.services.cargo.runs.load(GUILD_A, started.run.id);
    app.services.cargo.review.deny(GUILD_A, started.run.id, reviewer, "plain-deny", submitted.version, "Component mods");
    await outbox.sweep();
    expect((app.sqlite.prepare("SELECT announcement_message_id FROM cargo_runs WHERE id = ?").get(started.run.id) as { announcement_message_id: string }).announcement_message_id).toBe(
      stored,
    );
    expectPublicAnnouncement(app, started.run.id, memory, "Payment denied", 1, "View run");
    expect(memory.calls.filter((item) => item.startsWith("announce:")).length).toBe(1);
  });

  it("uses signature colors and keeps restricted voyage data off the public embed", async () => {
    const { app, from, to } = setup();
    const started = startVoyage(app, from.id, to.id, "color-start");
    const rendered = renderCargoAnnouncement(app.sqlite, GUILD_A, started.run.id);
    expect(rendered?.embed.color).toBe(CARGO_ANNOUNCEMENT_GREEN);
    expect(rendered?.embed.author?.icon_url).toContain("/embed/avatars/");
    app.services.cargo.runs.pause(GUILD_A, started.run.id, owner, "color-pause", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    expect(renderCargoAnnouncement(app.sqlite, GUILD_A, started.run.id)?.embed.color).toBe(CARGO_ANNOUNCEMENT_GREY);
    app.services.cargo.runs.reportLoss(GUILD_A, started.run.id, owner, "color-loss", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version, "sunk", undefined, "Hit a rock");
    const loss = renderCargoAnnouncement(app.sqlite, GUILD_A, started.run.id);
    expect(loss?.embed.color).toBe(CARGO_ANNOUNCEMENT_RED_ORANGE);
    expect(JSON.stringify(loss?.embed)).not.toContain("Hit a rock");
    expect(JSON.stringify(loss?.embed)).not.toContain(started.run.id);
    expect(() =>
      app.services.cargo.runs.getForViewer(GUILD_A, started.run.id, { userId: USER_A, username: "Owner", capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: false } }, false),
    ).toThrow(/reviewer/);
    expect(app.services.cargo.runs.getForViewer(GUILD_A, started.run.id, owner, false).view).toBe("player");
  });

  it("retries announcement delivery when Embed Links is missing", async () => {
    const { app, from, to } = setup();
    const started = startVoyage(app, from.id, to.id, "embed-perm");
    const memory = memoryAdapter();
    memory.adapter.sendAnnouncement = async () => null;
    const outbox = createCargoOutbox(app.sqlite, createCargoDiscordSender(app.sqlite, app.services.cargo.settings, memory.adapter));
    await outbox.sweep();
    expect(app.services.cargo.runs.load(GUILD_A, started.run.id).state).toBe("active");
    const job = app.sqlite.prepare("SELECT status, last_error FROM cargo_outbox WHERE run_id = ? AND kind = 'announce'").get(started.run.id) as {
      status: string;
      last_error: string;
    };
    expect(job.status).toBe("pending");
    expect(job.last_error).toMatch(/Discord did not accept/);
  });
});
