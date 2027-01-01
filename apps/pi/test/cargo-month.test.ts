import { afterEach, describe, expect, it } from "vitest";
import { GUILD_A, USER_B, plantEvidenceFile, plantRequiredPhotos } from "./helpers.js";
import { createCargoHarness } from "./cargo-harness.js";

const harnesses: Awaited<ReturnType<typeof createCargoHarness>>[] = [];

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.close();
});

async function paidVoyage(clock: { now: Date }) {
  const harness = await createCargoHarness({ clock: () => clock.now });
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
  harness.app.sqlite
    .prepare(
      `INSERT INTO cargo_evidence (
        guild_id, id, run_id, path, thumb_path, source_hash, byte_size, width, height, category, uploader_user_id,
        finding_id, evidence_request_id, reviewer_only, resized, removed, reading_status, reading_attempts, purge_at, created_at
      ) VALUES (?, ?, ?, ?, 'y', 'hash', 10, 10, 10, 'distance_calculator', ?, NULL, NULL, 0, 0, 0, 'none', 0, NULL, ?)`,
    )
    .run(GUILD_A, `ev${runId.slice(1, 25)}`, runId, plantEvidenceFile(harness.app.dir, `${runId}-calc.png`), USER_B, clock.now.toISOString());
  plantRequiredPhotos(harness.app.sqlite, harness.app.dir, GUILD_A, runId, USER_B);
  await harness.app.services.cargo.evidence.validateCalculator(GUILD_A, runId);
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
  run = harness.app.services.cargo.runs.refreshDerived(GUILD_A, runId);
  expect(
    (
      await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, {
        requestId: crypto.randomUUID(),
        expectedVersion: run.version,
        quoteHash: harness.app.services.cargo.runs.quoteHash(run),
      })
    ).status,
  ).toBe(200);
  return { harness, runId };
}

describe("cargo monthly dashboard", () => {
  it("counts a 31 December Pacific payout in December when UTC is already January", async () => {
    const clock = { now: new Date("2026-12-31T18:00:00.000Z") };
    const { harness, runId } = await paidVoyage(clock);
    const paid = harness.app.services.cargo.runs.load(GUILD_A, runId);
    expect(paid.state).toBe("paid");
    expect(paid.payout).toBe(605);
    expect(paid.travelled_metres).toBe(37_400);
    expect(paid.closed_at?.startsWith("2026-12-31")).toBe(true);

    clock.now = new Date("2027-01-01T02:10:00.000Z");
    const pacific = await harness.call("player", "GET", `/v1/guilds/${GUILD_A}/cargo/me?timeZone=${encodeURIComponent("America/Los_Angeles")}`);
    expect(pacific.status).toBe(200);
    expect(pacific.body.dashboard).toMatchObject({
      earnings: 605,
      paidRuns: 1,
      distanceMetres: 37_400,
      month: "2026-12",
      timeZone: "America/Los_Angeles",
    });

    const utc = await harness.call("player", "GET", `/v1/guilds/${GUILD_A}/cargo/me?timeZone=UTC`);
    expect(utc.body.dashboard).toMatchObject({ earnings: 0, paidRuns: 0, distanceMetres: 0, month: "2027-01", timeZone: "UTC" });
  });

  it("uses the payment close time, paid state and travelled distance for the local month", async () => {
    const clock = { now: new Date("2026-12-31T18:00:00.000Z") };
    const { harness, runId } = await paidVoyage(clock);
    harness.app.sqlite.prepare("UPDATE cargo_runs SET started_at = ?, submitted_at = ? WHERE id = ?").run("2026-11-15T12:00:00.000Z", "2026-11-20T12:00:00.000Z", runId);
    clock.now = new Date("2026-12-31T20:00:00.000Z");
    const december = await harness.call("player", "GET", `/v1/guilds/${GUILD_A}/cargo/me?timeZone=America/Los_Angeles`);
    expect(december.body.dashboard).toMatchObject({ earnings: 605, paidRuns: 1, distanceMetres: 37_400, month: "2026-12" });

    harness.app.sqlite.prepare("UPDATE cargo_runs SET state = 'reversed', reversal_tx_id = 'tx-reversed' WHERE id = ?").run(runId);
    const reversed = await harness.call("player", "GET", `/v1/guilds/${GUILD_A}/cargo/me?timeZone=America/Los_Angeles`);
    expect(reversed.body.dashboard).toMatchObject({ earnings: 0, paidRuns: 0, distanceMetres: 0 });
  });

  it("keeps Tokyo, UTC and daylight-saving month boundaries aligned with local calendars", async () => {
    const clock = { now: new Date("2026-12-31T14:00:00.000Z") };
    const { harness } = await paidVoyage(clock);
    clock.now = new Date("2026-12-31T16:40:00.000Z");
    const tokyo = await harness.call("player", "GET", `/v1/guilds/${GUILD_A}/cargo/me?timeZone=Asia/Tokyo`);
    expect(tokyo.body.dashboard).toMatchObject({ earnings: 0, paidRuns: 0, month: "2027-01" });
    const utc = await harness.call("player", "GET", `/v1/guilds/${GUILD_A}/cargo/me?timeZone=UTC`);
    expect(utc.body.dashboard).toMatchObject({ earnings: 605, paidRuns: 1, month: "2026-12" });

    clock.now = new Date("2026-03-08T10:30:00.000Z");
    const dst = await harness.call("player", "GET", `/v1/guilds/${GUILD_A}/cargo/me?timeZone=America/Los_Angeles`);
    expect(dst.body.dashboard).toMatchObject({ month: "2026-03" });
    expect((await harness.call("player", "GET", `/v1/guilds/${GUILD_A}/cargo/me?timeZone=Not/AZone`)).status).toBe(422);
  });
});
