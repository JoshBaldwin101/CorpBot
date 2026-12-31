import { existsSync } from "node:fs";
import type { SqliteDatabase } from "../db/connection.js";
import { withImmediate } from "../db/tx.js";
import { accessOffAt } from "../domains/cargo/access.js";
import type { AttendanceDomain } from "../domains/cargo/attendance.js";
import { removeEvidenceFiles, sweepOrphanFiles, sweepTempFiles } from "./evidence-store.js";

const DAY = 24 * 60 * 60 * 1000;

export function purgeDate(input: { closedAt: string | null; startedAt: string; submittedAt: string | null; accessOffAt: string | null; unfinished: boolean }): string | null {
  const dates: number[] = [];
  if (input.closedAt) dates.push(new Date(input.closedAt).getTime() + 90 * DAY);
  if (!input.submittedAt) dates.push(new Date(input.startedAt).getTime() + 120 * DAY);
  if (input.unfinished && input.accessOffAt) dates.push(new Date(input.accessOffAt).getTime() + 90 * DAY);
  const finite = dates.filter((value) => Number.isFinite(value));
  if (finite.length === 0) return null;
  return new Date(Math.min(...finite)).toISOString();
}

export function createRetention(sqlite: SqliteDatabase, attendance: AttendanceDomain, evidenceRoot: string, privateTruncate: () => void) {
  function sweep(now = new Date()): { purged: number } {
    let purged = 0;
    const runs = sqlite.prepare("SELECT guild_id, id, started_at, submitted_at, closed_at, state, photos_purged_at FROM cargo_runs").all() as {
      guild_id: string;
      id: string;
      started_at: string;
      submitted_at: string | null;
      closed_at: string | null;
      state: string;
      photos_purged_at: string | null;
    }[];
    for (const run of runs) {
      const unfinished = !["paid", "denied", "loss_recorded", "cancelled", "reversed"].includes(run.state);
      const due = purgeDate({
        closedAt: run.closed_at,
        startedAt: run.started_at,
        submittedAt: run.submitted_at,
        accessOffAt: accessOffAt(sqlite, run.guild_id),
        unfinished,
      });
      if (!due || new Date(due).getTime() > now.getTime()) continue;
      const files = sqlite.prepare("SELECT id, path, thumb_path, removed FROM cargo_evidence WHERE guild_id = ? AND run_id = ?").all(run.guild_id, run.id) as {
        id: string;
        path: string;
        thumb_path: string | null;
        removed: number;
      }[];
      const remaining = files.filter((file) => existsSync(file.path) || (file.thumb_path ? existsSync(file.thumb_path) : false) || file.removed === 0);
      if (remaining.length === 0 && run.photos_purged_at) continue;
      withImmediate(sqlite, () => {
        for (const file of files) {
          removeEvidenceFiles(file.path, file.thumb_path);
          sqlite.prepare("UPDATE cargo_evidence SET removed = 1, reading_status = 'cancelled' WHERE guild_id = ? AND id = ?").run(run.guild_id, file.id);
        }
        sqlite.prepare("UPDATE cargo_runs SET photos_purged_at = COALESCE(photos_purged_at, ?) WHERE guild_id = ? AND id = ?").run(now.toISOString(), run.guild_id, run.id);
      });
      attendance.purgeRun(run.guild_id, run.id);
      sqlite.prepare("UPDATE cargo_runs SET attendance_verified_how = NULL WHERE guild_id = ? AND id = ?").run(run.guild_id, run.id);
      purged += 1;
    }
    sweepTempFiles(evidenceRoot, DAY, now.getTime());
    sweepOrphanFiles(evidenceRoot, sqlite, DAY, now.getTime());
    privateTruncate();
    markMissingFiles();
    return { purged };
  }

  function markMissingFiles(): void {
    const rows = sqlite.prepare("SELECT guild_id, id, path FROM cargo_evidence WHERE removed = 0").all() as { guild_id: string; id: string; path: string }[];
    for (const row of rows) {
      if (!existsSync(row.path)) sqlite.prepare("UPDATE cargo_evidence SET removed = 1 WHERE guild_id = ? AND id = ?").run(row.guild_id, row.id);
    }
  }

  function deleteUser(userId: string): void {
    const rows = sqlite.prepare("SELECT guild_id, id, path, thumb_path, run_id FROM cargo_evidence WHERE uploader_user_id = ?").all(userId) as {
      guild_id: string;
      id: string;
      path: string;
      thumb_path: string | null;
      run_id: string;
    }[];
    for (const row of rows) {
      removeEvidenceFiles(row.path, row.thumb_path);
      sqlite.prepare("UPDATE cargo_evidence SET removed = 1, reading_status = 'cancelled' WHERE guild_id = ? AND id = ?").run(row.guild_id, row.id);
    }
    const owned = sqlite.prepare("SELECT guild_id, id FROM cargo_runs WHERE owner_user_id = ?").all(userId) as { guild_id: string; id: string }[];
    for (const run of owned) attendance.purgeRun(run.guild_id, run.id);
    attendance.purgeUser(userId);
    sqlite.prepare("UPDATE cargo_runs SET attendance_verified_how = NULL WHERE owner_user_id = ?").run(userId);
    sqlite.prepare("DELETE FROM cargo_consents WHERE user_id = ?").run(userId);
    privateTruncate();
  }

  return { sweep, deleteUser, markMissingFiles };
}
