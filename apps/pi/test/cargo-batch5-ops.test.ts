import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { executeSlash } from "../src/bot/execute.js";
import { cargoCommandWanted } from "../src/cargo/command-sync.js";
import { backupDatabase } from "../src/db/backup.js";
import { openDatabase } from "../src/db/connection.js";
import { defaultMigrationsDir, migrate, migrationFiles } from "../src/db/migrate.js";
import { createServices } from "../src/domains/services.js";
import { parseAccessArg, readAccess, writeAccess } from "../src/domains/cargo/access.js";
import { privateDatabasePath } from "../src/domains/cargo/private-store.js";
import { evidenceRoot } from "../src/cargo/evidence-store.js";
import { withImmediate } from "../src/db/tx.js";
import { GUILD_A, USER_A, USER_B, person, primeWork, tempApp, walletBalance } from "./helpers.js";
import { createCargoAppHarness, REVIEWER, type CargoAppHarness } from "./cargo-app-harness.js";

const dirs: string[] = [];
const apps: ReturnType<typeof tempApp>[] = [];
const harnesses: CargoAppHarness[] = [];
const repoRoot = join(process.cwd(), "..", "..");

function workflowRunCommands(source: string): string[] {
  return source
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith("- run:"))
    .map((line) => line.slice("- run:".length).trim());
}

function workflowHasCommand(commands: string[], pattern: RegExp): boolean {
  return commands.some((command) => pattern.test(command));
}

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.close();
  for (const app of apps.splice(0)) app.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("batch 5 operations and disabled cargo", () => {
  it("migrates a fresh database in order and upgrades a previous release", () => {
    const files = migrationFiles(defaultMigrationsDir());
    expect(files[0]).toBe("0001_init.sql");
    expect(files.at(-1)).toBe("0022_cargo_calculator_verification.sql");
    expect(files).toEqual([...files].sort());

    const dir = mkdtempSync(join(tmpdir(), "corpbot-upgrade-"));
    dirs.push(dir);
    const dbPath = join(dir, "corpbot.sqlite");
    const sqlite = openDatabase(dbPath);
    const previousDir = join(dir, "previous");
    mkdirSync(previousDir);
    for (const file of files.filter((name) => name < "0016_")) {
      writeFileSync(join(previousDir, file), readFileSync(join(defaultMigrationsDir(), file)));
    }
    migrate(sqlite, previousDir);
    const services = createServices(sqlite, {
      cargo: {
        fetchImpl: async () => {
          throw new Error("Tests must not call external APIs.");
        },
      },
    });
    primeWork(services, GUILD_A, 10);
    services.economy.work({ guildId: GUILD_A, person: person(USER_B, "Bea"), idempotencyKey: "upgrade-work" });
    expect(walletBalance(sqlite, GUILD_A, USER_B)).toBe(10);
    sqlite.close();
    services.cargo.close();

    const upgraded = openDatabase(dbPath);
    migrate(upgraded, defaultMigrationsDir());
    const tables = upgraded.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'cargo_%'").all() as { name: string }[];
    expect(tables.map((row) => row.name)).toEqual(expect.arrayContaining(["cargo_runs", "cargo_evidence", "cargo_outbox"]));
    expect(walletBalance(upgraded, GUILD_A, USER_B)).toBe(10);
    expect(readAccess(upgraded).mode).toBe("off");
    upgraded.close();
  });

  it("refuses to change or delete an existing cargo ruleset", () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 10);
    const settings = app.services.cargo.settings.get(GUILD_A);
    expect(() => app.sqlite.prepare("UPDATE cargo_rulesets SET label = 'changed' WHERE guild_id = ?").run(GUILD_A)).toThrow(/immutable/);
    expect(() => app.sqlite.prepare("DELETE FROM cargo_rulesets WHERE guild_id = ?").run(GUILD_A)).toThrow(/immutable/);
    expect(settings.currentRulesetId).toBeTruthy();
  });

  it("backs up the ledger without evidence files or the private attendance database", async () => {
    const harness = await createCargoAppHarness();
    harnesses.push(harness);
    const started = await harness.bff("player", "POST", `/api/guilds/${GUILD_A}/cargo/runs`, {
      requestId: crypto.randomUUID(),
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: harness.portsA.from.id,
      toPortId: harness.portsA.to.id,
      cargo: ["coal"],
    });
    expect(started.status).toBe(200);
    const backup = await backupDatabase(harness.sqlite, join(harness.dir, "backups"));
    expect(existsSync(backup)).toBe(true);
    const copy = openDatabase(backup);
    const tables = copy.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
    expect(tables.some((row) => row.name === "cargo_runs")).toBe(true);
    expect(tables.some((row) => row.name.includes("interval"))).toBe(false);
    copy.close();
    expect(existsSync(privateDatabasePath(harness.dbPath))).toBe(true);
    expect(readdirSync(join(harness.dir, "backups")).some((file) => file.includes("private") || file.includes("evidence"))).toBe(false);
    expect(evidenceRoot(harness.dbPath).startsWith(harness.dir)).toBe(true);
  });

  it("keeps existing CorpBot features working when cargo access is off", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 10);
    withImmediate(app.sqlite, () => app.services.universe.ensurePersonUnlocked(GUILD_A, USER_B, "Bea"));
    expect(readAccess(app.sqlite).mode).toBe("off");
    const earned = executeSlash(app.services, {
      guildId: GUILD_A,
      user: person(USER_B, "Bea"),
      idempotencyKey: "work-off",
      origin: "https://corpbot.app",
      options: {},
      name: "work",
    });
    expect(earned).toContain("Earned 10");
    expect(walletBalance(app.sqlite, GUILD_A, USER_B)).toBe(10);
    expect(app.services.cargo.runs.visible(GUILD_A, USER_B)).toBe(false);
    expect(() =>
      app.services.cargo.runs.start(GUILD_A, { userId: USER_B, username: "Bea", capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: false } }, {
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

  it("treats server module disablement separately from developer access-off", async () => {
    const harness = await createCargoAppHarness();
    harnesses.push(harness);
    const settings = harness.services.cargo.settings.get(GUILD_A);
    harness.services.cargo.settings.update(GUILD_A, USER_A, settings.revision, { enabled: false });
    const meDisabled = await harness.bff("player", "GET", `/api/guilds/${GUILD_A}/cargo/me`);
    expect(meDisabled.status).toBe(200);
    expect(meDisabled.body.moduleEnabled).toBe(false);
    expect(meDisabled.body.accessOn).toBe(true);
    expect(meDisabled.body.cargoVisible).toBe(false);
    const startDisabled = await harness.bff("player", "POST", `/api/guilds/${GUILD_A}/cargo/runs`, {
      requestId: crypto.randomUUID(),
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: harness.portsA.from.id,
      toPortId: harness.portsA.to.id,
      cargo: ["coal"],
    });
    expect(startDisabled.status).toBe(403);

    const enabled = harness.services.cargo.settings.get(GUILD_A);
    harness.services.cargo.settings.update(GUILD_A, USER_A, enabled.revision, { enabled: true });
    const started = await harness.bff("player", "POST", `/api/guilds/${GUILD_A}/cargo/runs`, {
      requestId: crypto.randomUUID(),
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: harness.portsA.from.id,
      toPortId: harness.portsA.to.id,
      cargo: ["coal"],
    });
    expect(started.status).toBe(200);
    writeAccess(harness.sqlite, { mode: "off" });
    const meOff = await harness.bff("player", "GET", `/api/guilds/${GUILD_A}/cargo/me`);
    expect(meOff.status).toBe(200);
    expect(meOff.body.accessOn).toBe(false);
    expect(meOff.body.moduleEnabled).toBe(true);
    const startOff = await harness.bff("player", "POST", `/api/guilds/${GUILD_A}/cargo/runs`, {
      requestId: crypto.randomUUID(),
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: harness.portsA.from.id,
      toPortId: harness.portsA.to.id,
      cargo: ["coal"],
    });
    expect(startOff.status).toBe(503);
    expect(cargoCommandWanted(harness.sqlite, harness.services.cargo.settings, GUILD_A)).toBe(true);
    const overview = await harness.bff("player", "GET", `/api/guilds/${GUILD_A}/overview`);
    expect(overview.status).toBe(200);
    expect(overview.body.balance).toBeGreaterThanOrEqual(0);
    const guilds = await harness.bff("player", "GET", "/api/guilds");
    expect(guilds.status).toBe(200);
    const listed = (guilds.body.guilds as { id: string; cargoVisible: boolean }[]).find((guild) => guild.id === GUILD_A);
    expect(listed?.cargoVisible).toBe(true);
    expect((await harness.bff("admin", "GET", `/api/guilds/${GUILD_A}/cargo/settings`)).status).toBe(503);
    expect((await harness.bff("player", "GET", "/api/me")).status).toBe(200);
    expect((await harness.bff("player", "GET", `/api/guilds/${GUILD_A}/settings`)).status).toBe(403);
    expect((await harness.bff("admin", "GET", `/api/guilds/${GUILD_A}/settings`)).status).toBe(200);
    expect((await harness.bff("player", "GET", `/api/guilds/${GUILD_A}/corporations`)).status).toBe(200);
    expect((await harness.bff("player", "GET", `/api/guilds/${GUILD_A}/notifications/summary`)).status).toBe(200);
  });

  it("keeps unfinished voyages operable after the server module is turned off", async () => {
    const harness = await createCargoAppHarness();
    harnesses.push(harness);
    const started = await harness.bff("player", "POST", `/api/guilds/${GUILD_A}/cargo/runs`, {
      requestId: crypto.randomUUID(),
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: harness.portsA.from.id,
      toPortId: harness.portsA.to.id,
      cargo: ["coal"],
    });
    expect(started.status).toBe(200);
    const runId = ((started.body.run as { id: string }).id);
    const settings = harness.services.cargo.settings.get(GUILD_A);
    harness.services.cargo.settings.update(GUILD_A, USER_A, settings.revision, { enabled: false });
    expect(harness.services.cargo.runs.visible(GUILD_A, USER_B)).toBe(true);
    expect(harness.services.cargo.runs.visible(GUILD_A, REVIEWER)).toBe(true);
    const view = await harness.bff("player", "GET", `/api/guilds/${GUILD_A}/cargo/runs/${runId}`);
    expect(view.status).toBe(200);
    const editVersion = (view.body.run as { editVersion: number }).editVersion;
    expect((await harness.bff("player", "POST", `/api/guilds/${GUILD_A}/cargo/runs/${runId}/finish`, { requestId: crypto.randomUUID(), expectedEditVersion: editVersion })).status).toBe(200);
    const again = await harness.bff("player", "POST", `/api/guilds/${GUILD_A}/cargo/runs`, {
      requestId: crypto.randomUUID(),
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: harness.portsA.from.id,
      toPortId: harness.portsA.to.id,
      cargo: ["coal"],
    });
    expect(again.status).toBe(403);
  });

  it("lets an existing voyage finish, be reviewed and paid after the module is turned off", async () => {
    const harness = await createCargoAppHarness();
    harnesses.push(harness);
    const started = await harness.bff("player", "POST", `/api/guilds/${GUILD_A}/cargo/runs`, {
      requestId: crypto.randomUUID(),
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: harness.portsA.from.id,
      toPortId: harness.portsA.to.id,
      cargo: ["coal"],
    });
    expect(started.status).toBe(200);
    const runId = (started.body.run as { id: string }).id;
    const settings = harness.services.cargo.settings.get(GUILD_A);
    harness.services.cargo.settings.update(GUILD_A, USER_A, settings.revision, { enabled: false });
    const blocked = await harness.bff("player", "POST", `/api/guilds/${GUILD_A}/cargo/runs`, {
      requestId: crypto.randomUUID(),
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: harness.portsA.from.id,
      toPortId: harness.portsA.to.id,
      cargo: ["coal"],
    });
    expect(blocked.status).toBe(403);
    let view = await harness.bff("player", "GET", `/api/guilds/${GUILD_A}/cargo/runs/${runId}`);
    let editVersion = (view.body.run as { editVersion: number }).editVersion;
    expect((await harness.bff("player", "POST", `/api/guilds/${GUILD_A}/cargo/runs/${runId}/finish`, { requestId: crypto.randomUUID(), expectedEditVersion: editVersion })).status).toBe(200);
    view = await harness.bff("player", "GET", `/api/guilds/${GUILD_A}/cargo/runs/${runId}`);
    editVersion = (view.body.run as { editVersion: number }).editVersion;
    expect(
      (
        await harness.bff("player", "PATCH", `/api/guilds/${GUILD_A}/cargo/runs/${runId}/draft`, {
          requestId: crypto.randomUUID(),
          expectedEditVersion: editVersion,
          travelledMetres: 37_400,
          maxSpeedHundredths: 1_410,
          lines: [{ type: "coal", loaded: 150_262, delivered: 150_262, lost: 0 }],
        })
      ).status,
    ).toBe(200);
    await harness.uploadRequired("player", GUILD_A, runId, ["coal"]);
    view = await harness.bff("player", "GET", `/api/guilds/${GUILD_A}/cargo/runs/${runId}`);
    editVersion = (view.body.run as { editVersion: number }).editVersion;
    expect(
      (
        await harness.bff("player", "POST", `/api/guilds/${GUILD_A}/cargo/runs/${runId}/submit`, {
          requestId: crypto.randomUUID(),
          expectedEditVersion: editVersion,
          statement: "This voyage followed the cargo rules",
          declarations: [],
        })
      ).status,
    ).toBe(200);
    view = await harness.bff("reviewer", "GET", `/api/guilds/${GUILD_A}/cargo/runs/${runId}`);
    expect(view.status).toBe(200);
    const version = (view.body.run as { version: number; quoteHash: string }).version;
    expect(
      (
        await harness.bff("reviewer", "POST", `/api/guilds/${GUILD_A}/cargo/runs/${runId}/verify-attendance`, {
          requestId: crypto.randomUUID(),
          expectedVersion: version,
          how: "Checked the recording",
        })
      ).status,
    ).toBe(200);
    view = await harness.bff("reviewer", "GET", `/api/guilds/${GUILD_A}/cargo/runs/${runId}`);
    const paid = await harness.bff("reviewer", "POST", `/api/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, {
      requestId: crypto.randomUUID(),
      expectedVersion: (view.body.run as { version: number }).version,
      quoteHash: (view.body.run as { quoteHash: string }).quoteHash,
    });
    expect(paid.status).toBe(200);
    expect(paid.body.amount).toBe(605);
    writeAccess(harness.sqlite, { mode: "off" });
    expect((await harness.bff("player", "POST", `/api/guilds/${GUILD_A}/cargo/runs`, {
      requestId: crypto.randomUUID(),
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: harness.portsA.from.id,
      toPortId: harness.portsA.to.id,
      cargo: ["coal"],
    })).status).toBe(503);
  });

  it("parses cargo access CLI arguments", () => {
    expect(parseAccessArg(["off"])).toEqual({ mode: "off" });
    expect(parseAccessArg(["all"])).toEqual({ mode: "all" });
    expect(parseAccessArg(["pilot", GUILD_A])).toEqual({ mode: "pilot", guildIds: [GUILD_A] });
    expect(() => parseAccessArg(["pilot"])).toThrow(/pilot needs/);
  });

  it("records deploy sandbox, memory and CI readiness without contacting production", () => {
    const service = readFileSync(join(repoRoot, "deploy", "corpbot.service"), "utf8");
    expect(service).toContain("MemoryMax=512M");
    expect(service).toContain("ProtectSystem=strict");
    expect(service).toContain("ReadWritePaths=/var/lib/corpbot");
    expect(service).toContain("NoNewPrivileges=true");
    expect(service).toContain("TimeoutStopSec=20");
    expect(service).toContain("UMask=0077");
    const shutdown = readFileSync(join(process.cwd(), "src", "main.ts"), "utf8");
    expect(shutdown).toContain("clearInterval(live.cargoTimer)");
    expect(shutdown).toContain("services.cargo.close()");
    const deploy = readFileSync(join(repoRoot, "deploy", "pi-deploy.ps1"), "utf8");
    expect(deploy).toContain("--exclude=evidence");
    expect(deploy).toContain("--exclude=*.sqlite");
    const envExample = readFileSync(join(repoRoot, "deploy", "corpbot.env.example"), "utf8");
    expect(envExample).toContain("OPENAI_API_KEY=");
    expect(envExample).not.toMatch(/sk-/);
    const gitignore = readFileSync(join(repoRoot, ".gitignore"), "utf8");
    expect(gitignore).toContain("*.sqlite");
    expect(gitignore).toContain(".env");
    expect(gitignore).toContain("data/");
    expect(gitignore).toContain("evidence/");
    const ci = readFileSync(join(repoRoot, ".github", "workflows", "ci.yml"), "utf8");
    const ciCommands = workflowRunCommands(ci);
    expect(ci).toMatch(/permissions:\s*contents:\s*read/);
    expect(ci).toContain('OPENAI_API_KEY: ""');
    expect(ci).toContain('DISCORD_BOT_TOKEN: ""');
    expect(ci).toContain('DISCORD_CLIENT_SECRET: ""');
    expect(ci).toContain('PI_INTERNAL_API_TOKEN: ""');
    expect(ci).toMatch(/uses:\s*actions\/checkout@v4/);
    // Previous-release compatibility tests in cargo-rollback.test.ts read historical
    // Git objects (git cat-file, git show, and git archive of an older commit).
    // A shallow checkout omits that history, so CI must fetch the full repository.
    expect(ci).toMatch(/fetch-depth:\s*0/);
    expect(workflowHasCommand(ciCommands, /pnpm install --frozen-lockfile/)).toBe(true);
    expect(workflowHasCommand(ciCommands, /@corpbot\/shared test/)).toBe(true);
    expect(workflowHasCommand(ciCommands, /@corpbot\/shared build/)).toBe(true);
    expect(workflowHasCommand(ciCommands, /@corpbot\/pi (test|exec vitest run)/)).toBe(true);
    expect(workflowHasCommand(ciCommands, /@corpbot\/pi typecheck/)).toBe(true);
    expect(workflowHasCommand(ciCommands, /@corpbot\/pi (build|exec tsc -p tsconfig\.build\.json)/)).toBe(true);
    expect(workflowHasCommand(ciCommands, /@corpbot\/web test(?!:e2e)/)).toBe(true);
    expect(workflowHasCommand(ciCommands, /@corpbot\/web (typecheck|exec tsc -p tsconfig\.json --noEmit)/)).toBe(true);
    expect(workflowHasCommand(ciCommands, /@corpbot\/web (build|exec vite build)/)).toBe(true);
    expect(workflowHasCommand(ciCommands, /playwright install/)).toBe(true);
    expect(workflowHasCommand(ciCommands, /@corpbot\/web test:e2e|playwright test/)).toBe(true);
    expect(workflowHasCommand(ciCommands, /pnpm lint/)).toBe(true);
    expect(ci).toMatch(/cancel-in-progress:\s*\$\{\{\s*github\.event_name == 'pull_request'\s*\}\}/);
    const deployWorkflow = readFileSync(join(repoRoot, ".github", "workflows", "deploy.yml"), "utf8");
    expect(deployWorkflow).toMatch(/permissions:\s*contents:\s*read/);
    expect(deployWorkflow).toContain('workflows: ["CorpBot CI"]');
    expect(deployWorkflow).toMatch(/workflow_run\.conclusion == 'success'/);
    expect(deployWorkflow).toMatch(/workflow_run\.event == 'push'/);
    expect(deployWorkflow).toMatch(/workflow_run\.head_repository\.full_name == github\.repository/);
    expect(deployWorkflow).toMatch(/workflow_dispatch/);
    expect(deployWorkflow).toMatch(/github\.ref == 'refs\/heads\/master'/);
    expect(deployWorkflow).toContain("workflow_run.head_sha");
    expect(deployWorkflow).toMatch(/cancel-in-progress:\s*false/);
    expect(deployWorkflow).toContain("deploy/pi-release.sh");
    const release = readFileSync(join(repoRoot, "deploy", "pi-release.sh"), "utf8");
    expect(release).toContain("git rev-parse HEAD");
    expect(release).toContain('CORPBOT_REVISION="$revision"');
    const migrateCli = readFileSync(join(process.cwd(), "src", "cli", "migrate.ts"), "utf8");
    expect(migrateCli).toContain("backupDir");
    expect(migrateCli).toContain("CORPBOT_REVISION");
    const helpers = readFileSync(join(process.cwd(), "test", "helpers.ts"), "utf8");
    expect(helpers).toContain("Tests must not call external APIs.");
  });
});
