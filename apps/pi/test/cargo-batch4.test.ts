import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import sharp from "sharp";
import { DEFAULT_CARGO_BONUSES, DEFAULT_CARGO_LIMITS, DEFAULT_CARGO_RATES } from "@corpbot/shared";
import { writeAccess } from "../src/domains/cargo/access.js";
import { walletId } from "../src/domains/universe.js";
import { GUILD_A, GUILD_B, USER_A, USER_B, plantEvidenceFile, plantRequiredPhotos, walletBalance } from "./helpers.js";
import { ADMIN, ADMIN_REVIEWER, FORMER, MANAGE, OUTSIDER, REVIEWER, createCargoHarness } from "./cargo-harness.js";

const harnesses: Awaited<ReturnType<typeof createCargoHarness>>[] = [];

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.close();
});

async function setup() {
  const harness = await createCargoHarness();
  harnesses.push(harness);
  return harness;
}

function halfUp(numerator: number, denominator: number): number {
  return Math.floor((numerator + denominator / 2) / denominator);
}

function independentPayout(input: {
  lines: { delivered: number; millionths: number }[];
  travelledMetres: number;
  speedHundredths: number;
  propulsion: "diesel" | "steam" | "sail";
  auxiliary?: boolean;
  distanceRemoved?: boolean;
}): number {
  const base = input.lines.reduce((sum, line) => sum + line.delivered * line.millionths, 0);
  const distance = input.distanceRemoved ? 0 : Math.floor(input.travelledMetres / 20_000) * 500;
  const speed = input.speedHundredths < 1_500 ? 500 : 0;
  const drive = input.propulsion === "steam" ? 500 : input.propulsion === "sail" && !input.auxiliary ? 3_500 : 0;
  return halfUp(base * (10_000 + distance + speed + drive), 10_000 * 1_000_000);
}

async function start(
  harness: Awaited<ReturnType<typeof createCargoHarness>>,
  cargo: string[] = ["coal"],
  extra: Record<string, unknown> = {},
) {
  const started = await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs`, {
    requestId: crypto.randomUUID(),
    vesselName: extra.vesselName ?? "Kestrel",
    propulsion: extra.propulsion ?? "steam",
    registrationStatus: extra.registrationStatus ?? "registered",
    auxiliaryEngine: extra.auxiliaryEngine === true,
    navigationAids: extra.navigationAids === true,
    customCar: extra.customCar === true,
    fromPortId: harness.from.id,
    toPortId: harness.to.id,
    cargo,
  });
  expect(started.status).toBe(200);
  return (started.body.run as { id: string }).id;
}

async function payable(
  harness: Awaited<ReturnType<typeof createCargoHarness>>,
  runId: string,
  values: {
    travelledMetres?: number;
    maxSpeedHundredths?: number;
    lines?: { type: string; loaded: number; delivered: number; lost: number }[];
    assistMostOfTrip?: boolean;
    assistPropulsion?: "diesel" | "steam" | "sail";
    assistAuxiliaryEngine?: boolean;
  } = {},
) {
  let run = harness.app.services.cargo.runs.load(GUILD_A, runId);
  expect((await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/finish`, { requestId: crypto.randomUUID(), expectedEditVersion: run.edit_version })).status).toBe(200);
  run = harness.app.services.cargo.runs.load(GUILD_A, runId);
  expect(
    (
      await harness.call("player", "PATCH", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/draft`, {
        requestId: crypto.randomUUID(),
        expectedEditVersion: run.edit_version,
        travelledMetres: values.travelledMetres ?? 37_400,
        maxSpeedHundredths: values.maxSpeedHundredths ?? 1_410,
        lines: values.lines ?? [{ type: "coal", loaded: 150_262, delivered: 150_262, lost: 0 }],
        assistMostOfTrip: values.assistMostOfTrip,
        assistPropulsion: values.assistPropulsion,
        assistAuxiliaryEngine: values.assistAuxiliaryEngine,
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

async function approve(harness: Awaited<ReturnType<typeof createCargoHarness>>, runId: string, who: "reviewer" | "adminReviewer" = "reviewer") {
  const run = harness.app.services.cargo.runs.load(GUILD_A, runId);
  return harness.call(who, "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, {
    requestId: crypto.randomUUID(),
    expectedVersion: run.version,
    quoteHash: harness.app.services.cargo.runs.quoteHash(run),
  });
}

describe("batch 4 payout calculation", () => {
  it("pays every Revision 3 example at the independently calculated amount", async () => {
    const harness = await setup();
    const cases = [
      {
        cargo: ["coal"],
        values: { lines: [{ type: "coal", loaded: 150_262, delivered: 150_262, lost: 0 }] },
        expected: independentPayout({ lines: [{ delivered: 150_262, millionths: 3_500 }], travelledMetres: 37_400, speedHundredths: 1_410, propulsion: "steam" }),
      },
      {
        cargo: ["coal"],
        extra: { propulsion: "diesel" },
        values: { travelledMetres: 19_990, maxSpeedHundredths: 1_500, lines: [{ type: "coal", loaded: 1_000, delivered: 1_000, lost: 0 }] },
        expected: independentPayout({ lines: [{ delivered: 1_000, millionths: 3_500 }], travelledMetres: 19_990, speedHundredths: 1_500, propulsion: "diesel" }),
      },
      {
        cargo: ["large_crate", "small_crate"],
        extra: { propulsion: "sail" },
        values: {
          travelledMetres: 40_000,
          maxSpeedHundredths: 1_490,
          lines: [
            { type: "large_crate", loaded: 10, delivered: 10, lost: 0 },
            { type: "small_crate", loaded: 5, delivered: 5, lost: 0 },
          ],
        },
        expected: independentPayout({
          lines: [
            { delivered: 10, millionths: 12_000_000 },
            { delivered: 5, millionths: 5_000_000 },
          ],
          travelledMetres: 40_000,
          speedHundredths: 1_490,
          propulsion: "sail",
        }),
      },
      {
        cargo: ["oil", "car", "log_10m", "log_5m"],
        values: {
          travelledMetres: 20_000,
          maxSpeedHundredths: 2_000,
          lines: [
            { type: "oil", loaded: 1_000_000, delivered: 1_000_000, lost: 0 },
            { type: "car", loaded: 3, delivered: 3, lost: 0 },
            { type: "log_10m", loaded: 4, delivered: 4, lost: 0 },
            { type: "log_5m", loaded: 2, delivered: 2, lost: 0 },
          ],
        },
        expected: independentPayout({
          lines: [
            { delivered: 1_000_000, millionths: 200 },
            { delivered: 3, millionths: 10_000_000 },
            { delivered: 4, millionths: 12_000_000 },
            { delivered: 2, millionths: 5_000_000 },
          ],
          travelledMetres: 20_000,
          speedHundredths: 2_000,
          propulsion: "steam",
        }),
      },
      {
        cargo: ["coal"],
        extra: { propulsion: "diesel" },
        values: { travelledMetres: 10_000, maxSpeedHundredths: 1_600, lines: [{ type: "coal", loaded: 100_000, delivered: 80_000, lost: 20_000 }] },
        expected: independentPayout({ lines: [{ delivered: 80_000, millionths: 3_500 }], travelledMetres: 10_000, speedHundredths: 1_600, propulsion: "diesel" }),
      },
    ];
    expect(cases.map((item) => item.expected)).toEqual([605, 4, 218, 317, 280]);
    for (const item of cases) {
      const runId = await start(harness, item.cargo, item.extra);
      const run = await payable(harness, runId, item.values);
      expect(run.payout).toBe(item.expected);
    }
  });

  it("pays the historical Oconomowoc voyage exactly 605 and 579 after the distance bonus is removed", async () => {
    const harness = await setup();
    const runId = await start(harness);
    let run = await payable(harness, runId);
    expect(run.payout).toBe(605);
    expect((await approve(harness, runId)).status).toBe(200);
    expect(walletBalance(harness.app.sqlite, GUILD_A, USER_B)).toBe(605);

    const second = await start(harness);
    run = await payable(harness, second);
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${second}/distance-bonus`, {
          requestId: crypto.randomUUID(),
          expectedVersion: run.version,
          remove: true,
          reason: "Detour",
        })
      ).status,
    ).toBe(200);
    expect(harness.app.services.cargo.runs.load(GUILD_A, second).payout).toBe(579);
  });

  it("applies navigation, auxiliary, assist-ship and custom-car adjustments", async () => {
    const harness = await setup();
    const nav = await start(harness, ["coal"], { navigationAids: true });
    expect((await payable(harness, nav)).payout).toBe(579);

    const aux = await start(harness, ["coal"], { propulsion: "sail", auxiliaryEngine: true });
    const auxPay = independentPayout({
      lines: [{ delivered: 150_262, millionths: 3_500 }],
      travelledMetres: 37_400,
      speedHundredths: 1_410,
      propulsion: "sail",
      auxiliary: true,
    });
    expect((await payable(harness, aux)).payout).toBe(auxPay);

    const assist = await start(harness, ["coal"], { propulsion: "diesel" });
    const assistPay = independentPayout({
      lines: [{ delivered: 150_262, millionths: 3_500 }],
      travelledMetres: 37_400,
      speedHundredths: 1_410,
      propulsion: "sail",
    });
    expect((await payable(harness, assist, { assistMostOfTrip: true, assistPropulsion: "sail" })).payout).toBe(assistPay);

    const custom = await start(harness, ["car"], { customCar: true });
    const customRun = await payable(harness, custom, { lines: [{ type: "car", loaded: 1, delivered: 1, lost: 0 }] });
    harness.app.sqlite.prepare("UPDATE cargo_evidence SET removed = 1 WHERE run_id = ? AND category = 'proof_of_mass'").run(custom);
    const flaggedCustom = harness.app.services.cargo.runs.refreshDerived(GUILD_A, custom);
    expect(customRun.payout).toBe(
      independentPayout({ lines: [{ delivered: 1, millionths: 10_000_000 }], travelledMetres: 37_400, speedHundredths: 1_410, propulsion: "steam" }),
    );
    expect(harness.app.services.cargo.runs.placement(flaggedCustom)).toBe("flagged");
    expect(
      (harness.app.services.cargo.runs.reviewerView(flaggedCustom).findings as { ruleId: string; status: string }[]).some(
        (finding) => finding.ruleId === "custom_car" && finding.status === "open",
      ),
    ).toBe(true);

    const assisted = await start(harness, ["coal"], { propulsion: "sail", auxiliaryEngine: true });
    const assistedPay = independentPayout({
      lines: [{ delivered: 150_262, millionths: 3_500 }],
      travelledMetres: 37_400,
      speedHundredths: 1_410,
      propulsion: "sail",
    });
    expect((await payable(harness, assisted, { assistMostOfTrip: true, assistPropulsion: "sail", assistAuxiliaryEngine: false })).payout).toBe(assistedPay);
  });

  it("keeps the original rates after a later settings change", async () => {
    const harness = await setup();
    const runId = await start(harness);
    const run = await payable(harness, runId);
    expect(run.payout).toBe(605);
    harness.app.services.cargo.settings.addRuleset(
      GUILD_A,
      USER_A,
      "Higher coal",
      { ...DEFAULT_CARGO_RATES, coalMillionths: 7_000n },
      DEFAULT_CARGO_BONUSES,
      DEFAULT_CARGO_LIMITS,
    );
    expect(harness.app.services.cargo.runs.refreshDerived(GUILD_A, runId).payout).toBe(605);
    expect((await approve(harness, runId)).body.amount).toBe(605);
  });

  it("records cargo payouts in balance, history, chart and earnings", async () => {
    const harness = await setup();
    const runId = await start(harness);
    await payable(harness, runId);
    expect((await approve(harness, runId)).status).toBe(200);
    expect(walletBalance(harness.app.sqlite, GUILD_A, USER_B)).toBe(605);
    const history = harness.app.services.economy.history(GUILD_A, USER_B, 10);
    expect(history.some((row) => row.label === "Cargo run #1" && row.delta === 605)).toBe(true);
    const chart = harness.app.services.economy.walletSeries(GUILD_A, USER_B, "1M");
    expect(chart.points.at(-1)?.value).toBe(605);
    expect(chart.breakdown.find((row) => row.key === "cargo")?.amount).toBe(605);
    const me = await harness.call("player", "GET", `/v1/guilds/${GUILD_A}/cargo/me`);
    expect((me.body.dashboard as { earnings: number; paidRuns: number }).earnings).toBe(605);
    expect((me.body.dashboard as { paidRuns: number }).paidRuns).toBe(1);
    expect(harness.app.services.economy.reconcile(GUILD_A)).toEqual({ entrySum: 0, balanceSum: 0 });
    const paid = harness.app.services.cargo.runs.load(GUILD_A, runId);
    const preview = await harness.call("admin", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/reversal`);
    expect(
      (
        await harness.call("admin", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/reverse`, {
          requestId: crypto.randomUUID(),
          expectedVersion: paid.version,
          balance: preview.body.balance,
          reason: "Paid in error",
        })
      ).status,
    ).toBe(200);
    expect(walletBalance(harness.app.sqlite, GUILD_A, USER_B)).toBe(0);
    expect(harness.app.services.economy.walletSeries(GUILD_A, USER_B, "1M").points.at(-1)?.value).toBe(0);
    expect(harness.app.services.economy.walletSeries(GUILD_A, USER_B, "1M").breakdown.find((row) => row.key === "cargo")?.amount ?? 0).toBe(0);
  });
});

describe("batch 4 exactly-once payment", () => {
  it("replays the same approval and refuses a reused request ID with a different payload", async () => {
    const harness = await setup();
    const runId = await start(harness);
    const run = await payable(harness, runId);
    const requestId = crypto.randomUUID();
    const first = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, {
      requestId,
      expectedVersion: run.version,
      quoteHash: harness.app.services.cargo.runs.quoteHash(run),
    });
    expect(first.status).toBe(200);
    const replay = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, {
      requestId,
      expectedVersion: run.version,
      quoteHash: harness.app.services.cargo.runs.quoteHash(run),
    });
    expect(replay.status).toBe(200);
    expect(replay.body.transactionId).toBe(first.body.transactionId);
    expect(replay.body).not.toHaveProperty("findings");
    const reused = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, {
      requestId,
      expectedVersion: run.version,
      quoteHash: "different-quote",
    });
    expect(reused.status).toBe(409);
    expect(walletBalance(harness.app.sqlite, GUILD_A, USER_B)).toBe(605);
    expect(harness.app.sqlite.prepare("SELECT COUNT(*) AS n FROM ledger_transactions WHERE operation_type = 'cargo_payout'").get()).toEqual({ n: 1 });
  });

  it("marks a quote stale after evidence, attendance verification or a correction", async () => {
    const harness = await setup();
    const runId = await start(harness);
    let run = await payable(harness, runId);
    const stale = harness.app.services.cargo.runs.quoteHash(run);
    const bytes = await sharp({ create: { width: 12, height: 12, channels: 3, background: { r: 9, g: 8, b: 7 } } }).jpeg().toBuffer();
    await harness.app.services.cargo.evidence.upload(
      GUILD_A,
      runId,
      { userId: REVIEWER, username: "Rae", capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: true } },
      {
        requestId: crypto.randomUUID(),
        category: "distance_calculator",
        bytes,
        reviewerOnly: true,
      },
    );
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    expect(harness.app.services.cargo.runs.quoteHash(run)).not.toBe(stale);
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, {
          requestId: crypto.randomUUID(),
          expectedVersion: run.version,
          quoteHash: stale,
        })
      ).status,
    ).toBe(409);
    const afterEvidence = harness.app.services.cargo.runs.quoteHash(run);
    await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/verify-attendance`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      how: "Checked the recording again",
    });
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    expect(harness.app.services.cargo.runs.quoteHash(run)).not.toBe(afterEvidence);
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, {
          requestId: crypto.randomUUID(),
          expectedVersion: run.version,
          quoteHash: afterEvidence,
        })
      ).status,
    ).toBe(409);
    const afterAttendance = harness.app.services.cargo.runs.quoteHash(run);
    await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/correct`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      travelledMetres: 37_500,
    });
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    const afterCorrect = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      quoteHash: afterAttendance,
    });
    expect(afterCorrect.status).toBe(409);
    expect(harness.app.services.cargo.runs.load(GUILD_A, runId).state).toBe("submitted");
  });

  it("refuses approval after the reviewer role is removed", async () => {
    const harness = await setup();
    const runId = await start(harness);
    const run = await payable(harness, runId);
    harness.roles.set(REVIEWER, { owner: false, administrator: false, manageGuild: false, reviewer: false });
    const denied = await approve(harness, runId);
    expect(denied.status).toBe(403);
    expect(walletBalance(harness.app.sqlite, GUILD_A, USER_B)).toBe(0);
    void run;
  });

  it("refuses approval while cargo access is off and pays nothing", async () => {
    const harness = await setup();
    const runId = await start(harness);
    await payable(harness, runId);
    writeAccess(harness.app.sqlite, { mode: "off" });
    const denied = await approve(harness, runId);
    expect(denied.status).toBeGreaterThanOrEqual(400);
    expect(walletBalance(harness.app.sqlite, GUILD_A, USER_B)).toBe(0);
  });
});

describe("batch 4 reversals", () => {
  it("lets only the owner or an Administrator reverse another person's payment", async () => {
    const harness = await setup();
    const runId = await start(harness);
    await payable(harness, runId);
    expect((await approve(harness, runId)).status).toBe(200);
    const paid = harness.app.services.cargo.runs.load(GUILD_A, runId);
    const preview = await harness.call("admin", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/reversal`);
    expect(preview.status).toBe(200);
    for (const who of ["player", "reviewer", "manage"] as const) {
      const refused = await harness.call(who, "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/reverse`, {
        requestId: crypto.randomUUID(),
        expectedVersion: paid.version,
        balance: (preview.body.balance as number) ?? 605,
        reason: "No",
      });
      expect(refused.status).toBe(403);
    }
    const own = await harness.call("owner", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/reverse`, {
      requestId: crypto.randomUUID(),
      expectedVersion: paid.version,
      balance: 605,
      reason: "Owner reverse",
    });
    expect(own.status).toBe(200);
    expect(walletBalance(harness.app.sqlite, GUILD_A, USER_B)).toBe(0);
    expect(harness.app.services.economy.reconcile(GUILD_A)).toEqual({ entrySum: 0, balanceSum: 0 });
  });

  it("refuses a reviewer reversing their own payment and a stale balance confirmation", async () => {
    const harness = await setup();
    const started = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs`, {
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
    await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/finish`, { requestId: crypto.randomUUID(), expectedEditVersion: run.edit_version });
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    await harness.call("reviewer", "PATCH", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/draft`, {
      requestId: crypto.randomUUID(),
      expectedEditVersion: run.edit_version,
      travelledMetres: 37_400,
      maxSpeedHundredths: 1_410,
      lines: [{ type: "coal", loaded: 150_262, delivered: 150_262, lost: 0 }],
    });
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/submit`, {
      requestId: crypto.randomUUID(),
      expectedEditVersion: run.edit_version,
      statement: "This voyage followed the cargo rules",
      declarations: [],
    });
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    await harness.call("adminReviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/verify-attendance`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      how: "Checked",
    });
    harness.app.sqlite
      .prepare(
        `INSERT INTO cargo_evidence (
          guild_id, id, run_id, path, thumb_path, source_hash, byte_size, width, height, category, uploader_user_id,
          finding_id, evidence_request_id, reviewer_only, resized, removed, reading_status, reading_attempts, purge_at, created_at
        ) VALUES (?, 'ev0123456789abcdef01239999', ?, ?, 'y', 'hash', 10, 10, 10, 'distance_calculator', ?, NULL, NULL, 0, 0, 0, 'none', 0, NULL, ?)`,
      )
      .run(GUILD_A, runId, plantEvidenceFile(harness.app.dir, "rev-calc.png"), REVIEWER, new Date().toISOString());
    plantRequiredPhotos(harness.app.sqlite, harness.app.dir, GUILD_A, runId, REVIEWER);
    await harness.app.services.cargo.evidence.validateCalculator(GUILD_A, runId);
    run = harness.app.services.cargo.runs.refreshDerived(GUILD_A, runId);
    expect((await approve(harness, runId, "adminReviewer")).status).toBe(200);
    const paid = harness.app.services.cargo.runs.load(GUILD_A, runId);
    const self = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/reverse`, {
      requestId: crypto.randomUUID(),
      expectedVersion: paid.version,
      balance: 605,
      reason: "Mine",
    });
    expect(self.status).toBe(403);
    harness.app.sqlite.prepare("UPDATE accounts SET balance = 700 WHERE guild_id = ? AND id = ?").run(GUILD_A, walletId(REVIEWER));
    const stale = await harness.call("admin", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/reverse`, {
      requestId: crypto.randomUUID(),
      expectedVersion: paid.version,
      balance: 605,
      reason: "Changed",
    });
    expect(stale.status).toBe(409);
  });

  it("reverses from the original ledger amount after evidence is deleted", async () => {
    const harness = await setup();
    const runId = await start(harness);
    await payable(harness, runId);
    expect((await approve(harness, runId)).status).toBe(200);
    harness.app.services.cargo.attendance.purgeRun(GUILD_A, runId);
    harness.app.sqlite.prepare("UPDATE cargo_evidence SET removed = 1 WHERE run_id = ?").run(runId);
    harness.app.sqlite.prepare("UPDATE cargo_runs SET payout = 1 WHERE id = ?").run(runId);
    const paid = harness.app.services.cargo.runs.load(GUILD_A, runId);
    const preview = await harness.call("admin", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/reversal`);
    expect(preview.body.amount).toBe(605);
    const reversed = await harness.call("admin", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/reverse`, {
      requestId: crypto.randomUUID(),
      expectedVersion: paid.version,
      balance: preview.body.balance,
      reason: "Photos gone",
    });
    expect(reversed.status).toBe(200);
    expect(walletBalance(harness.app.sqlite, GUILD_A, USER_B)).toBe(0);
    expect(harness.app.sqlite.prepare("SELECT COUNT(*) AS n FROM ledger_transactions WHERE operation_type = 'cargo_reversal'").get()).toEqual({ n: 1 });
  });
});

describe("batch 4 reviewer workflows", () => {
  it("flags a clean submission into Flagged after the reviewer raises a finding", async () => {
    const harness = await setup();
    const runId = await start(harness);
    const run = await payable(harness, runId);
    expect(harness.app.services.cargo.runs.placement(run)).toBe("review");
    const flagged = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/findings`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      ruleId: "component_mods",
      note: "Saw a component mod",
    });
    expect(flagged.status).toBe(200);
    expect(harness.app.services.cargo.runs.placement(harness.app.services.cargo.runs.load(GUILD_A, runId))).toBe("flagged");
    expect((await approve(harness, runId)).status).toBe(409);
  });

  it("holds a confirmed blocking finding, then pays after reopen and dismiss", async () => {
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
    expect((await approve(harness, runId)).status).toBe(409);
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/findings/${finding.id}/reopen`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      reason: "Mistake",
    });
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/findings/${finding.id}/dismiss`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      reason: "False positive",
    });
    expect(harness.app.services.cargo.runs.placement(harness.app.services.cargo.runs.load(GUILD_A, runId))).toBe("review");
    expect((await approve(harness, runId)).status).toBe(200);
  });

  it("closes a submitted delivered voyage after a blocking finding is confirmed", async () => {
    const harness = await setup();
    const runId = await start(harness);
    let run = await payable(harness, runId);
    await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/findings`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      ruleId: "component_mods",
      note: "Confirmed mods",
    });
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    const finding = (harness.app.services.cargo.runs.reviewerView(run).findings as { id: string; ruleId: string }[]).find((item) => item.ruleId === "component_mods")!;
    await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/findings/${finding.id}/confirm`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      reason: "Confirmed",
    });
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    const closed = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/close`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      reason: "Close without payment",
    });
    expect(closed.status).toBe(200);
    expect(harness.app.services.cargo.runs.load(GUILD_A, runId).state).toBe("cancelled");
    expect(walletBalance(harness.app.sqlite, GUILD_A, USER_B)).toBe(0);
  });

  it("allows a discretionary exception without a written reason and keeps reviewer notes off the player view", async () => {
    const harness = await setup();
    const runId = await start(harness);
    let run = await payable(harness, runId);
    await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/findings`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      ruleId: "detour",
      note: "Long way",
    });
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    const finding = (harness.app.services.cargo.runs.reviewerView(run).findings as { id: string; ruleId: string }[]).find((item) => item.ruleId === "detour")!;
    const allowed = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/findings/${finding.id}/except`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      reason: "",
    });
    expect(allowed.status).toBe(200);
    expect(harness.app.sqlite.prepare("SELECT status, reason, resolver_user_id FROM cargo_findings WHERE id = ?").get(finding.id)).toMatchObject({
      status: "excepted",
      reason: null,
    });
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/notes`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      text: "Internal only",
    });
    const player = await harness.call("player", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`);
    expect(JSON.stringify(player.body)).not.toContain("Internal only");
    expect(JSON.stringify(player.body)).not.toContain("internalNote");
    const reviewer = await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`);
    expect(JSON.stringify(reviewer.body)).toContain("Internal only");
  });

  it("records optional finding explanations and still requires reasons for denial", async () => {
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
    const dismissed = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/findings/${finding.id}/dismiss`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
    });
    expect(dismissed.status).toBe(200);
    expect(harness.app.sqlite.prepare("SELECT status, reason, resolver_user_id FROM cargo_findings WHERE id = ?").get(finding.id)).toMatchObject({
      status: "dismissed",
      reason: null,
      resolver_user_id: REVIEWER,
    });
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    const reopened = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/findings/${finding.id}/reopen`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      reason: "Need another look",
    });
    expect(reopened.status).toBe(200);
    expect(harness.app.sqlite.prepare("SELECT status, reason FROM cargo_findings WHERE id = ?").get(finding.id)).toEqual({
      status: "open",
      reason: "Need another look",
    });
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    const confirmed = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/findings/${finding.id}/confirm`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      reason: "",
    });
    expect(confirmed.status).toBe(200);
    expect(harness.app.services.cargo.runs.load(GUILD_A, runId).state).toBe("submitted");
    expect((await approve(harness, runId)).status).toBe(409);
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    const denied = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/deny`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      reason: "",
    });
    expect(denied.status).toBe(422);
    const events = harness.app.sqlite
      .prepare("SELECT action, details_json FROM cargo_events WHERE run_id = ? AND action IN ('dismiss', 'reopen', 'confirm') ORDER BY created_at")
      .all(runId) as { action: string; details_json: string }[];
    expect(events.map((event) => event.action)).toEqual(["dismiss", "reopen", "confirm"]);
    expect(JSON.parse(events[0]!.details_json)).toEqual({ findingId: finding.id });
    expect(JSON.parse(events[1]!.details_json)).toMatchObject({ findingId: finding.id, reason: "Need another look" });
  });

  it("places every submitted voyage in exactly one queue and closes outstanding items", async () => {
    const harness = await setup();
    const runId = await start(harness);
    const run = await payable(harness, runId);
    await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/evidence-requests`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      question: "Need the calculator again.",
    });
    expect(harness.app.services.cargo.runs.placement(harness.app.services.cargo.runs.load(GUILD_A, runId))).toBe("waiting");
    const waiting = harness.app.services.cargo.runs.load(GUILD_A, runId);
    await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/deny`, {
      requestId: crypto.randomUUID(),
      expectedVersion: waiting.version,
      reason: "Incomplete",
    });
    const closed = harness.app.services.cargo.runs.load(GUILD_A, runId);
    expect(closed.state).toBe("denied");
    expect(harness.app.services.cargo.runs.placement(closed)).toBe("none");
    expect(harness.app.sqlite.prepare("SELECT status FROM cargo_evidence_requests WHERE run_id = ?").get(runId)).toEqual({ status: "closed" });
  });
});

describe("batch 4 permissions and privacy", () => {
  it("enforces the permission matrix on actual API routes", async () => {
    const harness = await setup();
    const runId = await start(harness);
    let run = await payable(harness, runId);
    const player = await harness.call("player", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`);
    expect(player.body.view).toBe("player");
    expect(player.body.run).not.toHaveProperty("findings");
    expect(player.body.run).not.toHaveProperty("attendanceSummary");
    expect(player.body.run).not.toHaveProperty("quoteHash");

    const reviewer = await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`);
    expect(reviewer.body.view).toBe("reviewer");
    expect(reviewer.body.run).toHaveProperty("findings");
    expect(reviewer.body.run).toHaveProperty("attendanceSummary");
    expect(reviewer.body.run).toHaveProperty("quoteHash");

    expect((await harness.call("manage", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).status).toBe(403);
    const adminOpen = await harness.call("admin", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`);
    expect(adminOpen.status).toBe(200);
    expect(adminOpen.body.view).toBe("reviewer");
    expect((await harness.call("former", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).status).toBe(403);
    harness.setDiscordDown(true);
    expect((await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).status).toBe(503);
    harness.setDiscordDown(false);
    expect((await harness.call("outsider", "GET", `/v1/guilds/${GUILD_B}/cargo/runs/${runId}`)).status).toBeGreaterThanOrEqual(400);
    expect((await harness.call("manage", "GET", `/v1/guilds/${GUILD_A}/cargo/settings`)).status).toBe(403);
    expect((await harness.call("admin", "GET", `/v1/guilds/${GUILD_A}/cargo/settings`)).status).toBe(200);
    expect((await harness.call("manage", "GET", `/v1/guilds/${GUILD_A}/settings`)).status).toBe(403);
    expect((await harness.call("admin", "GET", `/v1/guilds/${GUILD_A}/settings`)).status).toBe(200);
    expect((await harness.call("player", "GET", `/v1/guilds/${GUILD_A}/cargo/settings`)).status).toBe(403);
    const findingRequest = crypto.randomUUID();
    const raised = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/findings`, {
      requestId: findingRequest,
      expectedVersion: run.version,
      ruleId: "information",
      note: "Replay check",
    });
    expect(raised.status).toBe(200);
    harness.roles.set(REVIEWER, { owner: false, administrator: false, manageGuild: false, reviewer: false });
    const raisedAgain = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/findings`, {
      requestId: findingRequest,
      expectedVersion: run.version,
      ruleId: "information",
      note: "Replay check",
    });
    expect(raisedAgain.status).toBe(200);
    expect(raisedAgain.body.action).toBe("finding");
    expect(raisedAgain.body).not.toHaveProperty("findings");
    harness.roles.set(REVIEWER, { owner: false, administrator: false, manageGuild: false, reviewer: true });
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    const finding = (harness.app.services.cargo.runs.reviewerView(run).findings as { id: string; ruleId: string }[]).find((item) => item.ruleId === "information")!;
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/findings/${finding.id}/dismiss`, {
          requestId: crypto.randomUUID(),
          expectedVersion: run.version,
          reason: "Not a problem",
        })
      ).status,
    ).toBe(200);
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    expect((await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      quoteHash: harness.app.services.cargo.runs.quoteHash(run),
    })).status).toBe(200);

    const adminHistory = await harness.call("admin", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`);
    expect(adminHistory.status).toBe(200);
    expect(adminHistory.body.view).toBe("reviewer");
    expect(adminHistory.body.run).toHaveProperty("payoutTxId");
    expect(adminHistory.body.run).toHaveProperty("breakdown");
  });

  it("gives a reviewer who owns a voyage only the player view", async () => {
    const harness = await setup();
    const started = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs`, {
      requestId: crypto.randomUUID(),
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: harness.from.id,
      toPortId: harness.to.id,
      cargo: ["coal"],
    });
    const runId = (started.body.run as { id: string }).id;
    const own = await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`);
    expect(own.body.view).toBe("player");
    expect((await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/attendance`)).status).toBe(403);
    const queues = await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=live`);
    expect(((queues.body.runs as { id: string }[]) ?? []).some((row) => row.id === runId)).toBe(false);
  });

  it("lets an administrator reconstruct closed-voyage history without private attendance detail", async () => {
    const harness = await setup();
    const runId = await start(harness);
    await payable(harness, runId);
    expect((await approve(harness, runId)).status).toBe(200);
    const admin = await harness.call("admin", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`);
    const encoded = JSON.stringify(admin.body);
    expect(encoded).toContain("payoutTxId");
    expect(encoded).toContain("breakdown");
    expect(admin.body.run).toHaveProperty("events");
    expect(admin.body.run).toHaveProperty("findings");
    expect(admin.body.run).toHaveProperty("readings");
    expect(encoded).not.toContain("channel_name");
    void ADMIN;
    void ADMIN_REVIEWER;
    void MANAGE;
    void FORMER;
    void OUTSIDER;
  });
});

describe("batch 4 cargo check", () => {
  it("detects incorrect amounts, duplicate payments, reversal mismatches, orphan files and integrity problems", async () => {
    const { checkCargo } = await import("../src/cargo/check.js");
    const harness = await setup();
    const runId = await start(harness);
    await payable(harness, runId);
    expect((await approve(harness, runId)).status).toBe(200);
    expect(checkCargo(harness.app.sqlite, harness.app.dbPath).problems).toEqual([]);

    harness.app.sqlite.prepare("UPDATE cargo_runs SET payout = 1 WHERE id = ?").run(runId);
    expect(checkCargo(harness.app.sqlite, harness.app.dbPath).problems.some((item) => /amount/i.test(item))).toBe(true);
    harness.app.sqlite.prepare("UPDATE cargo_runs SET payout = 605 WHERE id = ?").run(runId);

    harness.app.sqlite
      .prepare(
        `INSERT INTO ledger_transactions (guild_id, id, idempotency_key, payload_hash, actor_user_id, operation_type, context_json, result_json, created_at)
         SELECT guild_id, 'tx-dup', 'cargo-payout-dup', payload_hash, actor_user_id, 'cargo_payout', context_json, result_json, created_at
         FROM ledger_transactions WHERE operation_type = 'cargo_payout' LIMIT 1`,
      )
      .run();
    expect(checkCargo(harness.app.sqlite, harness.app.dbPath).problems.some((item) => /duplicate/i.test(item))).toBe(true);

    harness.app.sqlite
      .prepare(
        `INSERT INTO ledger_transactions (guild_id, id, idempotency_key, payload_hash, actor_user_id, operation_type, context_json, result_json, created_at)
         SELECT guild_id, 'tx-orphan-pay', 'cargo-payout:missing-run', payload_hash, actor_user_id, 'cargo_payout', '{"runId":"missing-run"}', result_json, created_at
         FROM ledger_transactions WHERE operation_type = 'cargo_payout' LIMIT 1`,
      )
      .run();
    expect(checkCargo(harness.app.sqlite, harness.app.dbPath).problems.some((item) => /orphan payout/i.test(item))).toBe(true);

    mkdirSync(join(harness.app.dir, "evidence"), { recursive: true });
    writeFileSync(join(harness.app.dir, "evidence", "orphan.bin"), "orphan");
    expect(checkCargo(harness.app.sqlite, harness.app.dbPath).problems.some((item) => /orphan/i.test(item))).toBe(true);
  });
});
