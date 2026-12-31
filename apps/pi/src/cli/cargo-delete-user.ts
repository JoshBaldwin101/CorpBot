import { existsSync } from "node:fs";
import { loadDatabasePath } from "../config.js";
import { openDatabase } from "../db/connection.js";
import { createServices } from "../domains/services.js";

const userId = process.argv[2] ?? "";
if (!/^[0-9]{17,20}$/.test(userId)) {
  console.error("Usage: cargo:delete-user <discord user id>");
  process.exit(1);
}
const databasePath = loadDatabasePath();
if (!existsSync(databasePath)) {
  console.error("The CorpBot database file was not found.");
  process.exit(1);
}
const sqlite = openDatabase(databasePath);
const services = createServices(sqlite);
services.cargo.retention.deleteUser(userId);
services.cargo.close();
sqlite.close();
console.log("Deleted cargo photos and attendance details for that user.");
