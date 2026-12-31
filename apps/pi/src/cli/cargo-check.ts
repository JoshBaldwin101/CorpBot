import { existsSync } from "node:fs";
import { loadDatabasePath } from "../config.js";
import { checkCargo } from "../cargo/check.js";
import { openDatabase } from "../db/connection.js";

const databasePath = loadDatabasePath();
if (!existsSync(databasePath)) {
  console.error("The CorpBot database file was not found.");
  process.exit(1);
}
const sqlite = openDatabase(databasePath);
const result = checkCargo(sqlite, databasePath);
for (const problem of result.problems) console.log(problem);
sqlite.close();
if (result.problems.length > 0) {
  console.log(`cargo:check found ${result.problems.length} problem(s).`);
  process.exit(1);
}
console.log("cargo:check found no problems.");
