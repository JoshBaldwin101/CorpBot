import { openDatabase } from "../db/connection.js";
import { assertBuildCompatible, changesSince, readFloor, releaseActivation } from "../db/compat.js";
import { defaultMigrationsDir } from "../db/migrate.js";
import { loadDatabasePath } from "../config.js";
import { APP_GENERATION } from "../governance/generation.js";

const command = process.argv[2] ?? "floor";
const sqlite = openDatabase(loadDatabasePath());
try {
  if (command === "floor") {
    console.log(String(readFloor(sqlite)));
  } else if (command === "generation") {
    console.log(String(APP_GENERATION));
  } else if (command === "path") {
    console.log(loadDatabasePath());
  } else if (command === "preflight") {
    try {
      assertBuildCompatible(sqlite, defaultMigrationsDir());
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exit(2);
    }
    console.log(String(readFloor(sqlite)));
  } else if (command === "release-activation") {
    releaseActivation(sqlite);
    console.log("activation released");
  } else if (command === "since") {
    const backupPath = process.argv[3];
    if (!backupPath) throw new Error("Usage: db:since <backup.sqlite>");
    const backup = openDatabase(backupPath);
    const report = changesSince(sqlite, backup);
    backup.close();
    console.log(JSON.stringify(report, null, 2));
  } else {
    throw new Error(`Unknown compat command: ${command}`);
  }
} finally {
  sqlite.close();
}
