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

export type AttendanceCompactSummary = {
  text: string;
  tone: "gain" | "loss" | "muted";
};

const NEGLIGIBLE_MS = 1000;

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

export function attendanceFindingExcused(findings: Array<{ ruleId: string; status: string }> | undefined): boolean {
  return Boolean(findings?.some((finding) => finding.ruleId === "attendance" && finding.status === "excepted"));
}

export function attendanceCompactSummary(
  data: AttendanceSummaryView | undefined,
  options: {
    verified: boolean;
    verifiedHow?: string | null;
    fallback?: string | null;
    excused?: boolean;
    verificationRequired?: boolean;
  },
): AttendanceCompactSummary {
  if (options.excused) {
    const absence = compactObservation(data?.summary?.totals, { includeUnknown: false });
    return { text: absence ? `Exception allowed · ${absence}` : "Exception allowed", tone: "muted" };
  }
  if (options.verified) {
    return { text: options.verifiedHow?.trim() ? `Verified · ${options.verifiedHow.trim()}` : "Verified", tone: "gain" };
  }
  const totals = data?.summary?.totals;
  if (!totals || (totals.activeMs ?? 0) === 0) {
    const fallback = options.fallback?.trim();
    if (fallback && fallback !== "Complete") return { text: humanizeAttendanceFallback(fallback), tone: options.verificationRequired ? "loss" : "muted" };
    return { text: fallback === "Complete" ? "Complete" : "Unknown", tone: fallback === "Complete" ? "gain" : "muted" };
  }
  if (isCompleteAttendance(totals)) return { text: "Complete", tone: "gain" };
  const observation = compactObservation(totals, { includeUnknown: true });
  if (options.verificationRequired || data?.summary?.verificationRequired) {
    return { text: observation || "Verification required", tone: "loss" };
  }
  return { text: observation || "Unknown", tone: observation ? "loss" : "muted" };
}

export function attendanceStatusLines(data: AttendanceSummaryView | undefined, verified: boolean, verifiedHow: string | null | undefined): string[] {
  const totals = data?.summary?.totals;
  const lines: string[] = [];
  if (!totals || (totals.activeMs ?? 0) === 0) {
    lines.push("Attendance observation is unavailable.");
  } else {
    lines.push(observationLine("Voice", totals.voicePresentMs, totals.voiceAbsentMs, totals.voiceUnknownMs, totals.activeMs, totals.voiceObserved, false));
    lines.push(observationLine("Stream", totals.streamPresentMs, totals.streamAbsentMs, totals.streamUnknownMs, totals.activeMs, totals.streamObserved, false));
  }
  if (data?.summary?.verificationRequired && !verified) {
    lines.push("Attendance data is unavailable or unknown. Manual verification is required.");
  }
  if (verified) {
    lines.push(verifiedHow?.trim() ? `Attendance verified · ${verifiedHow.trim()}` : "Attendance verified.");
  }
  return lines;
}

function compactObservation(totals: AttendanceTotalsView | undefined, options: { includeUnknown: boolean }): string | null {
  if (!totals || (totals.activeMs ?? 0) === 0) return null;
  const parts: string[] = [];
  pushCompact(parts, "Voice", totals.voiceAbsentMs, totals.voiceUnknownMs, totals.activeMs, options.includeUnknown);
  pushCompact(parts, "Stream", totals.streamAbsentMs, totals.streamUnknownMs, totals.activeMs, options.includeUnknown);
  return parts.length > 0 ? parts.join(" · ") : null;
}

function pushCompact(parts: string[], label: string, absentMs: number, unknownMs: number, activeMs: number, includeUnknown: boolean) {
  if (meaningful(absentMs, activeMs)) parts.push(`${label} absent ${formatAttendanceDuration(absentMs)}`);
  if (includeUnknown && meaningful(unknownMs, activeMs)) parts.push(`${label} unknown ${formatAttendanceDuration(unknownMs)}`);
}

function meaningful(ms: number, activeMs: number): boolean {
  if (ms < NEGLIGIBLE_MS) return false;
  if (activeMs > 0 && Math.round((ms / activeMs) * 100) === 0) return false;
  return true;
}

function isCompleteAttendance(totals: AttendanceTotalsView): boolean {
  return !meaningful(totals.voiceAbsentMs, totals.activeMs) && !meaningful(totals.streamAbsentMs, totals.activeMs) && !meaningful(totals.voiceUnknownMs, totals.activeMs) && !meaningful(totals.streamUnknownMs, totals.activeMs);
}

function observationLine(
  label: string,
  presentMs: number | undefined,
  absentMs: number,
  unknownMs: number,
  activeMs: number,
  observed: boolean | undefined,
  compact: boolean,
): string {
  if (observed === false && absentMs === 0 && unknownMs === 0 && (presentMs ?? 0) === 0) {
    return `${label} was not observed.`;
  }
  const parts: string[] = [];
  if ((presentMs ?? 0) > 0) parts.push(`present ${formatAttendanceDuration(presentMs ?? 0)} · ${attendanceShare(presentMs ?? 0, activeMs)}`);
  if (absentMs > 0) parts.push(`absent ${formatAttendanceDuration(absentMs)} · ${attendanceShare(absentMs, activeMs)}`);
  if (unknownMs > 0) parts.push(`unknown ${formatAttendanceDuration(unknownMs)} · ${attendanceShare(unknownMs, activeMs)}`);
  if (parts.length === 0) return `${label} observation is unavailable.`;
  return compact ? `${label} ${parts.join(" · ")}` : `${label} ${parts.join(" · ")}`;
}

function humanizeAttendanceFallback(text: string): string {
  return text.replace(/(\d+)m\b/g, "$1 min").replace(/(\d+)s\b/g, "$1 s");
}

export function attendanceIntervalLabel(interval: { kind: string; status: string; channel_name?: string | null }): string {
  const status = interval.status === "present" ? "Present" : interval.status === "absent" ? "Absent" : "Unknown";
  const kind = interval.kind === "voice" ? "Voice" : interval.kind === "stream" ? "Stream" : interval.kind === "witness" ? "Witness" : interval.kind;
  return interval.channel_name ? `${kind} · ${status} · ${interval.channel_name}` : `${kind} · ${status}`;
}
