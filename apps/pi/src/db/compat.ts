import type { SqliteDatabase } from "./connection.js";
import { FatalMigrationError, maxPendingFloor, raiseFloor } from "./migrate.js";
import { APP_GENERATION } from "../governance/generation.js";
import { withImmediate } from "./tx.js";

export function readFloor(sqlite: SqliteDatabase): number {
  const table = sqlite.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'app_meta'").get();
  if (!table) return 0;
  const row = sqlite.prepare("SELECT value FROM app_meta WHERE key = 'min_app_generation'").get() as { value: string } | undefined;
  const floor = row ? Number(row.value) : 0;
  return Number.isSafeInteger(floor) && floor >= 0 ? floor : 0;
}

export function governanceActivatedAt(sqlite: SqliteDatabase): string | null {
  const table = sqlite.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'app_meta'").get();
  if (!table) return null;
  const row = sqlite.prepare("SELECT value FROM app_meta WHERE key = 'governance_activated_at'").get() as { value: string } | undefined;
  return row?.value ?? null;
}

export function assertBuildCompatible(sqlite: SqliteDatabase, migrationsDir: string, generation = APP_GENERATION): void {
  const floor = readFloor(sqlite);
  if (generation < floor) {
    throw new FatalMigrationError(
      `This build (generation ${generation}) cannot run a database that requires generation ${floor}. Refusing to start before backup or migration.`,
    );
  }
  const pending = maxPendingFloor(sqlite, migrationsDir);
  if (pending !== null && pending > generation) {
    throw new FatalMigrationError(
      `A pending migration raises the compatibility floor to ${pending}, above this build (generation ${generation}). Refusing to migrate.`,
    );
  }
}

export function decideRollback(input: { previousGeneration: number; floor: number | null; floorReadable: boolean }): "rollback" | "stay" {
  if (!input.floorReadable || input.floor === null) return "stay";
  return input.previousGeneration >= input.floor ? "rollback" : "stay";
}

export function activateGovernance(sqlite: SqliteDatabase, enabled: boolean, complete: boolean, now = new Date()): void {
  if (!enabled) return;
  if (!complete) {
    console.error("GOVERNANCE_ENABLED is set, but this build does not include the complete governance state machine. The flag is ignored.");
    return;
  }
  withImmediate(sqlite, () => {
    if (governanceActivatedAt(sqlite)) return;
    raiseFloor(sqlite, 2);
    sqlite.prepare("INSERT INTO app_meta (key, value) VALUES ('governance_activated_at', ?)").run(now.toISOString());
  });
}

export function releaseActivation(sqlite: SqliteDatabase): void {
  if (readFloor(sqlite) < 2) return;
  if (governanceStateExists(sqlite)) {
    throw new FatalMigrationError("Refusing to lower the compatibility floor while governance state exists.");
  }
  sqlite.prepare("UPDATE app_meta SET value = '1' WHERE key = 'min_app_generation'").run();
  sqlite.prepare("DELETE FROM app_meta WHERE key = 'governance_activated_at'").run();
}

export function governanceStateExists(sqlite: SqliteDatabase): boolean {
  if (tableExists(sqlite, "companies")) {
    const vacant = sqlite.prepare("SELECT 1 AS ok FROM companies WHERE ceo_user_id IS NULL LIMIT 1").get();
    if (vacant) return true;
  }
  for (const table of ["share_offers", "succession_processes", "ceo_changes"] as const) {
    if (!tableExists(sqlite, table)) continue;
    const row = sqlite.prepare(`SELECT 1 AS ok FROM ${table} LIMIT 1`).get();
    if (row) return true;
  }
  return false;
}

function tableExists(sqlite: SqliteDatabase, name: string): boolean {
  return Boolean(sqlite.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

const SINCE_TABLES = ["ledger_transactions", "share_offers", "succession_processes", "ceo_changes", "notifications", "cargo_runs"] as const;

export function changesSince(live: SqliteDatabase, backup: SqliteDatabase): { table: string; ids: string[] }[] {
  const report: { table: string; ids: string[] }[] = [];
  for (const table of SINCE_TABLES) {
    if (!tableExists(live, table)) continue;
    const columns = primaryColumns(live, table);
    if (columns.length === 0) continue;
    const liveRows = live.prepare(`SELECT ${columns.join(", ")} FROM ${table}`).all() as Record<string, string>[];
    const backupRows = tableExists(backup, table)
      ? new Set(backup.prepare(`SELECT ${columns.join(", ")} FROM ${table}`).all().map((row) => keyOf(row as Record<string, string>, columns)))
      : new Set<string>();
    const ids = liveRows.map((row) => keyOf(row, columns)).filter((id) => !backupRows.has(id));
    if (ids.length > 0) report.push({ table, ids });
  }
  return report;
}

function primaryColumns(sqlite: SqliteDatabase, table: string): string[] {
  const columns = sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string; pk: number }[];
  return columns.filter((column) => column.pk > 0).sort((left, right) => left.pk - right.pk).map((column) => column.name);
}

function keyOf(row: Record<string, string>, columns: string[]): string {
  return columns.map((column) => String(row[column])).join(":");
}
