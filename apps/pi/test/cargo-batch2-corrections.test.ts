import { writeFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import sharp from "sharp";
import { prepareEvidenceImage } from "../src/cargo/evidence-store.js";
import { replyToCargoComponent } from "../src/bot/cargo.js";
import { GUILD_A, USER_B, eligibleLookup, plantRequiredPhotos } from "./helpers.js";
import { createCargoHarness } from "./cargo-harness.js";

const harnesses: Awaited<ReturnType<typeof createCargoHarness>>[] = [];

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.close();
});

async function jpeg(): Promise<Buffer> {
  return sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 30, g: 60, b: 90 } } }).jpeg().toBuffer();
}

async function payable(harness: Awaited<ReturnType<typeof createCargoHarness>>, cargo: string[] = ["coal"]) {
  const started = await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs`, {
    requestId: crypto.randomUUID(),
    vesselName: "Kestrel",
    propulsion: "steam",
    registrationStatus: "registered",
    fromPortId: harness.from.id,
    toPortId: harness.to.id,
    cargo,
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
    lines: cargo.map((type) => ({ type, loaded: 150_262, delivered: 150_262, lost: 0 })),
  });
  plantRequiredPhotos(harness.app.sqlite, harness.app.dir, GUILD_A, runId, USER_B, ["distance_calculator"]);
  return runId;
}

async function submit(harness: Awaited<ReturnType<typeof createCargoHarness>>, runId: string) {
  const run = harness.app.services.cargo.runs.load(GUILD_A, runId);
  return harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/submit`, {
    requestId: crypto.randomUUID(),
    expectedEditVersion: run.edit_version,
    statement: "This voyage followed the cargo rules",
    declarations: [],
  });
}

function finding(harness: Awaited<ReturnType<typeof createCargoHarness>>, runId: string) {
  return harness.app.sqlite.prepare("SELECT status FROM cargo_findings WHERE run_id = ? AND rule_id = 'calculator_missing'").get(runId) as { status: string } | undefined;
}

function interaction(customId: string, extras: Record<string, unknown> = {}) {
  const replies: unknown[] = [];
  const modals: unknown[] = [];
  return {
    replies,
    modals,
    interaction: {
      id: `ix-${customId}-${Math.random().toString(16).slice(2)}`,
      customId,
      guildId: GUILD_A,
      guild: null,
      user: { id: USER_B, username: "Bea" },
      values: extras.values ?? [],
      isStringSelectMenu: () => extras.kind === "select",
      isButton: () => extras.kind === "button",
      isModalSubmit: () => extras.kind === "modal",
      isUserSelectMenu: () => false,
      fields: {
        getTextInputValue: (id: string) => String((extras.fields as Record<string, string> | undefined)?.[id] ?? ""),
        getCheckbox: (id: string) => Boolean((extras.checks as Record<string, boolean> | undefined)?.[id]),
        getUploadedFiles: () => extras.files ?? new Map(),
      },
      reply: async (payload: unknown) => {
        replies.push(payload);
      },
      update: async (payload: unknown) => {
        replies.push(payload);
      },
      showModal: async (payload: unknown) => {
        modals.push(payload);
      },
      deferReply: async () => undefined,
      editReply: async (payload: unknown) => {
        replies.push(payload);
      },
      followUp: async (payload: unknown) => {
        replies.push(payload);
      },
    },
  };
}

describe("batch 2 calculator integrity and Discord categories", () => {
  it("rejects a valid image header with corrupt contents", async () => {
    const harness = await createCargoHarness();
    harnesses.push(harness);
    const runId = await payable(harness);
    const bytes = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 7)]);
    await harness.app.services.cargo.evidence.upload(GUILD_A, runId, { userId: USER_B, username: "Bea", capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: false } }, {
      requestId: crypto.randomUUID(),
      category: "distance_calculator",
      bytes: await jpeg(),
    }).catch(() => undefined);
    const uploaded = harness.app.sqlite.prepare("SELECT id, path FROM cargo_evidence WHERE run_id = ? AND category = 'distance_calculator'").get(runId) as { id: string; path: string };
    writeFileSync(uploaded.path, bytes);
    expect((await submit(harness, runId)).status).toBe(200);
    expect(finding(harness, runId)?.status).toBe("open");
    const run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    const approve = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      quoteHash: harness.app.services.cargo.runs.quoteHash(run),
    });
    expect(approve.status).toBe(409);
  });

  it("rejects a truncated image that still has magic bytes", async () => {
    const harness = await createCargoHarness();
    harnesses.push(harness);
    const runId = await payable(harness);
    const full = await jpeg();
    await harness.app.services.cargo.evidence.upload(GUILD_A, runId, { userId: USER_B, username: "Bea", capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: false } }, {
      requestId: crypto.randomUUID(),
      category: "distance_calculator",
      bytes: full,
    });
    const uploaded = harness.app.sqlite.prepare("SELECT path FROM cargo_evidence WHERE run_id = ? AND category = 'distance_calculator'").get(runId) as { path: string };
    writeFileSync(uploaded.path, full.subarray(0, 24));
    expect((await submit(harness, runId)).status).toBe(200);
    expect(finding(harness, runId)?.status).toBe("open");
  });

  it("accepts a valid fully decodable calculator image", async () => {
    const harness = await createCargoHarness();
    harnesses.push(harness);
    const runId = await payable(harness);
    await harness.app.services.cargo.evidence.upload(GUILD_A, runId, { userId: USER_B, username: "Bea", capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: false } }, {
      requestId: crypto.randomUUID(),
      category: "distance_calculator",
      bytes: await jpeg(),
    });
    expect((await submit(harness, runId)).status).toBe(200);
    expect(finding(harness, runId)).toBeUndefined();
    let run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/verify-attendance`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      how: "Checked the recording",
    });
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    const approve = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      quoteHash: harness.app.services.cargo.runs.quoteHash(run),
    });
    expect(approve.status).toBe(200);
  });

  it("refuses approval when calculator evidence changes after validation", async () => {
    const harness = await createCargoHarness();
    harnesses.push(harness);
    const runId = await payable(harness);
    const uploaded = await harness.app.services.cargo.evidence.upload(GUILD_A, runId, { userId: USER_B, username: "Bea", capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: false } }, {
      requestId: crypto.randomUUID(),
      category: "distance_calculator",
      bytes: await jpeg(),
    });
    expect((await submit(harness, runId)).status).toBe(200);
    let run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/verify-attendance`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      how: "Checked the recording",
    });
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    const quote = harness.app.services.cargo.runs.quoteHash(run);
    harness.app.sqlite.prepare("UPDATE cargo_evidence SET removed = 1 WHERE id = ?").run(uploaded.evidenceId);
    const approve = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      quoteHash: quote,
    });
    expect(approve.status).toBe(409);
    expect(harness.app.services.cargo.runs.load(GUILD_A, runId).state).toBe("submitted");
  });

  it("offers human-readable Discord photo categories for a single cargo voyage", async () => {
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
    const photos = interaction(`cg:photos:${runId}`, { kind: "button" });
    await replyToCargoComponent(photos.interaction as never, harness.app.services, "https://corpbot.app", eligibleLookup());
    const shown = JSON.stringify(photos.modals[0] && typeof (photos.modals[0] as { toJSON?: () => unknown }).toJSON === "function" ? (photos.modals[0] as { toJSON: () => unknown }).toJSON() : photos.replies[0] ?? photos.modals[0]);
    expect(shown).toContain("Distance calculator");
    expect(shown).toContain("Cargo amount");
    expect(shown).not.toContain("cargo_amount_coal");
    expect(shown).not.toContain("Category, or cargo_amount");
  });

  it("offers labeled coal and oil gauge choices for mixed cargo", async () => {
    const harness = await createCargoHarness();
    harnesses.push(harness);
    const started = await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs`, {
      requestId: crypto.randomUUID(),
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: harness.from.id,
      toPortId: harness.to.id,
      cargo: ["coal", "oil"],
    });
    const runId = (started.body.run as { id: string }).id;
    const photos = interaction(`cg:photos:${runId}`, { kind: "button" });
    await replyToCargoComponent(photos.interaction as never, harness.app.services, "https://corpbot.app", eligibleLookup());
    const shown = JSON.stringify(photos.replies[0] ?? photos.modals[0]);
    expect(shown).toContain("Coal gauge");
    expect(shown).toContain("Oil gauge");
    expect(shown).not.toContain("cargo_amount_coal");
    const choose = interaction(`cg:photocat:${runId}`, { kind: "select", values: ["cargo_amount:oil"] });
    await replyToCargoComponent(choose.interaction as never, harness.app.services, "https://corpbot.app", eligibleLookup());
    const modal = choose.modals[0] as { toJSON?: () => { custom_id?: string } };
    const serialized = JSON.stringify(typeof modal?.toJSON === "function" ? modal.toJSON() : modal);
    expect(serialized).toContain(`cg:upload:${runId}:cargo_amount:oil`);
    expect(serialized).not.toContain("cargo_amount_coal");
  });

  it("rejects a photo over 40 megapixels", async () => {
    const huge = await sharp({ create: { width: 8000, height: 5001, channels: 3, background: { r: 8, g: 16, b: 24 } } })
      .jpeg({ quality: 40 })
      .toBuffer();
    await expect(prepareEvidenceImage(huge)).rejects.toThrow(/too large|photo/i);
  });
});
