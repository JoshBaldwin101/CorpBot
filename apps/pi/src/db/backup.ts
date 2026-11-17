import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { SqliteDatabase } from "./connection.js";

export async function backupDatabase(sqlite: SqliteDatabase, backupDir: string, keep = 7): Promise<string> {
  mkdirSync(backupDir, { recursive: true });
  const destination = join(backupDir, `corpbot-${Date.now()}-${randomBytes(3).toString("hex")}.sqlite`);
  await sqlite.backup(destination);
  const files = readdirSync(backupDir)
    .filter((file) => file.startsWith("corpbot-") && file.endsWith(".sqlite"))
    .sort();
  for (const file of files.slice(0, Math.max(0, files.length - keep))) {
    unlinkSync(join(backupDir, file));
  }
  return destination;
}
