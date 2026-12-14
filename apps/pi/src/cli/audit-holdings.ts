import { openDatabase } from "../db/connection.js";
import { loadDatabasePath } from "../config.js";

const sqlite = openDatabase(loadDatabasePath());
const rows = sqlite
  .prepare(
    `SELECT c.guild_id AS guildId, c.id AS companyId, c.name AS name, s.issued AS issued,
            COALESCE((SELECT SUM(shares) FROM share_holdings h WHERE h.guild_id = c.guild_id AND h.company_id = c.id), 0) AS held
     FROM companies c
     JOIN company_share_classes s ON s.guild_id = c.guild_id AND s.company_id = c.id AND s.class_name = 'common'
     WHERE s.issued <> COALESCE((SELECT SUM(shares) FROM share_holdings h WHERE h.guild_id = c.guild_id AND h.company_id = c.id), 0)`,
  )
  .all();
sqlite.close();
if (rows.length === 0) {
  console.log("Holdings match issued shares.");
} else {
  console.error(JSON.stringify(rows, null, 2));
  process.exit(1);
}
