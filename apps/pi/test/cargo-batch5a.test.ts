import { afterEach, describe, expect, it } from "vitest";
import { GUILD_A, GUILD_B, USER_B, plantEvidenceFile, plantRequiredPhotos } from "./helpers.js";

import { ADMIN, MANAGE, OUTSIDER, createCargoHarness } from "./cargo-harness.js";

const harnesses: Awaited<ReturnType<typeof createCargoHarness>>[] = [];

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.close();
});

async function setup() {
  const harness = await createCargoHarness();
  harnesses.push(harness);
  return harness;
}

async function start(harness: Awaited<ReturnType<typeof createCargoHarness>>, vesselName = "Kestrel") {
  const started = await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs`, {
    requestId: crypto.randomUUID(),
    vesselName,
    propulsion: "steam",
    registrationStatus: "registered",
    fromPortId: harness.from.id,
    toPortId: harness.to.id,
    cargo: ["coal"],
  });
  expect(started.status).toBe(200);
  return (started.body.run as { id: string; editVersion: number }).id;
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

function ids(body: Record<string, unknown>) {
  return ((body.runs as { id: string }[]) ?? []).map((run) => run.id);
}

describe("batch 5A reviewer queues", () => {
  it("places active, paused, pending, flagged, waiting and terminal voyages in exactly one category", async () => {
    const harness = await setup();
    const pendingId = await start(harness, "Pendingboat");
    await payable(harness, pendingId);

    const flaggedId = await start(harness, "Flagboat");
    const flagged = await payable(harness, flaggedId);
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${flaggedId}/findings`, {
          requestId: crypto.randomUUID(),
          expectedVersion: flagged.version,
          ruleId: "component_mods",
          note: "Saw a component mod",
        })
      ).status,
    ).toBe(200);

    const waitingId = await start(harness, "Waitboat");
    const waiting = await payable(harness, waitingId);
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${waitingId}/evidence-requests`, {
          requestId: crypto.randomUUID(),
          expectedVersion: waiting.version,
          question: "Need the calculator again.",
        })
      ).status,
    ).toBe(200);

    const paidId = await start(harness, "Paidboat");
    const paid = await payable(harness, paidId);
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${paidId}/approve`, {
          requestId: crypto.randomUUID(),
          expectedVersion: paid.version,
          quoteHash: harness.app.services.cargo.runs.quoteHash(paid),
        })
      ).status,
    ).toBe(200);

    const pausedId = await start(harness, "Pauseboat");
    const paused = harness.app.services.cargo.runs.load(GUILD_A, pausedId);
    expect((await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${pausedId}/pause`, { requestId: crypto.randomUUID(), expectedEditVersion: paused.edit_version })).status).toBe(200);
    const liveId = await start(harness, "Liveboat");

    const queues = {
      live: ids((await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=live`)).body),
      review: ids((await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=review`)).body),
      flagged: ids((await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=flagged`)).body),
      waiting: ids((await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=waiting`)).body),
      history: ids((await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=history`)).body),
    };
    expect(queues.live).toEqual(expect.arrayContaining([liveId, pausedId]));
    expect(queues.review).toEqual([pendingId]);
    expect(queues.flagged).toEqual([flaggedId]);
    expect(queues.waiting).toEqual([waitingId]);
    expect(queues.history).toEqual([paidId]);
    const seen = [...queues.live, ...queues.review, ...queues.flagged, ...queues.waiting, ...queues.history];
    expect(new Set(seen).size).toBe(seen.length);

    const me = await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/me`);
    expect(me.body.reviewCount).toBe(1);
    expect(me.body.flaggedCount).toBe(1);
    expect(me.body.waitingCount).toBe(1);
    expect(me.body.liveCount).toBe(2);
    expect(me.body.historyCount).toBe(1);

    const pendingList = await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=review`);
    const pendingRow = (pendingList.body.runs as Array<Record<string, unknown>>)[0]!;
    expect(pendingRow).not.toHaveProperty("evidence");
    expect(pendingRow).not.toHaveProperty("events");
    expect(pendingRow.ownerName).toBeTruthy();
    expect(pendingRow.payout).toBe(605);
  });

  it("keeps overdue unfinished voyages and reported losses in Flagged", async () => {
    const harness = await setup();
    const lossId = await start(harness, "Lostboat");
    let lossRun = harness.app.services.cargo.runs.load(GUILD_A, lossId);
    expect((await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${lossId}/finish`, { requestId: crypto.randomUUID(), expectedEditVersion: lossRun.edit_version })).status).toBe(200);
    lossRun = harness.app.services.cargo.runs.load(GUILD_A, lossId);
    expect(
      (
        await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${lossId}/loss`, {
          requestId: crypto.randomUUID(),
          expectedEditVersion: lossRun.edit_version,
          outcome: "abandoned",
          reason: "Took on water and left the ship.",
        })
      ).status,
    ).toBe(200);

    const overdueId = await start(harness, "Lateboat");
    harness.app.sqlite.prepare("UPDATE cargo_runs SET started_at = ? WHERE id = ?").run("2026-11-01T00:00:00.000Z", overdueId);
    expect(harness.app.services.cargo.runs.placement(harness.app.services.cargo.runs.load(GUILD_A, overdueId))).toBe("flagged");
    expect(ids((await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=flagged`)).body)).toEqual(expect.arrayContaining([overdueId, lossId]));
    expect(ids((await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=review`)).body)).not.toContain(lossId);
  });

  it("returns a replied evidence request to the actionable queue without resolving it", async () => {
    const harness = await setup();
    const runId = await start(harness);
    const run = await payable(harness, runId);
    await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/evidence-requests`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      question: "Need the calculator again.",
    });
    expect(ids((await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=waiting`)).body)).toContain(runId);
    const request = harness.app.sqlite.prepare("SELECT id FROM cargo_evidence_requests WHERE run_id = ?").get(runId) as { id: string };
    expect(
      (
        await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/evidence-requests/${request.id}/reply`, {
          requestId: crypto.randomUUID(),
          message: "Calculator photo is already attached.",
        })
      ).status,
    ).toBe(200);
    expect(harness.app.sqlite.prepare("SELECT status FROM cargo_evidence_requests WHERE id = ?").get(request.id)).toEqual({ status: "answered" });
    expect(ids((await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=waiting`)).body)).not.toContain(runId);
    const pending = await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=review`);
    const row = (pending.body.runs as Array<{ id: string; evidenceReceived: boolean; openRequestStatus: string }>).find((item) => item.id === runId);
    expect(row?.evidenceReceived).toBe(true);
    expect(row?.openRequestStatus).toBe("answered");
    const view = await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`);
    expect((view.body.run as { openRequest: { status: string } }).openRequest.status).toBe("answered");
  });

  it("keeps confirmed blocking findings flagged and closed voyages in history", async () => {
    const harness = await setup();
    const runId = await start(harness);
    let run = await payable(harness, runId);
    await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/findings`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      ruleId: "component_mods",
      note: "Check mods",
    });
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    const finding = (harness.app.services.cargo.runs.reviewerView(run).findings as { id: string; ruleId: string }[]).find((item) => item.ruleId === "component_mods")!;
    await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/findings/${finding.id}/confirm`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      reason: "Confirmed",
    });
    expect(ids((await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=flagged`)).body)).toContain(runId);
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/deny`, {
          requestId: crypto.randomUUID(),
          expectedVersion: run.version,
          reason: "Confirmed component mods",
        })
      ).status,
    ).toBe(200);
    expect(ids((await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=history`)).body)).toContain(runId);
    expect(ids((await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=flagged`)).body)).not.toContain(runId);
  });

  it("enforces reviewer permissions, self-review exclusion and server isolation", async () => {
    const harness = await setup();
    const runId = await start(harness);
    await payable(harness, runId);
    expect((await harness.call("player", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=review`)).status).toBe(403);
    expect((await harness.call("manage", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=review`)).status).toBe(403);
    expect((await harness.call("admin", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=review`)).status).toBe(200);
    expect((await harness.call("outsider", "GET", `/v1/guilds/${GUILD_B}/cargo/runs?scope=review`)).status).toBeGreaterThanOrEqual(400);

    const own = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs`, {
      requestId: crypto.randomUUID(),
      vesselName: "Ownboat",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: harness.from.id,
      toPortId: harness.to.id,
      cargo: ["coal"],
    });
    const ownId = (own.body.run as { id: string }).id;
    expect(ids((await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=live`)).body)).not.toContain(ownId);
    void ADMIN;
    void MANAGE;
    void OUTSIDER;
  });

  it("refuses payment while an answered evidence request is still unresolved", async () => {
    const harness = await setup();
    const runId = await start(harness);
    const run = await payable(harness, runId);
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/evidence-requests`, {
          requestId: crypto.randomUUID(),
          expectedVersion: run.version,
          question: "Need the calculator again.",
        })
      ).status,
    ).toBe(200);
    const request = harness.app.sqlite.prepare("SELECT id FROM cargo_evidence_requests WHERE run_id = ?").get(runId) as { id: string };
    expect(
      (
        await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/evidence-requests/${request.id}/reply`, {
          requestId: crypto.randomUUID(),
          message: "Calculator photo is already attached.",
        })
      ).status,
    ).toBe(200);
    const answered = harness.app.services.cargo.runs.load(GUILD_A, runId);
    expect(harness.app.services.cargo.runs.placement(answered)).toBe("review");
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, {
          requestId: crypto.randomUUID(),
          expectedVersion: answered.version,
          quoteHash: harness.app.services.cargo.runs.quoteHash(answered),
        })
      ).status,
    ).toBe(409);
    expect(harness.app.services.cargo.runs.load(GUILD_A, runId).state).toBe("submitted");
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/evidence-requests/${request.id}/resolve`, {
          requestId: crypto.randomUUID(),
          expectedVersion: answered.version,
        })
      ).status,
    ).toBe(200);
    const resolved = harness.app.services.cargo.runs.load(GUILD_A, runId);
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, {
          requestId: crypto.randomUUID(),
          expectedVersion: resolved.version,
          quoteHash: harness.app.services.cargo.runs.quoteHash(resolved),
        })
      ).status,
    ).toBe(200);
    expect(harness.app.services.cargo.runs.load(GUILD_A, runId).state).toBe("paid");
  });

  it("classifies overlapping voyage conditions into exactly one queue", async () => {
    const harness = await setup();
    const overdueRequestId = await start(harness, "Overwait");
    harness.app.sqlite.prepare("UPDATE cargo_runs SET started_at = ? WHERE id = ?").run("2026-11-01T00:00:00.000Z", overdueRequestId);
    let overdue = harness.app.services.cargo.runs.load(GUILD_A, overdueRequestId);
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${overdueRequestId}/evidence-requests`, {
          requestId: crypto.randomUUID(),
          expectedVersion: overdue.version,
          question: "Where is the ship?",
        })
      ).status,
    ).toBe(200);
    expect(harness.app.services.cargo.runs.placement(harness.app.services.cargo.runs.load(GUILD_A, overdueRequestId))).toBe("waiting");
    overdue = harness.app.services.cargo.runs.load(GUILD_A, overdueRequestId);
    expect(
      (await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${overdueRequestId}/pause`, { requestId: crypto.randomUUID(), expectedEditVersion: overdue.edit_version }))
        .status,
    ).toBe(200);

    const answeredFindingId = await start(harness, "Replyflag");
    const answeredFinding = await payable(harness, answeredFindingId);
    await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${answeredFindingId}/findings`, {
      requestId: crypto.randomUUID(),
      expectedVersion: answeredFinding.version,
      ruleId: "component_mods",
      note: "Check mods",
    });
    const flagged = harness.app.services.cargo.runs.load(GUILD_A, answeredFindingId);
    await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${answeredFindingId}/evidence-requests`, {
      requestId: crypto.randomUUID(),
      expectedVersion: flagged.version,
      question: "Need another photo.",
    });
    const findingRequest = harness.app.sqlite.prepare("SELECT id FROM cargo_evidence_requests WHERE run_id = ?").get(answeredFindingId) as { id: string };
    await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${answeredFindingId}/evidence-requests/${findingRequest.id}/reply`, {
      requestId: crypto.randomUUID(),
      message: "Photo attached.",
    });
    expect(harness.app.services.cargo.runs.placement(harness.app.services.cargo.runs.load(GUILD_A, answeredFindingId))).toBe("flagged");

    const lossRequestId = await start(harness, "Lostwait");
    let lossRun = harness.app.services.cargo.runs.load(GUILD_A, lossRequestId);
    await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${lossRequestId}/finish`, {
      requestId: crypto.randomUUID(),
      expectedEditVersion: lossRun.edit_version,
    });
    lossRun = harness.app.services.cargo.runs.load(GUILD_A, lossRequestId);
    await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${lossRequestId}/loss`, {
      requestId: crypto.randomUUID(),
      expectedEditVersion: lossRun.edit_version,
      outcome: "sunk",
      reason: "Took on water.",
    });
    lossRun = harness.app.services.cargo.runs.load(GUILD_A, lossRequestId);
    await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${lossRequestId}/evidence-requests`, {
      requestId: crypto.randomUUID(),
      expectedVersion: lossRun.version,
      question: "Need a wreck photo.",
    });
    expect(harness.app.services.cargo.runs.placement(harness.app.services.cargo.runs.load(GUILD_A, lossRequestId))).toBe("waiting");

    const finishingId = await start(harness, "Finishboat");
    const finishing = harness.app.services.cargo.runs.load(GUILD_A, finishingId);
    await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${finishingId}/finish`, {
      requestId: crypto.randomUUID(),
      expectedEditVersion: finishing.edit_version,
    });
    expect(harness.app.services.cargo.runs.placement(harness.app.services.cargo.runs.load(GUILD_A, finishingId))).toBe("live");

    const resolvedId = await start(harness, "Resolved");
    const resolved = await payable(harness, resolvedId);
    await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${resolvedId}/findings`, {
      requestId: crypto.randomUUID(),
      expectedVersion: resolved.version,
      ruleId: "detour",
      note: "Check the route",
    });
    const openFinding = harness.app.services.cargo.runs.reviewerView(harness.app.services.cargo.runs.load(GUILD_A, resolvedId)).findings.find((item) => item.ruleId === "detour")!;
    const afterFlag = harness.app.services.cargo.runs.load(GUILD_A, resolvedId);
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${resolvedId}/findings/${openFinding.id}/dismiss`, {
          requestId: crypto.randomUUID(),
          expectedVersion: afterFlag.version,
        })
      ).status,
    ).toBe(200);
    const afterDismiss = harness.app.services.cargo.runs.reviewerView(harness.app.services.cargo.runs.load(GUILD_A, resolvedId));
    expect(afterDismiss.findings.filter((item) => item.status === "open" || (item.status === "confirmed" && item.class === "blocking"))).toEqual([]);
    expect(harness.app.services.cargo.runs.holding(harness.app.services.cargo.runs.load(GUILD_A, resolvedId))).toBe(false);
    expect(harness.app.services.cargo.runs.placement(harness.app.services.cargo.runs.load(GUILD_A, resolvedId))).toBe("review");

    const queues = {
      live: ids((await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=live`)).body),
      review: ids((await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=review`)).body),
      flagged: ids((await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=flagged`)).body),
      waiting: ids((await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=waiting`)).body),
      history: ids((await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=history`)).body),
    };
    expect(queues.waiting).toEqual(expect.arrayContaining([overdueRequestId, lossRequestId]));
    expect(queues.flagged).toContain(answeredFindingId);
    expect(queues.live).toContain(finishingId);
    expect(queues.review).toContain(resolvedId);
    const seen = [...queues.live, ...queues.review, ...queues.flagged, ...queues.waiting, ...queues.history];
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("pages reviewer history in SQL and totals paid amounts across the filtered set", async () => {
    const harness = await setup();
    const paidId = await start(harness, "Paidboat");
    const paid = await payable(harness, paidId);
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${paidId}/approve`, {
          requestId: crypto.randomUUID(),
          expectedVersion: paid.version,
          quoteHash: harness.app.services.cargo.runs.quoteHash(paid),
        })
      ).status,
    ).toBe(200);
    const source = harness.app.services.cargo.runs.load(GUILD_A, paidId);
    const insert = harness.app.sqlite.prepare(
      `INSERT INTO cargo_runs (
        guild_id, id, number, owner_user_id, vessel_id, vessel_snapshot_json, from_port_id, to_port_id, from_port_name, to_port_name,
        cargo_types_json, custom_car, state, outcome, departure, version, edit_version, ruleset_id, started_at, ended_at, submitted_at, closed_at,
        travelled_metres, max_speed_hundredths, declarations_json, payout, breakdown_json, payout_tx_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'paid', 'delivered', 'yes', 2, 2, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?)`,
    );
    const insertLine = harness.app.sqlite.prepare(
      "INSERT INTO cargo_lines (guild_id, run_id, cargo_type, loaded, delivered, lost) VALUES (?, ?, 'coal', 10, 10, 0)",
    );
    for (let index = 0; index < 45; index += 1) {
      const id = `v${(index + 1).toString(16).padStart(24, "0")}`;
      insert.run(
        GUILD_A,
        id,
        2000 + index,
        USER_B,
        source.vessel_id,
        JSON.stringify({ ...JSON.parse(source.vessel_snapshot_json), name: "Histboat" }),
        source.from_port_id,
        source.to_port_id,
        source.from_port_name,
        source.to_port_name,
        source.cargo_types_json,
        source.ruleset_id,
        `2026-10-${String((index % 27) + 1).padStart(2, "0")}T12:00:00.000Z`,
        "2026-10-20T12:00:00.000Z",
        "2026-10-20T13:00:00.000Z",
        "2026-10-20T14:00:00.000Z",
        20_000,
        1_200,
        100,
        source.breakdown_json,
        `tx-hist-${index}`,
      );
      insertLine.run(GUILD_A, id);
    }
    const first = await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=history&limit=40&offset=0`);
    expect(first.status).toBe(200);
    expect((first.body.runs as unknown[]).length).toBe(40);
    expect(first.body.total).toBe(46);
    expect(first.body.paidTotal).toBe((source.payout ?? 0) + 45 * 100);
    expect((first.body.runs as Array<{ evidence?: unknown }>).every((run) => run.evidence === undefined)).toBe(true);
    const second = await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=history&limit=40&offset=40`);
    expect((second.body.runs as unknown[]).length).toBe(6);
    const searched = await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=history&q=Paidboat`);
    expect(ids(searched.body)).toEqual([paidId]);
    const denied = await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=history&status=denied`);
    expect(denied.body.total).toBe(0);
    expect(denied.body.paidTotal).toBe(0);
    const playerHistory = await harness.call("player", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=history`);
    expect(playerHistory.status).toBe(403);
    const mine = await harness.call("player", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=mine`);
    expect(mine.status).toBe(200);
    expect((mine.body.runs as Array<{ id: string }>).some((run) => run.id === paidId)).toBe(true);

    harness.app.sqlite.prepare("UPDATE cargo_runs SET closed_at = ? WHERE id = ?").run("2027-01-01T02:10:00.000Z", paidId);
    const pacific = await harness.call(
      "reviewer",
      "GET",
      `/v1/guilds/${GUILD_A}/cargo/runs?scope=history&month=2026-12&timeZone=${encodeURIComponent("America/Los_Angeles")}&q=Paidboat`,
    );
    expect(ids(pacific.body)).toEqual([paidId]);
    const utc = await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=history&month=2026-12&timeZone=UTC&q=Paidboat`);
    expect(ids(utc.body)).toEqual([]);
  });
});
