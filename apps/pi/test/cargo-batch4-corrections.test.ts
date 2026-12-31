import { afterEach, describe, expect, it } from "vitest";
import { GUILD_A, USER_B, plantRequiredPhotos, walletBalance } from "./helpers.js";
import { createCargoHarness } from "./cargo-harness.js";

const harnesses: Awaited<ReturnType<typeof createCargoHarness>>[] = [];

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.close();
});

async function setup() {
  const harness = await createCargoHarness();
  harnesses.push(harness);
  return harness;
}

async function start(harness: Awaited<ReturnType<typeof createCargoHarness>>, cargo: string[] = ["coal"]) {
  const started = await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs`, {
    requestId: crypto.randomUUID(),
    vesselName: "Kestrel",
    propulsion: "steam",
    registrationStatus: "registered",
    fromPortId: harness.from.id,
    toPortId: harness.to.id,
    cargo,
  });
  expect(started.status).toBe(200);
  return (started.body.run as { id: string }).id;
}

async function submitCoal(harness: Awaited<ReturnType<typeof createCargoHarness>>, runId: string, cargo: string[] = ["coal"]) {
  let run = harness.app.services.cargo.runs.load(GUILD_A, runId);
  await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/finish`, { requestId: crypto.randomUUID(), expectedEditVersion: run.edit_version });
  run = harness.app.services.cargo.runs.load(GUILD_A, runId);
  await harness.call("player", "PATCH", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/draft`, {
    requestId: crypto.randomUUID(),
    expectedEditVersion: run.edit_version,
    travelledMetres: 37_400,
    maxSpeedHundredths: 1_410,
    lines: cargo.map((type) => ({
      type,
      loaded: type === "coal" ? 150_262 : 1,
      delivered: type === "coal" ? 150_262 : 1,
      lost: 0,
    })),
  });
  run = harness.app.services.cargo.runs.load(GUILD_A, runId);
  await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/submit`, {
    requestId: crypto.randomUUID(),
    expectedEditVersion: run.edit_version,
    statement: "This voyage followed the cargo rules",
    declarations: [],
  });
  return harness.app.services.cargo.runs.load(GUILD_A, runId);
}

describe("batch 4 corrections", () => {
  it("flags missing required photographs without denying the voyage", async () => {
    const harness = await setup();
    const runId = await start(harness);
    const run = await submitCoal(harness, runId);
    const findings = harness.app.services.cargo.runs.reviewerView(run).findings as { ruleId: string; status: string; class: string }[];
    expect(findings.some((finding) => finding.ruleId === "missing_photo" && finding.status === "open" && finding.class === "discretionary")).toBe(true);
    expect(findings.some((finding) => finding.ruleId === "calculator_missing" && finding.status === "open")).toBe(true);
    expect(harness.app.services.cargo.runs.placement(run)).toBe("flagged");
    expect(run.state).toBe("submitted");
  });

  it("clears the missing-photo finding after the required categories are supplied", async () => {
    const harness = await setup();
    const runId = await start(harness);
    let run = await submitCoal(harness, runId);
    expect((harness.app.services.cargo.runs.reviewerView(run).findings as { ruleId: string; status: string }[]).some((finding) => finding.ruleId === "missing_photo")).toBe(true);
    plantRequiredPhotos(harness.app.sqlite, harness.app.dir, GUILD_A, runId, USER_B);
    await harness.app.services.cargo.evidence.validateCalculator(GUILD_A, runId);
    run = harness.app.services.cargo.runs.refreshDerived(GUILD_A, runId);
    const findings = harness.app.services.cargo.runs.reviewerView(run).findings as { ruleId: string; status: string }[];
    expect(findings.find((finding) => finding.ruleId === "missing_photo")?.status).toBe("superseded");
    expect(findings.find((finding) => finding.ruleId === "calculator_missing")?.status).toBe("superseded");
  });

  it("requires the union of mixed-cargo photo categories", async () => {
    const harness = await setup();
    const runId = await start(harness, ["coal", "car"]);
    await submitCoal(harness, runId, ["coal", "car"]);
    plantRequiredPhotos(harness.app.sqlite, harness.app.dir, GUILD_A, runId, USER_B);
    await harness.app.services.cargo.evidence.validateCalculator(GUILD_A, runId);
    const complete = harness.app.services.cargo.runs.refreshDerived(GUILD_A, runId);
    const categories = harness.app.sqlite.prepare("SELECT category FROM cargo_evidence WHERE run_id = ? AND removed = 0").all(runId) as { category: string }[];
    expect(categories.map((row) => row.category).sort()).toEqual(
      ["arrival", "before_loading", "cargo_amount", "departure", "distance_calculator", "during_loading", "during_unloading", "during_voyage", "fully_unloaded"].sort(),
    );
    expect((harness.app.services.cargo.runs.reviewerView(complete).findings as { ruleId: string; status: string }[]).some((finding) => finding.ruleId === "missing_photo" && finding.status === "open")).toBe(
      false,
    );
    harness.app.sqlite.prepare("UPDATE cargo_evidence SET removed = 1 WHERE run_id = ? AND category IN ('during_unloading', 'fully_unloaded')").run(runId);
    const missingUnload = harness.app.services.cargo.runs.refreshDerived(GUILD_A, runId);
    expect(
      (harness.app.services.cargo.runs.reviewerView(missingUnload).findings as { ruleId: string; status: string }[]).some((finding) => finding.ruleId === "missing_photo" && finding.status === "open"),
    ).toBe(true);
  });

  it("lets a reviewer except a missing-photo finding with a reason", async () => {
    const harness = await setup();
    const runId = await start(harness);
    let run = await submitCoal(harness, runId);
    plantRequiredPhotos(harness.app.sqlite, harness.app.dir, GUILD_A, runId, USER_B);
    harness.app.sqlite.prepare("UPDATE cargo_evidence SET removed = 1 WHERE run_id = ? AND category = 'arrival'").run(runId);
    run = harness.app.services.cargo.runs.refreshDerived(GUILD_A, runId);
    const finding = (harness.app.services.cargo.runs.reviewerView(run).findings as { id: string; ruleId: string }[]).find((item) => item.ruleId === "missing_photo")!;
    const missing = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/findings/${finding.id}/except`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      reason: "",
    });
    expect(missing.status).toBe(422);
    const allowed = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/findings/${finding.id}/except`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      reason: "Arrival was streamed",
    });
    expect(allowed.status).toBe(200);
  });

  it("keeps a dismissed missing-photo finding dismissed while the same categories stay missing", async () => {
    const harness = await setup();
    const runId = await start(harness);
    let run = await submitCoal(harness, runId);
    plantRequiredPhotos(harness.app.sqlite, harness.app.dir, GUILD_A, runId, USER_B);
    harness.app.sqlite.prepare("UPDATE cargo_evidence SET removed = 1 WHERE run_id = ? AND category = 'arrival'").run(runId);
    run = harness.app.services.cargo.runs.refreshDerived(GUILD_A, runId);
    const finding = (harness.app.services.cargo.runs.reviewerView(run).findings as { id: string; ruleId: string }[]).find((item) => item.ruleId === "missing_photo")!;
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/findings/${finding.id}/dismiss`, {
          requestId: crypto.randomUUID(),
          expectedVersion: run.version,
          reason: "Arrival was already shown",
        })
      ).status,
    ).toBe(200);
    run = harness.app.services.cargo.runs.refreshDerived(GUILD_A, runId);
    expect(harness.app.sqlite.prepare("SELECT status FROM cargo_findings WHERE id = ?").get(finding.id)).toEqual({ status: "dismissed" });
  });

  it("does not require photographs for a loss report", async () => {
    const harness = await setup();
    const runId = await start(harness);
    let run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/finish`, { requestId: crypto.randomUUID(), expectedEditVersion: run.edit_version });
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    const lost = await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/loss`, {
      requestId: crypto.randomUUID(),
      expectedEditVersion: run.edit_version,
      outcome: "sunk",
      reason: "Hit a rock",
    });
    expect(lost.status).toBe(200);
    const after = harness.app.services.cargo.runs.load(GUILD_A, runId);
    expect((harness.app.services.cargo.runs.reviewerView(after).findings as { ruleId: string }[]).some((finding) => finding.ruleId === "missing_photo")).toBe(false);
  });

  it("dismisses a voyage-age finding with a recorded reason without editing timestamps", async () => {
    const harness = await setup();
    const runId = await start(harness);
    harness.app.sqlite.prepare("UPDATE cargo_runs SET started_at = ? WHERE id = ?").run("2026-10-01T00:00:00.000Z", runId);
    await submitCoal(harness, runId);
    plantRequiredPhotos(harness.app.sqlite, harness.app.dir, GUILD_A, runId, USER_B);
    await harness.app.services.cargo.evidence.validateCalculator(GUILD_A, runId);
    const aged = harness.app.services.cargo.runs.refreshDerived(GUILD_A, runId);
    const startedAt = aged.started_at;
    const submittedAt = aged.submitted_at;
    const finding = (harness.app.services.cargo.runs.reviewerView(aged).findings as { id: string; ruleId: string; status: string }[]).find((item) => item.ruleId === "voyage_age")!;
    expect(finding.status).toBe("open");
    const dismissed = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/findings/${finding.id}/dismiss`, {
      requestId: crypto.randomUUID(),
      expectedVersion: aged.version,
      reason: "The recorded start date is wrong",
    });
    expect(dismissed.status).toBe(200);
    const after = harness.app.services.cargo.runs.load(GUILD_A, runId);
    expect(after.started_at).toBe(startedAt);
    expect(after.submitted_at).toBe(submittedAt);
    expect(harness.app.sqlite.prepare("SELECT status, reason FROM cargo_findings WHERE id = ?").get(finding.id)).toEqual({
      status: "dismissed",
      reason: "The recorded start date is wrong",
    });
  });

  it("refuses a former member and returns 503 when Discord cannot confirm membership", async () => {
    const harness = await setup();
    const runId = await start(harness);
    expect((await harness.call("former", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).status).toBe(403);
    expect((await harness.call("former", "GET", `/v1/guilds/${GUILD_A}/cargo/me`)).status).toBe(403);
    expect((await harness.call("former", "GET", `/v1/guilds/${GUILD_A}/cargo/ports`)).status).toBe(403);
    harness.setDiscordDown(true);
    expect((await harness.call("player", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).status).toBe(503);
    expect((await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/findings`, {
      requestId: crypto.randomUUID(),
      expectedVersion: 1,
      ruleId: "information",
      note: "x",
    })).status).toBe(503);
    expect(walletBalance(harness.app.sqlite, GUILD_A, USER_B)).toBe(0);
  });
});
