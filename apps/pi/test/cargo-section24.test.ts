import { afterEach, describe, expect, it } from "vitest";
import { writeAccess } from "../src/domains/cargo/access.js";
import { withImmediate } from "../src/db/tx.js";
import { GUILD_A, USER_A, USER_B, plantEvidenceFile, plantRequiredPhotos, primeWork, tempApp, walletBalance } from "./helpers.js";

const REVIEWER = "200000000000000003";
const ADMIN = "200000000000000004";
const MANAGE = "200000000000000005";
const apps: ReturnType<typeof tempApp>[] = [];

afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

function setup() {
  const app = tempApp();
  apps.push(app);
  primeWork(app.services, GUILD_A, 10);
  withImmediate(app.sqlite, async () => {
    app.services.universe.ensurePersonUnlocked(GUILD_A, USER_B, "Bea");
    app.services.universe.ensurePersonUnlocked(GUILD_A, REVIEWER, "Rae");
    app.services.universe.ensurePersonUnlocked(GUILD_A, ADMIN, "Ada");
    app.services.universe.ensurePersonUnlocked(GUILD_A, MANAGE, "Mo");
  });
  writeAccess(app.sqlite, { mode: "pilot", guildIds: [GUILD_A] });
  const settings = app.services.cargo.settings.get(GUILD_A);
  app.services.cargo.settings.update(GUILD_A, USER_A, settings.revision, { enabled: true, reviewerRoleId: "300000000000000001" });
  const from = app.services.cargo.settings.addPort(GUILD_A, "Oconomowoc", "OCO");
  const to = app.services.cargo.settings.addPort(GUILD_A, "Milwaukee", "MKE");
  return { app, from, to };
}

function owner() {
  return { userId: USER_B, username: "Bea", capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: false } };
}

function reviewer() {
  return { userId: REVIEWER, username: "Rae", capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: true } };
}

function admin() {
  return { userId: ADMIN, username: "Ada", capabilities: { owner: false, administrator: true, manageGuild: true, reviewer: false } };
}

function manageGuild() {
  return { userId: MANAGE, username: "Mo", capabilities: { owner: false, administrator: false, manageGuild: true, reviewer: false } };
}

function start(app: ReturnType<typeof tempApp>, fromId: string, toId: string, cargo: ("coal" | "oil" | "large_crate" | "small_crate" | "car" | "log_10m" | "log_5m")[] = ["coal"], requestId = "start-s24") {
  return app.services.cargo.runs.start(GUILD_A, owner(), {
    requestId,
    vesselName: "Kestrel",
    propulsion: "steam",
    registrationStatus: "registered",
    fromPortId: fromId,
    toPortId: toId,
    cargo,
  });
}

function insertCalculator(app: ReturnType<typeof tempApp>, runId: string) {
  app.sqlite
    .prepare(
      `INSERT INTO cargo_evidence (
        guild_id, id, run_id, path, thumb_path, source_hash, byte_size, width, height, category, uploader_user_id,
        finding_id, evidence_request_id, reviewer_only, resized, removed, reading_status, reading_attempts, purge_at, created_at
      ) VALUES (?, ?, ?, ?, 'y', ?, 10, 10, 10, 'distance_calculator', ?, NULL, NULL, 0, 0, 0, 'none', 0, NULL, ?)`,
    )
    .run(GUILD_A, `ev${runId.slice(1, 25)}`, runId, plantEvidenceFile(app.dir, `${runId}-calc.png`), `hash-${runId}`, USER_B, new Date().toISOString());
}

async function preparePayable(
  app: ReturnType<typeof tempApp>,
  runId: string,
  lines: { type: "coal" | "oil" | "large_crate" | "small_crate" | "car" | "log_10m" | "log_5m"; loaded: number; delivered: number; lost: number }[] = [
    { type: "coal", loaded: 150_262, delivered: 150_262, lost: 0 },
  ],
) {
  let run = app.services.cargo.runs.load(GUILD_A, runId);
  app.services.cargo.runs.finish(GUILD_A, runId, owner(), `finish-${runId}`, run.edit_version);
  run = app.services.cargo.runs.load(GUILD_A, runId);
  app.services.cargo.runs.draft(GUILD_A, runId, owner(), {
    requestId: `draft-${runId}`,
    expectedEditVersion: run.edit_version,
    travelledMetres: 37_400,
    directMetres: 30_000,
    maxSpeedHundredths: 1_410,
    lines,
  });
  run = app.services.cargo.runs.load(GUILD_A, runId);
  await app.services.cargo.runs.submit(GUILD_A, runId, owner(), `submit-${runId}`, run.edit_version, "This voyage followed the cargo rules", []);
  run = app.services.cargo.runs.load(GUILD_A, runId);
  app.services.cargo.review.verifyAttendance(GUILD_A, runId, reviewer(), run.version, "Checked the recording");
  insertCalculator(app, runId);
  plantRequiredPhotos(app.sqlite, app.dir, GUILD_A, runId, USER_B);
  await app.services.cargo.evidence.validateCalculator(GUILD_A, runId);
  return app.services.cargo.runs.refreshDerived(GUILD_A, runId);
}

describe("cargo section 24", async () => {
  it("starts mixed cargo and pays the mixed example after a reviewer correction", async () => {
    const { app, from, to } = setup();
    const started = start(app, from.id, to.id, ["oil", "car", "log_10m", "log_5m"]);
    expect(started.run.lines.map((line) => line.type)).toEqual(["oil", "car", "log_10m", "log_5m"]);
    let run = await preparePayable(app, started.run.id, [
      { type: "oil", loaded: 1_000_000, delivered: 1_000_000, lost: 0 },
      { type: "car", loaded: 3, delivered: 3, lost: 0 },
      { type: "log_10m", loaded: 4, delivered: 4, lost: 0 },
      { type: "log_5m", loaded: 2, delivered: 2, lost: 0 },
    ]);
    app.services.cargo.review.correct(GUILD_A, run.id, reviewer(), run.version, {
      travelledMetres: 20_000,
      maxSpeedHundredths: 2_000,
      lines: [
        { type: "oil", loaded: 1_000_000, delivered: 1_000_000, lost: 0 },
        { type: "car", loaded: 3, delivered: 3, lost: 0 },
        { type: "log_10m", loaded: 4, delivered: 4, lost: 0 },
        { type: "log_5m", loaded: 2, delivered: 2, lost: 0 },
      ],
    });
    run = app.services.cargo.runs.load(GUILD_A, run.id);
    expect(run.payout).toBe(317);
  });

  it("flags combined crate capacity just above the limit", async () => {
    const { app, from, to } = setup();
    const started = start(app, from.id, to.id, ["large_crate", "small_crate"]);
    const run = await preparePayable(app, started.run.id, [
      { type: "large_crate", loaded: 40, delivered: 40, lost: 0 },
      { type: "small_crate", loaded: 21, delivered: 21, lost: 0 },
    ]);
    const finding = app.sqlite.prepare("SELECT status FROM cargo_findings WHERE guild_id = ? AND run_id = ? AND rule_id = 'over_capacity'").get(GUILD_A, run.id) as
      | { status: string }
      | undefined;
    expect(finding?.status).toBe("open");
    expect(app.services.cargo.runs.placement(run)).toBe("flagged");
  });

  it("lets a mistaken component-mod report be dismissed and paid", async () => {
    const { app, from, to } = setup();
    const started = start(app, from.id, to.id);
    const run = await preparePayable(app, started.run.id);
    app.services.cargo.review.raise(GUILD_A, run.id, reviewer(), run.version, "component_mods", "Reported by mistake");
    const flagged = app.services.cargo.runs.load(GUILD_A, run.id);
    const finding = app.sqlite.prepare("SELECT id FROM cargo_findings WHERE guild_id = ? AND run_id = ? AND rule_id = 'component_mods'").get(GUILD_A, run.id) as { id: string };
    app.services.cargo.review.resolveFinding(GUILD_A, run.id, finding.id, reviewer(), flagged.version, "dismiss", "Wrong voyage");
    const payable = app.services.cargo.runs.refreshDerived(GUILD_A, run.id);
    expect(app.services.cargo.runs.placement(payable)).toBe("review");
    const paid = await app.services.cargo.review.approve(GUILD_A, run.id, reviewer(), "approve-dismissed", payable.version, app.services.cargo.runs.quoteHash(payable)) as {
      amount: number;
    };
    expect(paid.amount).toBe(605);
  });

  it("records a mistaken confirmation, reopen and dismiss", async () => {
    const { app, from, to } = setup();
    const started = start(app, from.id, to.id);
    const run = await preparePayable(app, started.run.id);
    app.services.cargo.review.raise(GUILD_A, run.id, reviewer(), run.version, "component_mods", "Seen");
    let current = app.services.cargo.runs.load(GUILD_A, run.id);
    const finding = app.sqlite.prepare("SELECT id FROM cargo_findings WHERE guild_id = ? AND run_id = ? AND rule_id = 'component_mods'").get(GUILD_A, run.id) as { id: string };
    app.services.cargo.review.resolveFinding(GUILD_A, run.id, finding.id, reviewer(), current.version, "confirm", "Looked confirmed");
    current = app.services.cargo.runs.load(GUILD_A, run.id);
    app.services.cargo.review.resolveFinding(GUILD_A, run.id, finding.id, reviewer(), current.version, "reopen", "Misread the clip");
    current = app.services.cargo.runs.load(GUILD_A, run.id);
    app.services.cargo.review.resolveFinding(GUILD_A, run.id, finding.id, reviewer(), current.version, "dismiss", "No component mods");
    const events = app.sqlite.prepare("SELECT action FROM cargo_events WHERE guild_id = ? AND run_id = ? AND action IN ('confirm', 'reopen', 'dismiss') ORDER BY created_at, rowid").all(GUILD_A, run.id) as {
      action: string;
    }[];
    expect(events.map((row) => row.action)).toEqual(["confirm", "reopen", "dismiss"]);
  });

  it("keeps loss reports and cancel requests out of Review", async () => {
    const { app, from, to } = setup();
    const loss = start(app, from.id, to.id, ["coal"], "start-loss");
    let run = app.services.cargo.runs.load(GUILD_A, loss.run.id);
    app.services.cargo.runs.reportLoss(GUILD_A, run.id, owner(), "loss-s24", run.edit_version, "sunk");
    run = app.services.cargo.runs.load(GUILD_A, run.id);
    expect(app.services.cargo.runs.placement(run)).toBe("flagged");
    expect(run.payout).toBeNull();

    const cancel = start(app, from.id, to.id, ["coal"], "start-cancel-late");
    app.sqlite.prepare("UPDATE cargo_runs SET started_at = ? WHERE guild_id = ? AND id = ?").run(new Date(Date.now() - 11 * 60 * 1000).toISOString(), GUILD_A, cancel.run.id);
    run = app.services.cargo.runs.load(GUILD_A, cancel.run.id);
    app.services.cargo.runs.cancel(GUILD_A, run.id, owner(), "cancel-s24", run.edit_version, "Changed plans", "The ship never left port and no cargo was lost.");
    expect(app.services.cargo.runs.placement(app.services.cargo.runs.load(GUILD_A, run.id))).toBe("flagged");
  });

  it("removes the distance bonus, records the reason and changes the quote", async () => {
    const { app, from, to } = setup();
    const started = start(app, from.id, to.id);
    const run = await preparePayable(app, started.run.id);
    const before = app.services.cargo.runs.quoteHash(run);
    app.services.cargo.review.distanceBonus(GUILD_A, run.id, reviewer(), run.version, true, "Detour");
    const after = app.services.cargo.runs.load(GUILD_A, run.id);
    expect(after.payout).toBe(579);
    expect(after.distance_bonus_reason).toBe("Detour");
    expect(app.services.cargo.runs.quoteHash(after)).not.toBe(before);
  });

  it("refuses reversal for Manage Guild and for the recipient", async () => {
    const { app, from, to } = setup();
    const started = start(app, from.id, to.id);
    const run = await preparePayable(app, started.run.id);
    await app.services.cargo.review.approve(GUILD_A, run.id, reviewer(), "approve-rev", run.version, app.services.cargo.runs.quoteHash(run));
    const paid = app.services.cargo.runs.load(GUILD_A, run.id);
    expect(() => app.services.cargo.review.reverse(GUILD_A, run.id, manageGuild(), "rev-manage", paid.version, 605, "No")).toThrow(/Administrator/);
    expect(() =>
      app.services.cargo.review.reverse(GUILD_A, run.id, { ...admin(), userId: USER_B }, "rev-self", paid.version, 605, "No"),
    ).toThrow(/own voyage/);
    expect(walletBalance(app.sqlite, GUILD_A, USER_B)).toBe(605);
  });

  it("sends a cancel with a departure photo to a reviewer", async () => {
    const { app, from, to } = setup();
    const started = start(app, from.id, to.id);
    insertCalculator(app, started.run.id);
    app.sqlite
      .prepare(
        `INSERT INTO cargo_evidence (
          guild_id, id, run_id, path, thumb_path, source_hash, byte_size, width, height, category, uploader_user_id,
          finding_id, evidence_request_id, reviewer_only, resized, removed, reading_status, reading_attempts, purge_at, created_at
        ) VALUES (?, 'evaaaaaaaaaaaaaaaaaaaaaaaa', ?, 'x', 'y', 'depart', 10, 10, 10, 'departure', ?, NULL, NULL, 0, 0, 0, 'none', 0, NULL, ?)`,
      )
      .run(GUILD_A, started.run.id, USER_B, new Date().toISOString());
    app.services.cargo.runs.refreshDerived(GUILD_A, started.run.id);
    const run = app.services.cargo.runs.load(GUILD_A, started.run.id);
    app.services.cargo.runs.cancel(GUILD_A, run.id, owner(), "cancel-departed", run.edit_version, "Turned back", "The ship never left port and no cargo was lost.");
    const cancelled = app.services.cargo.runs.load(GUILD_A, run.id);
    expect(cancelled.state).toBe("submitted");
    expect(cancelled.outcome).toBe("cancel_request");
  });

  it("accepts a loss report with no photos and blank quantities", async () => {
    const { app, from, to } = setup();
    const started = start(app, from.id, to.id);
    const run = app.services.cargo.runs.load(GUILD_A, started.run.id);
    app.services.cargo.runs.reportLoss(GUILD_A, run.id, owner(), "loss-blank", run.edit_version, "sunk");
    const reported = app.services.cargo.runs.load(GUILD_A, run.id);
    expect(reported.state).toBe("submitted");
    expect(reported.outcome).toBe("sunk");
    expect(app.sqlite.prepare("SELECT COUNT(*) AS n FROM ledger_transactions WHERE guild_id = ? AND operation_type = 'cargo_payout'").get(GUILD_A)).toEqual({ n: 0 });
  });

  it("sums short attendance interruptions and never reports unknown time as present", async () => {
    const { app, from, to } = setup();
    const started = start(app, from.id, to.id);
    const attendance = app.services.cargo.attendance;
    attendance.closeOpen(GUILD_A, started.run.id, "2026-12-30T10:00:00.000Z");
    attendance.openInterval({ guildId: GUILD_A, runId: started.run.id, userId: USER_B, kind: "voice", status: "present", at: "2026-12-30T10:00:00.000Z" });
    attendance.closeOpenFor(GUILD_A, started.run.id, USER_B, "2026-12-30T10:10:00.000Z");
    attendance.openInterval({ guildId: GUILD_A, runId: started.run.id, userId: USER_B, kind: "voice", status: "absent", at: "2026-12-30T10:10:00.000Z" });
    attendance.closeOpenFor(GUILD_A, started.run.id, USER_B, "2026-12-30T10:12:00.000Z");
    attendance.openInterval({ guildId: GUILD_A, runId: started.run.id, userId: USER_B, kind: "voice", status: "present", at: "2026-12-30T10:12:00.000Z" });
    attendance.closeOpenFor(GUILD_A, started.run.id, USER_B, "2026-12-30T10:20:00.000Z");
    attendance.openInterval({ guildId: GUILD_A, runId: started.run.id, userId: USER_B, kind: "voice", status: "absent", at: "2026-12-30T10:20:00.000Z" });
    attendance.closeOpenFor(GUILD_A, started.run.id, USER_B, "2026-12-30T10:23:00.000Z");
    attendance.openInterval({ guildId: GUILD_A, runId: started.run.id, userId: USER_B, kind: "voice", status: "unknown", at: "2026-12-30T10:23:00.000Z" });
    attendance.closeOpenFor(GUILD_A, started.run.id, USER_B, "2026-12-30T10:25:00.000Z");
    const totals = attendance.totals(GUILD_A, started.run.id, "2026-12-30T10:25:00.000Z");
    expect(totals.voiceAbsentMs).toBe(5 * 60 * 1000);
    expect(totals.voiceUnknownMs).toBe(2 * 60 * 1000);
    expect(totals.voicePresentMs).toBe(18 * 60 * 1000);
    expect(attendance.summary(GUILD_A, started.run.id, "2026-12-30T10:25:00.000Z").row.text).not.toMatch(/Complete/);
  });

  it("raises voyage age after one calendar month and deemed sunk after 30 days at sea", async () => {
    const { app, from, to } = setup();
    const aged = start(app, from.id, to.id, ["coal"], "start-age");
    app.sqlite.prepare("UPDATE cargo_runs SET started_at = ? WHERE guild_id = ? AND id = ?").run("2026-01-31T12:00:00.000Z", GUILD_A, aged.run.id);
    const agedRun = await preparePayable(app, aged.run.id);
    app.sqlite.prepare("UPDATE cargo_runs SET submitted_at = ? WHERE guild_id = ? AND id = ?").run("2026-03-01T12:00:00.001Z", GUILD_A, aged.run.id);
    const agedChecked = app.services.cargo.runs.refreshDerived(GUILD_A, aged.run.id);
    expect(
      (app.sqlite.prepare("SELECT status FROM cargo_findings WHERE guild_id = ? AND run_id = ? AND rule_id = 'voyage_age'").get(GUILD_A, aged.run.id) as { status: string } | undefined)
        ?.status,
    ).toBe("open");
    expect(app.services.cargo.runs.placement(agedChecked)).toBe("flagged");
    void agedRun;

    const sea = start(app, from.id, to.id, ["coal"], "start-sea");
    app.sqlite.prepare("UPDATE cargo_runs SET started_at = ? WHERE guild_id = ? AND id = ?").run("2026-01-01T00:00:00.000Z", GUILD_A, sea.run.id);
    const seaRun = app.services.cargo.runs.load(GUILD_A, sea.run.id);
    app.services.cargo.runs.pause(GUILD_A, sea.run.id, owner(), "pause-sea", seaRun.edit_version);
    app.sqlite.prepare("UPDATE cargo_runs SET started_at = ? WHERE guild_id = ? AND id = ?").run("2026-01-01T00:00:00.000Z", GUILD_A, sea.run.id);
    const seaChecked = app.services.cargo.runs.refreshDerived(GUILD_A, sea.run.id);
    expect(
      (app.sqlite.prepare("SELECT status FROM cargo_findings WHERE guild_id = ? AND run_id = ? AND rule_id = 'deemed_sunk'").get(GUILD_A, sea.run.id) as { status: string } | undefined)
        ?.status,
    ).toBe("open");
    expect(app.services.cargo.runs.placement(seaChecked)).toBe("flagged");
  });

  it("does not replay a request ID used by another person or action", async () => {
    const { app, from, to } = setup();
    const started = start(app, from.id, to.id);
    const run = await preparePayable(app, started.run.id);
    await app.services.cargo.review.approve(GUILD_A, run.id, reviewer(), "shared-request", run.version, app.services.cargo.runs.quoteHash(run));
    await expect(app.services.cargo.review.approve(GUILD_A, run.id, admin(), "shared-request", run.version, app.services.cargo.runs.quoteHash(run))).rejects.toThrow();
    expect(walletBalance(app.sqlite, GUILD_A, USER_B)).toBe(605);
  });

  it("hides a reviewer's own voyage from their queues", async () => {
    const { app, from, to } = setup();
    const started = app.services.cargo.runs.start(GUILD_A, reviewer(), {
      requestId: "start-own",
      vesselName: "Own",
      propulsion: "diesel",
      registrationStatus: "registered",
      fromPortId: from.id,
      toPortId: to.id,
      cargo: ["coal"],
    });
    expect(app.services.cargo.runs.list(GUILD_A, reviewer(), "live").some((run) => run.id === started.run.id)).toBe(false);
    expect(app.services.cargo.runs.getForViewer(GUILD_A, started.run.id, reviewer(), true).view).toBe("player");
  });
});
