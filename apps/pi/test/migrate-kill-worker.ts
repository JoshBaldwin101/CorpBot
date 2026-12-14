import { writeFileSync } from "node:fs";
import { openDatabase } from "../src/db/connection.js";
import { applyMigrationSql } from "../src/db/migrate.js";

const dbPath = process.argv[2];
const marker = process.argv[3];
if (!dbPath || !marker) process.exit(2);
writeFileSync(marker, "started");
const sqlite = openDatabase(dbPath);
applyMigrationSql(sqlite, "kill.sql", "SELECT 1", {
  beforeCommit: () => {
    process.kill(process.pid, "SIGKILL");
  },
});
process.exit(0);
