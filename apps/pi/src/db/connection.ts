import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";

export type SqliteDatabase = Database.Database;

export function openDatabase(filePath: string): SqliteDatabase {
  mkdirSync(dirname(filePath), { recursive: true });
  const sqlite = new Database(filePath);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("busy_timeout = 5000");
  sqlite.pragma("synchronous = FULL");

  const journal = sqlite.pragma("journal_mode", { simple: true });
  const foreignKeys = sqlite.pragma("foreign_keys", { simple: true });
  const synchronous = sqlite.pragma("synchronous", { simple: true });
  const busyTimeout = sqlite.pragma("busy_timeout", { simple: true });

  if (journal !== "wal") throw new Error(`SQLite journal_mode is ${String(journal)}, expected wal`);
  if (Number(foreignKeys) !== 1) throw new Error("SQLite foreign_keys is off");
  if (Number(synchronous) !== 2) throw new Error(`SQLite synchronous is ${String(synchronous)}, expected FULL (2)`);
  if (Number(busyTimeout) !== 5000) throw new Error("SQLite busy_timeout was not applied");
  return sqlite;
}
