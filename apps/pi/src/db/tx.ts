import type { SqliteDatabase } from "./connection.js";

export function withImmediate<T>(sqlite: SqliteDatabase, fn: () => T): T {
  if (sqlite.inTransaction) return fn();
  sqlite.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    sqlite.exec("COMMIT");
    return result;
  } catch (error) {
    sqlite.exec("ROLLBACK");
    throw error;
  }
}
