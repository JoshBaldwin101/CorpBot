import { dirname, join } from "node:path";
import { loadDatabasePath } from "../config.js";
import { backupDatabase } from "../db/backup.js";
import { openDatabase } from "../db/connection.js";

const databasePath = loadDatabasePath();
const sqlite = openDatabase(databasePath);
const destination = await backupDatabase(sqlite, join(dirname(databasePath), "backups"));
sqlite.close();
console.log(`Backup written to ${destination}`);
