import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import sharp from "sharp";
import { CARGO_PROMPT_VERSION, createExtraction } from "../src/cargo/extraction.js";
import { evidenceRoot, prepareEvidenceImage } from "../src/cargo/evidence-store.js";
import { writeAccess } from "../src/domains/cargo/access.js";
import { withImmediate } from "../src/db/tx.js";
import { GUILD_A, USER_A, USER_B, primeWork, tempApp } from "./helpers.js";
import { createCargoHarness } from "./cargo-harness.js";

const apps: ReturnType<typeof tempApp>[] = [];
const harnesses: Awaited<ReturnType<typeof createCargoHarness>>[] = [];
const previousKey = process.env.OPENAI_API_KEY;
const previousModel = process.env.OPENAI_CARGO_MODEL;

afterEach(async () => {
  process.env.OPENAI_API_KEY = previousKey;
  process.env.OPENAI_CARGO_MODEL = previousModel;
  for (const app of apps.splice(0)) app.close();
  for (const harness of harnesses.splice(0)) await harness.close();
});

async function jpeg(color = { r: 20, g: 40, b: 60 }): Promise<Buffer> {
  return sharp({ create: { width: 12, height: 12, channels: 3, background: color } }).jpeg().toBuffer();
}

function reading(overrides: Record<string, unknown> = {}) {
  return {
    travelledKm: 37.4,
    directKm: 22.5,
    maxSpeedKn: 14.1,
    avgSpeedKn: 12,
    maxSpeedMs: 7.3,
    maxSpeedKmh: 26.1,
    cargoAmount: 150262,
    destinationStatus: "arrived",
    inGameMinutes: 40,
    uncertain: false,
    ...overrides,
  };
}

function owner() {
  return { userId: USER_B, username: "Bea", capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: false } };
}

async function setup(fetchImpl: typeof fetch, cargo: string[] = ["coal"]) {
  process.env.OPENAI_API_KEY = "test-key";
  process.env.OPENAI_CARGO_MODEL = "gpt-6-luna";
  const app = tempApp({ cargo: { fetchImpl } });
  apps.push(app);
  primeWork(app.services, GUILD_A, 10);
  withImmediate(app.sqlite, () => app.services.universe.ensurePersonUnlocked(GUILD_A, USER_B, "Bea"));
  writeAccess(app.sqlite, { mode: "pilot", guildIds: [GUILD_A] });
  const settings = app.services.cargo.settings.get(GUILD_A);
  app.services.cargo.settings.update(GUILD_A, USER_A, settings.revision, { enabled: true, reviewerRoleId: "300000000000000001" });
  const from = app.services.cargo.settings.addPort(GUILD_A, "Oconomowoc", "OCO");
  const to = app.services.cargo.settings.addPort(GUILD_A, "Milwaukee", "MKE");
  const started = app.services.cargo.runs.start(GUILD_A, owner(), {
    requestId: `start-${Math.random().toString(16).slice(2, 10)}`,
    vesselName: "Kestrel",
    propulsion: "steam",
    registrationStatus: "registered",
    fromPortId: from.id,
    toPortId: to.id,
    cargo: cargo as never,
  });
  app.services.cargo.acceptConsent(USER_B, GUILD_A);
  return { app, runId: started.run.id };
}

async function upload(app: ReturnType<typeof tempApp>, runId: string, category: string, bytes: Buffer, cargoType?: string) {
  return app.services.cargo.evidence.upload(GUILD_A, runId, owner(), {
    requestId: `up-${Math.random().toString(16).slice(2, 10)}`,
    category,
    bytes,
    cargoType: cargoType ?? null,
  });
}

describe("cargo batch 2 extraction retention privacy", () => {
  it("does not reuse a reading when the model differs", async () => {
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      return new Response(JSON.stringify({ output_text: JSON.stringify(reading()) }), { status: 200 });
    };
    const { app, runId } = await setup(fetchImpl);
    const bytes = await jpeg();
    const first = await upload(app, runId, "distance_calculator", bytes);
    await app.services.cargo.extraction.readPhoto({
      guildId: GUILD_A,
      runId,
      evidenceId: first.evidenceId,
      ownerUserId: USER_B,
      bytes,
      category: "distance_calculator",
    });
    expect(calls).toBe(1);
    app.services.cargo.runs.pause(GUILD_A, runId, owner(), "pause-reuse-model", app.services.cargo.runs.load(GUILD_A, runId).edit_version);
    process.env.OPENAI_CARGO_MODEL = "gpt-other";
    const extraction = createExtraction(app.sqlite, { apiKey: "test-key", model: "gpt-other" }, () => undefined, fetchImpl);
    const secondRun = app.services.cargo.runs.start(GUILD_A, owner(), {
      requestId: "start-reuse-model",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: app.services.cargo.settings.listPorts(GUILD_A)[0]!.id,
      toPortId: app.services.cargo.settings.listPorts(GUILD_A)[1]!.id,
      cargo: ["coal"],
    });
    const second = await upload(app, secondRun.run.id, "distance_calculator", bytes);
    await extraction.readPhoto({
      guildId: GUILD_A,
      runId: secondRun.run.id,
      evidenceId: second.evidenceId,
      ownerUserId: USER_B,
      bytes,
      category: "distance_calculator",
    });
    expect(calls).toBe(2);
  });

  it("does not reuse a reading when the prompt version differs", async () => {
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      return new Response(JSON.stringify({ output_text: JSON.stringify(reading()) }), { status: 200 });
    };
    const { app, runId } = await setup(fetchImpl);
    const bytes = await jpeg({ r: 1, g: 2, b: 3 });
    const first = await upload(app, runId, "distance_calculator", bytes);
    await app.services.cargo.extraction.readPhoto({
      guildId: GUILD_A,
      runId,
      evidenceId: first.evidenceId,
      ownerUserId: USER_B,
      bytes,
      category: "distance_calculator",
    });
    app.sqlite.prepare("UPDATE cargo_evidence SET reading_prompt_version = '1' WHERE id = ?").run(first.evidenceId);
    app.services.cargo.runs.pause(GUILD_A, runId, owner(), "pause-reuse-prompt", app.services.cargo.runs.load(GUILD_A, runId).edit_version);
    const ports = app.services.cargo.settings.listPorts(GUILD_A);
    const secondRun = app.services.cargo.runs.start(GUILD_A, owner(), {
      requestId: "start-reuse-prompt",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: ports[0]!.id,
      toPortId: ports[1]!.id,
      cargo: ["coal"],
    });
    const second = await upload(app, secondRun.run.id, "distance_calculator", bytes);
    await app.services.cargo.extraction.readPhoto({
      guildId: GUILD_A,
      runId: secondRun.run.id,
      evidenceId: second.evidenceId,
      ownerUserId: USER_B,
      bytes,
      category: "distance_calculator",
    });
    expect(calls).toBe(2);
    expect(CARGO_PROMPT_VERSION).not.toBe("1");
  });

  it("does not reuse a reading when the cargo type differs", async () => {
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      return new Response(JSON.stringify({ output_text: JSON.stringify(reading({ cargoAmount: 10 })) }), { status: 200 });
    };
    const { app, runId } = await setup(fetchImpl, ["coal"]);
    const bytes = await jpeg({ r: 9, g: 8, b: 7 });
    const coal = await upload(app, runId, "cargo_amount", bytes, "coal");
    await app.services.cargo.extraction.readPhoto({
      guildId: GUILD_A,
      runId,
      evidenceId: coal.evidenceId,
      ownerUserId: USER_B,
      bytes,
      category: "cargo_amount",
    });
    app.services.cargo.runs.pause(GUILD_A, runId, owner(), "pause-reuse-cargo", app.services.cargo.runs.load(GUILD_A, runId).edit_version);
    const ports = app.services.cargo.settings.listPorts(GUILD_A);
    const second = app.services.cargo.runs.start(GUILD_A, owner(), {
      requestId: "start-reuse-oil",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: ports[0]!.id,
      toPortId: ports[1]!.id,
      cargo: ["oil"],
    });
    const oil = await upload(app, second.run.id, "cargo_amount", bytes, "oil");
    await app.services.cargo.extraction.readPhoto({
      guildId: GUILD_A,
      runId: second.run.id,
      evidenceId: oil.evidenceId,
      ownerUserId: USER_B,
      bytes,
      category: "cargo_amount",
    });
    expect(calls).toBe(2);
  });

  it("does not reuse readings that lack matching metadata", async () => {
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      return new Response(JSON.stringify({ output_text: JSON.stringify(reading()) }), { status: 200 });
    };
    const { app, runId } = await setup(fetchImpl);
    const bytes = await jpeg({ r: 4, g: 5, b: 6 });
    const first = await upload(app, runId, "distance_calculator", bytes);
    await app.services.cargo.extraction.readPhoto({
      guildId: GUILD_A,
      runId,
      evidenceId: first.evidenceId,
      ownerUserId: USER_B,
      bytes,
      category: "distance_calculator",
    });
    app.sqlite.prepare("UPDATE cargo_evidence SET reading_model = NULL, reading_prompt_version = NULL WHERE id = ?").run(first.evidenceId);
    app.services.cargo.runs.pause(GUILD_A, runId, owner(), "pause-reuse-meta", app.services.cargo.runs.load(GUILD_A, runId).edit_version);
    const ports = app.services.cargo.settings.listPorts(GUILD_A);
    const secondRun = app.services.cargo.runs.start(GUILD_A, owner(), {
      requestId: "start-reuse-meta",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: ports[0]!.id,
      toPortId: ports[1]!.id,
      cargo: ["coal"],
    });
    const second = await upload(app, secondRun.run.id, "distance_calculator", bytes);
    await app.services.cargo.extraction.readPhoto({
      guildId: GUILD_A,
      runId: secondRun.run.id,
      evidenceId: second.evidenceId,
      ownerUserId: USER_B,
      bytes,
      category: "distance_calculator",
    });
    expect(calls).toBe(2);
  });

  it("cancels extraction when consent is withdrawn during processing", async () => {
    const fetchImpl: typeof fetch = async () => {
      return new Response(JSON.stringify({ output_text: JSON.stringify(reading()) }), { status: 200 });
    };
    const { app, runId } = await setup(async (...args) => {
      app.services.cargo.withdrawConsent(USER_B);
      return fetchImpl(...args);
    });
    const bytes = await jpeg();
    const uploaded = await upload(app, runId, "distance_calculator", bytes);
    await app.services.cargo.extraction.readPhoto({
      guildId: GUILD_A,
      runId,
      evidenceId: uploaded.evidenceId,
      ownerUserId: USER_B,
      bytes,
      category: "distance_calculator",
    });
    expect(app.services.cargo.runs.load(GUILD_A, runId).travelled_metres).toBeNull();
  });

  it("does not retry after consent is withdrawn", async () => {
    let calls = 0;
    const { app, runId } = await setup(async () => {
      calls += 1;
      app.services.cargo.withdrawConsent(USER_B);
      return new Response("slow down", { status: 429, headers: { "retry-after": "0" } });
    });
    const bytes = await jpeg();
    const uploaded = await upload(app, runId, "distance_calculator", bytes);
    await app.services.cargo.extraction.readPhoto({
      guildId: GUILD_A,
      runId,
      evidenceId: uploaded.evidenceId,
      ownerUserId: USER_B,
      bytes,
      category: "distance_calculator",
    });
    expect(calls).toBe(1);
  });

  it("discards a late reading after submission", async () => {
    const { app, runId } = await setup(async () => {
      const run = app.services.cargo.runs.load(GUILD_A, runId);
      app.sqlite.prepare("UPDATE cargo_runs SET state = 'submitted', submitted_at = ? WHERE id = ?").run(new Date().toISOString(), runId);
      void run;
      return new Response(JSON.stringify({ output_text: JSON.stringify(reading()) }), { status: 200 });
    });
    const bytes = await jpeg();
    const uploaded = await upload(app, runId, "distance_calculator", bytes);
    await app.services.cargo.extraction.readPhoto({
      guildId: GUILD_A,
      runId,
      evidenceId: uploaded.evidenceId,
      ownerUserId: USER_B,
      bytes,
      category: "distance_calculator",
    });
    expect(app.services.cargo.runs.load(GUILD_A, runId).travelled_metres).toBeNull();
  });

  it("discards a late reading after the photo is removed", async () => {
    const { app, runId } = await setup(async () => {
      app.sqlite.prepare("UPDATE cargo_evidence SET removed = 1 WHERE run_id = ?").run(runId);
      return new Response(JSON.stringify({ output_text: JSON.stringify(reading()) }), { status: 200 });
    });
    const bytes = await jpeg();
    const uploaded = await upload(app, runId, "distance_calculator", bytes);
    await app.services.cargo.extraction.readPhoto({
      guildId: GUILD_A,
      runId,
      evidenceId: uploaded.evidenceId,
      ownerUserId: USER_B,
      bytes,
      category: "distance_calculator",
    });
    expect(app.services.cargo.runs.load(GUILD_A, runId).travelled_metres).toBeNull();
  });

  it("discards a late reading after access is switched off", async () => {
    const { app, runId } = await setup(async () => {
      writeAccess(app.sqlite, { mode: "off" });
      return new Response(JSON.stringify({ output_text: JSON.stringify(reading()) }), { status: 200 });
    });
    const bytes = await jpeg();
    const uploaded = await upload(app, runId, "distance_calculator", bytes);
    await app.services.cargo.extraction.readPhoto({
      guildId: GUILD_A,
      runId,
      evidenceId: uploaded.evidenceId,
      ownerUserId: USER_B,
      bytes,
      category: "distance_calculator",
    });
    expect(app.services.cargo.runs.load(GUILD_A, runId).travelled_metres).toBeNull();
  });

  it("does not start two extraction jobs for the same photo", async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { app, runId } = await setup(async () => {
      calls += 1;
      await gate;
      return new Response(JSON.stringify({ output_text: JSON.stringify(reading()) }), { status: 200 });
    });
    const bytes = await jpeg();
    const uploaded = await upload(app, runId, "distance_calculator", bytes);
    const first = app.services.cargo.extraction.readPhoto({
      guildId: GUILD_A,
      runId,
      evidenceId: uploaded.evidenceId,
      ownerUserId: USER_B,
      bytes,
      category: "distance_calculator",
    });
    const second = app.services.cargo.extraction.readPhoto({
      guildId: GUILD_A,
      runId,
      evidenceId: uploaded.evidenceId,
      ownerUserId: USER_B,
      bytes,
      category: "distance_calculator",
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    release();
    await Promise.all([first, second]);
    expect(calls).toBe(1);
  });

  it("keeps the three-attempt limit across a restart", async () => {
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      return new Response("nope", { status: 500 });
    };
    const { app, runId } = await setup(fetchImpl);
    const bytes = await jpeg();
    const uploaded = await upload(app, runId, "distance_calculator", bytes);
    app.sqlite.prepare("UPDATE cargo_evidence SET reading_attempts = 3, reading_status = 'pending' WHERE id = ?").run(uploaded.evidenceId);
    await app.services.cargo.extraction.resumePending();
    expect(calls).toBe(0);
    expect((app.sqlite.prepare("SELECT reading_status FROM cargo_evidence WHERE id = ?").get(uploaded.evidenceId) as { reading_status: string }).reading_status).toBe("failed");
  });

  it("retries a timeout once and fails a malformed response", async () => {
    let calls = 0;
    const { app, runId } = await setup(async () => {
      calls += 1;
      if (calls === 1) throw new Error("timeout");
      return new Response(JSON.stringify({ output_text: "not-json" }), { status: 200 });
    });
    const bytes = await jpeg();
    const uploaded = await upload(app, runId, "distance_calculator", bytes);
    await app.services.cargo.extraction.readPhoto({
      guildId: GUILD_A,
      runId,
      evidenceId: uploaded.evidenceId,
      ownerUserId: USER_B,
      bytes,
      category: "distance_calculator",
    });
    expect(calls).toBe(2);
    expect((app.sqlite.prepare("SELECT reading_status FROM cargo_evidence WHERE id = ?").get(uploaded.evidenceId) as { reading_status: string }).reading_status).toBe("failed");
  });

  it("does not leave a photo pending when consent or the key is missing", async () => {
    const { app, runId } = await setup(async () => new Response("{}", { status: 200 }));
    app.services.cargo.withdrawConsent(USER_B);
    const bytes = await jpeg();
    const uploaded = await upload(app, runId, "distance_calculator", bytes);
    await app.services.cargo.extraction.readPhoto({
      guildId: GUILD_A,
      runId,
      evidenceId: uploaded.evidenceId,
      ownerUserId: USER_B,
      bytes,
      category: "distance_calculator",
    });
    const status = (app.sqlite.prepare("SELECT reading_status FROM cargo_evidence WHERE id = ?").get(uploaded.evidenceId) as { reading_status: string }).reading_status;
    expect(status).not.toBe("pending");
  });

  it("clears AI values from a removed photo and keeps a player edit", async () => {
    const { app, runId } = await setup(async () => new Response(JSON.stringify({ output_text: JSON.stringify(reading()) }), { status: 200 }));
    const bytes = await jpeg();
    const uploaded = await upload(app, runId, "distance_calculator", bytes);
    await app.services.cargo.extraction.readPhoto({
      guildId: GUILD_A,
      runId,
      evidenceId: uploaded.evidenceId,
      ownerUserId: USER_B,
      bytes,
      category: "distance_calculator",
    });
    expect(app.services.cargo.runs.load(GUILD_A, runId).travelled_metres).toBe(37400);
    const run = app.services.cargo.runs.load(GUILD_A, runId);
    app.services.cargo.runs.draft(GUILD_A, runId, owner(), {
      requestId: "draft-keep-speed",
      expectedEditVersion: run.edit_version,
      maxSpeedHundredths: 1300,
    });
    app.services.cargo.evidence.remove(GUILD_A, runId, uploaded.evidenceId, owner());
    const after = app.services.cargo.runs.load(GUILD_A, runId);
    expect(after.travelled_metres).toBeNull();
    expect(after.direct_metres).toBeNull();
    expect(after.max_speed_hundredths).toBe(1300);
    expect(app.services.cargo.runs.lines(GUILD_A, runId)[0]?.delivered).toBeNull();
  });

  it("applies mixed coal and oil gauges independently in both orders", async () => {
    const amounts = [111, 222];
    let index = 0;
    const { app, runId } = await setup(async () => {
      const cargoAmount = amounts[index] ?? 0;
      index += 1;
      return new Response(JSON.stringify({ output_text: JSON.stringify(reading({ cargoAmount, travelledKm: null, maxSpeedKn: null })) }), { status: 200 });
    }, ["coal", "oil"]);
    const coalBytes = await jpeg({ r: 11, g: 0, b: 0 });
    const oilBytes = await jpeg({ r: 0, g: 0, b: 11 });
    const coal = await upload(app, runId, "cargo_amount", coalBytes, "coal");
    await app.services.cargo.extraction.readPhoto({
      guildId: GUILD_A,
      runId,
      evidenceId: coal.evidenceId,
      ownerUserId: USER_B,
      bytes: coalBytes,
      category: "cargo_amount",
    });
    const oil = await upload(app, runId, "cargo_amount", oilBytes, "oil");
    await app.services.cargo.extraction.readPhoto({
      guildId: GUILD_A,
      runId,
      evidenceId: oil.evidenceId,
      ownerUserId: USER_B,
      bytes: oilBytes,
      category: "cargo_amount",
    });
    const lines = app.services.cargo.runs.lines(GUILD_A, runId);
    expect(lines.find((line) => line.type === "coal")?.delivered).toBe(111);
    expect(lines.find((line) => line.type === "oil")?.delivered).toBe(222);

    index = 0;
    const reverse = await setup(async () => {
      const cargoAmount = amounts[index] ?? 0;
      index += 1;
      return new Response(JSON.stringify({ output_text: JSON.stringify(reading({ cargoAmount, travelledKm: null, maxSpeedKn: null })) }), { status: 200 });
    }, ["coal", "oil"]);
    const oilFirst = await upload(reverse.app, reverse.runId, "cargo_amount", oilBytes, "oil");
    await reverse.app.services.cargo.extraction.readPhoto({
      guildId: GUILD_A,
      runId: reverse.runId,
      evidenceId: oilFirst.evidenceId,
      ownerUserId: USER_B,
      bytes: oilBytes,
      category: "cargo_amount",
    });
    const coalSecond = await upload(reverse.app, reverse.runId, "cargo_amount", coalBytes, "coal");
    await reverse.app.services.cargo.extraction.readPhoto({
      guildId: GUILD_A,
      runId: reverse.runId,
      evidenceId: coalSecond.evidenceId,
      ownerUserId: USER_B,
      bytes: coalBytes,
      category: "cargo_amount",
    });
    const reversed = reverse.app.services.cargo.runs.lines(GUILD_A, reverse.runId);
    expect(reversed.find((line) => line.type === "oil")?.delivered).toBe(111);
    expect(reversed.find((line) => line.type === "coal")?.delivered).toBe(222);
  });

  it("does not apply a mixed gauge upload that has no cargo line", async () => {
    const { app, runId } = await setup(async () => new Response(JSON.stringify({ output_text: JSON.stringify(reading({ cargoAmount: 50 })) }), { status: 200 }), ["coal", "oil"]);
    const bytes = await jpeg({ r: 3, g: 3, b: 3 });
    const uploaded = await upload(app, runId, "cargo_amount", bytes);
    await app.services.cargo.extraction.readPhoto({
      guildId: GUILD_A,
      runId,
      evidenceId: uploaded.evidenceId,
      ownerUserId: USER_B,
      bytes,
      category: "cargo_amount",
    });
    const lines = app.services.cargo.runs.lines(GUILD_A, runId);
    expect(lines.find((line) => line.type === "coal")?.delivered).toBeNull();
    expect(lines.find((line) => line.type === "oil")?.delivered).toBeNull();
  });

  it("does not apply an uncertain AI reading as a trusted value", async () => {
    const { app, runId } = await setup(async () => new Response(JSON.stringify({ output_text: JSON.stringify(reading({ uncertain: true })) }), { status: 200 }));
    const bytes = await jpeg();
    const uploaded = await upload(app, runId, "distance_calculator", bytes);
    await app.services.cargo.extraction.readPhoto({
      guildId: GUILD_A,
      runId,
      evidenceId: uploaded.evidenceId,
      ownerUserId: USER_B,
      bytes,
      category: "distance_calculator",
    });
    expect(app.services.cargo.runs.load(GUILD_A, runId).travelled_metres).toBeNull();
    const view = app.services.cargo.runs.playerView(app.services.cargo.runs.load(GUILD_A, runId)) as { uncertainFields?: string[] };
    expect(view.uncertainFields ?? []).toContain("travelledKm");
  });

  it("physically deletes removed evidence at retention expiry", async () => {
    const { app, runId } = await setup(async () => new Response("{}", { status: 200 }));
    const bytes = await jpeg();
    const uploaded = await upload(app, runId, "departure", bytes);
    const path = (app.sqlite.prepare("SELECT path FROM cargo_evidence WHERE id = ?").get(uploaded.evidenceId) as { path: string }).path;
    app.services.cargo.evidence.remove(GUILD_A, runId, uploaded.evidenceId, owner());
    expect(existsSync(path)).toBe(true);
    app.sqlite.prepare("UPDATE cargo_runs SET started_at = ? WHERE id = ?").run("2020-01-01T00:00:00.000Z", runId);
    app.services.cargo.retention.sweep(new Date("2020-06-01T00:00:00.000Z"));
    expect(existsSync(path)).toBe(false);
  });

  it("honours all three retention schedules", async () => {
    const { app, runId } = await setup(async () => new Response("{}", { status: 200 }));
    const bytes = await jpeg();
    await upload(app, runId, "departure", bytes);
    app.sqlite.prepare("UPDATE cargo_runs SET started_at = ?, submitted_at = ?, closed_at = ?, state = 'cancelled' WHERE id = ?").run(
      "2026-01-01T00:00:00.000Z",
      "2026-01-02T00:00:00.000Z",
      "2026-01-03T00:00:00.000Z",
      runId,
    );
    expect(app.services.cargo.retention.sweep(new Date("2026-03-01T00:00:00.000Z")).purged).toBe(0);
    expect(app.services.cargo.retention.sweep(new Date("2026-04-04T00:00:00.000Z")).purged).toBe(1);

    const second = app.services.cargo.runs.start(GUILD_A, owner(), {
      requestId: "start-retain-120",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: app.services.cargo.settings.listPorts(GUILD_A)[0]!.id,
      toPortId: app.services.cargo.settings.listPorts(GUILD_A)[1]!.id,
      cargo: ["coal"],
    });
    await upload(app, second.run.id, "departure", bytes);
    app.sqlite.prepare("UPDATE cargo_runs SET started_at = ? WHERE id = ?").run("2026-01-01T00:00:00.000Z", second.run.id);
    expect(app.services.cargo.retention.sweep(new Date("2026-04-20T00:00:00.000Z")).purged).toBe(0);
    expect(app.services.cargo.retention.sweep(new Date("2026-05-02T00:00:00.000Z")).purged).toBe(1);
    app.services.cargo.runs.pause(GUILD_A, second.run.id, owner(), "pause-retain-120", app.services.cargo.runs.load(GUILD_A, second.run.id).edit_version);

    const third = app.services.cargo.runs.start(GUILD_A, owner(), {
      requestId: "start-retain-off",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: app.services.cargo.settings.listPorts(GUILD_A)[0]!.id,
      toPortId: app.services.cargo.settings.listPorts(GUILD_A)[1]!.id,
      cargo: ["coal"],
    });
    await upload(app, third.run.id, "departure", bytes);
    writeAccess(app.sqlite, { mode: "off" }, "2026-06-01T00:00:00.000Z");
    expect(app.services.cargo.retention.sweep(new Date("2026-08-01T00:00:00.000Z")).purged).toBe(0);
    expect(app.services.cargo.retention.sweep(new Date("2026-09-01T00:00:00.000Z")).purged).toBe(1);
  });

  it("keeps evidence added after an earlier purge until the next due date", async () => {
    const { app, runId } = await setup(async () => new Response("{}", { status: 200 }));
    const bytes = await jpeg();
    await upload(app, runId, "departure", bytes);
    writeAccess(app.sqlite, { mode: "off" }, "2026-06-01T00:00:00.000Z");
    expect(app.services.cargo.retention.sweep(new Date("2026-09-01T00:00:00.000Z")).purged).toBe(1);
    writeAccess(app.sqlite, { mode: "pilot", guildIds: [GUILD_A] });
    const later = await upload(app, runId, "arrival", bytes);
    const path = app.sqlite.prepare("SELECT path, removed FROM cargo_evidence WHERE id = ?").get(later.evidenceId) as { path: string; removed: number };
    expect(path.removed).toBe(0);
    expect(existsSync(path.path)).toBe(true);
    expect(app.services.cargo.retention.sweep(new Date("2026-09-02T00:00:00.000Z")).purged).toBe(0);
    expect(existsSync(path.path)).toBe(true);
    app.sqlite.prepare("UPDATE cargo_runs SET state = 'cancelled', closed_at = ? WHERE id = ?").run("2026-09-03T00:00:00.000Z", runId);
    expect(app.services.cargo.retention.sweep(new Date("2026-12-03T00:00:00.000Z")).purged).toBe(1);
    expect(existsSync(path.path)).toBe(false);
  });

  it("removes photos added after purge while the original schedule is still due", async () => {
    const { app, runId } = await setup(async () => new Response("{}", { status: 200 }));
    const bytes = await jpeg();
    await upload(app, runId, "departure", bytes);
    app.sqlite.prepare("UPDATE cargo_runs SET started_at = ? WHERE id = ?").run("2020-01-01T00:00:00.000Z", runId);
    expect(app.services.cargo.retention.sweep(new Date("2020-06-01T00:00:00.000Z")).purged).toBe(1);
    const later = await upload(app, runId, "arrival", bytes);
    const path = (app.sqlite.prepare("SELECT path FROM cargo_evidence WHERE id = ?").get(later.evidenceId) as { path: string }).path;
    expect(existsSync(path)).toBe(true);
    expect(app.services.cargo.retention.sweep(new Date("2020-06-02T00:00:00.000Z")).purged).toBe(1);
    expect(existsSync(path)).toBe(false);
  });

  it("keeps photos on a submitted open voyage after 200 days", async () => {
    const { app, runId } = await setup(async () => new Response("{}", { status: 200 }));
    const bytes = await jpeg();
    await upload(app, runId, "departure", bytes);
    let run = app.services.cargo.runs.load(GUILD_A, runId);
    app.services.cargo.runs.finish(GUILD_A, runId, owner(), "finish-retain-200", run.edit_version);
    run = app.services.cargo.runs.load(GUILD_A, runId);
    app.services.cargo.runs.draft(GUILD_A, runId, owner(), {
      requestId: "draft-retain-200",
      expectedEditVersion: run.edit_version,
      travelledMetres: 37_400,
      maxSpeedHundredths: 1_410,
      lines: [{ type: "coal", loaded: 10, delivered: 10, lost: 0 }],
    });
    run = app.services.cargo.runs.load(GUILD_A, runId);
    await app.services.cargo.runs.submit(GUILD_A, runId, owner(), "submit-retain-200", run.edit_version, "This voyage followed the cargo rules", []);
    const path = (app.sqlite.prepare("SELECT path FROM cargo_evidence WHERE run_id = ? AND removed = 0").get(runId) as { path: string }).path;
    app.sqlite.prepare("UPDATE cargo_runs SET started_at = ?, submitted_at = ? WHERE id = ?").run("2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z", runId);
    expect(app.services.cargo.retention.sweep(new Date("2026-07-20T00:00:00.000Z")).purged).toBe(0);
    expect(existsSync(path)).toBe(true);
  });

  it("refuses payment when the calculator file is corrupt", async () => {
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
    const dir = join(evidenceRoot(harness.app.sqlite.name), GUILD_A, runId);
    mkdirSync(dir, { recursive: true });
    const path = join(dir, "corrupt.jpg");
    writeFileSync(path, Buffer.from("not-an-image"));
    harness.app.sqlite
      .prepare(
        `INSERT INTO cargo_evidence (
          guild_id, id, run_id, path, thumb_path, source_hash, byte_size, width, height, category, cargo_type, uploader_user_id,
          finding_id, evidence_request_id, reviewer_only, resized, removed, reading_status, reading_attempts, purge_at, created_at
        ) VALUES (?, 'evcorrupt0123456789abcdef01', ?, ?, NULL, 'hash', 12, 10, 10, 'distance_calculator', NULL, ?, NULL, NULL, 0, 0, 0, 'none', 0, NULL, ?)`,
      )
      .run(GUILD_A, runId, path, USER_B, new Date().toISOString());
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/submit`, {
      requestId: crypto.randomUUID(),
      expectedEditVersion: run.edit_version,
      statement: "This voyage followed the cargo rules",
      declarations: [],
    });
    const finding = harness.app.sqlite.prepare("SELECT status FROM cargo_findings WHERE run_id = ? AND rule_id = 'calculator_missing'").get(runId) as { status: string } | undefined;
    expect(finding?.status).toBe("open");
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    const approve = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      quoteHash: harness.app.services.cargo.runs.quoteHash(run),
    });
    expect(approve.status).toBe(409);
    expect(harness.app.services.cargo.runs.load(GUILD_A, runId).state).toBe("submitted");
  });

  it("returns server-confirmed consent and records withdrawal", async () => {
    const harness = await createCargoHarness();
    harnesses.push(harness);
    const before = await harness.call("player", "GET", `/v1/guilds/${GUILD_A}/cargo/me`);
    expect((before.body.consent as { accepted: boolean }).accepted).toBe(false);
    const accepted = await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/consent`, {});
    expect(accepted.status).toBe(200);
    expect((accepted.body as { accepted: boolean }).accepted).toBe(true);
    const withdrawn = await harness.call("player", "DELETE", `/v1/guilds/${GUILD_A}/cargo/consent`);
    expect((withdrawn.body as { accepted: boolean }).accepted).toBe(false);
  });

  it("does not put provider secrets or responses in API payloads", async () => {
    const harness = await createCargoHarness();
    harnesses.push(harness);
    const me = await harness.call("player", "GET", `/v1/guilds/${GUILD_A}/cargo/me`);
    const text = JSON.stringify(me.body);
    expect(text).not.toContain("OPENAI_API_KEY");
    expect(text).not.toContain("sk-");
    expect(text).not.toContain("output_text");
  });

  it("rejects an empty calculator image during preparation", async () => {
    await expect(prepareEvidenceImage(Buffer.alloc(0))).rejects.toThrow();
  });

  it("sends Retry-After when the upload queue is full", async () => {
    const { createImageQueue } = await import("../src/cargo/image-queue.js");
    const queue = createImageQueue();
    const held = [];
    for (let i = 0; i < 3; i += 1) held.push(await queue.acquire("upload"));
    const waiters = Array.from({ length: 20 }, () => queue.acquire("upload"));
    await Promise.resolve();
    try {
      await queue.acquire("upload");
      throw new Error("expected queue rejection");
    } catch (error) {
      expect(error).toMatchObject({ status: 503, details: { retryAfter: 1 } });
    }
    const pending = [...waiters];
    for (const release of held) release();
    while (pending.length > 0) {
      const next = await pending.shift();
      next?.();
    }
  });
});
