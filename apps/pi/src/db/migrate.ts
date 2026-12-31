import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { SqliteDatabase } from "./connection.js";
import { digestTable, quoteIdent, schemaObjects, snapshotTables, type TableSnapshot } from "./digest.js";

export class FatalMigrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FatalMigrationError";
  }
}

export type MigrationHeaders = {
  foreignKeysOff: boolean;
  raisesFloor: number | null;
  rebuild: string | null;
};

export type MigrateOptions = {
  backupDir?: string;
  backup?: (sqlite: SqliteDatabase, backupDir: string) => string;
  revision?: string | null;
};

export function defaultMigrationsDir(): string {
  return fileURLToPath(new URL("../../migrations", import.meta.url));
}

export function defaultPrivateMigrationsDir(): string {
  return fileURLToPath(new URL("../../migrations-private", import.meta.url));
}

export function parseMigrationHeaders(sql: string): MigrationHeaders {
  let foreignKeysOff = false;
  let raisesFloor: number | null = null;
  let rebuild: string | null = null;
  for (const line of sql.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("--")) continue;
    const body = trimmed.slice(2).trim();
    if (body === "corpbot:foreign-keys=off") foreignKeysOff = true;
    const floor = /^corpbot:raises-floor=(\d+)$/.exec(body);
    if (floor) raisesFloor = Number(floor[1]);
    const target = /^corpbot:rebuild=([A-Za-z_][A-Za-z0-9_]*)$/.exec(body);
    if (target?.[1]) rebuild = target[1];
  }
  return { foreignKeysOff, raisesFloor, rebuild };
}

export function migrationFiles(migrationsDir: string): string[] {
  return readdirSync(migrationsDir)
    .filter((file) => file.endsWith(".sql"))
    .sort();
}

export function appliedMigrationIds(sqlite: SqliteDatabase): Set<string> {
  ensureMigrationsTable(sqlite);
  const rows = sqlite.prepare("SELECT id FROM schema_migrations").all() as { id: string }[];
  return new Set(rows.map((row) => row.id));
}

export function maxPendingFloor(sqlite: SqliteDatabase, migrationsDir: string): number | null {
  const applied = appliedMigrationIds(sqlite);
  let max: number | null = null;
  for (const file of migrationFiles(migrationsDir)) {
    if (applied.has(file)) continue;
    const headers = parseMigrationHeaders(readFileSync(join(migrationsDir, file), "utf8"));
    if (headers.raisesFloor !== null) max = max === null ? headers.raisesFloor : Math.max(max, headers.raisesFloor);
  }
  return max;
}

export function migrate(sqlite: SqliteDatabase, migrationsDir = defaultMigrationsDir(), options: MigrateOptions = {}): string[] {
  if (sqlite.inTransaction) throw new FatalMigrationError("Refusing to migrate inside a transaction.");
  ensureMigrationsTable(sqlite);
  const applied = appliedMigrationIds(sqlite);
  const pending = migrationFiles(migrationsDir).filter((file) => !applied.has(file));
  if (pending.length === 0) return [];
  backupBeforeMigrate(sqlite, options, [...applied]);
  const ran: string[] = [];
  for (const file of pending) {
    const sql = readFileSync(join(migrationsDir, file), "utf8");
    applyMigrationSql(sqlite, file, sql);
    ran.push(file);
  }
  return ran;
}

export function applyMigrationSql(sqlite: SqliteDatabase, id: string, sql: string, hooks: { beforeCommit?: () => void } = {}): void {
  if (sqlite.inTransaction) throw new FatalMigrationError("Refusing to migrate inside a transaction.");
  assertNoTransactionControl(sql);
  const headers = parseMigrationHeaders(sql);
  if (headers.foreignKeysOff && !headers.rebuild) {
    throw new FatalMigrationError("A foreign-keys-off migration must name the rebuilt table with -- corpbot:rebuild=<table>.");
  }
  let disabled = false;
  try {
    if (headers.foreignKeysOff) {
      sqlite.pragma("foreign_keys = OFF");
      if (Number(sqlite.pragma("foreign_keys", { simple: true })) !== 0) {
        throw new FatalMigrationError("Could not disable foreign key enforcement outside the migration transaction.");
      }
      disabled = true;
      assertRebuildIsSafe(sqlite, headers.rebuild as string);
    }
    const beforeRows = snapshotTables(sqlite);
    const beforeColumns = columnLists(sqlite, beforeRows);
    const beforeSchema = headers.rebuild ? schemaObjects(sqlite, headers.rebuild) : null;
    sqlite.exec("BEGIN IMMEDIATE");
    try {
      sqlite.exec(sql);
      if (headers.raisesFloor !== null) raiseFloor(sqlite, headers.raisesFloor);
      assertPreserved(sqlite, beforeRows, beforeColumns, beforeSchema);
      sqlite.prepare("INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)").run(id, new Date().toISOString());
      hooks.beforeCommit?.();
      sqlite.exec("COMMIT");
    } catch (error) {
      if (sqlite.inTransaction) sqlite.exec("ROLLBACK");
      throw error;
    }
  } finally {
    if (disabled) restoreForeignKeys(sqlite);
  }
}

export function raiseFloor(sqlite: SqliteDatabase, floor: number): void {
  const table = sqlite.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'app_meta'").get();
  if (!table) throw new FatalMigrationError("Cannot raise the compatibility floor before app_meta exists.");
  sqlite
    .prepare(
      `INSERT INTO app_meta (key, value) VALUES ('min_app_generation', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value
       WHERE CAST(excluded.value AS INTEGER) > CAST(app_meta.value AS INTEGER)`,
    )
    .run(String(floor));
}

function backupBeforeMigrate(sqlite: SqliteDatabase, options: MigrateOptions, applied: string[]): void {
  if (!options.backupDir && !options.backup) return;
  const backup = options.backup ?? vacuumBackup;
  let destination: string;
  try {
    destination = backup(sqlite, options.backupDir ?? "");
  } catch (error) {
    const message = error instanceof Error ? error.message : "backup failed";
    throw new FatalMigrationError(`Pre-migration backup failed; refusing to migrate. ${message}`);
  }
  if (options.backupDir) {
    writeFileSync(
      `${destination}.journal.json`,
      JSON.stringify({ at: new Date().toISOString(), backup: destination, applied, revision: options.revision ?? null }),
    );
  }
  if (process.env.CORPBOT_LOG_BACKUP === "1") console.log(`corpbot-backup ${destination}`);
}

function vacuumBackup(sqlite: SqliteDatabase, backupDir: string): string {
  mkdirSync(backupDir, { recursive: true });
  const destination = join(backupDir, `premigrate-${Date.now()}-${Math.random().toString(16).slice(2, 8)}.sqlite`);
  const escaped = destination.replaceAll("\\", "/").replaceAll("'", "''");
  sqlite.exec(`VACUUM INTO '${escaped}'`);
  return destination;
}

function assertNoTransactionControl(sql: string): void {
  const stripped = sql.replace(/--[^\n]*/g, "");
  if (/\b(COMMIT|ROLLBACK)\b/i.test(stripped) || /PRAGMA\s+foreign_keys/i.test(stripped) || /\bBEGIN\s+(IMMEDIATE|EXCLUSIVE|DEFERRED|TRANSACTION)\b/i.test(stripped)) {
    throw new FatalMigrationError("Migration SQL must not control transactions or foreign key enforcement.");
  }
}

function assertRebuildIsSafe(sqlite: SqliteDatabase, table: string): void {
  const triggers = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ?")
    .all(table) as { name: string }[];
  if (triggers.length > 0) {
    throw new FatalMigrationError(`Refusing to rebuild ${table}; triggers still reference it (${triggers.map((row) => row.name).join(", ")}).`);
  }
  const views = sqlite.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'view'").all() as { name: string; sql: string }[];
  for (const view of views) {
    if (new RegExp(`\\b${table}\\b`).test(view.sql)) {
      throw new FatalMigrationError(`Refusing to rebuild ${table}; view ${view.name} references it.`);
    }
  }
  const exists = sqlite.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  if (!exists) throw new FatalMigrationError(`Rebuild target ${table} does not exist.`);
}

function assertPreserved(
  sqlite: SqliteDatabase,
  beforeRows: Map<string, TableSnapshot>,
  beforeColumns: Map<string, string[]>,
  beforeSchema: Map<string, string> | null,
): void {
  const afterRows = snapshotTables(sqlite);
  for (const [name, before] of beforeRows) {
    const after = afterRows.get(name);
    if (!after) throw new FatalMigrationError(`Migration removed rows from ${name} by dropping the table.`);
    const afterColumns = columnNames(sqlite, name);
    const previous = beforeColumns.get(name) ?? [];
    const sameColumns = previous.length === afterColumns.length && previous.every((column, index) => column === afterColumns[index]);
    if (sameColumns && (after.count !== before.count || after.digest !== before.digest)) {
      throw new FatalMigrationError(
        `Migration changed ${name}: rows ${before.count} -> ${after.count}, digest ${before.digest} -> ${after.digest}.`,
      );
    }
    if (!sameColumns) {
      if (!isColumnAddition(previous, afterColumns)) {
        throw new FatalMigrationError(`Migration removed or reordered columns on ${name}.`);
      }
      const projected = digestTable(sqlite, name, previous);
      if (projected.count !== before.count || projected.digest !== before.digest) {
        throw new FatalMigrationError(
          `Migration changed ${name}: rows ${before.count} -> ${projected.count}, digest ${before.digest} -> ${projected.digest}.`,
        );
      }
    }
  }
  if (beforeSchema) {
    const afterSchema = schemaObjects(sqlite, null);
    for (const [key, sql] of beforeSchema) {
      if (afterSchema.get(key) !== sql) throw new FatalMigrationError(`Migration altered schema object ${key}.`);
    }
  }
  const integrity = sqlite.prepare("PRAGMA integrity_check").all() as { integrity_check: string }[];
  if (integrity.length !== 1 || integrity[0]?.integrity_check !== "ok") {
    throw new FatalMigrationError("integrity_check failed after migration.");
  }
  const foreignKeys = sqlite.prepare("PRAGMA foreign_key_check").all() as unknown[];
  if (foreignKeys.length > 0) throw new FatalMigrationError("foreign_key_check failed after migration.");
}

function columnLists(sqlite: SqliteDatabase, tables: Map<string, TableSnapshot>): Map<string, string[]> {
  const lists = new Map<string, string[]>();
  for (const name of tables.keys()) lists.set(name, columnNames(sqlite, name));
  return lists;
}

function columnNames(sqlite: SqliteDatabase, name: string): string[] {
  return tableInfo(sqlite, name).map((column) => column.name);
}

function isColumnAddition(before: string[], after: string[]): boolean {
  return before.every((column, index) => after[index] === column);
}

function restoreForeignKeys(sqlite: SqliteDatabase): void {
  sqlite.pragma("foreign_keys = ON");
  if (Number(sqlite.pragma("foreign_keys", { simple: true })) !== 1) {
    throw new FatalMigrationError("FATAL: foreign key enforcement could not be restored. The server must not continue.");
  }
}

function ensureMigrationsTable(sqlite: SqliteDatabase): void {
  sqlite.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL
  )`);
}

export function tableInfo(sqlite: SqliteDatabase, name: string): { name: string; notnull: number; type: string }[] {
  return sqlite.prepare(`PRAGMA table_info(${quoteIdent(name)})`).all() as { name: string; notnull: number; type: string }[];
}
