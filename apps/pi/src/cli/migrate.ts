import { loadDatabasePath } from "../config.js";
import { openDatabase } from "../db/connection.js";
import { defaultMigrationsDir, migrate } from "../db/migrate.js";

const sqlite = openDatabase(loadDatabasePath());
const applied = migrate(sqlite, defaultMigrationsDir());
sqlite.close();
console.log(applied.length === 0 ? "Migrations already applied" : `Applied ${applied.join(", ")}`);
