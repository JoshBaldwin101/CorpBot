import { dirname, join } from "node:path";
import { loadDatabasePath } from "../config.js";
import { assertBuildCompatible } from "../db/compat.js";
import { openDatabase } from "../db/connection.js";
import { defaultMigrationsDir, migrate } from "../db/migrate.js";
import { createServices } from "../domains/services.js";

const databasePath = loadDatabasePath();
const sqlite = openDatabase(databasePath);
const dir = defaultMigrationsDir();
assertBuildCompatible(sqlite, dir);
const applied = migrate(sqlite, dir, { backupDir: join(dirname(databasePath), "backups"), revision: process.env.CORPBOT_REVISION ?? null });
const services = createServices(sqlite, {
  cargo: {
    fetchImpl: async () => {
      throw new Error("Migration must not call external APIs.");
    },
  },
});
services.cargo.close();
sqlite.close();
console.log(applied.length === 0 ? "Migrations already applied" : `Applied ${applied.join(", ")}`);
