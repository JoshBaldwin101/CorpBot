import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/connection.js";
import { defaultMigrationsDir, migrate, migrationFiles } from "../src/db/migrate.js";
import { tempApp } from "./helpers.js";
import {
  ensureMigratedTemplate,
  installMigratedDatabase,
  migratedTemplateDir,
  migratedTemplateLockPath,
  migratedTemplatePath,
  migrationFingerprint,
} from "./migrated-db.js";

const dirs: string[] = [];
const apps: ReturnType<typeof tempApp>[] = [];

afterEach(() => {
  for (const app of apps.splice(0)) app.close();
  for (const dir of dirs.splice(0)) removeDir(dir);
  delete process.env.CORPBOT_TEMPLATE_LOCK_WAIT_MS;
  try {
    rmSync(migratedTemplateLockPath(), { force: true });
  } catch {
    // The lock is absent unless a test created one.
  }
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

describe("migrated test template", () => {
  it("copies independent writable databases that cannot leak mutations", () => {
    const first = tempApp();
    const second = tempApp();
    apps.push(first, second);
    expect(first.dbPath).not.toBe(second.dbPath);
    first.sqlite.prepare("INSERT INTO guilds (guild_id, status, installed_at, name) VALUES ('100000000000000099', 'pending_setup', ?, 'Leak')").run(
      new Date().toISOString(),
    );
    expect(first.sqlite.prepare("SELECT name FROM guilds WHERE guild_id = '100000000000000099'").get()).toEqual({ name: "Leak" });
    expect(second.sqlite.prepare("SELECT name FROM guilds WHERE guild_id = '100000000000000099'").get()).toBeUndefined();
    const inspectDir = tempDir("corpbot-template-inspect-");
    const inspectPath = join(inspectDir, "corpbot.sqlite");
    installMigratedDatabase(inspectPath);
    const template = openDatabase(inspectPath);
    expect(template.prepare("SELECT name FROM guilds WHERE guild_id = '100000000000000099'").get()).toBeUndefined();
    template.close();
  });

  it("matches the current production migrations, schema objects, and seed rows", () => {
    const files = migrationFiles(defaultMigrationsDir());
    const dir = tempDir("corpbot-template-schema-");
    const dbPath = join(dir, "corpbot.sqlite");
    installMigratedDatabase(dbPath);
    const sqlite = openDatabase(dbPath);
    try {
      const applied = (sqlite.prepare("SELECT id FROM schema_migrations ORDER BY id").all() as { id: string }[]).map((row) => row.id);
      expect(applied).toEqual(files);
      expect(applied).toHaveLength(21);
      expect(sqlite.prepare("SELECT value FROM app_meta WHERE key = 'min_app_generation'").get()).toEqual({ value: "1" });
      const tables = (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map(
        (row) => row.name,
      );
      expect(tables).toEqual(expect.arrayContaining(["accounts", "cargo_runs", "companies", "guilds", "ledger_entries", "schema_migrations"]));
      expect(sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = 'cargo_rulesets_no_update'").get()).toBeTruthy();
      expect(migrate(sqlite, defaultMigrationsDir())).toEqual([]);
    } finally {
      sqlite.close();
    }
    expect(migrationFingerprint()).toBe(migrationFingerprint(defaultMigrationsDir()));
    expect(migratedTemplatePath()).toContain(migrationFingerprint());
  });

  it("opens copied databases with WAL, foreign keys, and FULL synchronous settings", () => {
    const dir = tempDir("corpbot-template-pragma-");
    const dbPath = join(dir, "corpbot.sqlite");
    installMigratedDatabase(dbPath);
    expect(existsSync(`${migratedTemplatePath()}-wal`) && readWalSize(migratedTemplatePath()) > 0).toBe(false);
    const sqlite = openDatabase(dbPath);
    try {
      expect(sqlite.pragma("journal_mode", { simple: true })).toBe("wal");
      expect(Number(sqlite.pragma("foreign_keys", { simple: true }))).toBe(1);
      expect(Number(sqlite.pragma("synchronous", { simple: true }))).toBe(2);
      expect(Number(sqlite.pragma("busy_timeout", { simple: true }))).toBe(5000);
      sqlite.prepare("INSERT INTO guilds (guild_id, status, installed_at, name) VALUES ('100000000000000088', 'pending_setup', ?, 'Wal')").run(new Date().toISOString());
      expect(existsSync(`${dbPath}-wal`)).toBe(true);
      expect(() =>
        sqlite.prepare("INSERT INTO guild_settings (guild_id, work_enabled, work_min, work_max, work_cooldown_seconds, transfers_enabled, companies_enabled, currency_name, currency_symbol, updated_at) VALUES ('missing', 1, 1, 1, 0, 1, 1, 'Credits', 'CR', ?)").run(
          new Date().toISOString(),
        ),
      ).toThrow(/FOREIGN KEY/);
    } finally {
      sqlite.close();
    }
  });

  it("cleans up temporary test directories after close", () => {
    const app = tempApp();
    const dir = app.dir;
    expect(existsSync(dir)).toBe(true);
    expect(existsSync(app.dbPath)).toBe(true);
    app.close();
    expect(existsSync(dir)).toBe(false);
  });

  it("rebuilds from the real migrator when the published template is missing or stale", () => {
    const template = ensureMigratedTemplate();
    const stale = join(migratedTemplateDir(), "stale-template.sqlite");
    writeFileSync(stale, "not-a-database");
    rmSync(template, { force: true });
    const rebuilt = ensureMigratedTemplate();
    expect(rebuilt).toBe(migratedTemplatePath());
    expect(existsSync(rebuilt)).toBe(true);
    expect(existsSync(stale)).toBe(false);
    const inspectDir = tempDir("corpbot-template-rebuilt-");
    const inspectPath = join(inspectDir, "corpbot.sqlite");
    installMigratedDatabase(inspectPath);
    const sqlite = openDatabase(inspectPath);
    expect((sqlite.prepare("SELECT COUNT(*) AS count FROM schema_migrations").get() as { count: number }).count).toBe(migrationFiles(defaultMigrationsDir()).length);
    sqlite.close();
  });

  it("lets concurrent builders publish one checkpointed template", async () => {
    const template = migratedTemplatePath();
    rmSync(template, { force: true });
    const worker = fileURLToPath(new URL("./migrated-template-worker.ts", import.meta.url));
    const results = await Promise.all([runWorker(worker), runWorker(worker)]);
    expect(results[0]?.status, results[0]?.stderr).toBe(0);
    expect(results[1]?.status, results[1]?.stderr).toBe(0);
    expect(results[0]?.stdout).toBe(template);
    expect(results[1]?.stdout).toBe(template);
    expect(existsSync(template)).toBe(true);
    expect(existsSync(`${template}-wal`) && readWalSize(template) > 0).toBe(false);
    const inspectDir = tempDir("corpbot-template-concurrent-");
    const inspectPath = join(inspectDir, "corpbot.sqlite");
    installMigratedDatabase(inspectPath);
    const sqlite = openDatabase(inspectPath);
    expect((sqlite.prepare("SELECT COUNT(*) AS count FROM schema_migrations").get() as { count: number }).count).toBe(21);
    sqlite.close();
  });

  it("recovers from a lock left by a crashed builder", async () => {
    const deadPid = await exitedPid();
    mkdirSync(migratedTemplateDir(), { recursive: true });
    rmSync(migratedTemplatePath(), { force: true });
    writeFileSync(migratedTemplateLockPath(), `${deadPid}\n`);
    const started = Date.now();
    const rebuilt = ensureMigratedTemplate();
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(rebuilt).toBe(migratedTemplatePath());
    expect(existsSync(migratedTemplateLockPath())).toBe(false);
    const inspectDir = tempDir("corpbot-template-dead-lock-");
    const inspectPath = join(inspectDir, "corpbot.sqlite");
    installMigratedDatabase(inspectPath);
    const sqlite = openDatabase(inspectPath);
    expect((sqlite.prepare("SELECT COUNT(*) AS count FROM schema_migrations").get() as { count: number }).count).toBe(21);
    sqlite.close();
  });

  it("recovers from an empty or unreadable stale lock", () => {
    mkdirSync(migratedTemplateDir(), { recursive: true });
    rmSync(migratedTemplatePath(), { force: true });
    writeFileSync(migratedTemplateLockPath(), "");
    const past = new Date(Date.now() - 5_000);
    utimesSync(migratedTemplateLockPath(), past, past);
    const rebuilt = ensureMigratedTemplate();
    expect(rebuilt).toBe(migratedTemplatePath());
    expect(existsSync(migratedTemplateLockPath())).toBe(false);
  });

  it("rebuilds a corrupt cached template", () => {
    mkdirSync(migratedTemplateDir(), { recursive: true });
    const template = ensureMigratedTemplate();
    writeFileSync(template, "not-a-database");
    const rebuilt = ensureMigratedTemplate();
    expect(rebuilt).toBe(template);
    const inspectDir = tempDir("corpbot-template-corrupt-");
    const inspectPath = join(inspectDir, "corpbot.sqlite");
    installMigratedDatabase(inspectPath);
    const sqlite = openDatabase(inspectPath);
    expect((sqlite.prepare("SELECT COUNT(*) AS count FROM schema_migrations").get() as { count: number }).count).toBe(21);
    sqlite.close();
  });

  it("bounds waiting on a live template lock", async () => {
    mkdirSync(migratedTemplateDir(), { recursive: true });
    rmSync(migratedTemplatePath(), { force: true });
    rmSync(migratedTemplateLockPath(), { force: true });
    const holder = fileURLToPath(new URL("./migrated-template-lock-holder.ts", import.meta.url));
    const child = spawn(process.execPath, ["--import", "tsx", holder, migratedTemplateLockPath()]);
    try {
      await waitForReady(child);
      process.env.CORPBOT_TEMPLATE_LOCK_WAIT_MS = "250";
      const started = Date.now();
      expect(() => ensureMigratedTemplate()).toThrow(/Timed out waiting for the migrated test template lock/);
      expect(Date.now() - started).toBeLessThan(5_000);
    } finally {
      child.kill();
      await new Promise<void>((resolve) => child.once("exit", () => resolve()));
    }
  });

  it("does not steal a live lock from a slow builder or delete its staging files", async () => {
    mkdirSync(migratedTemplateDir(), { recursive: true });
    rmSync(migratedTemplatePath(), { force: true });
    rmSync(migratedTemplateLockPath(), { force: true });
    const builder = fileURLToPath(new URL("./migrated-template-slow-builder.ts", import.meta.url));
    const child = spawn(process.execPath, ["--import", "tsx", builder, migratedTemplateLockPath(), migratedTemplatePath(), "1200"]);
    try {
      await waitForReady(child);
      const ownerPid = child.pid;
      expect(ownerPid).toBeTruthy();
      process.env.CORPBOT_TEMPLATE_LOCK_WAIT_MS = "250";
      expect(() => ensureMigratedTemplate()).toThrow(/Timed out waiting for the migrated test template lock/);
      expect(Number(readFileSync(migratedTemplateLockPath(), "utf8").trim())).toBe(ownerPid);
      expect(existsSync(join(migratedTemplateDir(), `build-${ownerPid}-slow`, "marker"))).toBe(true);
      expect(readdirSync(migratedTemplateDir()).some((file) => file.startsWith(`${migrationFingerprint()}.sqlite.${ownerPid}.`) && file.endsWith(".tmp"))).toBe(
        true,
      );
      const status = await new Promise<number | null>((resolve) => child.once("exit", resolve));
      expect(status).toBe(0);
    } finally {
      if (child.exitCode === null) child.kill();
    }
  });

  it("does not copy a partially published template file", () => {
    const template = ensureMigratedTemplate();
    const partial = `${template}.${process.pid}.partial.tmp`;
    writeFileSync(partial, "partial-template");
    const inspectDir = tempDir("corpbot-template-partial-");
    const inspectPath = join(inspectDir, "corpbot.sqlite");
    installMigratedDatabase(inspectPath);
    expect(readFileSync(inspectPath).equals(readFileSync(template))).toBe(true);
    const sqlite = openDatabase(inspectPath);
    expect((sqlite.prepare("SELECT COUNT(*) AS count FROM schema_migrations").get() as { count: number }).count).toBe(21);
    sqlite.close();
    rmSync(partial, { force: true });
  });

  it("changes the template fingerprint when migration files change", () => {
    const dir = tempDir("corpbot-template-fingerprint-");
    for (const file of migrationFiles(defaultMigrationsDir())) {
      copyFileSync(join(defaultMigrationsDir(), file), join(dir, file));
    }
    const before = migrationFingerprint(dir);
    writeFileSync(join(dir, "0021_cargo_ruleset_immutable.sql"), `${readFileSync(join(dir, "0021_cargo_ruleset_immutable.sql"), "utf8")}\n-- fingerprint probe\n`);
    expect(migrationFingerprint(dir)).not.toBe(before);
    expect(readFileSync(new URL("./migrated-db.ts", import.meta.url), "utf8")).toContain("../src/db/migrate.ts");
    expect(readFileSync(new URL("./migrated-db.ts", import.meta.url), "utf8")).toContain("../src/db/digest.ts");
  });

  it("keeps genuine migration tests on the production migrator", () => {
    const migrateRunner = readFileSync(new URL("./migrate-runner.test.ts", import.meta.url), "utf8");
    const database = readFileSync(new URL("./database.test.ts", import.meta.url), "utf8");
    const upgrade = readFileSync(new URL("./cargo-batch5-ops.test.ts", import.meta.url), "utf8");
    const rollback = readFileSync(new URL("./cargo-rollback.test.ts", import.meta.url), "utf8");
    const helpers = readFileSync(new URL("./helpers.ts", import.meta.url), "utf8");
    expect(migrateRunner).toContain("migrate(sqlite, defaultMigrationsDir())");
    expect(migrateRunner).toContain("applyMigrationSql");
    expect(database).toContain("migrate(sqlite, defaultMigrationsDir())");
    expect(upgrade).toContain("migrate(upgraded, defaultMigrationsDir())");
    expect(rollback).toContain("migrate(current, defaultMigrationsDir())");
    expect(helpers).toContain("installMigratedDatabase(dbPath)");
    expect(helpers).not.toContain("migrate(sqlite, defaultMigrationsDir())");
  });
});

function removeDir(dir: string): void {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      if (attempt === 7) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}

function waitForReady(child: ReturnType<typeof spawn>): Promise<void> {
  return new Promise((resolve, reject) => {
    let stdout = "";
    child.stdout?.on("data", (chunk) => {
      stdout += String(chunk);
      if (stdout.includes("ready")) resolve();
    });
    child.once("error", reject);
    child.once("exit", (status) => {
      if (!stdout.includes("ready")) reject(new Error(`Lock holder exited before ready (${String(status)}).`));
    });
  });
}

function exitedPid(): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["-e", "process.exit(0)"]);
    child.once("error", reject);
    child.once("exit", () => {
      if (!child.pid) reject(new Error("Could not start a helper process."));
      else resolve(child.pid);
    });
  });
}

function readWalSize(path: string): number {
  try {
    return readFileSync(`${path}-wal`).byteLength;
  } catch {
    return 0;
  }
}

function runWorker(worker: string): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", worker]);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.once("error", reject);
    child.once("exit", (status) => resolve({ status, stdout, stderr }));
  });
}
