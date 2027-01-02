import { attendanceRow, attendanceVerificationRequired } from "@corpbot/shared";
import type { SqliteDatabase } from "../../db/connection.js";
import { newId, nowIso } from "../../ids.js";

export type AttendanceTotals = {
  activeMs: number;
  voicePresentMs: number;
  voiceAbsentMs: number;
  voiceUnknownMs: number;
  streamPresentMs: number;
  streamAbsentMs: number;
  streamUnknownMs: number;
  voiceObserved: boolean;
  streamObserved: boolean;
};

export function emptyTotals(): AttendanceTotals {
  return {
    activeMs: 0,
    voicePresentMs: 0,
    voiceAbsentMs: 0,
    voiceUnknownMs: 0,
    streamPresentMs: 0,
    streamAbsentMs: 0,
    streamUnknownMs: 0,
    voiceObserved: false,
    streamObserved: false,
  };
}

export function createAttendance(privateDb: SqliteDatabase) {
  function closeOpen(guildId: string, runId: string, at: string): void {
    privateDb
      .prepare("UPDATE cargo_intervals SET ended_at = ? WHERE guild_id = ? AND run_id = ? AND ended_at IS NULL")
      .run(at, guildId, runId);
  }

  function closeOpenFor(guildId: string, runId: string, userId: string, at: string): void {
    privateDb
      .prepare("UPDATE cargo_intervals SET ended_at = ? WHERE guild_id = ? AND run_id = ? AND user_id = ? AND ended_at IS NULL")
      .run(at, guildId, runId, userId);
  }

  function closeOpenForKind(guildId: string, runId: string, userId: string, kind: "voice" | "stream" | "witness", at: string): void {
    privateDb
      .prepare("UPDATE cargo_intervals SET ended_at = ? WHERE guild_id = ? AND run_id = ? AND user_id = ? AND kind = ? AND ended_at IS NULL")
      .run(at, guildId, runId, userId, kind);
  }

  function openInterval(input: {
    guildId: string;
    runId: string;
    userId: string;
    kind: "voice" | "stream" | "witness";
    status: "present" | "absent" | "unknown";
    channelId?: string | null;
    channelName?: string | null;
    at: string;
  }): void {
    privateDb
      .prepare(
        `INSERT INTO cargo_intervals (guild_id, id, run_id, user_id, kind, status, channel_id, channel_name, started_at, ended_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(input.guildId, newId("iv"), input.runId, input.userId, input.kind, input.status, input.channelId ?? null, input.channelName ?? null, input.at);
  }

  function heartbeat(connectionId: string, at = nowIso()): void {
    privateDb
      .prepare(
        `INSERT INTO cargo_tracker (id, heartbeat_at, connection_id) VALUES (1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET heartbeat_at = excluded.heartbeat_at, connection_id = excluded.connection_id`,
      )
      .run(at, connectionId);
  }

  function lastHeartbeat(): { heartbeatAt: string; connectionId: string | null } | null {
    const row = privateDb.prepare("SELECT heartbeat_at, connection_id FROM cargo_tracker WHERE id = 1").get() as
      | { heartbeat_at: string; connection_id: string | null }
      | undefined;
    return row ? { heartbeatAt: row.heartbeat_at, connectionId: row.connection_id } : null;
  }

  function setStreamer(guildId: string, runId: string, userId: string | null, streamLink: string | null, at = nowIso()): void {
    privateDb
      .prepare(
        `INSERT INTO cargo_streamers (guild_id, run_id, user_id, stream_link, chosen_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(guild_id, run_id) DO UPDATE SET user_id = excluded.user_id, stream_link = excluded.stream_link, chosen_at = excluded.chosen_at`,
      )
      .run(guildId, runId, userId, streamLink, at);
  }

  function streamer(guildId: string, runId: string): { userId: string | null; streamLink: string | null } | null {
    const row = privateDb.prepare("SELECT user_id, stream_link FROM cargo_streamers WHERE guild_id = ? AND run_id = ?").get(guildId, runId) as
      | { user_id: string | null; stream_link: string | null }
      | undefined;
    return row ? { userId: row.user_id, streamLink: row.stream_link } : null;
  }

  function addNote(guildId: string, runId: string, authorUserId: string, kind: "claim" | "verification", body: string): void {
    privateDb
      .prepare("INSERT INTO cargo_attendance_notes (guild_id, id, run_id, author_user_id, kind, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(guildId, newId("an"), runId, authorUserId, kind, body, nowIso());
  }

  function notes(guildId: string, runId: string) {
    return privateDb
      .prepare("SELECT id, author_user_id, kind, body, created_at FROM cargo_attendance_notes WHERE guild_id = ? AND run_id = ? ORDER BY created_at")
      .all(guildId, runId) as { id: string; author_user_id: string; kind: string; body: string; created_at: string }[];
  }

  function intervals(guildId: string, runId: string) {
    return privateDb
      .prepare("SELECT * FROM cargo_intervals WHERE guild_id = ? AND run_id = ? ORDER BY started_at")
      .all(guildId, runId) as {
      id: string;
      user_id: string;
      kind: string;
      status: string;
      channel_id: string | null;
      channel_name: string | null;
      started_at: string;
      ended_at: string | null;
    }[];
  }

  function totals(guildId: string, runId: string, now = nowIso()): AttendanceTotals {
    const rows = intervals(guildId, runId);
    const totals = emptyTotals();
    for (const row of rows) {
      if (row.kind === "witness") continue;
      const end = row.ended_at ?? now;
      const ms = Math.max(0, new Date(end).getTime() - new Date(row.started_at).getTime());
      if (row.kind === "voice") {
        if (row.status === "present") {
          totals.voicePresentMs += ms;
          totals.voiceObserved = true;
        } else if (row.status === "absent") totals.voiceAbsentMs += ms;
        else totals.voiceUnknownMs += ms;
      }
      if (row.kind === "stream") {
        if (row.status === "present") {
          totals.streamPresentMs += ms;
          totals.streamObserved = true;
        } else if (row.status === "absent") totals.streamAbsentMs += ms;
        else totals.streamUnknownMs += ms;
      }
    }
    totals.activeMs = Math.max(
      totals.voicePresentMs + totals.voiceAbsentMs + totals.voiceUnknownMs,
      totals.streamPresentMs + totals.streamAbsentMs + totals.streamUnknownMs,
    );
    return totals;
  }

  function summary(guildId: string, runId: string, now = nowIso()) {
    const value = totals(guildId, runId, now);
    return {
      totals: value,
      row: attendanceRow({
        activeMs: value.activeMs,
        voiceAbsentMs: value.voiceAbsentMs,
        voiceUnknownMs: value.voiceUnknownMs,
        streamAbsentMs: value.streamAbsentMs,
        streamUnknownMs: value.streamUnknownMs,
      }),
      verificationRequired: attendanceVerificationRequired(value),
    };
  }

  function purgeRun(guildId: string, runId: string): void {
    privateDb.prepare("DELETE FROM cargo_intervals WHERE guild_id = ? AND run_id = ?").run(guildId, runId);
    privateDb.prepare("DELETE FROM cargo_streamers WHERE guild_id = ? AND run_id = ?").run(guildId, runId);
    privateDb.prepare("DELETE FROM cargo_attendance_notes WHERE guild_id = ? AND run_id = ?").run(guildId, runId);
  }

  function purgeUser(userId: string): void {
    privateDb.prepare("DELETE FROM cargo_intervals WHERE user_id = ?").run(userId);
    privateDb.prepare("DELETE FROM cargo_streamers WHERE user_id = ?").run(userId);
    privateDb.prepare("DELETE FROM cargo_attendance_notes WHERE author_user_id = ?").run(userId);
  }

  return {
    closeOpen,
    closeOpenFor,
    closeOpenForKind,
    openInterval,
    heartbeat,
    lastHeartbeat,
    setStreamer,
    streamer,
    addNote,
    notes,
    intervals,
    totals,
    summary,
    purgeRun,
    purgeUser,
  };
}

export type AttendanceDomain = ReturnType<typeof createAttendance>;
