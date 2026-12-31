import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { writeAccess } from "../src/domains/cargo/access.js";
import { assertBuildCompatible } from "../src/db/compat.js";
import { openDatabase } from "../src/db/connection.js";
import { defaultMigrationsDir, migrate } from "../src/db/migrate.js";
import { APP_GENERATION } from "../src/governance/generation.js";
import { withImmediate } from "../src/db/tx.js";
import { GUILD_A, USER_A, USER_B, plantEvidenceFile, plantRequiredPhotos, primeWork, tempApp } from "./helpers.js";

const dirs: string[] = [];
const apps: ReturnType<typeof tempApp>[] = [];
const repoRoot = join(process.cwd(), "..", "..");
const PREVIOUS_RELEASE = "8d2b20ef8626aedd03737484116a81a01fea181d";

afterEach(() => {
  for (const app of apps.splice(0)) app.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("cargo previous-release compatibility", () => {
  it("lets the previous release open a migrated cargo database and keep the ledger balanced", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 10);
    withImmediate(app.sqlite, () => app.services.universe.ensurePersonUnlocked(GUILD_A, USER_B, "Bea"));
    writeAccess(app.sqlite, { mode: "pilot", guildIds: [GUILD_A] });
    const settings = app.services.cargo.settings.get(GUILD_A);
    app.services.cargo.settings.update(GUILD_A, USER_A, settings.revision, { enabled: true, reviewerRoleId: "300000000000000001" });
    const from = app.services.cargo.settings.addPort(GUILD_A, "Oconomowoc", "OCO");
    const to = app.services.cargo.settings.addPort(GUILD_A, "Milwaukee", "MKE");
    const owner = { userId: USER_B, username: "Bea", capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: false } };
    const started = app.services.cargo.runs.start(GUILD_A, owner, {
      requestId: "start-rollback1",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: from.id,
      toPortId: to.id,
      cargo: ["coal"],
    });
    withImmediate(app.sqlite, () => app.services.universe.ensurePersonUnlocked(GUILD_A, "200000000000000003", "Rae"));
    let run = app.services.cargo.runs.load(GUILD_A, started.run.id);
    app.services.cargo.runs.finish(GUILD_A, started.run.id, owner, "finish-rollback1", run.edit_version);
    run = app.services.cargo.runs.load(GUILD_A, started.run.id);
    app.services.cargo.runs.draft(GUILD_A, started.run.id, owner, {
      requestId: "draft-rollback1",
      expectedEditVersion: run.edit_version,
      travelledMetres: 37_400,
      directMetres: 30_000,
      maxSpeedHundredths: 1_410,
      lines: [{ type: "coal", loaded: 150_262, delivered: 150_262, lost: 0 }],
    });
    run = app.services.cargo.runs.load(GUILD_A, started.run.id);
    await app.services.cargo.runs.submit(GUILD_A, started.run.id, owner, "submit-rollback1", run.edit_version, "This voyage followed the cargo rules", []);
    run = app.services.cargo.runs.load(GUILD_A, started.run.id);
    const reviewer = { userId: "200000000000000003", username: "Rae", capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: true } };
    app.services.cargo.review.verifyAttendance(GUILD_A, started.run.id, reviewer, run.version, "Checked the recording");
    app.sqlite
      .prepare(
        `INSERT INTO cargo_evidence (
          guild_id, id, run_id, path, thumb_path, source_hash, byte_size, width, height, category, uploader_user_id,
          finding_id, evidence_request_id, reviewer_only, resized, removed, reading_status, reading_attempts, purge_at, created_at
        ) VALUES (?, 'ev0123456789abcdef01234567', ?, ?, 'y', 'hash', 10, 10, 10, 'distance_calculator', ?, NULL, NULL, 0, 0, 0, 'none', 0, NULL, ?)`,
      )
      .run(GUILD_A, started.run.id, plantEvidenceFile(app.dir, "rollback-calc.png"), USER_B, new Date().toISOString());
    plantRequiredPhotos(app.sqlite, app.dir, GUILD_A, started.run.id, USER_B);
    await app.services.cargo.evidence.validateCalculator(GUILD_A, started.run.id);
    run = app.services.cargo.runs.refreshDerived(GUILD_A, started.run.id);
    await app.services.cargo.review.approve(GUILD_A, started.run.id, reviewer, "approve-rollback1", run.version, app.services.cargo.runs.quoteHash(run));

    const root = mkdtempSync(join(tmpdir(), "corpbot-prev-"));
    dirs.push(root);
    const previousDir = join(root, "migrations");
    mkdirSync(previousDir);
    expect(execFileSync("git", ["cat-file", "-t", PREVIOUS_RELEASE], { cwd: repoRoot, encoding: "utf8" }).trim()).toBe("commit");
    const listed = execFileSync("git", ["ls-tree", "-r", "--name-only", PREVIOUS_RELEASE, "apps/pi/migrations"], {
      cwd: repoRoot,
      encoding: "utf8",
    })
      .split(/\r?\n/)
      .filter((file) => file.endsWith(".sql"));
    expect(listed.length).toBeGreaterThan(0);
    expect(listed.some((file) => file.includes("0016_cargo"))).toBe(false);
    for (const file of listed) {
      const name = file.split("/").pop()!;
      const sql = execFileSync("git", ["show", `${PREVIOUS_RELEASE}:${file}`], { cwd: repoRoot });
      writeFileSync(join(previousDir, name), sql);
    }

    const copy = join(root, "corpbot.sqlite");
    await app.sqlite.backup(copy);
    const previous = openDatabase(copy);
    assertBuildCompatible(previous, previousDir, APP_GENERATION);
    expect(migrate(previous, previousDir)).toEqual([]);
    const cargo = previous.prepare("SELECT id, state FROM cargo_runs WHERE guild_id = ? AND id = ?").get(GUILD_A, started.run.id) as {
      id: string;
      state: string;
    };
    expect(cargo.state).toBe("paid");
    const payout = previous.prepare("SELECT payout, payout_tx_id FROM cargo_runs WHERE id = ?").get(started.run.id) as { payout: number; payout_tx_id: string };
    expect(payout.payout).toBe(605);
    const entrySum = (previous.prepare("SELECT COALESCE(SUM(delta), 0) AS value FROM ledger_entries WHERE guild_id = ?").get(GUILD_A) as { value: number }).value;
    const balanceSum = (previous.prepare("SELECT COALESCE(SUM(balance), 0) AS value FROM accounts WHERE guild_id = ?").get(GUILD_A) as { value: number }).value;
    expect(entrySum).toBe(balanceSum);
    previous.close();

    const archive = join(root, "previous.tar");
    execFileSync("git", ["archive", "-o", archive, PREVIOUS_RELEASE, "apps/pi/src/db", "apps/pi/src/governance", "apps/pi/src/ids.ts", "apps/pi/migrations"], { cwd: repoRoot });
    execFileSync("tar", ["-xf", archive, "-C", root]);
    const runner = join(root, "run-previous.ts");
    const prevRoot = join(root, "apps", "pi", "src").replaceAll("\\", "/");
    writeFileSync(
      runner,
      `import { openDatabase } from "${prevRoot}/db/connection.ts";
import { assertBuildCompatible } from "${prevRoot}/db/compat.ts";
import { defaultMigrationsDir, migrate } from "${prevRoot}/db/migrate.ts";
const sqlite = openDatabase(${JSON.stringify(copy)});
assertBuildCompatible(sqlite, defaultMigrationsDir());
const ran = migrate(sqlite, defaultMigrationsDir());
if (ran.length !== 0) throw new Error("Previous release migrated a cargo database.");
const row = sqlite.prepare("SELECT state, payout FROM cargo_runs WHERE id = ?").get(${JSON.stringify(started.run.id)});
if (!row || row.state !== "paid" || row.payout !== 605) throw new Error("Previous release lost the cargo payment.");
const entrySum = sqlite.prepare("SELECT COALESCE(SUM(delta), 0) AS value FROM ledger_entries WHERE guild_id = ?").get(${JSON.stringify(GUILD_A)}).value;
const balanceSum = sqlite.prepare("SELECT COALESCE(SUM(balance), 0) AS value FROM accounts WHERE guild_id = ?").get(${JSON.stringify(GUILD_A)}).value;
if (entrySum !== balanceSum) throw new Error("Previous release saw an unbalanced ledger.");
sqlite.close();
`,
    );
    execFileSync(process.execPath, [join(repoRoot, "apps", "pi", "node_modules", "tsx", "dist", "cli.mjs"), runner], {
      cwd: join(repoRoot, "apps", "pi"),
      encoding: "utf8",
    });

    const current = openDatabase(copy);
    migrate(current, defaultMigrationsDir());
    expect((current.prepare("SELECT state FROM cargo_runs WHERE id = ?").get(started.run.id) as { state: string }).state).toBe("paid");
    current.close();
  });
});
