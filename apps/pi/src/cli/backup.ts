import { dirname, join } from "node:path";
import { loadDatabasePath } from "../config.js";
import { backupDatabase } from "../db/backup.js";
import { openDatabase } from "../db/connection.js";
import { createServices } from "../domains/services.js";

const databasePath = loadDatabasePath();
const sqlite = openDatabase(databasePath);
const services = createServices(sqlite, {
  cargo: {
    fetchImpl: async () => {
      throw new Error("Backup must not call external APIs.");
    },
  },
});
services.cargo.close();
const destination = await backupDatabase(sqlite, join(dirname(databasePath), "backups"));
sqlite.close();
console.log(`Backup written to ${destination}`);
