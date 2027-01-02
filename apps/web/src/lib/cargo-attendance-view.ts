export type AttendanceTotalsView = {
  activeMs: number;
  voicePresentMs?: number;
  voiceAbsentMs: number;
  voiceUnknownMs: number;
  streamPresentMs?: number;
  streamAbsentMs: number;
  streamUnknownMs: number;
  voiceObserved?: boolean;
  streamObserved?: boolean;
};

export type AttendanceSummaryView = {
  summary?: { row?: { text?: string }; totals?: AttendanceTotalsView; verificationRequired?: boolean };
  intervals?: Array<{ id?: string; kind: string; status: string; channel_name?: string | null; started_at?: string; ended_at?: string | null }>;
};

export function formatAttendanceDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes <= 0) return `${seconds} s`;
  if (seconds === 0) return `${minutes} min`;
  return `${minutes} min ${seconds} s`;
}

export function attendanceShare(part: number, total: number): string {
  if (total <= 0) return "0%";
  return `${Math.round((part / total) * 100)}%`;
}

export function attendanceStatusLines(data: AttendanceSummaryView | undefined, verified: boolean, verifiedHow: string | null | undefined): string[] {
  const totals = data?.summary?.totals;
  const lines: string[] = [];
  if (!totals || (totals.activeMs ?? 0) === 0) {
    lines.push("Attendance observation is unavailable.");
  } else {
    lines.push(observationLine("Voice", totals.voicePresentMs, totals.voiceAbsentMs, totals.voiceUnknownMs, totals.activeMs, totals.voiceObserved));
    lines.push(observationLine("Stream", totals.streamPresentMs, totals.streamAbsentMs, totals.streamUnknownMs, totals.activeMs, totals.streamObserved));
  }
  if (data?.summary?.verificationRequired && !verified) {
    lines.push("Attendance data is unavailable or unknown. Manual verification is required.");
  }
  if (verified) {
    lines.push(verifiedHow?.trim() ? `Attendance verified · ${verifiedHow.trim()}` : "Attendance verified.");
  }
  return lines;
}

function observationLine(
  label: string,
  presentMs: number | undefined,
  absentMs: number,
  unknownMs: number,
  activeMs: number,
  observed: boolean | undefined,
): string {
  if (observed === false && absentMs === 0 && unknownMs === 0 && (presentMs ?? 0) === 0) {
    return `${label} was not observed.`;
  }
  const parts: string[] = [];
  if ((presentMs ?? 0) > 0) parts.push(`present ${formatAttendanceDuration(presentMs ?? 0)} · ${attendanceShare(presentMs ?? 0, activeMs)}`);
  if (absentMs > 0) parts.push(`absent ${formatAttendanceDuration(absentMs)} · ${attendanceShare(absentMs, activeMs)}`);
  if (unknownMs > 0) parts.push(`unknown ${formatAttendanceDuration(unknownMs)} · ${attendanceShare(unknownMs, activeMs)}`);
  if (parts.length === 0) return `${label} observation is unavailable.`;
  return `${label} ${parts.join(" · ")}`;
}

export function attendanceIntervalLabel(interval: { kind: string; status: string; channel_name?: string | null }): string {
  const status = interval.status === "present" ? "Present" : interval.status === "absent" ? "Absent" : "Unknown";
  const kind = interval.kind === "voice" ? "Voice" : interval.kind === "stream" ? "Stream" : interval.kind === "witness" ? "Witness" : interval.kind;
  return interval.channel_name ? `${kind} · ${status} · ${interval.channel_name}` : `${kind} · ${status}`;
}
