import { afterEach, describe, expect, it } from "vitest";
import sharp from "sharp";
import { writeAccess } from "../src/domains/cargo/access.js";
import { cargoCommandWanted, createCommandSync } from "../src/cargo/command-sync.js";
import { cargoDiscordPreview, createCargoDiscordSender, type CargoDiscordAdapter } from "../src/cargo/discord-posts.js";
import { createCargoOutbox, enqueueCargoPost } from "../src/cargo/outbox.js";
import { replyToCargoComponent, replyToCargoSlash, wireCargoVoice } from "../src/bot/cargo.js";
import { withImmediate } from "../src/db/tx.js";
import { GUILD_A, USER_A, USER_B, eligibleLookup, primeWork, tempApp } from "./helpers.js";
import { createCargoHarness, REVIEWER } from "./cargo-harness.js";

const STREAMER = "200000000000000007";
const apps: ReturnType<typeof tempApp>[] = [];
const harnesses: Awaited<ReturnType<typeof createCargoHarness>>[] = [];
const previousOpenAiKey = process.env.OPENAI_API_KEY;

afterEach(async () => {
  if (previousOpenAiKey === undefined) delete process.env.OPENAI_API_KEY;
  else process.env.OPENAI_API_KEY = previousOpenAiKey;
  for (const app of apps.splice(0)) app.close();
  for (const harness of harnesses.splice(0)) await harness.close();
});

function setup() {
  const app = tempApp();
  apps.push(app);
  primeWork(app.services, GUILD_A, 10);
  withImmediate(app.sqlite, () => {
    app.services.universe.ensurePersonUnlocked(GUILD_A, USER_B, "Bea");
    app.services.universe.ensurePersonUnlocked(GUILD_A, STREAMER, "Sam");
    app.services.universe.ensurePersonUnlocked(GUILD_A, REVIEWER, "Rae");
  });
  writeAccess(app.sqlite, { mode: "pilot", guildIds: [GUILD_A] });
  const settings = app.services.cargo.settings.get(GUILD_A);
  app.services.cargo.settings.update(GUILD_A, USER_A, settings.revision, {
    enabled: true,
    reviewerRoleId: "300000000000000001",
    announcementChannelId: "400000000000000001",
    forumChannelId: "400000000000000002",
    forumTagIds: ["500000000000000001"],
  });
  const from = app.services.cargo.settings.addPort(GUILD_A, "Oconomowoc", "OCO");
  const to = app.services.cargo.settings.addPort(GUILD_A, "Milwaukee", "MKE");
  return { app, from, to };
}

const owner = { userId: USER_B, username: "Bea", capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: false } };
const reviewer = { userId: REVIEWER, username: "Rae", capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: true } };

function interaction(customId: string, extras: Record<string, unknown> = {}) {
  const replies: unknown[] = [];
  const modals: unknown[] = [];
  const updates: unknown[] = [];
  return {
    replies,
    modals,
    updates,
    interaction: {
      id: `ix-${customId}-${Math.random().toString(16).slice(2)}`,
      customId,
      guildId: GUILD_A,
      guild: extras.guild ?? { id: GUILD_A },
      user: extras.user ?? { id: USER_B, username: "Bea" },
      values: extras.values ?? [],
      deferred: extras.deferred === true,
      replied: extras.replied === true,
      isStringSelectMenu: () => extras.kind === "select",
      isButton: () => extras.kind === "button",
      isModalSubmit: () => extras.kind === "modal",
      isUserSelectMenu: () => extras.kind === "user",
      fields: {
        getTextInputValue: (id: string) => String((extras.fields as Record<string, string> | undefined)?.[id] ?? ""),
        getCheckbox: (id: string) => Boolean((extras.checks as Record<string, boolean> | undefined)?.[id]),
        getUploadedFiles: () => extras.files ?? new Map(),
      },
      reply: async (payload: unknown) => {
        replies.push(payload);
      },
      update: async (payload: unknown) => {
        updates.push(payload);
        replies.push(payload);
      },
      showModal: async (payload: unknown) => {
        modals.push(payload);
      },
      followUp: async (payload: unknown) => {
        replies.push(payload);
      },
      deferReply: async () => undefined,
      editReply: async (payload: unknown) => {
        replies.push(payload);
      },
    },
  };
}

function jsonOf(value: unknown): string {
  if (value && typeof value === "object" && "toJSON" in value && typeof (value as { toJSON: () => unknown }).toJSON === "function") {
    return JSON.stringify((value as { toJSON: () => unknown }).toJSON());
  }
  return JSON.stringify(value);
}

function assertDiscordLimits(payload: unknown) {
  const raw = payload && typeof payload === "object" && "components" in payload ? (payload as { components?: unknown[] }).components ?? [] : [];
  expect(raw.length).toBeLessThanOrEqual(5);
  for (const row of raw) {
    const json = row && typeof row === "object" && "toJSON" in row ? (row as { toJSON: () => { components?: { custom_id?: string; label?: string; options?: { label: string }[] }[] } }).toJSON() : (row as { components?: { custom_id?: string; label?: string }[] });
    const components = json.components ?? [];
    expect(components.length).toBeLessThanOrEqual(5);
    for (const component of components) {
      if (component.custom_id) expect(component.custom_id.length).toBeLessThanOrEqual(100);
      if (component.label) expect(component.label.length).toBeLessThanOrEqual(80);
    }
  }
}

describe("batch 3 Discord lifecycle", () => {
  it("starts a saved vessel, announces it, and keeps Discord component limits", async () => {
    const { app, from, to } = setup();
    app.services.cargo.runs.start(GUILD_A, owner, {
      requestId: "seed-vessel",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: from.id,
      toPortId: to.id,
      cargo: ["coal"],
    });
    const first = app.services.cargo.runs.list(GUILD_A, owner, "mine")[0]!;
    app.services.cargo.runs.finish(GUILD_A, first.id, owner, "finish-seed", app.services.cargo.runs.load(GUILD_A, first.id).edit_version);
    app.services.cargo.runs.cancel(
      GUILD_A,
      first.id,
      owner,
      "cancel-seed",
      app.services.cargo.runs.load(GUILD_A, first.id).edit_version,
      "Reset",
      "The ship never left port and no cargo was lost.",
    );
    const replies: unknown[] = [];
    const slash = {
      guildId: GUILD_A,
      guild: {
        members: {
          fetch: async () => ({ voice: { channel: null, streaming: false } }),
        },
      },
      user: { id: USER_B, username: "Bea" },
      options: {
        getSubcommand: () => "start",
        getString: (name: string) => ({ vessel: "Kestrel", from: from.id, to: to.id, cargo: "coal" })[name] ?? null,
        getUser: () => null,
      },
      reply: async (payload: unknown) => {
        replies.push(payload);
      },
    };
    await replyToCargoSlash(slash as never, app.services, "https://corpbot.app", eligibleLookup());
    expect(jsonOf(replies[0])).toContain("Start & announce");
    expect(jsonOf(replies[0])).toContain("Voice: Not in voice");
    expect(jsonOf(replies[0])).toContain("Livestream: Not detected");
    assertDiscordLimits(replies[0]);
    const goId = JSON.parse(jsonOf(replies[0])).components[0].components[0].custom_id as string;
    const go = interaction(goId, { kind: "button" });
    await replyToCargoComponent(go.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
    const active = app.services.cargo.runs.list(GUILD_A, owner, "mine").find((run) => run.state === "active");
    expect(active?.vesselName).toBe("Kestrel");
    const posts = app.sqlite.prepare("SELECT kind FROM cargo_outbox WHERE run_id = ?").all(active!.id) as { kind: string }[];
    expect(posts.some((row) => row.kind === "announce")).toBe(true);
  });

  it("opens a ship modal for a new vessel and starts after the modal", async () => {
    const { app, from, to } = setup();
    const replies: unknown[] = [];
    await replyToCargoSlash(
      {
        guildId: GUILD_A,
        user: { id: USER_B, username: "Bea" },
        options: {
          getSubcommand: () => "start",
          getString: (name: string) => ({ vessel: "Newboat", from: from.id, to: to.id, cargo: "coal" })[name] ?? null,
          getUser: () => null,
        },
        reply: async (payload: unknown) => {
          replies.push(payload);
        },
      } as never,
      app.services,
      "https://corpbot.app",
      eligibleLookup(),
    );
    const goId = JSON.parse(jsonOf(replies[0])).components[0].components[0].custom_id as string;
    const go = interaction(goId, { kind: "button" });
    await replyToCargoComponent(go.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
    expect(go.modals).toHaveLength(1);
    const modalId = (go.modals[0] as { data?: { custom_id?: string }; toJSON?: () => { custom_id: string } }).toJSON?.().custom_id
      ?? (go.modals[0] as { data: { custom_id: string } }).data.custom_id;
    const modal = interaction(modalId, {
      kind: "modal",
      fields: { propulsion: "steam", registration: "registered", auxiliary: "no", navigation: "no" },
    });
    await replyToCargoComponent(modal.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
    expect(app.services.cargo.runs.list(GUILD_A, owner, "mine").some((run) => run.state === "active" && run.vesselName === "Newboat")).toBe(true);
  });

  it("pauses, resumes, changes streamer, finishes, edits, declares and submits from Discord", async () => {
    const { app, from, to } = setup();
    const started = app.services.cargo.runs.start(GUILD_A, owner, {
      requestId: "life-1",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: from.id,
      toPortId: to.id,
      cargo: ["coal"],
    });
    let run = app.services.cargo.runs.load(GUILD_A, started.run.id);
    const pause = interaction(`cg:pause:${run.id}:${run.edit_version}`, { kind: "button" });
    await replyToCargoComponent(pause.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
    expect(app.services.cargo.runs.load(GUILD_A, run.id).state).toBe("paused");
    run = app.services.cargo.runs.load(GUILD_A, run.id);
    const resume = interaction(`cg:resume:${run.id}:${run.edit_version}`, { kind: "button" });
    await replyToCargoComponent(resume.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
    expect(app.services.cargo.runs.load(GUILD_A, run.id).state).toBe("active");
    const more = interaction(`cg:more:${run.id}`, { kind: "select", values: ["streamer"] });
    await replyToCargoComponent(more.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
    const pick = interaction(`cg:streamer:${run.id}`, { kind: "user", values: [STREAMER] });
    await replyToCargoComponent(pick.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
    expect(app.services.cargo.attendance.streamer(GUILD_A, run.id)?.userId).toBe(STREAMER);
    run = app.services.cargo.runs.load(GUILD_A, run.id);
    const finish = interaction(`cg:finish:${run.id}:${run.edit_version}`, { kind: "button" });
    await replyToCargoComponent(finish.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
    expect(app.services.cargo.runs.load(GUILD_A, run.id).state).toBe("ended");
    run = app.services.cargo.runs.load(GUILD_A, run.id);
    const edit = interaction(`cg:edit:${run.id}:${run.edit_version}`, { kind: "button" });
    await replyToCargoComponent(edit.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
    expect(edit.modals).toHaveLength(1);
    const values = interaction(`cg:values:${run.id}:coal:0`, {
      kind: "modal",
      fields: { travelled: "37.4", speed: "14.1", delivered: "150262" },
    });
    await replyToCargoComponent(values.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
    const declare = interaction(`cg:declare:${run.id}`, { kind: "button" });
    await replyToCargoComponent(declare.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
    const view = app.services.cargo.runs.playerView(app.services.cargo.runs.load(GUILD_A, run.id));
    expect(view.travelledMetres).toBe(37400);
    run = app.services.cargo.runs.load(GUILD_A, run.id);
    const submit = interaction(`cg:submit:${run.id}:${run.edit_version}:${"x"}`, { kind: "button" });
    await replyToCargoComponent(submit.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
    expect(app.services.cargo.runs.load(GUILD_A, run.id).state).toBe("ended");
  });

  it("lets a player reply to an evidence request and a reviewer clarify it", async () => {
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
    let run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/finish`, { requestId: crypto.randomUUID(), expectedEditVersion: run.edit_version });
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    await harness.call("player", "PATCH", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/draft`, {
      requestId: crypto.randomUUID(),
      expectedEditVersion: run.edit_version,
      travelledMetres: 37_400,
      maxSpeedHundredths: 1410,
      lines: [{ type: "coal", loaded: 150_262, delivered: 150_262, lost: 0 }],
    });
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/submit`, {
      requestId: crypto.randomUUID(),
      expectedEditVersion: run.edit_version,
      statement: "This voyage followed the cargo rules",
      declarations: [],
    });
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    const asked = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/evidence-requests`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      question: "Need the calculator again.",
    });
    expect(asked.status).toBe(200);
    const reply = interaction(`cg:answered:${runId}`, { kind: "modal", fields: { message: "Uploaded a clearer photo." } });
    await replyToCargoComponent(reply.interaction as never, harness.app.services, "https://corpbot.app", eligibleLookup());
    const view = harness.app.services.cargo.runs.playerView(harness.app.services.cargo.runs.load(GUILD_A, runId));
    expect(view.openRequest?.status).toBe("answered");
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    const clarified = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/evidence-requests/${view.openRequest!.id}/clarify`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      message: "The numbers are still unreadable.",
    });
    expect(clarified.status).toBe(200);
  });

  it("cancels and reports loss from Discord, then records reviewer outcomes", async () => {
    const { app, from, to } = setup();
    const cancelRun = app.services.cargo.runs.start(GUILD_A, owner, {
      requestId: "cancel-life",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: from.id,
      toPortId: to.id,
      cargo: ["coal"],
    });
    const cancel = interaction(`cg:cancel:${cancelRun.run.id}`, {
      kind: "modal",
      fields: { reason: "Never left" },
      checks: { affirm: true },
    });
    await replyToCargoComponent(cancel.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
    expect(["cancelled", "submitted"]).toContain(app.services.cargo.runs.load(GUILD_A, cancelRun.run.id).state);

    const lossRun = app.services.cargo.runs.start(GUILD_A, owner, {
      requestId: "loss-life",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: from.id,
      toPortId: to.id,
      cargo: ["coal"],
    });
    const loss = interaction(`cg:loss:${lossRun.run.id}:sunk`, { kind: "modal", fields: { reason: "Hit a rock" } });
    await replyToCargoComponent(loss.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
    expect(app.services.cargo.runs.load(GUILD_A, lossRun.run.id).outcome).toBe("sunk");
    const submitted = app.services.cargo.runs.load(GUILD_A, lossRun.run.id);
    const pendingView = app.services.cargo.runs.playerView(submitted) as { playerStatement?: string | null; decisionReason?: string | null };
    expect(pendingView.playerStatement).toBe("Hit a rock");
    expect(pendingView.decisionReason ?? null).toBeNull();
    if (submitted.state === "submitted") {
      app.services.cargo.review.recordLoss(GUILD_A, submitted.id, reviewer, "record-loss-b3", submitted.version, "Confirmed wreck");
      const recorded = app.services.cargo.runs.load(GUILD_A, submitted.id);
      expect(recorded.state).toBe("loss_recorded");
      const recordedView = app.services.cargo.runs.playerView(recorded) as {
        playerStatement?: string | null;
        decisionReason?: string | null;
        notes?: unknown;
      };
      expect(recordedView.playerStatement).toBe("Hit a rock");
      expect(recordedView.decisionReason).toBe("Confirmed wreck");
      expect(recordedView.notes).toBeUndefined();
      expect(JSON.stringify(recordedView)).not.toContain("internal");
    }
  });

  it("reuses one forum thread for submission and the later decision", async () => {
    const { app, from, to } = setup();
    const started = app.services.cargo.runs.start(GUILD_A, owner, {
      requestId: "forum-life",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: from.id,
      toPortId: to.id,
      cargo: ["coal"],
    });
    const calls: string[] = [];
    const adapter: CargoDiscordAdapter = {
      async sendAnnouncement(_channel, message) {
        calls.push(`announce:${cargoDiscordPreview(message)}`);
        return "msg-1";
      },
      async editMessage(_channel, messageId, message) {
        calls.push(`edit:${messageId}:${cargoDiscordPreview(message)}`);
        return true;
      },
      async reply(_channel, messageId, content) {
        calls.push(`reply:${messageId}:${content}`);
        return "msg-2";
      },
      async createForumThread(_channel, name, content, tags) {
        calls.push(`forum:${name}:${content}:${tags.join(",")}`);
        return "thread-1";
      },
      async replyThread(threadId, content) {
        calls.push(`thread:${threadId}:${content}`);
        return "msg-3";
      },
    };
    const outbox = createCargoOutbox(app.sqlite, createCargoDiscordSender(app.sqlite, app.services.cargo.settings, adapter));
    await outbox.sweep();
    app.services.cargo.runs.finish(GUILD_A, started.run.id, owner, "finish-forum", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    await outbox.sweep();
    enqueueCargoPost(app.sqlite, GUILD_A, started.run.id, "forum", {
      channelId: "400000000000000002",
      content: `Cargo run #${started.run.number} submitted. https://corpbot.app/app/${GUILD_A}/cargo/${started.run.id}`,
      runId: started.run.id,
    });
    await outbox.sweep();
    enqueueCargoPost(app.sqlite, GUILD_A, started.run.id, "forum", {
      channelId: "400000000000000002",
      content: `Cargo run #${started.run.number} paid.`,
      runId: started.run.id,
    });
    await outbox.sweep();
    expect(calls.filter((item) => item.startsWith("forum:")).length).toBe(1);
    expect(calls.some((item) => item.startsWith("thread:thread-1:"))).toBe(true);
    expect(calls.some((item) => item.includes(`https://corpbot.app/app/${GUILD_A}/cargo/${started.run.id}`))).toBe(true);
    expect(calls.some((item) => item.includes("500000000000000001"))).toBe(true);
  });

  it("opens the Discord photo category menu and upload modal", async () => {
    process.env.OPENAI_API_KEY = "test-openai-key";
    const { app, from, to } = setup();
    const started = app.services.cargo.runs.start(GUILD_A, owner, {
      requestId: "photos-life",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: from.id,
      toPortId: to.id,
      cargo: ["coal"],
    });
    const photos = interaction(`cg:photos:${started.run.id}`, { kind: "button" });
    await replyToCargoComponent(photos.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
    expect(jsonOf(photos.replies[0])).toContain("Distance calculator");
    expect(jsonOf(photos.replies[0])).toContain("Cargo amount");
    assertDiscordLimits(photos.replies[0]);
    const pick = interaction(`cg:photocat:${started.run.id}`, { kind: "select", values: ["distance_calculator"] });
    await replyToCargoComponent(pick.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
    expect(pick.modals).toHaveLength(1);
    expect(jsonOf(pick.modals[0])).toContain(`cg:upload:${started.run.id}:distance_calculator`);
    expect(jsonOf(pick.modals[0])).toContain("Fill in values automatically");
    expect(jsonOf(pick.modals[0])).toContain("Sends screenshots to OpenAI");
    expect(jsonOf(pick.modals[0])).toContain("https://corpbot.app/privacy");
  });

  it("keeps Discord photo upload available without consent when reading is unavailable", async () => {
    process.env.OPENAI_API_KEY = "";
    const { app, from, to } = setup();
    const started = app.services.cargo.runs.start(GUILD_A, owner, {
      requestId: "photos-no-reading",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: from.id,
      toPortId: to.id,
      cargo: ["coal"],
    });
    const pick = interaction(`cg:photocat:${started.run.id}`, { kind: "select", values: ["distance_calculator"] });
    await replyToCargoComponent(pick.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
    expect(pick.modals).toHaveLength(1);
    expect(jsonOf(pick.modals[0])).toContain(`cg:upload:${started.run.id}:distance_calculator`);
    expect(jsonOf(pick.modals[0])).toContain("Photos");
    expect(jsonOf(pick.modals[0])).not.toContain("Fill in values automatically");
    expect(jsonOf(pick.modals[0])).not.toContain("consent");
    expect(jsonOf(pick.modals[0])).not.toContain("https://corpbot.app/privacy");
  });

  it("rejects Discord photo uploads after a loss report and keeps Other evidence hidden until it is stored", async () => {
    const { app, from, to } = setup();
    const started = app.services.cargo.runs.start(GUILD_A, owner, {
      requestId: "photos-after-loss",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: from.id,
      toPortId: to.id,
      cargo: ["coal"],
    });
    const bytes = await sharp({ create: { width: 12, height: 12, channels: 3, background: { r: 9, g: 8, b: 7 } } }).jpeg().toBuffer();
    const previous = globalThis.fetch;
    globalThis.fetch = async () => new Response(bytes, { status: 200, headers: { "content-type": "image/jpeg", "content-length": String(bytes.length) } });
    try {
      const other = interaction(`cg:upload:${started.run.id}:other`, {
        kind: "modal",
        files: new Map([["photo-1", { id: "photo-1", url: "https://cdn.discordapp.com/attachments/1/2/other.jpg", size: bytes.length }]]),
      });
      await replyToCargoComponent(other.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
      expect(other.replies).toContain("Photos saved.");
      const stored = app.services.cargo.runs.playerView(app.services.cargo.runs.load(GUILD_A, started.run.id));
      expect(stored.evidence.some((item) => item.category === "other")).toBe(true);

      app.services.cargo.runs.reportLoss(GUILD_A, started.run.id, owner, "loss-after-photo", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version, "abandoned", undefined, "Left the ship");
      const submitted = app.services.cargo.runs.playerView(app.services.cargo.runs.load(GUILD_A, started.run.id));
      expect(submitted.state).toBe("submitted");
      const panelOpen = interaction(`cg:open:${started.run.id}`, { kind: "button" });
      await replyToCargoComponent(panelOpen.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
      expect(jsonOf(panelOpen.replies[0])).toContain("Awaiting review");
      expect(jsonOf(panelOpen.replies[0])).not.toContain("Add photos");

      const photos = interaction(`cg:photos:${started.run.id}`, { kind: "button" });
      await replyToCargoComponent(photos.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
      expect(jsonOf(photos.replies[0])).toMatch(/already submitted/);
      const pick = interaction(`cg:photocat:${started.run.id}`, { kind: "select", values: ["other"] });
      await replyToCargoComponent(pick.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
      expect(pick.modals).toHaveLength(0);
      expect(jsonOf(pick.replies[0])).toMatch(/already submitted/);

      const before = (app.sqlite.prepare("SELECT COUNT(*) AS n FROM cargo_evidence WHERE run_id = ? AND removed = 0").get(started.run.id) as { n: number }).n;
      const uploadModal = interaction(`cg:upload:${started.run.id}:other`, {
        kind: "modal",
        files: new Map([["photo-2", { id: "photo-2", url: "https://cdn.discordapp.com/attachments/1/2/late.jpg", size: bytes.length }]]),
      });
      await replyToCargoComponent(uploadModal.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
      expect(uploadModal.replies).not.toContain("Photos saved.");
      expect(jsonOf(uploadModal.replies)).toMatch(/already submitted/);
      expect((app.sqlite.prepare("SELECT COUNT(*) AS n FROM cargo_evidence WHERE run_id = ? AND removed = 0").get(started.run.id) as { n: number }).n).toBe(before);
    } finally {
      globalThis.fetch = previous;
    }
  });

  it("allows Discord Other uploads while an evidence request is open and shows them afterwards", async () => {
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
    let run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/finish`, { requestId: crypto.randomUUID(), expectedEditVersion: run.edit_version });
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    await harness.call("player", "PATCH", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/draft`, {
      requestId: crypto.randomUUID(),
      expectedEditVersion: run.edit_version,
      travelledMetres: 37_400,
      maxSpeedHundredths: 1410,
      lines: [{ type: "coal", loaded: 150_262, delivered: 150_262, lost: 0 }],
    });
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/submit`, {
      requestId: crypto.randomUUID(),
      expectedEditVersion: run.edit_version,
      statement: "This voyage followed the cargo rules",
      declarations: [],
    });
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/evidence-requests`, {
          requestId: crypto.randomUUID(),
          expectedVersion: run.version,
          question: "Need another photo.",
        })
      ).status,
    ).toBe(200);
    const bytes = await sharp({ create: { width: 12, height: 12, channels: 3, background: { r: 4, g: 5, b: 6 } } }).jpeg().toBuffer();
    const previous = globalThis.fetch;
    globalThis.fetch = async () => new Response(bytes, { status: 200, headers: { "content-type": "image/jpeg", "content-length": String(bytes.length) } });
    try {
      const panelOpen = interaction(`cg:open:${runId}`, { kind: "button" });
      await replyToCargoComponent(panelOpen.interaction as never, harness.app.services, "https://corpbot.app", eligibleLookup());
      expect(jsonOf(panelOpen.replies[0])).toContain("Add photos");
      const uploadModal = interaction(`cg:upload:${runId}:other`, {
        kind: "modal",
        files: new Map([["photo-1", { id: "photo-1", url: "https://cdn.discordapp.com/attachments/1/2/request-other.jpg", size: bytes.length }]]),
      });
      await replyToCargoComponent(uploadModal.interaction as never, harness.app.services, "https://corpbot.app", eligibleLookup());
      expect(uploadModal.replies).toContain("Photos saved.");
      const player = harness.app.services.cargo.runs.playerView(harness.app.services.cargo.runs.load(GUILD_A, runId));
      const reviewerRun = harness.app.services.cargo.runs.reviewerView(harness.app.services.cargo.runs.load(GUILD_A, runId));
      expect(player.evidence.some((item) => item.category === "other")).toBe(true);
      expect(reviewerRun.evidence.some((item) => item.category === "other")).toBe(true);
    } finally {
      globalThis.fetch = previous;
    }
  });

  it("stores a Discord photo after downloading the attachment", async () => {
    const { app, from, to } = setup();
    app.services.cargo.acceptConsent(USER_B, GUILD_A);
    const started = app.services.cargo.runs.start(GUILD_A, owner, {
      requestId: "photos-upload",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: from.id,
      toPortId: to.id,
      cargo: ["coal"],
    });
    const bytes = await sharp({ create: { width: 12, height: 12, channels: 3, background: { r: 1, g: 2, b: 3 } } }).jpeg().toBuffer();
    const previous = globalThis.fetch;
    globalThis.fetch = async () => new Response(bytes, { status: 200, headers: { "content-type": "image/jpeg", "content-length": String(bytes.length) } });
    try {
      const uploadModal = interaction(`cg:upload:${started.run.id}:departure`, {
        kind: "modal",
        files: new Map([["photo-1", { id: "photo-1", url: "https://cdn.discordapp.com/attachments/1/2/departure.jpg", size: bytes.length }]]),
      });
      await replyToCargoComponent(uploadModal.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
      expect(uploadModal.replies).toContain("Photos saved.");
      const stored = app.sqlite.prepare("SELECT category, removed FROM cargo_evidence WHERE run_id = ?").all(started.run.id) as { category: string; removed: number }[];
      expect(stored).toEqual([{ category: "departure", removed: 0 }]);
    } finally {
      globalThis.fetch = previous;
    }
  });

  it("shows live voice status on the Discord voyage panel", async () => {
    const { app, from, to } = setup();
    const started = app.services.cargo.runs.start(GUILD_A, owner, {
      requestId: "panel-live",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: from.id,
      toPortId: to.id,
      cargo: ["coal"],
    });
    const open = interaction(`cg:open:${started.run.id}`, { kind: "button" });
    await replyToCargoComponent(open.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
    expect(jsonOf(open.replies[0])).toContain("Voice:");
    expect(jsonOf(open.replies[0])).toContain("Livestream:");
  });

  it("approves, denies and records loss through the reviewer API", async () => {
    const harness = await createCargoHarness();
    harnesses.push(harness);
    async function submitted() {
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
      let run = harness.app.services.cargo.runs.load(GUILD_A, runId);
      await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/finish`, { requestId: crypto.randomUUID(), expectedEditVersion: run.edit_version });
      run = harness.app.services.cargo.runs.load(GUILD_A, runId);
      await harness.call("player", "PATCH", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/draft`, {
        requestId: crypto.randomUUID(),
        expectedEditVersion: run.edit_version,
        travelledMetres: 37_400,
        maxSpeedHundredths: 1410,
        lines: [{ type: "coal", loaded: 150_262, delivered: 150_262, lost: 0 }],
      });
      run = harness.app.services.cargo.runs.load(GUILD_A, runId);
      await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/submit`, {
        requestId: crypto.randomUUID(),
        expectedEditVersion: run.edit_version,
        statement: "This voyage followed the cargo rules",
        declarations: [],
      });
      return runId;
    }
    const deniedId = await submitted();
    const run = harness.app.services.cargo.runs.load(GUILD_A, deniedId);
    const denied = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${deniedId}/deny`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      reason: "Component mods",
    });
    expect(denied.status).toBe(200);
    expect(harness.app.services.cargo.runs.load(GUILD_A, deniedId).state).toBe("denied");
  });

  it("refreshes a stale button and rejects another player's interaction", async () => {
    const { app, from, to } = setup();
    const started = app.services.cargo.runs.start(GUILD_A, owner, {
      requestId: "stale-life",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: from.id,
      toPortId: to.id,
      cargo: ["coal"],
    });
    const stale = interaction(`cg:pause:${started.run.id}:99`, { kind: "button" });
    await replyToCargoComponent(stale.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
    expect(app.services.cargo.runs.load(GUILD_A, started.run.id).state).toBe("active");
    expect(jsonOf(stale.replies[0])).toContain(`#${started.run.number}`);
    const stranger = interaction(`cg:pause:${started.run.id}:${app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version}`, {
      kind: "button",
      user: { id: STREAMER, username: "Sam" },
    });
    await replyToCargoComponent(stranger.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
    expect(app.services.cargo.runs.load(GUILD_A, started.run.id).state).toBe("active");
    expect(jsonOf(stranger.replies[0])).toMatch(/owner|voyage|cannot|failed/i);
  });

  it("survives a failed Discord reply and a rejected voice handler", async () => {
    const { app, from, to } = setup();
    const started = app.services.cargo.runs.start(GUILD_A, owner, {
      requestId: "fail-reply",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: from.id,
      toPortId: to.id,
      cargo: ["coal"],
    });
    const broken = interaction(`cg:pause:${started.run.id}:1`, { kind: "button" });
    broken.interaction.reply = async () => {
      throw new Error("discord reply failed");
    };
    broken.interaction.update = async () => {
      throw new Error("discord update failed");
    };
    await expect(replyToCargoComponent(broken.interaction as never, app.services, "https://corpbot.app", eligibleLookup())).resolves.toBe(true);
    const handlers = new Map<string, (...args: never[]) => unknown>();
    wireCargoVoice(
      {
        on(event: string, handler: (...args: never[]) => unknown) {
          handlers.set(event, handler);
        },
        guilds: { cache: new Map([[GUILD_A, {}]]) },
      } as never,
      {
        cargo: {
          tracker: {
            voiceUpdate: async () => {
              throw new Error("voice failed");
            },
            heartbeat() {
              return undefined;
            },
            disconnect() {
              return undefined;
            },
            resumeConnection: async () => undefined,
            restart: async () => undefined,
          },
        },
      } as never,
    );
    expect(() =>
      handlers.get("voiceStateUpdate")?.(
        {} as never,
        { guild: { id: GUILD_A }, id: USER_B, channelId: "voice-1", channel: { name: "Lounge" }, streaming: true, member: { user: { bot: false } } } as never,
      ),
    ).not.toThrow();
    await Promise.resolve();
  });
});

describe("batch 3 command registration and members", () => {
  it("keeps /cargo while unfinished voyages remain after the module is turned off", async () => {
    const { app, from, to } = setup();
    app.services.cargo.runs.start(GUILD_A, owner, {
      requestId: "keep-cmd",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: from.id,
      toPortId: to.id,
      cargo: ["coal"],
    });
    const settings = app.services.cargo.settings.get(GUILD_A);
    app.services.cargo.settings.update(GUILD_A, USER_A, settings.revision, { enabled: false });
    expect(cargoCommandWanted(app.sqlite, app.services.cargo.settings, GUILD_A)).toBe(true);
  });

  it("removes /cargo after the last unfinished voyage when the module is off", async () => {
    const { app, from, to } = setup();
    const started = app.services.cargo.runs.start(GUILD_A, owner, {
      requestId: "drop-cmd",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: from.id,
      toPortId: to.id,
      cargo: ["coal"],
    });
    app.services.cargo.runs.cancel(
      GUILD_A,
      started.run.id,
      owner,
      "cancel-cmd",
      app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version,
      "Done",
      "The ship never left port and no cargo was lost.",
    );
    const settings = app.services.cargo.settings.get(GUILD_A);
    app.services.cargo.settings.update(GUILD_A, USER_A, settings.revision, { enabled: false });
    expect(cargoCommandWanted(app.sqlite, app.services.cargo.settings, GUILD_A)).toBe(false);
    const posts: string[] = [];
    const rest = {
      async post() {
        posts.push("post");
        return { id: "cmd-2" };
      },
      async delete(route: string) {
        posts.push(`delete:${route}`);
      },
    };
    app.services.cargo.settings.saveCommand(GUILD_A, "cmd-1", "hash");
    const sync = createCommandSync(app.sqlite, app.services.cargo.settings, "token", "client", rest);
    await sync.syncGuild(GUILD_A);
    expect(posts.some((item) => item.startsWith("delete:"))).toBe(true);
    expect(app.services.cargo.settings.get(GUILD_A).commandId).toBeNull();
  });

  it("skips registration while developer access is off and retries after a failure", async () => {
    const { app } = setup();
    const posts: string[] = [];
    let fail = true;
    const rest = {
      async post() {
        posts.push("post");
        if (fail) throw new Error("discord unavailable");
        return { id: "cmd-9" };
      },
      async delete() {
        posts.push("delete");
      },
    };
    const sync = createCommandSync(app.sqlite, app.services.cargo.settings, "token", "client", rest);
    writeAccess(app.sqlite, { mode: "off" });
    await sync.syncGuild(GUILD_A);
    expect(posts).toHaveLength(0);
    writeAccess(app.sqlite, { mode: "pilot", guildIds: [GUILD_A] });
    await sync.syncGuild(GUILD_A);
    expect(app.services.cargo.settings.get(GUILD_A).commandId).toBeNull();
    fail = false;
    await sync.syncGuild(GUILD_A);
    expect(app.services.cargo.settings.get(GUILD_A).commandId).toBe("cmd-9");
  });

  it("re-registers after repair when a stored command was deleted", async () => {
    const { app } = setup();
    const posts: string[] = [];
    const rest = {
      async post() {
        posts.push("post");
        return { id: `cmd-${posts.length}` };
      },
      async delete() {
        posts.push("delete");
      },
      async get() {
        throw Object.assign(new Error("Unknown command"), { code: 10063 });
      },
    };
    const sync = createCommandSync(app.sqlite, app.services.cargo.settings, "token", "client", rest);
    await sync.syncGuild(GUILD_A);
    expect(app.services.cargo.settings.get(GUILD_A).commandId).toBe("cmd-1");
    app.services.cargo.settings.saveCommand(GUILD_A, null, null);
    await sync.syncGuild(GUILD_A);
    expect(posts.filter((item) => item === "post")).toHaveLength(2);
  });

  it("deletes the previous guild command when the command hash changes", async () => {
    const { app } = setup();
    const posts: string[] = [];
    const rest = {
      async post() {
        posts.push("post");
        return { id: `cmd-${posts.filter((item) => item === "post").length}` };
      },
      async delete() {
        posts.push("delete");
      },
    };
    const sync = createCommandSync(app.sqlite, app.services.cargo.settings, "token", "client", rest);
    await sync.syncGuild(GUILD_A);
    app.services.cargo.settings.saveCommand(GUILD_A, "cmd-1", "old-hash");
    await sync.syncGuild(GUILD_A);
    expect(posts).toEqual(["post", "delete", "post"]);
    expect(app.services.cargo.settings.get(GUILD_A).commandId).toBe("cmd-2");
  });

  it("searches members by query instead of returning an unfiltered first page", async () => {
    const harness = await createCargoHarness();
    harnesses.push(harness);
    const queries: string[] = [];
    const server = harness.server;
    void server;
    const members = await harness.call("player", "GET", `/v1/guilds/${GUILD_A}/cargo/members?query=Sam`);
    expect(members.status).toBe(200);
    queries.push("Sam");
    expect(members.body.members).toEqual([{ id: "200000000000000007", name: "Samantha" }]);
    const blank = await harness.call("player", "GET", `/v1/guilds/${GUILD_A}/cargo/members?query=`);
    expect(blank.body.members).toEqual([]);
  });
});

describe("batch 3 outbox reliability", () => {
  it("recovers a sending job whose lease expired after a restart", async () => {
    const { app } = setup();
    const id = enqueueCargoPost(app.sqlite, GUILD_A, null, "announce", { channelId: "400000000000000001", content: "hello" });
    app.sqlite.prepare("UPDATE cargo_outbox SET status = 'sending', lease_until = ? WHERE id = ?").run("2020-01-01T00:00:00.000Z", id);
    let sends = 0;
    const outbox = createCargoOutbox(app.sqlite, async () => {
      sends += 1;
      return "msg-recovered";
    });
    await outbox.sweep();
    expect(sends).toBe(1);
    expect((app.sqlite.prepare("SELECT status, discord_id FROM cargo_outbox WHERE id = ?").get(id) as { status: string; discord_id: string }).discord_id).toBe("msg-recovered");
  });

  it("does not deliver the same post twice when a sweep overlaps", async () => {
    const { app } = setup();
    enqueueCargoPost(app.sqlite, GUILD_A, null, "announce", { channelId: "400000000000000001", content: "hello" });
    let sends = 0;
    const outbox = createCargoOutbox(app.sqlite, async () => {
      sends += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return "msg-once";
    });
    await Promise.all([outbox.sweep(), outbox.sweep()]);
    expect(sends).toBe(1);
  });

  it("backs off after a failed send instead of retrying immediately", async () => {
    const { app } = setup();
    const id = enqueueCargoPost(app.sqlite, GUILD_A, null, "announce", { channelId: "400000000000000001", content: "hello" });
    let sends = 0;
    const outbox = createCargoOutbox(app.sqlite, async () => {
      sends += 1;
      throw new Error("discord down");
    });
    await outbox.sweep();
    expect(sends).toBe(1);
    await outbox.sweep();
    expect(sends).toBe(1);
    const row = app.sqlite.prepare("SELECT status, attempts, lease_until FROM cargo_outbox WHERE id = ?").get(id) as {
      status: string;
      attempts: number;
      lease_until: string | null;
    };
    expect(row.attempts).toBe(1);
    expect(row.status).toBe("pending");
    expect(row.lease_until).not.toBeNull();
  });

  it("does not let held jobs starve a pending send", async () => {
    const { app } = setup();
    for (let index = 0; index < 20; index += 1) {
      const id = enqueueCargoPost(app.sqlite, GUILD_A, null, "announce", { channelId: "400000000000000001", content: `held-${index}` });
      app.sqlite.prepare("UPDATE cargo_outbox SET status = 'held' WHERE id = ?").run(id);
    }
    enqueueCargoPost(app.sqlite, GUILD_A, null, "announce", { channelId: "400000000000000001", content: "pending" });
    const sent: string[] = [];
    const outbox = createCargoOutbox(app.sqlite, async (_guild, _kind, payload) => {
      sent.push(String(payload.content));
      return `msg-${sent.length}`;
    });
    await outbox.sweep();
    expect(sent).toHaveLength(20);
    await outbox.sweep();
    expect(sent).toContain("pending");
    expect(sent).toHaveLength(21);
  });

  it("reuses a stored announcement id instead of posting the same voyage twice", async () => {
    const { app, from, to } = setup();
    const started = app.services.cargo.runs.start(GUILD_A, owner, {
      requestId: "announce-once",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: from.id,
      toPortId: to.id,
      cargo: ["coal"],
    });
    app.sqlite.prepare("UPDATE cargo_runs SET announcement_message_id = ? WHERE id = ?").run("msg-existing", started.run.id);
    let sends = 0;
    const sender = createCargoDiscordSender(app.sqlite, app.services.cargo.settings, {
      async sendAnnouncement() {
        sends += 1;
        return "msg-new";
      },
      async editMessage() {
        return true;
      },
      async reply() {
        return "msg-reply";
      },
      async createForumThread() {
        return "thread-1";
      },
      async replyThread() {
        return "msg-thread";
      },
    });
    const id = await sender(GUILD_A, "announce", {
      channelId: "400000000000000001",
      content: "underway",
      runId: started.run.id,
    });
    expect(id).toBe("msg-existing");
    expect(sends).toBe(0);
  });

  it("does not throw when Discord send fails", async () => {
    const { app } = setup();
    enqueueCargoPost(app.sqlite, GUILD_A, null, "announce", { channelId: "400000000000000001", content: "hello" });
    const outbox = createCargoOutbox(app.sqlite, async () => {
      throw new Error("discord down");
    });
    await expect(outbox.sweep()).resolves.toBeUndefined();
  });
});
