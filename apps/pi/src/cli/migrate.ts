import { loadDatabasePath } from "../config.js";
import { assertBuildCompatible } from "../db/compat.js";
import { openDatabase } from "../db/connection.js";
import { defaultMigrationsDir, migrate } from "../db/migrate.js";

const sqlite = openDatabase(loadDatabasePath());
const dir = defaultMigrationsDir();
assertBuildCompatible(sqlite, dir);
const applied = migrate(sqlite, dir);
sqlite.close();
console.log(applied.length === 0 ? "Migrations already applied" : `Applied ${applied.join(", ")}`);
