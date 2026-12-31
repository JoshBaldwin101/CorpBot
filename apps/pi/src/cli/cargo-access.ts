import { existsSync } from "node:fs";
import { loadDatabasePath } from "../config.js";
import { openDatabase } from "../db/connection.js";
import { parseAccessArg, readAccess, writeAccess } from "../domains/cargo/access.js";

const databasePath = loadDatabasePath();
if (!existsSync(databasePath)) {
  console.error("The CorpBot database file was not found.");
  process.exit(1);
}
const sqlite = openDatabase(databasePath);
const next = parseAccessArg(process.argv.slice(2));
writeAccess(sqlite, next);
const access = readAccess(sqlite);
sqlite.close();
console.log(access.mode === "pilot" ? `pilot ${access.guildIds.join(" ")}` : access.mode);
