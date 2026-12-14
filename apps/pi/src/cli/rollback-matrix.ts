import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activateGovernance, assertBuildCompatible, decideRollback, governanceActivatedAt, readFloor, releaseActivation } from "../db/compat.js";
import { openDatabase, type SqliteDatabase } from "../db/connection.js";
import { FatalMigrationError, defaultMigrationsDir, migrate, migrationFiles } from "../db/migrate.js";

type Decision = { previousGeneration: number; floor: number | null; floorReadable: boolean };

const DECISIONS: [Decision, "rollback" | "stay"][] = [
  [{ previousGeneration: 2, floor: 2, floorReadable: true }, "rollback"],
  [{ previousGeneration: 1, floor: 2, floorReadable: true }, "stay"],
  [{ previousGeneration: 0, floor: 2, floorReadable: true }, "stay"],
  [{ previousGeneration: 0, floor: 0, floorReadable: true }, "rollback"],
  [{ previousGeneration: 0, floor: 1, floorReadable: true }, "stay"],
  [{ previousGeneration: 2, floor: null, floorReadable: false }, "stay"],
];

export function verifyRollbackMatrix(): string[] {
  const lines = DECISIONS.map(([input, expected]) => {
    const actual = decideRollback(input);
    if (actual !== expected) throw new Error(`decideRollback(${JSON.stringify(input)}) returned ${actual}, expected ${expected}`);
    const floor = input.floorReadable && input.floor !== null ? String(input.floor) : "unreadable";
    return `floor ${floor}: generation ${input.previousGeneration} ${actual}`;
  });
  const root = mkdtempSync(join(tmpdir(), "corpbot-rollback-"));
  try {
    const through0012 = copyMigrations(root, "0012_app_meta.sql");
    const floor0 = openAt(join(root, "floor0.sqlite"), through0012);
    assertBuildCompatible(floor0, through0012, 0);
    const beforePending = migrationCount(floor0);
    floor0.prepare("INSERT INTO app_meta (key, value) VALUES ('probe', '1')").run();
    expectThrow(() => boot(floor0, defaultMigrationsDir(), 0), /pending migration raises the compatibility floor/);
    if (migrationCount(floor0) !== beforePending) throw new Error("A refused pending migration changed schema_migrations.");
    if ((floor0.prepare("SELECT value FROM app_meta WHERE key = 'probe'").get() as { value: string }).value !== "1") {
      throw new Error("A refused boot wrote over the existing database.");
    }
    floor0.close();

    const floor1 = openAt(join(root, "floor1.sqlite"), defaultMigrationsDir());
    if (readFloor(floor1) !== 1) throw new Error("A fully migrated database should sit at floor 1 before activation.");
    assertBuildCompatible(floor1, defaultMigrationsDir(), 1);
    assertBuildCompatible(floor1, defaultMigrationsDir(), 2);
    const floor1Count = migrationCount(floor1);
    expectThrow(() => boot(floor1, defaultMigrationsDir(), 0), /cannot run a database/);
    if (migrationCount(floor1) !== floor1Count) throw new Error("A generation below the floor was allowed to migrate.");
    activateGovernance(floor1, true, false);
    activateGovernance(floor1, false, true);
    if (governanceActivatedAt(floor1) !== null || readFloor(floor1) !== 1) {
      throw new Error("An incomplete or disabled flag must not activate governance.");
    }
    activateGovernance(floor1, true, true, new Date("2026-06-01T00:00:00.000Z"));
    const marker = governanceActivatedAt(floor1);
    if (readFloor(floor1) !== 2 || marker !== "2026-06-01T00:00:00.000Z") throw new Error("Activation did not record floor 2 once.");
    activateGovernance(floor1, true, true, new Date("2026-07-01T00:00:00.000Z"));
    if (governanceActivatedAt(floor1) !== marker) throw new Error("A second activation rewrote the marker.");
    expectThrow(() => assertBuildCompatible(floor1, defaultMigrationsDir(), 1), /cannot run a database/);
    assertBuildCompatible(floor1, defaultMigrationsDir(), 2);
    releaseActivation(floor1);
    if (readFloor(floor1) !== 1 || governanceActivatedAt(floor1) !== null) throw new Error("An empty governance database should be releasable.");
    activateGovernance(floor1, true, true, new Date("2026-06-01T00:00:00.000Z"));
    plantVacancy(floor1);
    expectThrow(() => releaseActivation(floor1), /governance state exists/);
    if (readFloor(floor1) !== 2 || !governanceActivatedAt(floor1)) throw new Error("A refused release changed the floor.");
    floor1.close();

    const futureDir = copyMigrations(root, null);
    writeFileSync(join(futureDir, "0099_future.sql"), "-- corpbot:raises-floor=9\nCREATE TABLE future_probe (id INTEGER PRIMARY KEY);\n");
    const current = openAt(join(root, "current.sqlite"), defaultMigrationsDir());
    const currentCount = migrationCount(current);
    expectThrow(() => boot(current, futureDir, 2), /above this build/);
    if (migrationCount(current) !== currentCount) throw new Error("A too-new migration was applied.");
    if (current.prepare("SELECT 1 AS ok FROM sqlite_master WHERE name = 'future_probe'").get()) {
      throw new Error("A refused migration created a table.");
    }
    current.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  return lines;
}

function boot(sqlite: SqliteDatabase, migrationsDir: string, generation: number): string[] {
  assertBuildCompatible(sqlite, migrationsDir, generation);
  return migrate(sqlite, migrationsDir);
}

function openAt(dbPath: string, migrationsDir: string): SqliteDatabase {
  const sqlite = openDatabase(dbPath);
  migrate(sqlite, migrationsDir);
  return sqlite;
}

function copyMigrations(root: string, last: string | null): string {
  const dir = join(root, last ?? "all");
  const source = defaultMigrationsDir();
  mkdirSync(dir, { recursive: true });
  for (const file of migrationFiles(source)) {
    copyFileSync(join(source, file), join(dir, file));
    if (file === last) break;
  }
  return dir;
}

function migrationCount(sqlite: SqliteDatabase): number {
  return (sqlite.prepare("SELECT COUNT(*) AS count FROM schema_migrations").get() as { count: number }).count;
}

function expectThrow(fn: () => unknown, pattern: RegExp): void {
  try {
    fn();
  } catch (error) {
    if (error instanceof FatalMigrationError && pattern.test(error.message)) return;
    if (error instanceof Error && pattern.test(error.message)) return;
    throw error;
  }
  throw new Error(`Expected a refusal matching ${pattern}`);
}

function plantVacancy(sqlite: SqliteDatabase): void {
  const now = "2026-06-01T00:00:00.000Z";
  sqlite.prepare("INSERT INTO discord_users (user_id, username, global_name, updated_at) VALUES ('200000000000000009', 'vacant', 'Vacant', ?)").run(now);
  sqlite.prepare("INSERT INTO guilds (guild_id, status, installed_at, name) VALUES ('100000000000000009', 'active', ?, 'Vacant')").run(now);
  sqlite.prepare("INSERT INTO universe_members (guild_id, user_id, created_at) VALUES ('100000000000000009', '200000000000000009', ?)").run(now);
  sqlite
    .prepare(
      `INSERT INTO companies (guild_id, id, name, normalized_name, founder_user_id, ceo_user_id, status, listing_status, created_at)
       VALUES ('100000000000000009', 'cvacant', 'Vacant Co', 'vacant co', '200000000000000009', NULL, 'active', 'private', ?)`,
    )
    .run(now);
}

if (process.argv[1]?.endsWith("rollback-matrix.ts")) {
  try {
    for (const line of verifyRollbackMatrix()) console.log(line);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "rollback matrix failed");
    process.exit(1);
  }
}
