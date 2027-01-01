import { afterEach, describe, expect, it } from "vitest";
import { GUILD_A, USER_B, plantEvidenceFile, plantRequiredPhotos } from "./helpers.js";
import { REVIEWER, createCargoHarness } from "./cargo-harness.js";

const harnesses: Awaited<ReturnType<typeof createCargoHarness>>[] = [];

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.close();
});

async function setup() {
  const harness = await createCargoHarness();
  harnesses.push(harness);
  return harness;
}

async function start(harness: Awaited<ReturnType<typeof createCargoHarness>>) {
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
  return (started.body.run as { id: string }).id;
}

async function payable(harness: Awaited<ReturnType<typeof createCargoHarness>>, runId: string) {
  let run = harness.app.services.cargo.runs.load(GUILD_A, runId);
  expect((await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/finish`, { requestId: crypto.randomUUID(), expectedEditVersion: run.edit_version })).status).toBe(200);
  run = harness.app.services.cargo.runs.load(GUILD_A, runId);
  expect(
    (
      await harness.call("player", "PATCH", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/draft`, {
        requestId: crypto.randomUUID(),
        expectedEditVersion: run.edit_version,
        travelledMetres: 37_400,
        maxSpeedHundredths: 1_410,
        lines: [{ type: "coal", loaded: 150_262, delivered: 150_262, lost: 0 }],
      })
    ).status,
  ).toBe(200);
  run = harness.app.services.cargo.runs.load(GUILD_A, runId);
  expect(
    (
      await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/submit`, {
        requestId: crypto.randomUUID(),
        expectedEditVersion: run.edit_version,
        statement: "This voyage followed the cargo rules",
        declarations: [],
      })
    ).status,
  ).toBe(200);
  run = harness.app.services.cargo.runs.load(GUILD_A, runId);
  await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/verify-attendance`, {
    requestId: crypto.randomUUID(),
    expectedVersion: run.version,
    how: "Checked the recording",
  });
  harness.app.sqlite
    .prepare(
      `INSERT INTO cargo_evidence (
        guild_id, id, run_id, path, thumb_path, source_hash, byte_size, width, height, category, uploader_user_id,
        finding_id, evidence_request_id, reviewer_only, resized, removed, reading_status, reading_attempts, purge_at, created_at
      ) VALUES (?, ?, ?, ?, 'y', 'hash', 10, 10, 10, 'distance_calculator', ?, NULL, NULL, 0, 0, 0, 'none', 0, NULL, ?)`,
    )
    .run(GUILD_A, `ev${runId.slice(1, 25)}`, runId, plantEvidenceFile(harness.app.dir, `${runId}-calc.png`), USER_B, new Date().toISOString());
  plantRequiredPhotos(harness.app.sqlite, harness.app.dir, GUILD_A, runId, USER_B);
  await harness.app.services.cargo.evidence.validateCalculator(GUILD_A, runId);
  return harness.app.services.cargo.runs.refreshDerived(GUILD_A, runId);
}

describe("reviewer decision view", () => {
  it("exposes reviewer decision metadata without leaking it onto the player view", async () => {
    const harness = await setup();
    const runId = await start(harness);
    const ready = await payable(harness, runId);
    const reviewerReady = harness.app.services.cargo.runs.reviewerView(ready) as {
      attendanceVerificationRequired?: boolean;
      overdue?: boolean;
      quoteHash?: string | null;
    };
    expect(typeof reviewerReady.attendanceVerificationRequired).toBe("boolean");
    expect(harness.app.services.cargo.runs.load(GUILD_A, runId).attendance_verified_at).toBeTruthy();
    expect(reviewerReady.overdue).toBe(false);
    expect(reviewerReady.quoteHash).toBeTruthy();
    const readings = (reviewerReady as { readings?: Array<{ field: string; evidenceId?: string | null; source: string }> }).readings ?? [];
    const scanned = readings.find((reading) => reading.source === "ai" && reading.evidenceId);
    if (scanned) {
      expect(scanned.evidenceId).toMatch(/^ev/);
    }
    const playerReadings = (harness.app.services.cargo.runs.playerView(ready) as { readings?: unknown }).readings;
    expect(playerReadings).toBeUndefined();

    const denied = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/deny`, {
      requestId: crypto.randomUUID(),
      expectedVersion: harness.app.services.cargo.runs.load(GUILD_A, runId).version,
      reason: "Confirmed exception during review.",
    });
    expect(denied.status).toBe(200);

    const reviewer = harness.app.services.cargo.runs.reviewerView(harness.app.services.cargo.runs.load(GUILD_A, runId)) as {
      decisionReason?: string | null;
      decisionActorUserId?: string | null;
      decisionActorName?: string | null;
      notes?: unknown;
    };
    const player = harness.app.services.cargo.runs.playerView(harness.app.services.cargo.runs.load(GUILD_A, runId)) as {
      decisionReason?: string | null;
      decisionActorName?: string | null;
      notes?: unknown;
      findings?: unknown;
    };
    expect(reviewer.decisionReason).toBe("Confirmed exception during review.");
    expect(reviewer.decisionActorUserId).toBe(REVIEWER);
    expect(reviewer.decisionActorName).toBeTruthy();
    expect(player.decisionReason ?? null).toBeNull();
    expect(player.decisionActorName).toBeUndefined();
    expect(player.notes).toBeUndefined();
    expect(player.findings).toBeUndefined();
    expect(JSON.stringify(player)).not.toContain("internal");
  });

  it("keeps confirming a finding from denying payment and still requires a player-facing reason", async () => {
    const harness = await setup();
    const runId = await start(harness);
    await payable(harness, runId);
    const raised = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/findings`, {
      requestId: crypto.randomUUID(),
      expectedVersion: harness.app.services.cargo.runs.load(GUILD_A, runId).version,
      ruleId: "component_mods",
      note: "Check the deck.",
    });
    expect(raised.status).toBe(200);
    const finding = (harness.app.services.cargo.runs.reviewerView(harness.app.services.cargo.runs.load(GUILD_A, runId)).findings as { id: string; ruleId: string }[]).find(
      (item) => item.ruleId === "component_mods",
    )!;
    const confirmed = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/findings/${finding.id}/confirm`, {
      requestId: crypto.randomUUID(),
      expectedVersion: harness.app.services.cargo.runs.load(GUILD_A, runId).version,
      reason: "Seen on the loading photo.",
    });
    expect(confirmed.status).toBe(200);
    expect(harness.app.services.cargo.runs.load(GUILD_A, runId).state).toBe("submitted");
    const empty = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/deny`, {
      requestId: crypto.randomUUID(),
      expectedVersion: harness.app.services.cargo.runs.load(GUILD_A, runId).version,
      reason: "   ",
    });
    expect(empty.status).toBe(422);
    expect(harness.app.services.cargo.runs.load(GUILD_A, runId).state).toBe("submitted");
  });
});
