import { createHash } from "node:crypto";
import type { SqliteDatabase } from "./connection.js";

const SKIPPED = new Set(["schema_migrations", "app_meta"]);

export type TableSnapshot = { count: number; digest: string };

export function quoteIdent(name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`Unsafe SQL identifier: ${name}`);
  return `"${name}"`;
}

export function snapshotTables(sqlite: SqliteDatabase, skip: ReadonlySet<string> = SKIPPED): Map<string, TableSnapshot> {
  const tables = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all() as { name: string }[];
  const snapshots = new Map<string, TableSnapshot>();
  for (const table of tables) {
    if (skip.has(table.name)) continue;
    snapshots.set(table.name, digestTable(sqlite, table.name));
  }
  return snapshots;
}

export function digestTable(sqlite: SqliteDatabase, name: string, only?: readonly string[]): TableSnapshot {
  const columns = sqlite.prepare(`PRAGMA table_info(${quoteIdent(name)})`).all() as { name: string }[];
  const names = only ? [...only] : columns.map((column) => column.name);
  const selected = names.map(quoteIdent).join(", ");
  const xor = Buffer.alloc(32);
  let count = 0;
  for (const row of sqlite.prepare(`SELECT ${selected} FROM ${quoteIdent(name)}`).iterate()) {
    count += 1;
    const record = names.map((column) => (row as Record<string, unknown>)[column] ?? null);
    const hash = createHash("sha256").update(canonical(record)).digest();
    for (let index = 0; index < xor.length; index += 1) xor[index] = (xor[index] ?? 0) ^ (hash[index] ?? 0);
  }
  return { count, digest: xor.toString("hex") };
}

function canonical(values: unknown[]): string {
  return JSON.stringify(values.map((value) => (typeof value === "bigint" ? value.toString() : value)));
}

export type SchemaObject = { key: string; sql: string };

export function schemaObjects(sqlite: SqliteDatabase, rebuild: string | null): Map<string, string> {
  const rows = sqlite
    .prepare(
      `SELECT type, name, tbl_name AS tbl, sql FROM sqlite_master
       WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'
       ORDER BY type, name`,
    )
    .all() as { type: string; name: string; tbl: string; sql: string }[];
  const objects = new Map<string, string>();
  for (const row of rows) {
    if (row.name === "schema_migrations" || row.tbl === "schema_migrations") continue;
    if (rebuild && (row.name === rebuild || row.tbl === rebuild)) continue;
    objects.set(`${row.type}:${row.name}`, row.sql);
  }
  return objects;
}

export function triggersReferenceExistingTables(sqlite: SqliteDatabase): string | null {
  const tables = new Set(
    (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((row) => row.name),
  );
  const objects = sqlite
    .prepare("SELECT type, name, tbl_name AS tbl, sql FROM sqlite_master WHERE type IN ('trigger', 'view')")
    .all() as { type: string; name: string; tbl: string | null; sql: string | null }[];
  for (const object of objects) {
    if (object.type === "trigger" && object.tbl && !tables.has(object.tbl)) {
      return `${object.type} ${object.name} is on missing table ${object.tbl}`;
    }
    const sql = object.sql ?? "";
    for (const match of sql.matchAll(/\b(?:FROM|JOIN|INTO|TABLE)\s+"?([A-Za-z_][A-Za-z0-9_]*)"?|\bUPDATE\s+(?!ON\b)"?([A-Za-z_][A-Za-z0-9_]*)"?/gi)) {
      const referenced = match[1] ?? match[2] ?? "";
      if (!referenced || referenced.toLowerCase() === "sqlite_master" || /^(on|of|set|where)$/i.test(referenced)) continue;
      if (!tables.has(referenced)) return `${object.type} ${object.name} references missing table ${referenced}`;
    }
  }
  return null;
}
