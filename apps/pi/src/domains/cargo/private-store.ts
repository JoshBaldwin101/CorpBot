import { renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { openDatabase, type SqliteDatabase } from "../../db/connection.js";
import { defaultPrivateMigrationsDir, migrate } from "../../db/migrate.js";

export type PrivateStore = {
  sqlite: SqliteDatabase;
  close(): void;
  truncateWal(): void;
};

export function privateDatabasePath(mainPath: string): string {
  return join(dirname(mainPath), "cargo-private.sqlite");
}

export function openPrivateStore(mainPath: string): PrivateStore {
  const path = privateDatabasePath(mainPath);
  let sqlite: SqliteDatabase;
  try {
    sqlite = openDatabase(path);
    sqlite.pragma("secure_delete = ON");
    migrate(sqlite, defaultPrivateMigrationsDir());
  } catch {
    try {
      sqlite!.close();
    } catch {
      // The damaged file may already be closed.
    }
    try {
      renameSync(path, `${path}.damaged`);
    } catch {
      // Recreate even if the damaged file cannot be moved.
    }
    sqlite = openDatabase(path);
    sqlite.pragma("secure_delete = ON");
    migrate(sqlite, defaultPrivateMigrationsDir());
  }
  return {
    sqlite,
    close() {
      sqlite.close();
    },
    truncateWal() {
      sqlite.pragma("wal_checkpoint(TRUNCATE)");
    },
  };
}

export function recreatePrivateStore(mainPath: string): PrivateStore {
  return openPrivateStore(mainPath);
}
