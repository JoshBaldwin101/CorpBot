import { afterEach, describe, expect, it } from "vitest";
import sharp from "sharp";
import { createCargoHarness } from "./cargo-harness.js";
import { GUILD_A, USER_B } from "./helpers.js";

const harnesses: Awaited<ReturnType<typeof createCargoHarness>>[] = [];
const owner = { userId: USER_B, username: "Bea", capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: false } };

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.close();
});

async function jpeg(color = { r: 20, g: 40, b: 60 }): Promise<Buffer> {
  return sharp({ create: { width: 16, height: 16, channels: 3, background: color } }).jpeg().toBuffer();
}

async function start(harness: Awaited<ReturnType<typeof createCargoHarness>>) {
  const started = await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs`, {
    requestId: `start-${Math.random().toString(16).slice(2, 10)}`,
    vesselName: "Kestrel",
    propulsion: "steam",
    registrationStatus: "registered",
    fromPortId: harness.from.id,
    toPortId: harness.to.id,
    cargo: ["coal"],
  });
  return (started.body.run as { id: string }).id;
}

describe("cargo evidence recategorize", () => {
  it("reassigns an existing photo without a second upload", async () => {
    const harness = await createCargoHarness();
    harnesses.push(harness);
    const runId = await start(harness);
    const uploaded = await harness.app.services.cargo.evidence.upload(GUILD_A, runId, owner, {
      requestId: "upload-reassign-1",
      category: "before_loading",
      bytes: await jpeg(),
    });
    const moved = await harness.call("player", "PATCH", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/evidence/${uploaded.evidenceId}`, {
      requestId: "reassign-1",
      category: "during_voyage",
    });
    expect(moved.status).toBe(200);
    expect(moved.body.category).toBe("during_voyage");
    const view = await harness.call("player", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`);
    const evidence = (view.body.run as { evidence: Array<{ id: string; category: string }> }).evidence;
    expect(evidence).toHaveLength(1);
    expect(evidence[0]?.category).toBe("during_voyage");
  });

  it("clears scan state when a calculator photo is recategorized", async () => {
    const harness = await createCargoHarness();
    harnesses.push(harness);
    const runId = await start(harness);
    const uploaded = await harness.app.services.cargo.evidence.upload(GUILD_A, runId, owner, {
      requestId: "upload-scan-1",
      category: "distance_calculator",
      bytes: await jpeg({ r: 80, g: 20, b: 20 }),
    });
    const moved = await harness.call("player", "PATCH", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/evidence/${uploaded.evidenceId}`, {
      requestId: "reassign-scan-1",
      category: "arrival",
    });
    expect(moved.status).toBe(200);
    const photo = harness.app.sqlite.prepare("SELECT category, reading_status FROM cargo_evidence WHERE id = ?").get(uploaded.evidenceId) as {
      category: string;
      reading_status: string;
    };
    expect(photo.category).toBe("arrival");
    expect(photo.reading_status).toBe("none");
  });

  it("refuses recategorize after submission", async () => {
    const harness = await createCargoHarness();
    harnesses.push(harness);
    const runId = await start(harness);
    const uploaded = await harness.app.services.cargo.evidence.upload(GUILD_A, runId, owner, {
      requestId: "upload-lock-1",
      category: "before_loading",
      bytes: await jpeg({ r: 10, g: 80, b: 10 }),
    });
    const view = await harness.call("player", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`);
    await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/finish`, {
      requestId: "finish-lock-1",
      expectedEditVersion: (view.body.run as { editVersion: number }).editVersion,
    });
    const finished = await harness.call("player", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`);
    const drafted = await harness.call("player", "PATCH", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/draft`, {
      requestId: "draft-lock-1",
      expectedEditVersion: (finished.body.run as { editVersion: number }).editVersion,
      travelledMetres: 37400,
      maxSpeedHundredths: 1410,
      lines: [{ type: "coal", loaded: 150262, delivered: 150262, lost: 0 }],
    });
    expect(drafted.status).toBe(200);
    const submitted = await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/submit`, {
      requestId: "submit-lock-1",
      expectedEditVersion: drafted.body.editVersion as number,
      statement: "This voyage followed the cargo rules",
      declarations: [],
    });
    expect(submitted.status).toBe(200);
    const refused = await harness.call("player", "PATCH", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/evidence/${uploaded.evidenceId}`, {
      requestId: "reassign-lock-1",
      category: "arrival",
    });
    expect(refused.status).toBe(422);
  });
});
