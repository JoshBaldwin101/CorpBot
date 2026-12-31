import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { writeAccess } from "../src/domains/cargo/access.js";
import { withImmediate } from "../src/db/tx.js";
import { GUILD_A, USER_A, USER_B, plantEvidenceFile, plantRequiredPhotos, primeWork, tempApp, walletBalance } from "./helpers.js";

const REVIEWER = "200000000000000003";
const apps: ReturnType<typeof tempApp>[] = [];

afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

describe("concurrent cargo payout", () => {
  it("credits the wallet once when two processes approve together", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 10);
    withImmediate(app.sqlite, () => {
      app.services.universe.ensurePersonUnlocked(GUILD_A, USER_B, "Bea");
      app.services.universe.ensurePersonUnlocked(GUILD_A, REVIEWER, "Rae");
    });
    writeAccess(app.sqlite, { mode: "pilot", guildIds: [GUILD_A] });
    const settings = app.services.cargo.settings.get(GUILD_A);
    app.services.cargo.settings.update(GUILD_A, USER_A, settings.revision, { enabled: true, reviewerRoleId: "300000000000000001" });
    const from = app.services.cargo.settings.addPort(GUILD_A, "Oconomowoc", "OCO");
    const to = app.services.cargo.settings.addPort(GUILD_A, "Milwaukee", "MKE");
    const owner = { userId: USER_B, username: "Bea", capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: false } };
    const reviewer = { userId: REVIEWER, username: "Rae", capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: true } };
    const started = app.services.cargo.runs.start(GUILD_A, owner, {
      requestId: "start-concurrent",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: from.id,
      toPortId: to.id,
      cargo: ["coal"],
    });
    let run = app.services.cargo.runs.load(GUILD_A, started.run.id);
    app.services.cargo.runs.finish(GUILD_A, run.id, owner, "finish-concurrent", run.edit_version);
    run = app.services.cargo.runs.load(GUILD_A, run.id);
    app.services.cargo.runs.draft(GUILD_A, run.id, owner, {
      requestId: "draft-concurrent",
      expectedEditVersion: run.edit_version,
      travelledMetres: 37_400,
      maxSpeedHundredths: 1_410,
      lines: [{ type: "coal", loaded: 150_262, delivered: 150_262, lost: 0 }],
    });
    run = app.services.cargo.runs.load(GUILD_A, run.id);
    await app.services.cargo.runs.submit(GUILD_A, run.id, owner, "submit-concurrent", run.edit_version, "This voyage followed the cargo rules", []);
    run = app.services.cargo.runs.load(GUILD_A, run.id);
    app.services.cargo.review.verifyAttendance(GUILD_A, run.id, reviewer, run.version, "Checked the recording");
    app.sqlite
      .prepare(
        `INSERT INTO cargo_evidence (
          guild_id, id, run_id, path, thumb_path, source_hash, byte_size, width, height, category, uploader_user_id,
          finding_id, evidence_request_id, reviewer_only, resized, removed, reading_status, reading_attempts, purge_at, created_at
        ) VALUES (?, 'ev0123456789abcdef01234567', ?, ?, 'y', 'hash', 10, 10, 10, 'distance_calculator', ?, NULL, NULL, 0, 0, 0, 'none', 0, NULL, ?)`,
      )
      .run(GUILD_A, run.id, plantEvidenceFile(app.dir, "calc.png"), USER_B, new Date().toISOString());
    plantRequiredPhotos(app.sqlite, app.dir, GUILD_A, run.id, USER_B);
    await app.services.cargo.evidence.validateCalculator(GUILD_A, run.id);
    run = app.services.cargo.runs.refreshDerived(GUILD_A, run.id);
    const quoteHash = app.services.cargo.runs.quoteHash(run);
    const results = await Promise.all([
      approve(app.dbPath, run.id, "approve-race-1", run.version, quoteHash),
      approve(app.dbPath, run.id, "approve-race-2", run.version, quoteHash),
    ]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok).every((result) => result.code === "ALREADY_DECIDED" || result.code === "STALE" || result.code === "NOT_PAYABLE")).toBe(true);
    expect(walletBalance(app.sqlite, GUILD_A, USER_B)).toBe(605);
    const credits = app.sqlite.prepare("SELECT COUNT(*) AS n FROM ledger_transactions WHERE guild_id = ? AND operation_type = 'cargo_payout'").get(GUILD_A) as { n: number };
    expect(credits.n).toBe(1);
    expect(app.services.economy.reconcile(GUILD_A)).toEqual({ entrySum: 0, balanceSum: 0 });
  });
});

function approve(
  dbPath: string,
  runId: string,
  requestId: string,
  expectedVersion: number,
  quoteHash: string,
): Promise<{ ok: boolean; code?: string }> {
  return new Promise((resolve, reject) => {
    let message: { ok: boolean; code?: string } | undefined;
    const child = fork(fileURLToPath(new URL("./cargo-approve-worker.ts", import.meta.url)), [], {
      execArgv: ["--import", "tsx"],
      stdio: ["inherit", "inherit", "inherit", "ipc"],
    });
    child.on("message", (value: { ok: boolean; code?: string }) => {
      message = value;
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (!message) reject(new Error(`worker exited ${code} without a result`));
      else resolve(message);
    });
    child.send({ dbPath, guildId: GUILD_A, runId, userId: REVIEWER, requestId, expectedVersion, quoteHash });
  });
}
