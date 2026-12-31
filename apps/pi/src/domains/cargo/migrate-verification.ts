import type { SqliteDatabase } from "../../db/connection.js";
import type { AttendanceDomain } from "./attendance.js";

export function migrateVerificationHow(sqlite: SqliteDatabase, attendance: AttendanceDomain): void {
  const table = sqlite.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'cargo_runs'").get() as { ok: number } | undefined;
  if (!table) return;
  const rows = sqlite
    .prepare("SELECT guild_id, id, attendance_verified_by, attendance_verified_how FROM cargo_runs WHERE attendance_verified_how IS NOT NULL")
    .all() as { guild_id: string; id: string; attendance_verified_by: string | null; attendance_verified_how: string }[];
  for (const row of rows) {
    const how = row.attendance_verified_how.trim();
    if (how) {
      const notes = attendance.notes(row.guild_id, row.id);
      if (!notes.some((note) => note.kind === "verification" && note.body === how)) {
        attendance.addNote(row.guild_id, row.id, row.attendance_verified_by ?? "unknown", "verification", how);
      }
    }
    sqlite.prepare("UPDATE cargo_runs SET attendance_verified_how = NULL WHERE guild_id = ? AND id = ?").run(row.guild_id, row.id);
  }
  if (rows.length > 0) sqlite.pragma("wal_checkpoint(TRUNCATE)");
}
