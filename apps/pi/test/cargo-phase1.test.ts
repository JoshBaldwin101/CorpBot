import { afterEach, describe, expect, it } from "vitest";
import { GUILD_A, USER_B, plantEvidenceFile, plantRequiredPhotos, walletBalance } from "./helpers.js";
import { ADMIN, REVIEWER, createCargoHarness } from "./cargo-harness.js";

const harnesses: Awaited<ReturnType<typeof createCargoHarness>>[] = [];

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.close();
});

async function setup() {
  const harness = await createCargoHarness();
  harnesses.push(harness);
  return harness;
}

async function startVoyage(harness: Awaited<ReturnType<typeof createCargoHarness>>, requestId = "start-phase1") {
  const started = await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs`, {
    requestId,
    vesselName: "Kestrel",
    propulsion: "steam",
    registrationStatus: "registered",
    fromPortId: harness.from.id,
    toPortId: harness.to.id,
    cargo: ["coal"],
  });
  expect(started.status).toBe(200);
  return (started.body.run as { id: string; editVersion: number; version: number }).id;
}

async function finishAndSubmit(harness: Awaited<ReturnType<typeof createCargoHarness>>, runId: string) {
  let run = harness.app.services.cargo.runs.load(GUILD_A, runId);
  expect((await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/finish`, { requestId: "finish-phase1", expectedEditVersion: run.edit_version })).status).toBe(200);
  run = harness.app.services.cargo.runs.load(GUILD_A, runId);
  expect(
    (
      await harness.call("player", "PATCH", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/draft`, {
        requestId: "draft-phase1",
        expectedEditVersion: run.edit_version,
        travelledMetres: 37_400,
        directMetres: 30_000,
        maxSpeedHundredths: 1_410,
        lines: [{ type: "coal", loaded: 150_262, delivered: 150_262, lost: 0 }],
      })
    ).status,
  ).toBe(200);
  run = harness.app.services.cargo.runs.load(GUILD_A, runId);
  expect(
    (
      await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/submit`, {
        requestId: "submit-phase1",
        expectedEditVersion: run.edit_version,
        statement: "This voyage followed the cargo rules",
        declarations: [],
      })
    ).status,
  ).toBe(200);
  run = harness.app.services.cargo.runs.load(GUILD_A, runId);
  expect((await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/verify-attendance`, { requestId: "verify-phase1", expectedVersion: run.version, how: "Checked the recording" })).status).toBe(200);
  harness.app.sqlite
    .prepare(
      `INSERT INTO cargo_evidence (
        guild_id, id, run_id, path, thumb_path, source_hash, byte_size, width, height, category, uploader_user_id,
        finding_id, evidence_request_id, reviewer_only, resized, removed, reading_status, reading_attempts, purge_at, created_at
      ) VALUES (?, 'ev0123456789abcdef01234567', ?, ?, 'y', 'hash', 10, 10, 10, 'distance_calculator', ?, NULL, NULL, 0, 0, 0, 'none', 0, NULL, ?)`,
    )
    .run(GUILD_A, runId, plantEvidenceFile(harness.app.dir, `${runId}-calc.png`), USER_B, new Date().toISOString());
  plantRequiredPhotos(harness.app.sqlite, harness.app.dir, GUILD_A, runId, USER_B);
  await harness.app.services.cargo.evidence.validateCalculator(GUILD_A, runId);
  return harness.app.services.cargo.runs.refreshDerived(GUILD_A, runId);
}

describe("cargo phase 1", () => {
  it("accepts UUID request IDs for pause, draft and submit at version 1", async () => {
    const harness = await setup();
    const runId = await startVoyage(harness);
    let run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    expect(run.edit_version).toBe(1);
    expect((await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/pause`, { requestId: "pause-1", expectedEditVersion: 1 })).status).toBe(422);
    expect((await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/pause`, { requestId: crypto.randomUUID(), expectedEditVersion: 1 })).status).toBe(200);
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    expect((await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/resume`, { requestId: crypto.randomUUID(), expectedEditVersion: run.edit_version })).status).toBe(200);
    const payable = await finishAndSubmit(harness, runId);
    expect(payable.payout).toBe(605);
    expect(harness.app.services.cargo.runs.placement(payable)).toBe("review");
  });

  it("keeps a dismissed over-capacity finding dismissed when values are unchanged, then pays", async () => {
    const harness = await setup();
    const runId = await startVoyage(harness, "start-capacity");
    let run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    harness.app.services.cargo.runs.finish(GUILD_A, runId, { userId: USER_B, username: "Bea", capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: false } }, "finish-capacity", run.edit_version);
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    harness.app.services.cargo.runs.draft(GUILD_A, runId, { userId: USER_B, username: "Bea", capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: false } }, {
      requestId: "draft-capacity",
      expectedEditVersion: run.edit_version,
      travelledMetres: 37_400,
      maxSpeedHundredths: 1_410,
      lines: [{ type: "coal", loaded: 200_001, delivered: 200_001, lost: 0 }],
    });
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    await harness.app.services.cargo.runs.submit(GUILD_A, runId, { userId: USER_B, username: "Bea", capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: false } }, "submit-capacity", run.edit_version, "This voyage followed the cargo rules", []);
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    harness.app.services.cargo.review.verifyAttendance(GUILD_A, runId, { userId: REVIEWER, username: "Rae", capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: true } }, run.version, "Checked");
    harness.app.sqlite
      .prepare(
        `INSERT INTO cargo_evidence (
          guild_id, id, run_id, path, thumb_path, source_hash, byte_size, width, height, category, uploader_user_id,
          finding_id, evidence_request_id, reviewer_only, resized, removed, reading_status, reading_attempts, purge_at, created_at
        ) VALUES (?, 'evcapacity0123456789abcdef', ?, ?, 'y', 'hash', 10, 10, 10, 'distance_calculator', ?, NULL, NULL, 0, 0, 0, 'none', 0, NULL, ?)`,
      )
      .run(GUILD_A, runId, plantEvidenceFile(harness.app.dir, "cap.png"), USER_B, new Date().toISOString());
    plantRequiredPhotos(harness.app.sqlite, harness.app.dir, GUILD_A, runId, USER_B);
    await harness.app.services.cargo.evidence.validateCalculator(GUILD_A, runId);
    run = harness.app.services.cargo.runs.refreshDerived(GUILD_A, runId);
    const finding = harness.app.sqlite.prepare("SELECT id FROM cargo_findings WHERE run_id = ? AND rule_id = 'over_capacity'").get(runId) as { id: string };
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    expect((await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/findings/${finding.id}/dismiss`, { requestId: "dismiss-capacity", expectedVersion: run.version, reason: "Split across a barge" })).status).toBe(200);
    run = harness.app.services.cargo.runs.refreshDerived(GUILD_A, runId);
    expect(harness.app.sqlite.prepare("SELECT status FROM cargo_findings WHERE id = ?").get(finding.id)).toEqual({ status: "dismissed" });
    expect(harness.app.services.cargo.runs.placement(run)).toBe("review");
    const quote = harness.app.services.cargo.runs.quoteHash(run);
    const paid = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, { requestId: "approve-capacity", expectedVersion: run.version, quoteHash: quote });
    expect(paid.status).toBe(200);
  });

  it("refuses reviewer mutations on a paid voyage and reverses the original ledger amount", async () => {
    const harness = await setup();
    const runId = await startVoyage(harness, "start-paid");
    const run = await finishAndSubmit(harness, runId);
    const quote = harness.app.services.cargo.runs.quoteHash(run);
    expect((await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, { requestId: "approve-paid01", expectedVersion: run.version, quoteHash: quote })).status).toBe(200);
    const paid = harness.app.services.cargo.runs.load(GUILD_A, runId);
    expect(paid.payout).toBe(605);
    expect((await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/distance-bonus`, { requestId: "bonus-paid01", expectedVersion: paid.version, remove: true, reason: "Too late" })).status).toBe(409);
    expect(harness.app.services.cargo.runs.load(GUILD_A, runId).payout).toBe(605);
    const preview = await harness.call("admin", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/reversal`);
    expect(preview.status).toBe(200);
    expect(preview.body.amount).toBe(605);
    const reversed = await harness.call("admin", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/reverse`, {
      requestId: "reverse-paid1",
      expectedVersion: harness.app.services.cargo.runs.load(GUILD_A, runId).version,
      balance: preview.body.balance,
      reason: "Paid in error",
    });
    expect(reversed.status).toBe(200);
    expect(walletBalance(harness.app.sqlite, GUILD_A, USER_B)).toBe(0);
  });

  it("removes the distance bonus when nav assist is confirmed and still pays", async () => {
    const harness = await setup();
    const runId = await startVoyage(harness, "start-navassist");
    const run = await finishAndSubmit(harness, runId);
    expect((await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/findings`, { requestId: "raise-nav01", expectedVersion: run.version, ruleId: "nav_assist", note: "RDF used" })).status).toBe(200);
    let current = harness.app.services.cargo.runs.load(GUILD_A, runId);
    const finding = harness.app.sqlite.prepare("SELECT id FROM cargo_findings WHERE run_id = ? AND rule_id = 'nav_assist'").get(runId) as { id: string };
    expect((await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/findings/${finding.id}/confirm`, { requestId: "confirm-nav1", expectedVersion: current.version, reason: "Confirmed on stream" })).status).toBe(200);
    current = harness.app.services.cargo.runs.load(GUILD_A, runId);
    expect(current.payout).toBe(579);
    expect(harness.app.services.cargo.runs.placement(current)).toBe("review");
  });

  it("does not overwrite the payee Discord name on approval", async () => {
    const harness = await setup();
    const runId = await startVoyage(harness, "start-names");
    const run = await finishAndSubmit(harness, runId);
    const quote = harness.app.services.cargo.runs.quoteHash(run);
    expect((await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, { requestId: "approve-names1", expectedVersion: run.version, quoteHash: quote })).status).toBe(200);
    expect(harness.app.sqlite.prepare("SELECT username, global_name FROM discord_users WHERE user_id = ?").get(USER_B)).toEqual({ username: "Bea", global_name: "Bea" });
  });

  it("replays approval after the reviewer role is removed", async () => {
    const harness = await setup();
    const runId = await startVoyage(harness, "start-replay");
    const run = await finishAndSubmit(harness, runId);
    const quote = harness.app.services.cargo.runs.quoteHash(run);
    const first = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, { requestId: "approve-replay1", expectedVersion: run.version, quoteHash: quote });
    expect(first.status).toBe(200);
    harness.roles.set(REVIEWER, { owner: false, administrator: false, manageGuild: false, reviewer: false });
    const replay = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, { requestId: "approve-replay1", expectedVersion: run.version, quoteHash: quote });
    expect(replay.status).toBe(200);
    expect(replay.body.transactionId).toBe(first.body.transactionId);
    expect(walletBalance(harness.app.sqlite, GUILD_A, USER_B)).toBe(605);
  });

  it("lets an Administrator without the reviewer role open a closed voyage", async () => {
    const harness = await setup();
    const runId = await startVoyage(harness, "start-adminview");
    const run = await finishAndSubmit(harness, runId);
    const quote = harness.app.services.cargo.runs.quoteHash(run);
    expect((await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, { requestId: "approve-admin1", expectedVersion: run.version, quoteHash: quote })).status).toBe(200);
    const view = await harness.call("admin", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`);
    expect(view.status).toBe(200);
    expect(view.body.view).toBe("admin");
    expect((view.body.run as { findings?: { internalNote?: unknown }[] }).findings?.every((finding) => finding.internalNote === undefined)).toBe(true);
    expect(view.body.run).toHaveProperty("events");
    expect(view.body.run).toHaveProperty("readings");
    void ADMIN;
  });

  it("refuses approval when the calculator file is missing and leaves the voyage flagged", async () => {
    const harness = await setup();
    const runId = await startVoyage(harness, "start-missing");
    const run = await finishAndSubmit(harness, runId);
    harness.app.sqlite.prepare("UPDATE cargo_evidence SET path = 'missing-file' WHERE run_id = ?").run(runId);
    const quote = harness.app.services.cargo.runs.quoteHash(harness.app.services.cargo.runs.load(GUILD_A, runId));
    const denied = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, { requestId: "approve-missing", expectedVersion: run.version, quoteHash: quote });
    expect(denied.status).toBe(409);
    const after = harness.app.services.cargo.runs.load(GUILD_A, runId);
    expect(after.state).toBe("submitted");
    expect(harness.app.services.cargo.runs.placement(after)).toBe("flagged");
    expect(walletBalance(harness.app.sqlite, GUILD_A, USER_B)).toBe(0);
  });
});
