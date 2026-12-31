import { afterEach, describe, expect, it } from "vitest";
import { GUILD_A, USER_A, USER_B, plantRequiredPhotos } from "./helpers.js";
import { ADMIN, MANAGE, REVIEWER, createCargoHarness } from "./cargo-harness.js";
import { cargoVoyageUrl } from "../src/cargo/voyage-url.js";
import { commandDefinitions } from "../src/bot/definitions.js";
import { canConfigureServer, executeSlash } from "../src/bot/execute.js";
import { prepareEvidenceImage } from "../src/cargo/evidence-store.js";
import { readDiscordAttachment } from "../src/bot/attachments.js";
import sharp from "sharp";

const harnesses: Awaited<ReturnType<typeof createCargoHarness>>[] = [];

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.close();
});

async function setup() {
  const harness = await createCargoHarness();
  harnesses.push(harness);
  return harness;
}

async function submittedPilot(harness: Awaited<ReturnType<typeof createCargoHarness>>) {
  const started = await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs`, {
    requestId: crypto.randomUUID(),
    vesselName: "The Executor",
    propulsion: "steam",
    registrationStatus: "registered",
    fromPortId: harness.from.id,
    toPortId: harness.to.id,
    cargo: ["coal"],
  });
  const runId = (started.body.run as { id: string }).id;
  let run = harness.app.services.cargo.runs.load(GUILD_A, runId);
  await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/finish`, {
    requestId: crypto.randomUUID(),
    expectedEditVersion: run.edit_version,
  });
  run = harness.app.services.cargo.runs.load(GUILD_A, runId);
  await harness.call("player", "PATCH", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/draft`, {
    requestId: crypto.randomUUID(),
    expectedEditVersion: run.edit_version,
    travelledMetres: 37_400,
    directMetres: 22_500,
    maxSpeedHundredths: 1_410,
    lines: [{ type: "coal", loaded: 150_262, delivered: 150_262, lost: 0 }],
  });
  run = harness.app.services.cargo.runs.load(GUILD_A, runId);
  await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/submit`, {
    requestId: crypto.randomUUID(),
    expectedEditVersion: run.edit_version,
    statement: "This voyage followed the cargo rules",
    declarations: [],
  });
  plantRequiredPhotos(harness.app.sqlite, harness.app.dir, GUILD_A, runId, USER_B);
  await harness.app.services.cargo.evidence.validateCalculator(GUILD_A, runId);
  run = harness.app.services.cargo.runs.load(GUILD_A, runId);
  await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/verify-attendance`, {
    requestId: crypto.randomUUID(),
    expectedVersion: run.version,
    how: "Checked the recording",
  });
  return harness.app.services.cargo.runs.refreshDerived(GUILD_A, runId);
}

describe("pilot cargo corrections", () => {
  it("keeps the 605 payout when only departure is corrected", async () => {
    const harness = await setup();
    const run = await submittedPilot(harness);
    expect(run.payout).toBe(605);
    harness.app.sqlite.prepare("UPDATE cargo_runs SET departure = 'unknown', departure_source = NULL WHERE id = ?").run(run.id);
    const unknown = harness.app.services.cargo.runs.load(GUILD_A, run.id);
    const corrected = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${run.id}/correct`, {
      requestId: crypto.randomUUID(),
      expectedVersion: unknown.version,
      departure: "yes",
    });
    expect(corrected.status).toBe(200);
    const after = harness.app.services.cargo.runs.load(GUILD_A, run.id);
    expect(after.travelled_metres).toBe(37_400);
    expect(after.direct_metres).toBe(22_500);
    expect(after.max_speed_hundredths).toBe(1_410);
    expect(after.payout).toBe(605);
    expect(after.departure).toBe("yes");
    const reviewerReadings = harness.app.sqlite
      .prepare("SELECT field FROM cargo_readings WHERE run_id = ? AND source = 'reviewer'")
      .all(run.id) as { field: string }[];
    expect(reviewerReadings).toEqual([]);
    const view = await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${run.id}`);
    expect((view.body.run as { queue?: string }).queue).toBe("review");
  });

  it("preserves unrelated measurements when one field is corrected, including zero", async () => {
    const harness = await setup();
    const run = await submittedPilot(harness);
    const corrected = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${run.id}/correct`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      maxSpeedHundredths: 0,
    });
    expect(corrected.status).toBe(200);
    const afterZero = harness.app.services.cargo.runs.load(GUILD_A, run.id);
    expect(afterZero.max_speed_hundredths).toBe(0);
    expect(afterZero.travelled_metres).toBe(37_400);
    const raised = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${run.id}/correct`, {
      requestId: crypto.randomUUID(),
      expectedVersion: afterZero.version,
      maxSpeedHundredths: 1_600,
    });
    expect(raised.status).toBe(200);
    const after = harness.app.services.cargo.runs.load(GUILD_A, run.id);
    expect(after.max_speed_hundredths).toBe(1_600);
    expect(after.travelled_metres).toBe(37_400);
    expect(after.direct_metres).toBe(22_500);
    const line = harness.app.sqlite.prepare("SELECT delivered FROM cargo_lines WHERE run_id = ?").get(run.id) as { delivered: number };
    expect(line.delivered).toBe(150_262);
    expect(after.payout).not.toBe(605);
  });
});

describe("cargo reviewer permissions", () => {
  it("lets an owner and an Administrator review without a reviewer role, and still blocks self-review", async () => {
    const harness = await setup();
    const run = await submittedPilot(harness);
    const ownerView = await harness.call("owner", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${run.id}`);
    expect(ownerView.status).toBe(200);
    expect(ownerView.body.view).toBe("reviewer");
    const adminView = await harness.call("admin", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${run.id}`);
    expect(adminView.body.view).toBe("reviewer");
    expect((await harness.call("manage", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${run.id}`)).status).toBe(403);
    const me = await harness.call("admin", "GET", `/v1/guilds/${GUILD_A}/cargo/me`);
    expect((me.body.capabilities as { reviewer: boolean }).reviewer).toBe(true);
    expect((me.body as { reviewCount: number }).reviewCount).toBeGreaterThan(0);

    const own = await harness.call("admin", "POST", `/v1/guilds/${GUILD_A}/cargo/runs`, {
      requestId: crypto.randomUUID(),
      vesselName: "Admin ship",
      propulsion: "diesel",
      registrationStatus: "registered",
      fromPortId: harness.from.id,
      toPortId: harness.to.id,
      cargo: ["coal"],
    });
    const ownId = (own.body.run as { id: string }).id;
    expect((await harness.call("admin", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${ownId}`)).body.view).toBe("player");
    const ownRun = harness.app.services.cargo.runs.load(GUILD_A, ownId);
    expect(
      (
        await harness.call("admin", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${ownId}/notes`, {
          requestId: crypto.randomUUID(),
          expectedVersion: ownRun.version,
          text: "no",
        })
      ).status,
    ).toBe(403);
    void ADMIN;
    void MANAGE;
    void REVIEWER;
    void USER_A;
    void USER_B;
  });
});

describe("setup permissions and cargo links", () => {
  it("hides /setup from ordinary members and refuses execution without Administrator", () => {
    const setup = commandDefinitions.find((command) => command.name === "setup");
    expect(setup?.default_member_permissions).toBe("8");
    expect(canConfigureServer({ userId: "1", guildOwnerId: "1" })).toBe(true);
    expect(canConfigureServer({ userId: "2", memberPermissions: 0x8n })).toBe(true);
    expect(canConfigureServer({ userId: "3", memberPermissions: 0x20n })).toBe(false);
  });

  it("builds a fully qualified cargo voyage URL", () => {
    expect(cargoVoyageUrl("https://corpbot.app/", GUILD_A, "v0123456789abcdef01234567")).toBe(
      `https://corpbot.app/app/${GUILD_A}/cargo/v0123456789abcdef01234567`,
    );
  });

  it("refuses /setup for an ordinary member at execution time", async () => {
    const { tempApp, primeWork, person } = await import("./helpers.js");
    const app = tempApp();
    primeWork(app.services, GUILD_A, 10);
    expect(
      executeSlash(app.services, {
        name: "setup",
        guildId: GUILD_A,
        user: person(USER_B, "bea"),
        options: {},
        idempotencyKey: "setup-denied",
        origin: "https://corpbot.app",
        memberPermissions: 0n,
      }),
    ).toBe("The server owner or an Administrator has to open settings.");
    app.close();
  });
});

describe("attachment validation", () => {
  it("rejects archives, executables and oversized declared downloads", async () => {
    await expect(prepareEvidenceImage(Buffer.from("MZ executable"))).rejects.toThrow(/photo/i);
    await expect(prepareEvidenceImage(Buffer.from("PK\u0003\u0004 zip"))).rejects.toThrow(/photo/i);
    const original = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(new Uint8Array(8), {
        status: 200,
        headers: { "content-length": "4", "content-type": "image/jpeg" },
      });
    await expect(readDiscordAttachment({ url: "https://cdn.discordapp.com/attachments/1/2/a.jpg", size: 4 })).rejects.toThrow();
    globalThis.fetch = original;
  });

  it("strips metadata from stored cargo photos and keeps screenshot detail", async () => {
    const jpeg = await sharp({ create: { width: 80, height: 40, channels: 3, background: "#224466" } })
      .jpeg()
      .withMetadata({ exif: { IFD0: { ImageDescription: "SECRET-GPS" } } })
      .toBuffer();
    const stored = await prepareEvidenceImage(jpeg);
    const meta = await sharp(stored.bytes).metadata();
    expect(meta.exif).toBeUndefined();
    expect(stored.width).toBe(80);
    expect(stored.height).toBe(40);
  });
});

