import { afterEach, describe, expect, it } from "vitest";
import { GUILD_A, USER_B, plantRequiredPhotos } from "./helpers.js";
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

function recordAttendance(
  harness: Awaited<ReturnType<typeof createCargoHarness>>,
  runId: string,
  voice: "present" | "absent" | "unknown",
  stream: "present" | "absent" | "unknown",
) {
  const row = harness.app.services.cargo.runs.load(GUILD_A, runId);
  const attendance = harness.app.services.cargo.attendance;
  attendance.closeOpen(GUILD_A, runId, row.started_at);
  attendance.openInterval({ guildId: GUILD_A, runId, userId: USER_B, kind: "voice", status: voice, at: row.started_at });
  attendance.openInterval({ guildId: GUILD_A, runId, userId: USER_B, kind: "stream", status: stream, at: row.started_at });
}

async function submitted(
  harness: Awaited<ReturnType<typeof createCargoHarness>>,
  voice: "present" | "absent" | "unknown",
  stream: "present" | "absent" | "unknown",
) {
  const runId = await start(harness);
  recordAttendance(harness, runId, voice, stream);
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
        statement: "",
        declarations: [],
      })
    ).status,
  ).toBe(200);
  plantRequiredPhotos(harness.app.sqlite, harness.app.dir, GUILD_A, runId, USER_B);
  await harness.app.services.cargo.evidence.validateCalculator(GUILD_A, runId);
  harness.app.services.cargo.runs.refreshDerived(GUILD_A, runId);
  return runId;
}

function findingSnapshot(harness: Awaited<ReturnType<typeof createCargoHarness>>, runId: string) {
  return harness.app.sqlite
    .prepare("SELECT id, rule_id, status, source FROM cargo_findings WHERE run_id = ? ORDER BY id")
    .all(runId) as { id: string; rule_id: string; status: string; source: string }[];
}

function voyageSnapshot(harness: Awaited<ReturnType<typeof createCargoHarness>>, runId: string) {
  return harness.app.sqlite
    .prepare("SELECT payout, departure, version, edit_version, attendance_verified_at FROM cargo_runs WHERE id = ?")
    .get(runId);
}

const VOYAGE3_TOTALS = {
  summary: "Voice absent 3m · 100% · Stream absent 3m · 100%",
  activeMs: 160_309,
  voicePresentMs: 0,
  voiceAbsentMs: 160_254,
  voiceUnknownMs: 55,
  streamPresentMs: 0,
  streamAbsentMs: 160_254,
  streamUnknownMs: 55,
  voiceObserved: false,
  streamObserved: false,
};

function plantCoverage(
  harness: Awaited<ReturnType<typeof createCargoHarness>>,
  runId: string,
  totals: typeof VOYAGE3_TOTALS,
) {
  const row = harness.app.services.cargo.runs.load(GUILD_A, runId);
  const startMs = Date.parse(row.started_at);
  const attendance = harness.app.services.cargo.attendance;
  attendance.purgeRun(GUILD_A, runId);
  const openChannel = (kind: "voice" | "stream", unknownMs: number, absentMs: number, presentMs: number) => {
    let at = startMs;
    if (unknownMs > 0) {
      attendance.openInterval({ guildId: GUILD_A, runId, userId: USER_B, kind, status: "unknown", at: new Date(at).toISOString() });
      at += unknownMs;
      attendance.closeOpenForKind(GUILD_A, runId, USER_B, kind, new Date(at).toISOString());
    }
    if (absentMs > 0) {
      attendance.openInterval({ guildId: GUILD_A, runId, userId: USER_B, kind, status: "absent", at: new Date(at).toISOString() });
      at += absentMs;
      attendance.closeOpenForKind(GUILD_A, runId, USER_B, kind, new Date(at).toISOString());
    }
    if (presentMs > 0) {
      attendance.openInterval({ guildId: GUILD_A, runId, userId: USER_B, kind, status: "present", at: new Date(at).toISOString() });
      at += presentMs;
      attendance.closeOpenForKind(GUILD_A, runId, USER_B, kind, new Date(at).toISOString());
    }
  };
  openChannel("voice", totals.voiceUnknownMs, totals.voiceAbsentMs, totals.voicePresentMs);
  openChannel("stream", totals.streamUnknownMs, totals.streamAbsentMs, totals.streamPresentMs);
  harness.app.sqlite.prepare("UPDATE cargo_runs SET attendance_json = ? WHERE id = ?").run(JSON.stringify(totals), runId);
  harness.app.sqlite.prepare("DELETE FROM cargo_findings WHERE run_id = ? AND rule_id = 'attendance'").run(runId);
}

function rewriteAbsentAttendance(harness: Awaited<ReturnType<typeof createCargoHarness>>, runId: string) {
  const row = harness.app.services.cargo.runs.load(GUILD_A, runId);
  harness.app.services.cargo.attendance.purgeRun(GUILD_A, runId);
  harness.app.services.cargo.attendance.openInterval({
    guildId: GUILD_A,
    runId,
    userId: USER_B,
    kind: "voice",
    status: "absent",
    at: row.started_at,
  });
  harness.app.services.cargo.attendance.openInterval({
    guildId: GUILD_A,
    runId,
    userId: USER_B,
    kind: "stream",
    status: "absent",
    at: row.started_at,
  });
  harness.app.services.cargo.attendance.closeOpen(GUILD_A, runId, row.ended_at ?? row.submitted_at ?? row.started_at);
  harness.app.sqlite.prepare("DELETE FROM cargo_findings WHERE run_id = ? AND rule_id = 'attendance'").run(runId);
}

function reviewerRun(harness: Awaited<ReturnType<typeof createCargoHarness>>, runId: string) {
  return harness.app.services.cargo.runs.reviewerView(harness.app.services.cargo.runs.load(GUILD_A, runId)) as {
    queue: string;
    version: number;
    quoteHash: string | null;
    attendanceVerified: boolean;
    attendanceVerificationRequired: boolean;
    findings: { id: string; ruleId: string; status: string; class: string }[];
  };
}

async function approve(harness: Awaited<ReturnType<typeof createCargoHarness>>, runId: string) {
  const view = reviewerRun(harness, runId);
  return harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, {
    requestId: crypto.randomUUID(),
    expectedVersion: view.version,
    quoteHash: view.quoteHash,
  });
}

describe("cargo attendance exception eligibility", () => {
  it("does not require verification when voice and stream attendance were confirmed", async () => {
    const harness = await setup();
    const runId = await submitted(harness, "present", "present");
    const view = (await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).body.run as ReturnType<typeof reviewerRun>;
    expect(view.attendanceVerificationRequired).toBe(false);
    expect(view.attendanceVerified).toBe(false);
    expect(view.findings.some((finding) => finding.ruleId === "attendance")).toBe(false);
    expect(view.queue).toBe("review");
    expect((await approve(harness, runId)).status).toBe(200);
  });

  it("keeps independent verification for unknown attendance", async () => {
    const harness = await setup();
    const runId = await submitted(harness, "unknown", "unknown");
    const view = (await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).body.run as ReturnType<typeof reviewerRun>;
    expect(view.attendanceVerificationRequired).toBe(true);
    expect(view.queue).toBe("flagged");
    expect((await approve(harness, runId)).status).toBe(409);
    const listed = await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=flagged`);
    expect(((listed.body.runs as { id: string }[]) ?? []).some((row) => row.id === runId)).toBe(true);
  });

  it("treats recorded absence as a finding rather than unverified attendance", async () => {
    const harness = await setup();
    const runId = await submitted(harness, "absent", "absent");
    const view = (await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).body.run as ReturnType<typeof reviewerRun>;
    expect(view.attendanceVerificationRequired).toBe(false);
    expect(view.attendanceVerified).toBe(false);
    expect(view.findings.some((finding) => finding.ruleId === "attendance" && finding.status === "open")).toBe(true);
    expect(view.queue).toBe("flagged");
    expect((await approve(harness, runId)).status).toBe(409);
  });

  it("lets an allowed attendance exception satisfy known absence without marking attendance verified", async () => {
    const harness = await setup();
    const runId = await submitted(harness, "absent", "absent");
    const before = (await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).body.run as ReturnType<typeof reviewerRun>;
    const finding = before.findings.find((item) => item.ruleId === "attendance");
    expect(finding).toBeTruthy();
    const excepted = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/findings/${finding!.id}/except`, {
      requestId: crypto.randomUUID(),
      expectedVersion: before.version,
      reason: "Absence permitted for this voyage",
    });
    expect(excepted.status).toBe(200);
    const after = excepted.body as ReturnType<typeof reviewerRun>;
    expect(after.findings.find((item) => item.ruleId === "attendance")?.status).toBe("excepted");
    expect(after.attendanceVerified).toBe(false);
    expect(after.attendanceVerificationRequired).toBe(false);
    expect(after.queue).toBe("review");
    expect(harness.app.services.cargo.runs.load(GUILD_A, runId).attendance_verified_at).toBeNull();
    expect((await approve(harness, runId)).status).toBe(200);
    expect(harness.app.services.cargo.runs.load(GUILD_A, runId).attendance_verified_at).toBeNull();
  });

  it("restores the absence restriction when the exception is reopened", async () => {
    const harness = await setup();
    const runId = await submitted(harness, "absent", "absent");
    let view = (await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).body.run as ReturnType<typeof reviewerRun>;
    const finding = view.findings.find((item) => item.ruleId === "attendance")!;
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/findings/${finding.id}/except`, {
          requestId: crypto.randomUUID(),
          expectedVersion: view.version,
          reason: "Permitted",
        })
      ).status,
    ).toBe(200);
    view = (await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).body.run as ReturnType<typeof reviewerRun>;
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/findings/${finding.id}/reopen`, {
          requestId: crypto.randomUUID(),
          expectedVersion: view.version,
          reason: "Review again",
        })
      ).status,
    ).toBe(200);
    view = (await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).body.run as ReturnType<typeof reviewerRun>;
    expect(view.findings.find((item) => item.ruleId === "attendance")?.status).toBe("open");
    expect(view.queue).toBe("flagged");
    expect((await approve(harness, runId)).status).toBe(409);
  });

  it("does not let an absence exception waive unknown attendance verification", async () => {
    const harness = await setup();
    const runId = await submitted(harness, "absent", "unknown");
    const view = (await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).body.run as ReturnType<typeof reviewerRun>;
    expect(view.attendanceVerificationRequired).toBe(true);
    const finding = view.findings.find((item) => item.ruleId === "attendance");
    expect(finding?.status).toBe("open");
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/findings/${finding!.id}/except`, {
          requestId: crypto.randomUUID(),
          expectedVersion: view.version,
          reason: "Voice absence permitted",
        })
      ).status,
    ).toBe(200);
    const after = (await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).body.run as ReturnType<typeof reviewerRun>;
    expect(after.attendanceVerificationRequired).toBe(true);
    expect(after.attendanceVerified).toBe(false);
    expect(after.queue).toBe("flagged");
    expect((await approve(harness, runId)).status).toBe(409);
  });

  it("makes an existing submitted voyage payable after a previously allowed attendance exception", async () => {
    const harness = await setup();
    const runId = await submitted(harness, "unknown", "unknown");
    const row = harness.app.services.cargo.runs.load(GUILD_A, runId);
    harness.app.services.cargo.attendance.purgeRun(GUILD_A, runId);
    harness.app.services.cargo.attendance.openInterval({
      guildId: GUILD_A,
      runId,
      userId: USER_B,
      kind: "voice",
      status: "absent",
      at: row.started_at,
    });
    harness.app.services.cargo.attendance.openInterval({
      guildId: GUILD_A,
      runId,
      userId: USER_B,
      kind: "stream",
      status: "absent",
      at: row.started_at,
    });
    harness.app.services.cargo.attendance.closeOpen(GUILD_A, runId, row.ended_at ?? row.submitted_at ?? row.started_at);
    const stamp = new Date().toISOString();
    harness.app.sqlite
      .prepare(
        `INSERT INTO cargo_findings (
          guild_id, id, run_id, rule_id, class, source, status, internal_note, player_message, resolver_user_id, reason, values_hash, created_at, updated_at
        ) VALUES (?, 'fd0123456789abcdef0123abce', ?, 'attendance', 'discretionary', 'reviewer', 'excepted', NULL, NULL, ?, 'Previously allowed', NULL, ?, ?)`,
      )
      .run(GUILD_A, runId, REVIEWER, stamp, stamp);
    harness.app.sqlite.prepare("UPDATE cargo_runs SET attendance_verified_at = NULL, attendance_verified_by = NULL WHERE id = ?").run(runId);
    const before = findingSnapshot(harness, runId);
    const view = (await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).body.run as ReturnType<typeof reviewerRun>;
    expect(findingSnapshot(harness, runId)).toEqual(before);
    expect(view.findings.filter((item) => item.ruleId === "attendance")).toHaveLength(1);
    expect(view.findings.find((item) => item.ruleId === "attendance")?.status).toBe("excepted");
    expect(view.attendanceVerified).toBe(false);
    expect(view.attendanceVerificationRequired).toBe(false);
    expect(view.queue).toBe("review");
    const listed = await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=review`);
    expect(((listed.body.runs as { id: string }[]) ?? []).some((row) => row.id === runId)).toBe(true);
    expect((await approve(harness, runId)).status).toBe(200);
  });

  it("keeps an unrelated blocking finding after an attendance exception", async () => {
    const harness = await setup();
    const runId = await submitted(harness, "absent", "absent");
    let view = (await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).body.run as ReturnType<typeof reviewerRun>;
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/findings`, {
          requestId: crypto.randomUUID(),
          expectedVersion: view.version,
          ruleId: "component_mods",
          note: "Mods visible",
        })
      ).status,
    ).toBe(200);
    view = (await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).body.run as ReturnType<typeof reviewerRun>;
    const attendance = view.findings.find((item) => item.ruleId === "attendance")!;
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/findings/${attendance.id}/except`, {
          requestId: crypto.randomUUID(),
          expectedVersion: view.version,
          reason: "Absence permitted",
        })
      ).status,
    ).toBe(200);
    view = (await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).body.run as ReturnType<typeof reviewerRun>;
    expect(view.findings.some((item) => item.ruleId === "component_mods" && item.status === "open")).toBe(true);
    expect(view.queue).toBe("flagged");
    expect((await approve(harness, runId)).status).toBe(409);
  });

  it("presents an attendance finding on read without writing, and still refuses direct approval", async () => {
    const harness = await setup();
    const runId = await submitted(harness, "unknown", "unknown");
    rewriteAbsentAttendance(harness, runId);
    const beforeFindings = findingSnapshot(harness, runId);
    const beforeVoyage = voyageSnapshot(harness, runId);
    expect(beforeFindings.some((finding) => finding.rule_id === "attendance")).toBe(false);

    const queue = await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=flagged`);
    expect(queue.status).toBe(200);
    expect(((queue.body.runs as { id: string }[]) ?? []).some((row) => row.id === runId)).toBe(true);
    const viewed = (await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).body.run as ReturnType<typeof reviewerRun>;
    expect(viewed.findings.some((finding) => finding.ruleId === "attendance" && finding.status === "open")).toBe(true);
    expect(viewed.attendanceVerificationRequired).toBe(false);
    expect(viewed.queue).toBe("flagged");
    expect(findingSnapshot(harness, runId)).toEqual(beforeFindings);
    expect(voyageSnapshot(harness, runId)).toEqual(beforeVoyage);

    expect((await approve(harness, runId)).status).toBe(409);
    expect(harness.app.services.cargo.runs.load(GUILD_A, runId).state).toBe("submitted");
  });

  it("lets a reviewer except a presented attendance finding and keeps one stored finding", async () => {
    const harness = await setup();
    const runId = await submitted(harness, "unknown", "unknown");
    rewriteAbsentAttendance(harness, runId);
    const viewed = (await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).body.run as ReturnType<typeof reviewerRun>;
    const presented = viewed.findings.find((finding) => finding.ruleId === "attendance");
    expect(presented).toBeTruthy();
    expect(findingSnapshot(harness, runId).some((finding) => finding.rule_id === "attendance")).toBe(false);
    const excepted = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/findings/${presented!.id}/except`, {
      requestId: crypto.randomUUID(),
      expectedVersion: viewed.version,
      reason: "Absence permitted for this voyage",
    });
    expect(excepted.status).toBe(200);
    const stored = findingSnapshot(harness, runId).filter((finding) => finding.rule_id === "attendance");
    expect(stored).toHaveLength(1);
    expect(stored[0]?.status).toBe("excepted");
    expect((excepted.body as ReturnType<typeof reviewerRun>).attendanceVerified).toBe(false);
    expect((await approve(harness, runId)).status).toBe(200);
  });

  it("does not duplicate an existing allowed attendance exception on read", async () => {
    const harness = await setup();
    const runId = await submitted(harness, "unknown", "unknown");
    rewriteAbsentAttendance(harness, runId);
    const stamp = new Date().toISOString();
    harness.app.sqlite
      .prepare(
        `INSERT INTO cargo_findings (
          guild_id, id, run_id, rule_id, class, source, status, internal_note, player_message, resolver_user_id, reason, values_hash, created_at, updated_at
        ) VALUES (?, 'fd0123456789abcdef0123abcf', ?, 'attendance', 'discretionary', 'reviewer', 'excepted', NULL, NULL, ?, 'Previously allowed', NULL, ?, ?)`,
      )
      .run(GUILD_A, runId, REVIEWER, stamp, stamp);
    const before = findingSnapshot(harness, runId);
    const viewed = (await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).body.run as ReturnType<typeof reviewerRun>;
    await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=review`);
    expect(viewed.findings.filter((finding) => finding.ruleId === "attendance")).toHaveLength(1);
    expect(viewed.findings.find((finding) => finding.ruleId === "attendance")?.status).toBe("excepted");
    expect(findingSnapshot(harness, runId)).toEqual(before);
    expect(viewed.queue).toBe("review");
    expect((await approve(harness, runId)).status).toBe(200);
  });

  it("does not require verification for partial unknown coverage after confirmed presence", async () => {
    const harness = await setup();
    const runId = await submitted(harness, "present", "present");
    const row = harness.app.services.cargo.runs.load(GUILD_A, runId);
    const mid = new Date(new Date(row.started_at).getTime() + 1_000).toISOString();
    const end = row.ended_at ?? row.submitted_at ?? mid;
    harness.app.services.cargo.attendance.purgeRun(GUILD_A, runId);
    harness.app.services.cargo.attendance.openInterval({ guildId: GUILD_A, runId, userId: USER_B, kind: "voice", status: "present", at: row.started_at });
    harness.app.services.cargo.attendance.openInterval({ guildId: GUILD_A, runId, userId: USER_B, kind: "stream", status: "present", at: row.started_at });
    harness.app.services.cargo.attendance.closeOpen(GUILD_A, runId, mid);
    harness.app.services.cargo.attendance.openInterval({ guildId: GUILD_A, runId, userId: USER_B, kind: "voice", status: "unknown", at: mid });
    harness.app.services.cargo.attendance.openInterval({ guildId: GUILD_A, runId, userId: USER_B, kind: "stream", status: "unknown", at: mid });
    harness.app.services.cargo.attendance.closeOpen(GUILD_A, runId, end);
    const viewed = (await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).body.run as ReturnType<typeof reviewerRun>;
    expect(viewed.attendanceVerificationRequired).toBe(false);
    expect(viewed.findings.some((finding) => finding.ruleId === "attendance" && finding.status === "open")).toBe(false);
    expect(viewed.queue).toBe("review");
    expect((await approve(harness, runId)).status).toBe(200);
  });

  it("refuses self-review of an attendance exception and payment", async () => {
    const harness = await setup();
    const runId = await submitted(harness, "absent", "absent");
    const view = (await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).body.run as ReturnType<typeof reviewerRun>;
    const finding = view.findings.find((item) => item.ruleId === "attendance")!;
    expect(
      (
        await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/findings/${finding.id}/except`, {
          requestId: crypto.randomUUID(),
          expectedVersion: view.version,
          reason: "Please excuse this",
        })
      ).status,
    ).toBe(403);
    expect((await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, {
      requestId: crypto.randomUUID(),
      expectedVersion: view.version,
      quoteHash: view.quoteHash,
    })).status).toBe(403);
  });

  it("treats Voyage #3 negligible unknown coverage as ineligible for verification and keeps the absence decision", async () => {
    const harness = await setup();
    const runId = await submitted(harness, "unknown", "unknown");
    plantCoverage(harness, runId, VOYAGE3_TOTALS);
    const live = harness.app.services.cargo.attendance.totals(GUILD_A, runId, new Date(Date.parse(harness.app.services.cargo.runs.load(GUILD_A, runId).started_at) + VOYAGE3_TOTALS.activeMs).toISOString());
    expect(live).toMatchObject({
      activeMs: 160_309,
      voicePresentMs: 0,
      voiceAbsentMs: 160_254,
      voiceUnknownMs: 55,
      streamPresentMs: 0,
      streamAbsentMs: 160_254,
      streamUnknownMs: 55,
    });
    const beforeFindings = findingSnapshot(harness, runId);
    const beforeVoyage = voyageSnapshot(harness, runId);
    const stored = JSON.parse(harness.app.services.cargo.runs.load(GUILD_A, runId).attendance_json ?? "{}") as typeof VOYAGE3_TOTALS;
    expect(stored).toMatchObject(VOYAGE3_TOTALS);

    const viewed = (await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).body.run as ReturnType<typeof reviewerRun>;
    expect(viewed.attendanceVerificationRequired).toBe(false);
    expect(viewed.attendanceVerified).toBe(false);
    expect(viewed.findings.some((finding) => finding.ruleId === "attendance" && finding.status === "open")).toBe(true);
    expect(viewed.queue).toBe("flagged");
    expect(findingSnapshot(harness, runId)).toEqual(beforeFindings);
    expect(voyageSnapshot(harness, runId)).toEqual(beforeVoyage);
    const listed = await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=flagged`);
    expect(((listed.body.runs as { id: string }[]) ?? []).some((row) => row.id === runId)).toBe(true);

    const loaded = harness.app.services.cargo.runs.load(GUILD_A, runId);
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, {
          requestId: crypto.randomUUID(),
          expectedVersion: loaded.version,
          quoteHash: harness.app.services.cargo.runs.quoteHash(loaded),
        })
      ).status,
    ).toBe(409);

    harness.app.services.cargo.attendance.purgeRun(GUILD_A, runId);
    const storedView = (await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).body.run as ReturnType<typeof reviewerRun>;
    expect(storedView.attendanceVerificationRequired).toBe(false);
    expect(JSON.parse(harness.app.services.cargo.runs.load(GUILD_A, runId).attendance_json ?? "{}")).toMatchObject(VOYAGE3_TOTALS);
  });

  it("pays Voyage #3 after the existing attendance exception without rewriting stored totals", async () => {
    const harness = await setup();
    const runId = await submitted(harness, "unknown", "unknown");
    plantCoverage(harness, runId, VOYAGE3_TOTALS);
    const stamp = new Date().toISOString();
    harness.app.sqlite
      .prepare(
        `INSERT INTO cargo_findings (
          guild_id, id, run_id, rule_id, class, source, status, internal_note, player_message, resolver_user_id, reason, values_hash, created_at, updated_at
        ) VALUES (?, 'fd0123456789abcdef0123abd0', ?, 'attendance', 'discretionary', 'reviewer', 'excepted', NULL, NULL, ?, 'Previously allowed', NULL, ?, ?)`,
      )
      .run(GUILD_A, runId, REVIEWER, stamp, stamp);
    harness.app.sqlite.prepare("UPDATE cargo_runs SET attendance_verified_at = NULL, attendance_verified_by = NULL WHERE id = ?").run(runId);
    const beforeFindings = findingSnapshot(harness, runId);
    const viewed = (await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).body.run as ReturnType<typeof reviewerRun>;
    expect(findingSnapshot(harness, runId)).toEqual(beforeFindings);
    expect(viewed.attendanceVerificationRequired).toBe(false);
    expect(viewed.attendanceVerified).toBe(false);
    expect(viewed.queue).toBe("review");
    expect(JSON.parse(harness.app.services.cargo.runs.load(GUILD_A, runId).attendance_json ?? "{}")).toMatchObject(VOYAGE3_TOTALS);
    const listed = await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=review`);
    expect(((listed.body.runs as { id: string }[]) ?? []).some((row) => row.id === runId)).toBe(true);

    const loaded = harness.app.services.cargo.runs.load(GUILD_A, runId);
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, {
          requestId: crypto.randomUUID(),
          expectedVersion: loaded.version,
          quoteHash: harness.app.services.cargo.runs.quoteHash(loaded),
        })
      ).status,
    ).toBe(200);
    expect(JSON.parse(harness.app.services.cargo.runs.load(GUILD_A, runId).attendance_json ?? "{}")).toMatchObject({
      voiceUnknownMs: 55,
      streamUnknownMs: 55,
    });
  });

  it("keeps verification for entirely unknown attendance and mixed genuine unknown coverage", async () => {
    const harness = await setup();
    const unknownId = await submitted(harness, "unknown", "unknown");
    plantCoverage(harness, unknownId, {
      ...VOYAGE3_TOTALS,
      voiceAbsentMs: 0,
      voiceUnknownMs: 160_309,
      streamAbsentMs: 0,
      streamUnknownMs: 160_309,
    });
    const unknownView = (await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${unknownId}`)).body.run as ReturnType<typeof reviewerRun>;
    expect(unknownView.attendanceVerificationRequired).toBe(true);
    expect(unknownView.queue).toBe("flagged");

    const mixedId = await submitted(harness, "unknown", "unknown");
    plantCoverage(harness, mixedId, {
      ...VOYAGE3_TOTALS,
      streamAbsentMs: 0,
      streamUnknownMs: 160_309,
    });
    const mixedView = (await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${mixedId}`)).body.run as ReturnType<typeof reviewerRun>;
    expect(mixedView.attendanceVerificationRequired).toBe(true);
    expect(mixedView.queue).toBe("flagged");
    const loaded = harness.app.services.cargo.runs.load(GUILD_A, mixedId);
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${mixedId}/approve`, {
          requestId: crypto.randomUUID(),
          expectedVersion: loaded.version,
          quoteHash: harness.app.services.cargo.runs.quoteHash(loaded),
        })
      ).status,
    ).toBe(409);
  });
});
