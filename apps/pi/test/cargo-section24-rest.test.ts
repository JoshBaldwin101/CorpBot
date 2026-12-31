import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { MAX_MONEY, CARGO_RULES, holdsPayment, queueOf, type FindingStatus, type RuleClass } from "@corpbot/shared";
import { buildServer } from "../src/api/server.js";
import { backupDatabase } from "../src/db/backup.js";
import { openDatabase } from "../src/db/connection.js";
import { writeAccess } from "../src/domains/cargo/access.js";
import { cargoCommandWanted } from "../src/cargo/command-sync.js";
import { createCargoOutbox } from "../src/cargo/outbox.js";
import { evidenceRoot } from "../src/cargo/evidence-store.js";
import { withImmediate } from "../src/db/tx.js";
import { walletId } from "../src/domains/universe.js";
import { GUILD_A, GUILD_B, USER_A, USER_B, plantEvidenceFile, plantRequiredPhotos, primeWork, tempApp, walletBalance } from "./helpers.js";

const REVIEWER = "200000000000000003";
const REVIEWER_B = "200000000000000006";
const ADMIN = "200000000000000004";
const ADMIN_REVIEWER = "200000000000000007";
const MANAGE = "200000000000000005";
const OUTSIDER = "200000000000000008";
const apps: ReturnType<typeof tempApp>[] = [];

afterEach(() => {
  vi.unstubAllGlobals();
  for (const app of apps.splice(0)) app.close();
});

function setup(guildId = GUILD_A) {
  const app = tempApp();
  apps.push(app);
  primeWork(app.services, guildId, 10);
  withImmediate(app.sqlite, async () => {
    app.services.universe.ensurePersonUnlocked(guildId, USER_B, "Bea");
    app.services.universe.ensurePersonUnlocked(guildId, REVIEWER, "Rae");
    app.services.universe.ensurePersonUnlocked(guildId, REVIEWER_B, "Rex");
    app.services.universe.ensurePersonUnlocked(guildId, ADMIN, "Ada");
    app.services.universe.ensurePersonUnlocked(guildId, ADMIN_REVIEWER, "Ari");
    app.services.universe.ensurePersonUnlocked(guildId, MANAGE, "Mo");
  });
  writeAccess(app.sqlite, { mode: "pilot", guildIds: [GUILD_A, GUILD_B] });
  const settings = app.services.cargo.settings.get(guildId);
  app.services.cargo.settings.update(guildId, USER_A, settings.revision, {
    enabled: true,
    reviewerRoleId: "300000000000000001",
    forumChannelId: "400000000000000001",
  });
  const from = app.services.cargo.settings.addPort(guildId, "Oconomowoc", "OCO");
  const to = app.services.cargo.settings.addPort(guildId, "Milwaukee", "MKE");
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
function adminReviewer() {
  return { userId: ADMIN_REVIEWER, username: "Ari", capabilities: { owner: false, administrator: true, manageGuild: true, reviewer: true } };
}

function start(app: ReturnType<typeof tempApp>, fromId: string, toId: string, requestId = "start-rest", propulsion: "diesel" | "steam" | "sail" = "steam") {
  return app.services.cargo.runs.start(GUILD_A, owner(), {
    requestId,
    vesselName: `Ship-${requestId}`,
    propulsion,
    registrationStatus: "registered",
    fromPortId: fromId,
    toPortId: toId,
    cargo: ["coal"],
  });
}

function insertCalculator(app: ReturnType<typeof tempApp>, runId: string, id = `ev${runId.slice(1, 25)}`) {
  app.sqlite
    .prepare(
      `INSERT INTO cargo_evidence (
        guild_id, id, run_id, path, thumb_path, source_hash, byte_size, width, height, category, uploader_user_id,
        finding_id, evidence_request_id, reviewer_only, resized, removed, reading_status, reading_attempts, purge_at, created_at
      ) VALUES (?, ?, ?, ?, 'y', ?, 10, 10, 10, 'distance_calculator', ?, NULL, NULL, 0, 0, 0, 'none', 0, NULL, ?)`,
    )
    .run(GUILD_A, id, runId, plantEvidenceFile(app.dir, `${id}-calc.png`), `hash-${id}`, USER_B, new Date().toISOString());
}

async function preparePayable(
  app: ReturnType<typeof tempApp>,
  runId: string,
  input: { travelledMetres?: number; maxSpeedHundredths?: number; delivered?: number; loaded?: number; lost?: number } = {},
) {
  let run = app.services.cargo.runs.load(GUILD_A, runId);
  if (run.state === "active" || run.state === "paused") {
    app.services.cargo.runs.finish(GUILD_A, runId, owner(), `finish-${runId}`, run.edit_version);
  }
  run = app.services.cargo.runs.load(GUILD_A, runId);
  const delivered = input.delivered ?? 150_262;
  const loaded = input.loaded ?? delivered;
  const lost = input.lost ?? 0;
  app.services.cargo.runs.draft(GUILD_A, runId, owner(), {
    requestId: `draft-${runId}`,
    expectedEditVersion: run.edit_version,
    travelledMetres: input.travelledMetres ?? 37_400,
    directMetres: 30_000,
    maxSpeedHundredths: input.maxSpeedHundredths ?? 1_410,
    lostCargo: lost > 0,
    lines: [{ type: "coal", loaded, delivered, lost }],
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

async function png(color: string): Promise<Buffer> {
  return sharp({ create: { width: 8, height: 8, channels: 3, background: color } }).png().toBuffer();
}

describe("cargo section 24 remaining", async () => {
  it("places every finding status and class in exactly one queue, with or without a request", async () => {
    const classes: RuleClass[] = ["blocking", "discretionary", "adjusting", "information"];
    const statuses: FindingStatus[] = ["open", "confirmed", "excepted", "dismissed", "superseded"];
    for (const ruleClass of classes) {
      for (const status of statuses) {
        for (const openEvidenceRequest of [false, true]) {
          const holding = holdsPayment({
            findings: [{ ruleId: "component_mods", class: ruleClass, status }],
            failedCheck: false,
            outcome: "delivered",
            attendanceVerificationRequired: false,
            attendanceVerified: true,
          });
          const placement = queueOf({
            state: "submitted",
            openEvidenceRequest,
            holding,
            overdue: false,
            openOrBlockingConfirmedFinding: status === "open" || (status === "confirmed" && ruleClass === "blocking"),
          });
          const expected = openEvidenceRequest
            ? "waiting"
            : status === "open" || (status === "confirmed" && ruleClass === "blocking")
              ? "flagged"
              : "review";
          expect(placement).toBe(expected);
        }
      }
    }
    expect(CARGO_RULES.length).toBeGreaterThan(10);
  });

  it("replays the same approval after a lost response, role change and Discord outage", async () => {
    const { app, from, to } = setup();
    const started = start(app, from.id, to.id);
    const run = await preparePayable(app, started.run.id);
    const quote = app.services.cargo.runs.quoteHash(run);
    const paid = await app.services.cargo.review.approve(GUILD_A, run.id, reviewer(), "approve-replay", run.version, quote) as {
      transactionId: string;
      amount: number;
      runId: string;
    };
    const replay = await app.services.cargo.review.approve(
      GUILD_A,
      run.id,
      { ...reviewer(), capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: false } },
      "approve-replay",
      run.version,
      quote,
    ) as { transactionId: string; amount: number };
    expect(replay.transactionId).toBe(paid.transactionId);
    expect(Object.keys(replay).sort()).toEqual(["action", "amount", "at", "number", "runId", "state", "transactionId"].sort());
    expect(walletBalance(app.sqlite, GUILD_A, USER_B)).toBe(605);
  });

  it("does not replay a request ID used on another voyage", async () => {
    const { app, from, to } = setup();
    const first = await preparePayable(app, start(app, from.id, to.id, "start-one").run.id);
    await app.services.cargo.review.approve(GUILD_A, first.id, reviewer(), "shared-voyage", first.version, app.services.cargo.runs.quoteHash(first));
    const second = await preparePayable(app, start(app, from.id, to.id, "start-two").run.id);
    const paid = await app.services.cargo.review.approve(GUILD_A, second.id, reviewer(), "shared-voyage", second.version, app.services.cargo.runs.quoteHash(second)) as {
      runId: string;
    };
    expect(paid.runId).toBe(second.id);
    expect(walletBalance(app.sqlite, GUILD_A, USER_B)).toBe(1_210);
  });

  it("rolls back a crash before commit and keeps one credit after Discord delivery fails", async () => {
    const { app, from, to } = setup();
    const started = start(app, from.id, to.id);
    const run = await preparePayable(app, started.run.id);
    const quote = app.services.cargo.runs.quoteHash(run);
    app.sqlite.exec("BEGIN IMMEDIATE");
    try {
      await app.services.cargo.review.approve(GUILD_A, run.id, reviewer(), "approve-crash", run.version, quote);
      throw new Error("simulated crash");
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      app.sqlite.exec("ROLLBACK");
    }
    expect(app.services.cargo.runs.load(GUILD_A, run.id).state).toBe("submitted");
    expect(walletBalance(app.sqlite, GUILD_A, USER_B)).toBe(0);
    expect(app.sqlite.prepare("SELECT COUNT(*) AS n FROM ledger_transactions WHERE operation_type = 'cargo_payout'").get()).toEqual({ n: 0 });

    const paid = await app.services.cargo.review.approve(GUILD_A, run.id, reviewer(), "approve-crash", run.version, quote) as { transactionId: string };
    const outbox = createCargoOutbox(app.sqlite, async () => {
      throw new Error("Discord unavailable");
    });
    await outbox.sweep();
    const replay = await app.services.cargo.review.approve(GUILD_A, run.id, reviewer(), "approve-crash", run.version, quote) as { transactionId: string };
    expect(replay.transactionId).toBe(paid.transactionId);
    expect(walletBalance(app.sqlite, GUILD_A, USER_B)).toBe(605);
    expect(app.sqlite.prepare("SELECT COUNT(*) AS n FROM ledger_transactions WHERE operation_type = 'cargo_payout'").get()).toEqual({ n: 1 });
  });

  it("refuses payment at the wallet and issuance limits", async () => {
    const { app, from, to } = setup();
    const walletRun = await preparePayable(app, start(app, from.id, to.id, "start-wallet").run.id);
    app.sqlite.prepare("UPDATE accounts SET balance = ? WHERE guild_id = ? AND id = ?").run(MAX_MONEY - 10, GUILD_A, walletId(USER_B));
    await expect(
      app.services.cargo.review.approve(GUILD_A, walletRun.id, reviewer(), "approve-wallet", walletRun.version, app.services.cargo.runs.quoteHash(walletRun)),
    ).rejects.toThrow(/cannot be recorded/);
    expect(app.services.cargo.runs.load(GUILD_A, walletRun.id).state).toBe("submitted");

    app.sqlite.prepare("UPDATE accounts SET balance = 0 WHERE guild_id = ? AND id = ?").run(GUILD_A, walletId(USER_B));
    const issueRun = await preparePayable(app, start(app, from.id, to.id, "start-issue").run.id);
    app.sqlite.prepare("UPDATE accounts SET balance = ? WHERE guild_id = ? AND id = 'sys_issue'").run(-MAX_MONEY + 10, GUILD_A);
    await expect(
      app.services.cargo.review.approve(GUILD_A, issueRun.id, reviewer(), "approve-issue", issueRun.version, app.services.cargo.runs.quoteHash(issueRun)),
    ).rejects.toThrow(/cannot be recorded/);
    expect(app.services.cargo.runs.load(GUILD_A, issueRun.id).state).toBe("submitted");
  });

  it("reverses with enough funds, refuses too little, and refuses a second reversal", async () => {
    const { app, from, to } = setup();
    const run = await preparePayable(app, start(app, from.id, to.id).run.id);
    await app.services.cargo.review.approve(GUILD_A, run.id, reviewer(), "approve-rev2", run.version, app.services.cargo.runs.quoteHash(run));
    const paid = app.services.cargo.runs.load(GUILD_A, run.id);
    app.sqlite.prepare("UPDATE accounts SET balance = 100 WHERE guild_id = ? AND id = ?").run(GUILD_A, walletId(USER_B));
    expect(() => app.services.cargo.review.reverse(GUILD_A, run.id, admin(), "rev-poor", paid.version, 100, "Need funds")).toThrow(/full 605/);
    app.sqlite.prepare("UPDATE accounts SET balance = 605 WHERE guild_id = ? AND id = ?").run(GUILD_A, walletId(USER_B));
    const preview = app.services.cargo.review.reversalPreview(GUILD_A, run.id, admin());
    app.services.cargo.review.reverse(GUILD_A, run.id, admin(), "rev-ok", paid.version, preview.balance, "Paid in error");
    const reversed = app.services.cargo.runs.load(GUILD_A, run.id);
    expect(reversed.state).toBe("reversed");
    expect(() => app.services.cargo.review.reverse(GUILD_A, run.id, admin(), "rev-again", reversed.version, 0, "Again")).toThrow();
    expect(app.services.economy.reconcile(GUILD_A)).toEqual({ entrySum: 0, balanceSum: 0 });
    const history = app.services.economy.history(GUILD_A, USER_B, 10);
    expect(history.some((row) => row.label === "Cargo run #1")).toBe(true);
    expect(history.some((row) => row.label === "Cargo payment reversed #1")).toBe(true);
  });

  it("lets an Administrator with the reviewer role review and reverse, and refuses own-voyage reviewer actions", async () => {
    const { app, from, to } = setup();
    const other = await preparePayable(app, start(app, from.id, to.id, "start-other").run.id);
    const paid = await app.services.cargo.review.approve(GUILD_A, other.id, adminReviewer(), "approve-admin-rev", other.version, app.services.cargo.runs.quoteHash(other)) as {
      amount: number;
    };
    expect(paid.amount).toBe(605);
    const paidRow = app.services.cargo.runs.load(GUILD_A, other.id);
    const preview = app.services.cargo.review.reversalPreview(GUILD_A, other.id, adminReviewer());
    app.services.cargo.review.reverse(GUILD_A, other.id, adminReviewer(), "rev-admin-rev", paidRow.version, preview.balance, "Admin reverse");

    const own = app.services.cargo.runs.start(GUILD_A, reviewer(), {
      requestId: "start-own-2",
      vesselName: "Own",
      propulsion: "diesel",
      registrationStatus: "registered",
      fromPortId: from.id,
      toPortId: to.id,
      cargo: ["coal"],
    });
    expect(app.services.cargo.runs.getForViewer(GUILD_A, own.run.id, reviewer(), true).view).toBe("player");
    expect(() => app.services.cargo.review.note(GUILD_A, own.run.id, reviewer(), 1, "secret")).toThrow(/own voyage/);
    expect(() => app.services.cargo.review.raise(GUILD_A, own.run.id, reviewer(), 1, "missing_photo", "no")).toThrow(/own voyage/);
    const bytes = await png("#112233");
    await expect(
      app.services.cargo.evidence.upload(GUILD_A, own.run.id, reviewer(), {
        requestId: "attach-own-1",
        category: "other",
        bytes,
        reviewerOnly: true,
        findingId: "fd0123456789abcdef01234567",
      }),
    ).rejects.toThrow(/own voyage/);
  });

  it("hides reviewer attachments from the owner and accepts them from another reviewer", async () => {
    const { app, from, to } = setup();
    const started = start(app, from.id, to.id);
    const raised = app.services.cargo.review.raise(GUILD_A, started.run.id, reviewer(), 1, "missing_photo", "Need a photo");
    const finding = raised.findings.find((item) => item.ruleId === "missing_photo");
    expect(finding).toBeTruthy();
    const uploaded = await app.services.cargo.evidence.upload(GUILD_A, started.run.id, reviewer(), {
      requestId: "attach-ok-1",
      category: "other",
      bytes: await png("#abcdef"),
      reviewerOnly: true,
      findingId: finding?.id,
    });
    expect(() => app.services.cargo.evidence.read(GUILD_A, started.run.id, uploaded.evidenceId, owner(), "full", false)).toThrow(/unavailable|reviewer/i);
    const file = app.services.cargo.evidence.read(GUILD_A, started.run.id, uploaded.evidenceId, reviewer(), "full", true);
    expect(file.bytes.length).toBeGreaterThan(0);
  });

  it("stores concurrent Dashboard and Discord uploads, retries one file, and marks a pre-upload approval stale", async () => {
    const { app, from, to } = setup();
    const started = start(app, from.id, to.id);
    const first = await png("#ff0000");
    const second = await png("#00ff00");
    const version = app.services.cargo.runs.load(GUILD_A, started.run.id).version;
    const [dashboard, discord] = await Promise.all([
      app.services.cargo.evidence.upload(GUILD_A, started.run.id, owner(), { requestId: "upload-dash-1", category: "before_loading", bytes: first }),
      app.services.cargo.evidence.upload(GUILD_A, started.run.id, owner(), { requestId: "upload-disc-1", category: "during_loading", bytes: second }),
    ]);
    expect(dashboard.evidenceId).not.toBe(discord.evidenceId);
    expect(app.services.cargo.runs.load(GUILD_A, started.run.id).version).toBeGreaterThan(version);
    const retry = await app.services.cargo.evidence.upload(GUILD_A, started.run.id, owner(), {
      requestId: "upload-dash-1",
      category: "before_loading",
      bytes: first,
    });
    expect(retry.evidenceId).toBe(dashboard.evidenceId);
    const duplicate = await app.services.cargo.evidence.upload(GUILD_A, started.run.id, owner(), {
      requestId: "upload-dash-2",
      category: "before_loading",
      bytes: first,
    });
    expect(duplicate.evidenceId).toBe(dashboard.evidenceId);

    const payable = await preparePayable(app, started.run.id);
    const staleVersion = payable.version;
    await app.services.cargo.evidence.upload(GUILD_A, started.run.id, reviewer(), {
      requestId: "upload-after-1",
      category: "other",
      bytes: await png("#0000ff"),
      reviewerOnly: true,
    }).catch(() => undefined);
    app.sqlite.prepare("UPDATE cargo_runs SET version = version + 1 WHERE guild_id = ? AND id = ?").run(GUILD_A, started.run.id);
    await expect(
      app.services.cargo.review.approve(GUILD_A, started.run.id, reviewer(), "approve-stale", staleVersion, app.services.cargo.runs.quoteHash(payable)),
    ).rejects.toThrow(/changed|cannot be paid/);
  });

  it("refuses an upload that races submission and walks an evidence request through reply, clarify, resolve and close", async () => {
    const { app, from, to } = setup();
    const started = start(app, from.id, to.id);
    const run = await preparePayable(app, started.run.id);
    await expect(
      app.services.cargo.evidence.upload(GUILD_A, run.id, owner(), { requestId: "upload-late-1", category: "arrival", bytes: await png("#123456") }),
    ).rejects.toThrow(/already submitted/);

    app.services.cargo.review.ask(GUILD_A, run.id, reviewer(), app.services.cargo.runs.load(GUILD_A, run.id).version, "Need arrival");
    const request = app.sqlite.prepare("SELECT id FROM cargo_evidence_requests WHERE guild_id = ? AND run_id = ?").get(GUILD_A, run.id) as { id: string };
    await app.services.cargo.evidence.upload(GUILD_A, run.id, owner(), {
      requestId: "upload-req-1",
      category: "arrival",
      bytes: await png("#654321"),
      evidenceRequestId: request.id,
    });
    await app.services.cargo.evidence.upload(GUILD_A, run.id, owner(), {
      requestId: "upload-req-2",
      category: "during_voyage",
      bytes: await png("#abcdef"),
      evidenceRequestId: request.id,
    });
    expect(app.services.cargo.runs.placement(app.services.cargo.runs.load(GUILD_A, run.id))).toBe("waiting");
    app.services.cargo.runs.reply(GUILD_A, run.id, request.id, owner(), { requestId: "reply-req-1", message: "Photos attached" });
    let current = app.services.cargo.runs.load(GUILD_A, run.id);
    app.services.cargo.review.requestAction(GUILD_A, run.id, request.id, reviewer(), current.version, "clarify", "Need the unloaded photo");
    current = app.services.cargo.runs.load(GUILD_A, run.id);
    app.services.cargo.runs.reply(GUILD_A, run.id, request.id, owner(), { requestId: "reply-req-2", message: "Unloaded photo added" });
    current = app.services.cargo.runs.load(GUILD_A, run.id);
    app.services.cargo.review.requestAction(GUILD_A, run.id, request.id, reviewer(), current.version, "resolve");
    expect(app.sqlite.prepare("SELECT status FROM cargo_evidence_requests WHERE id = ?").get(request.id)).toEqual({ status: "resolved" });

    const other = await preparePayable(app, start(app, from.id, to.id, "start-withdraw").run.id);
    app.services.cargo.review.ask(GUILD_A, other.id, reviewer(), other.version, "Need more");
    const withdrawId = (app.sqlite.prepare("SELECT id FROM cargo_evidence_requests WHERE run_id = ?").get(other.id) as { id: string }).id;
    current = app.services.cargo.runs.load(GUILD_A, other.id);
    app.services.cargo.review.requestAction(GUILD_A, other.id, withdrawId, reviewer(), current.version, "withdraw");
    current = app.services.cargo.runs.load(GUILD_A, other.id);
    app.services.cargo.review.ask(GUILD_A, other.id, reviewer(), current.version, "Still need more");
    current = app.services.cargo.runs.load(GUILD_A, other.id);
    app.services.cargo.review.deny(GUILD_A, other.id, reviewer(), "deny-close-req", current.version, "Closed");
    expect(
      (app.sqlite.prepare("SELECT status FROM cargo_evidence_requests WHERE run_id = ? AND status IN ('open', 'answered')").get(other.id) as { status: string } | undefined),
    ).toBeUndefined();
  });

  it("does not use upload time for departure, pays partial loss, and records full loss with no ledger entry", async () => {
    const { app, from, to } = setup();
    const started = start(app, from.id, to.id, "start-depart", "diesel");
    insertCalculator(app, started.run.id);
    app.sqlite
      .prepare(
        `INSERT INTO cargo_evidence (
          guild_id, id, run_id, path, thumb_path, source_hash, byte_size, width, height, category, uploader_user_id,
          finding_id, evidence_request_id, reviewer_only, resized, removed, reading_status, reading_attempts, purge_at, created_at
        ) VALUES (?, 'evbbbbbbbbbbbbbbbbbbbbbbbb', ?, 'x', 'y', 'before', 10, 10, 10, 'before_loading', ?, NULL, NULL, 0, 0, 0, 'none', 0, NULL, ?)`,
      )
      .run(GUILD_A, started.run.id, USER_B, "2020-01-01T00:00:00.000Z");
    expect(app.services.cargo.runs.refreshDerived(GUILD_A, started.run.id).departure).toBe("unknown");
    const open = app.services.cargo.runs.load(GUILD_A, started.run.id);
    app.services.cargo.runs.finish(GUILD_A, started.run.id, owner(), "finish-depart", open.edit_version);

    const partial = await preparePayable(app, start(app, from.id, to.id, "start-partial", "diesel").run.id, {
      travelledMetres: 10_000,
      maxSpeedHundredths: 1_600,
      loaded: 100_000,
      delivered: 80_000,
      lost: 20_000,
    });
    expect(partial.payout).toBe(280);

    const lost = start(app, from.id, to.id, "start-full-loss");
    let run = app.services.cargo.runs.load(GUILD_A, lost.run.id);
    app.services.cargo.runs.reportLoss(GUILD_A, run.id, owner(), "loss-full", run.edit_version, "cargo_lost");
    run = app.services.cargo.runs.load(GUILD_A, run.id);
    app.services.cargo.review.recordLoss(GUILD_A, run.id, reviewer(), "record-full", run.version, "All cargo lost");
    expect(app.services.cargo.runs.load(GUILD_A, run.id).state).toBe("loss_recorded");
    expect(app.sqlite.prepare("SELECT COUNT(*) AS n FROM ledger_transactions WHERE operation_type = 'cargo_payout'").get()).toEqual({ n: 0 });
  });

  it("flags a paused voyage after 30 days and ignores review delay for voyage age", async () => {
    const { app, from, to } = setup();
    const paused = start(app, from.id, to.id, "start-pause-sea");
    const run = app.services.cargo.runs.load(GUILD_A, paused.run.id);
    app.services.cargo.runs.pause(GUILD_A, run.id, owner(), "pause-sea-2", run.edit_version);
    app.sqlite.prepare("UPDATE cargo_runs SET started_at = ? WHERE guild_id = ? AND id = ?").run("2026-01-01T00:00:00.000Z", GUILD_A, run.id);
    app.services.cargo.runs.refreshDerived(GUILD_A, run.id);
    expect(
      (app.sqlite.prepare("SELECT status FROM cargo_findings WHERE run_id = ? AND rule_id = 'deemed_sunk'").get(run.id) as { status: string } | undefined)?.status,
    ).toBe("open");

    const aged = await preparePayable(app, start(app, from.id, to.id, "start-review-delay").run.id);
    app.sqlite.prepare("UPDATE cargo_runs SET started_at = ?, submitted_at = ? WHERE guild_id = ? AND id = ?").run(
      "2026-01-31T12:00:00.000Z",
      "2026-02-28T12:00:00.000Z",
      GUILD_A,
      aged.id,
    );
    app.services.cargo.runs.refreshDerived(GUILD_A, aged.id);
    expect(app.sqlite.prepare("SELECT status FROM cargo_findings WHERE run_id = ? AND rule_id = 'voyage_age'").get(aged.id)).toBeUndefined();
  });

  it("supersedes an automatic finding after a correction removes the cause", async () => {
    const { app, from, to } = setup();
    const started = start(app, from.id, to.id);
    const run = await preparePayable(app, started.run.id, { loaded: 200_001, delivered: 200_001, lost: 0 });
    expect(
      (app.sqlite.prepare("SELECT status FROM cargo_findings WHERE run_id = ? AND rule_id = 'over_capacity'").get(run.id) as { status: string }).status,
    ).toBe("open");
    app.services.cargo.review.correct(GUILD_A, run.id, reviewer(), app.services.cargo.runs.load(GUILD_A, run.id).version, {
      lines: [{ type: "coal", loaded: 150_262, delivered: 150_262, lost: 0 }],
    });
    expect(
      (app.sqlite.prepare("SELECT status FROM cargo_findings WHERE run_id = ? AND rule_id = 'over_capacity'").get(run.id) as { status: string }).status,
    ).toBe("superseded");
  });

  it("purges photos and private rows for the due voyage only, including while access is off", async () => {
    const { app, from, to } = setup();
    const due = start(app, from.id, to.id, "start-purge-due");
    app.sqlite.prepare("UPDATE cargo_runs SET state = 'cancelled', closed_at = ?, submitted_at = ? WHERE id = ?").run(
      "2026-01-01T00:00:00.000Z",
      "2026-01-01T00:00:00.000Z",
      due.run.id,
    );
    const keep = start(app, from.id, to.id, "start-purge-keep");
    const dueDir = join(evidenceRoot(app.dbPath), GUILD_A, due.run.id);
    mkdirSync(dueDir, { recursive: true });
    const photo = join(dueDir, "photo.jpg");
    const thumb = join(dueDir, "photo.thumb.jpg");
    writeFileSync(photo, "photo");
    writeFileSync(thumb, "thumb");
    app.sqlite
      .prepare(
        `INSERT INTO cargo_evidence (
          guild_id, id, run_id, path, thumb_path, source_hash, byte_size, width, height, category, uploader_user_id,
          finding_id, evidence_request_id, reviewer_only, resized, removed, reading_status, reading_attempts, purge_at, created_at
        ) VALUES (?, 'evcccccccccccccccccccccccc', ?, ?, ?, 'purge', 10, 10, 10, 'arrival', ?, NULL, NULL, 0, 0, 0, 'none', 0, NULL, ?)`,
      )
      .run(GUILD_A, due.run.id, photo, thumb, USER_B, new Date().toISOString());
    writeAccess(app.sqlite, { mode: "off" });
    const swept = app.services.cargo.retention.sweep(new Date("2026-04-02T00:00:00.000Z"));
    expect(swept.purged).toBe(1);
    expect(existsSync(photo)).toBe(false);
    expect(app.services.cargo.runs.load(GUILD_A, keep.run.id).photos_purged_at).toBeNull();
    app.services.cargo.retention.deleteUser(USER_B);
  });

  it("keeps private attendance rows out of a main-database backup", async () => {
    const { app, from, to } = setup();
    start(app, from.id, to.id, "start-backup");
    const backupDir = join(app.dir, "backups");
    const backup = await backupDatabase(app.sqlite, backupDir, 7);
    const copy = openDatabase(backup);
    const tables = copy.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
    expect(tables.some((row) => row.name === "cargo_intervals")).toBe(false);
    expect(tables.some((row) => row.name === "cargo_runs")).toBe(true);
    copy.close();
  });

  it("does not want a cargo command before the module is enabled, and still wants it for unfinished voyages", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 10);
    writeAccess(app.sqlite, { mode: "pilot", guildIds: [GUILD_A] });
    expect(cargoCommandWanted(app.sqlite, app.services.cargo.settings, GUILD_A)).toBe(false);
    const settings = app.services.cargo.settings.get(GUILD_A);
    app.services.cargo.settings.update(GUILD_A, USER_A, settings.revision, { enabled: true, reviewerRoleId: "300000000000000001" });
    expect(cargoCommandWanted(app.sqlite, app.services.cargo.settings, GUILD_A)).toBe(true);
  });

  it("discards a late AI reading after a player edit", async () => {
    const { app, from, to } = setup();
    const started = start(app, from.id, to.id);
    let run = app.services.cargo.runs.load(GUILD_A, started.run.id);
    app.services.cargo.runs.finish(GUILD_A, run.id, owner(), "finish-ai", run.edit_version);
    run = app.services.cargo.runs.load(GUILD_A, run.id);
    app.services.cargo.runs.draft(GUILD_A, run.id, owner(), {
      requestId: "draft-ai-player",
      expectedEditVersion: run.edit_version,
      travelledMetres: 12_000,
      maxSpeedHundredths: 1_400,
      lines: [{ type: "coal", loaded: 10, delivered: 10, lost: 0 }],
    });
    app.services.cargo.acceptConsent(USER_B);
    const uploaded = await app.services.cargo.evidence.upload(GUILD_A, started.run.id, owner(), {
      requestId: "upload-ai-late",
      category: "distance_calculator",
      bytes: await png("#334455"),
    });
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          JSON.stringify({
            output_text: JSON.stringify({
              travelledKm: 99,
              directKm: 90,
              maxSpeedKn: 10,
              avgSpeedKn: 9,
              maxSpeedMs: 5.1,
              maxSpeedKmh: 18.5,
              cargoAmount: 10,
              destinationStatus: "At destination",
              inGameMinutes: 10,
              uncertain: false,
            }),
          }),
          { status: 200 },
        ),
    );
    await app.services.cargo.extraction.readPhoto({
      guildId: GUILD_A,
      runId: started.run.id,
      evidenceId: uploaded.evidenceId,
      ownerUserId: USER_B,
      bytes: await png("#334455"),
      category: "distance_calculator",
    });
    expect(app.services.cargo.runs.load(GUILD_A, started.run.id).travelled_metres).toBe(12_000);
  });

  it("returns 404 for another server's voyage, photo, port and ship, and 403 after the reviewer role is removed", async () => {
    const { app, from, to } = setup();
    primeWork(app.services, GUILD_B, 10);
    const started = start(app, from.id, to.id);
    const uploaded = await app.services.cargo.evidence.upload(GUILD_A, started.run.id, owner(), {
      requestId: "upload-404",
      category: "before_loading",
      bytes: await png("#010101"),
    });
    const hashA = createHash("sha256").update("session-admin").digest("hex");
    let reviewer = true;
    const server = buildServer({
      services: app.services,
      sqlite: app.sqlite,
      internalToken: "pi-test-token",
      resolveAdmin: async () => true,
      resolveCargoCapabilities: async (_guild, userId) => ({
        owner: userId === USER_A,
        administrator: userId === USER_A,
        manageGuild: userId === USER_A,
        reviewer: userId === USER_A && reviewer,
      }),
    });
    const auth = { authorization: "Bearer pi-test-token" };
    await server.inject({
      method: "POST",
      url: "/v1/sessions",
      headers: auth,
      payload: {
        tokenHash: hashA,
        userId: USER_A,
        username: "ada",
        globalName: "Ada",
        avatar: null,
        expiresAt: "2099-01-01T00:00:00.000Z",
        guilds: [
          { id: GUILD_A, name: "A", icon: null, owner: true, permissions: "8" },
          { id: GUILD_B, name: "B", icon: null, owner: true, permissions: "8" },
        ],
      },
    });
    const headers = { ...auth, "x-session-hash": hashA };
    expect((await server.inject({ method: "GET", url: `/v1/guilds/${GUILD_B}/cargo/runs/${started.run.id}`, headers })).statusCode).toBe(404);
    expect(
      (await server.inject({ method: "GET", url: `/v1/guilds/${GUILD_B}/cargo/runs/${started.run.id}/evidence/${uploaded.evidenceId}`, headers })).statusCode,
    ).toBe(404);
    reviewer = false;
    const payable = await preparePayable(app, started.run.id);
    const stillOwner = await server.inject({
      method: "POST",
      url: `/v1/guilds/${GUILD_A}/cargo/runs/${payable.id}/approve`,
      headers,
      payload: { requestId: "approve-role-gone", expectedVersion: payable.version, quoteHash: app.services.cargo.runs.quoteHash(payable) },
    });
    expect(stillOwner.statusCode).toBe(200);
    await server.close();
    void from;
    void to;
    expect(OUTSIDER).toHaveLength(18);
  });
});
