import { afterEach, describe, expect, it } from "vitest";
import { writeAccess } from "../src/domains/cargo/access.js";
import { withImmediate } from "../src/db/tx.js";
import { GUILD_A, USER_A, USER_B, plantEvidenceFile, plantRequiredPhotos, primeWork, tempApp, walletBalance } from "./helpers.js";

const REVIEWER = "200000000000000003";
const ADMIN = "200000000000000004";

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

function startVoyage(app: ReturnType<typeof tempApp>, fromId: string, toId: string) {
  return app.services.cargo.runs.start(GUILD_A, owner(), {
    requestId: "start-request-1",
    vesselName: "Kestrel",
    propulsion: "steam",
    registrationStatus: "registered",
    fromPortId: fromId,
    toPortId: toId,
    cargo: ["coal"],
  });
}

async function preparePayable(app: ReturnType<typeof tempApp>, runId: string) {
  const cargo = app.services.cargo;
  let run = cargo.runs.load(GUILD_A, runId);
  cargo.runs.finish(GUILD_A, runId, owner(), "finish-1", run.edit_version);
  run = cargo.runs.load(GUILD_A, runId);
  cargo.runs.draft(GUILD_A, runId, owner(), {
    requestId: "draft-1",
    expectedEditVersion: run.edit_version,
    travelledMetres: 37_400,
    directMetres: 30_000,
    maxSpeedHundredths: 1_410,
    lines: [{ type: "coal", loaded: 150_262, delivered: 150_262, lost: 0 }],
  });
  run = cargo.runs.load(GUILD_A, runId);
  await cargo.runs.submit(GUILD_A, runId, owner(), "submit-1", run.edit_version, "This voyage followed the cargo rules", []);
  run = cargo.runs.load(GUILD_A, runId);
  cargo.review.verifyAttendance(GUILD_A, runId, reviewer(), run.version, "Checked the recording");
  app.sqlite
    .prepare(
      `INSERT INTO cargo_evidence (
        guild_id, id, run_id, path, thumb_path, source_hash, byte_size, width, height, category, uploader_user_id,
        finding_id, evidence_request_id, reviewer_only, resized, removed, reading_status, reading_attempts, purge_at, created_at
      ) VALUES (?, 'ev0123456789abcdef01234567', ?, ?, 'y', 'hash', 10, 10, 10, 'distance_calculator', ?, NULL, NULL, 0, 0, 0, 'none', 0, NULL, ?)`,
    )
    .run(GUILD_A, runId, plantEvidenceFile(app.dir, `${runId}-calc.png`), USER_B, new Date().toISOString());
  plantRequiredPhotos(app.sqlite, app.dir, GUILD_A, runId, USER_B);
  await cargo.evidence.validateCalculator(GUILD_A, runId);
  return cargo.runs.load(GUILD_A, runId);
}

describe("cargo domain", async () => {
  it("starts only when access and the module are on", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 10);
    expect(() =>
      app.services.cargo.runs.start(GUILD_A, owner(), {
        requestId: "start-off",
        vesselName: "Kestrel",
        propulsion: "steam",
        registrationStatus: "registered",
        fromPortId: "pt0123456789abcdef01234567",
        toPortId: "pt0123456789abcdef01234568",
        cargo: ["coal"],
      }),
    ).toThrow(/temporarily unavailable/);
  });

  it("cancels a mistaken start and sends a later cancel to a reviewer", async () => {
    const { app, from, to } = setup();
    const started = startVoyage(app, from.id, to.id);
    const runId = started.run.id;
    let run = app.services.cargo.runs.load(GUILD_A, runId);
    app.services.cargo.runs.cancel(GUILD_A, runId, owner(), "cancel-early", run.edit_version, "Wrong ship", "The ship never left port and no cargo was lost.");
    expect(app.services.cargo.runs.load(GUILD_A, runId).state).toBe("cancelled");

    const second = app.services.cargo.runs.start(GUILD_A, owner(), {
      requestId: "start-request-2",
      vesselId: started.run.id.startsWith("v") ? undefined : undefined,
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: from.id,
      toPortId: to.id,
      cargo: ["coal"],
    });
    app.sqlite
      .prepare("UPDATE cargo_runs SET started_at = ? WHERE guild_id = ? AND id = ?")
      .run(new Date(Date.now() - 11 * 60 * 1000).toISOString(), GUILD_A, second.run.id);
    run = app.services.cargo.runs.load(GUILD_A, second.run.id);
    app.services.cargo.runs.cancel(GUILD_A, second.run.id, owner(), "cancel-late", run.edit_version, "Changed plans", "The ship never left port and no cargo was lost.");
    const cancelled = app.services.cargo.runs.load(GUILD_A, second.run.id);
    expect(cancelled.state).toBe("submitted");
    expect(cancelled.outcome).toBe("cancel_request");
    expect(app.services.cargo.runs.placement(cancelled)).toBe("flagged");
  });

  it("pays a clean voyage once and reverses it for an Administrator", async () => {
    const { app, from, to } = setup();
    const started = startVoyage(app, from.id, to.id);
    const run = await preparePayable(app, started.run.id);
    expect(run.payout).toBe(605);
    expect(app.services.cargo.runs.placement(run)).toBe("review");
    const quote = app.services.cargo.runs.quoteHash(run);
    const paid = await app.services.cargo.review.approve(GUILD_A, run.id, reviewer(), "approve-1", run.version, quote) as { transactionId: string; amount: number };
    expect(paid.amount).toBe(605);
    expect(walletBalance(app.sqlite, GUILD_A, USER_B)).toBe(605);
    const replay = await app.services.cargo.review.approve(GUILD_A, run.id, reviewer(), "approve-1", run.version, quote) as { transactionId: string };
    expect(replay.transactionId).toBe(paid.transactionId);
    expect(walletBalance(app.sqlite, GUILD_A, USER_B)).toBe(605);
    expect(app.services.economy.reconcile(GUILD_A)).toEqual({ entrySum: 0, balanceSum: 0 });

    const paidRun = app.services.cargo.runs.load(GUILD_A, run.id);
    expect(() => app.services.cargo.review.reverse(GUILD_A, run.id, reviewer(), "rev-no", paidRun.version, 605, "No")).toThrow(/Administrator/);
    const preview = app.services.cargo.review.reversalPreview(GUILD_A, run.id, admin());
    app.services.cargo.review.reverse(GUILD_A, run.id, admin(), "rev-1", paidRun.version, preview.balance, "Paid in error");
    expect(walletBalance(app.sqlite, GUILD_A, USER_B)).toBe(0);
    expect(app.services.cargo.runs.load(GUILD_A, run.id).state).toBe("reversed");
    expect(app.services.economy.reconcile(GUILD_A)).toEqual({ entrySum: 0, balanceSum: 0 });
    const history = app.services.economy.history(GUILD_A, USER_B, 10);
    expect(history.some((row) => row.label === "Cargo run #1")).toBe(true);
    expect(history.some((row) => row.label === "Cargo payment reversed #1")).toBe(true);
  });

  it("keeps a confirmed blocking finding out of Review and refuses self-review", async () => {
    const { app, from, to } = setup();
    const started = startVoyage(app, from.id, to.id);
    const run = await preparePayable(app, started.run.id);
    app.services.cargo.review.raise(GUILD_A, run.id, reviewer(), run.version, "component_mods", "Seen on stream");
    const flagged = app.services.cargo.runs.load(GUILD_A, run.id);
    const finding = app.sqlite.prepare("SELECT id FROM cargo_findings WHERE guild_id = ? AND run_id = ? AND rule_id = 'component_mods'").get(GUILD_A, run.id) as { id: string };
    app.services.cargo.review.resolveFinding(GUILD_A, run.id, finding.id, reviewer(), flagged.version, "confirm", "Visible on the recording");
    const held = app.services.cargo.runs.load(GUILD_A, run.id);
    expect(app.services.cargo.runs.placement(held)).toBe("flagged");
    await expect(app.services.cargo.review.approve(GUILD_A, run.id, reviewer(), "approve-flag", held.version, app.services.cargo.runs.quoteHash(held))).rejects.toThrow(/cannot be paid/);
    await expect(
      app.services.cargo.review.approve(GUILD_A, run.id, { ...reviewer(), userId: USER_B }, "approve-self", held.version, app.services.cargo.runs.quoteHash(held)),
    ).rejects.toThrow(/own voyage/);
  });

  it("does not treat photo uploads as answering an evidence request", async () => {
    const { app, from, to } = setup();
    const started = startVoyage(app, from.id, to.id);
    const run = await preparePayable(app, started.run.id);
    app.services.cargo.review.ask(GUILD_A, run.id, reviewer(), run.version, "Need the arrival photo");
    const waiting = app.services.cargo.runs.load(GUILD_A, run.id);
    expect(app.services.cargo.runs.placement(waiting)).toBe("waiting");
    const request = app.sqlite.prepare("SELECT id FROM cargo_evidence_requests WHERE guild_id = ? AND run_id = ?").get(GUILD_A, run.id) as { id: string };
    app.sqlite
      .prepare(
        `INSERT INTO cargo_evidence (
          guild_id, id, run_id, path, thumb_path, source_hash, byte_size, width, height, category, uploader_user_id,
          finding_id, evidence_request_id, reviewer_only, resized, removed, reading_status, reading_attempts, purge_at, created_at
        ) VALUES (?, 'ev1123456789abcdef01234567', ?, 'x', 'y', 'hash2', 10, 10, 10, 'arrival', ?, NULL, ?, 0, 0, 0, 'none', 0, NULL, ?)`,
      )
      .run(GUILD_A, run.id, USER_B, request.id, new Date().toISOString());
    expect(app.services.cargo.runs.placement(app.services.cargo.runs.load(GUILD_A, run.id))).toBe("waiting");
    app.services.cargo.runs.reply(GUILD_A, run.id, request.id, owner(), { requestId: "reply-1", message: "Arrival photo attached" });
    expect(app.services.cargo.runs.placement(app.services.cargo.runs.load(GUILD_A, run.id))).not.toBe("waiting");
  });

  it("refuses payment while access is off and still allows viewing", async () => {
    const { app, from, to } = setup();
    const started = startVoyage(app, from.id, to.id);
    const run = await preparePayable(app, started.run.id);
    writeAccess(app.sqlite, { mode: "off" });
    await expect(app.services.cargo.review.approve(GUILD_A, run.id, reviewer(), "approve-off", run.version, app.services.cargo.runs.quoteHash(run))).rejects.toThrow(
      /temporarily unavailable/,
    );
    expect(app.services.cargo.runs.getForViewer(GUILD_A, run.id, owner(), false).view).toBe("player");
  });
});
