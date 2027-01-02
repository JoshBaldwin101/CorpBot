import {
  isClosedState,
  isFullLossOutcome,
  lossOutcomeLabel,
  type CargoReviewerQueueItem,
  type CargoReviewerRun,
  type ReviewerQueueScope,
} from "@corpbot/shared";
import { formatCargoAmountOrType } from "./cargo-format";

export type ReviewerQueueMoney = {
  money: (amount: number) => string;
  signed: (amount: number) => string;
};

export type ReviewerQueueRow = {
  id: string;
  number: number;
  state: string;
  outcome: string | null;
  ownerName: string;
  ownerUserId?: string;
  ownerUsername?: string | null;
  ownerAvatar?: string | null;
  ownerGuildAvatar?: string | null;
  vesselName: string;
  fromPort: string;
  toPort: string;
  startedAt: string;
  submittedAt: string | null;
  endedAt: string | null;
  closedAt: string | null;
  lines: Array<{ type: string; loaded: number | null; delivered: number | null; lost: number | null }>;
  estimate: number | null;
  payout: number | null;
  queue?: string;
  overdue?: boolean;
  evidenceReceived?: boolean;
  openRequestStatus?: "open" | "answered" | null;
  openRequest?: { status: "open" | "answered" } | null;
  issueCount?: number;
  issueLabel?: string | null;
  findings?: Array<{ status: string; class: string; ruleId: string }>;
};

export const REVIEWER_QUEUE_TABS: Array<{ scope: ReviewerQueueScope; label: string; group: "action" | "monitor" | "history" }> = [
  { scope: "review", label: "Review", group: "action" },
  { scope: "waiting", label: "Awaiting evidence", group: "action" },
  { scope: "live", label: "Underway", group: "monitor" },
  { scope: "history", label: "History", group: "history" },
];

export function isReviewerReviewScope(scope: string | null | undefined): boolean {
  return scope === "review" || scope === "flagged";
}

export function reviewerQueueCountKey(scope: ReviewerQueueScope): "reviewCount" | "flaggedCount" | "waitingCount" | "liveCount" | "historyCount" {
  if (scope === "flagged") return "flaggedCount";
  if (scope === "waiting") return "waitingCount";
  if (scope === "live") return "liveCount";
  if (scope === "history") return "historyCount";
  return "reviewCount";
}

export function reviewerReviewCount(counts: { reviewCount: number; flaggedCount: number }): number {
  return counts.reviewCount + counts.flaggedCount;
}

export function reviewerReviewTabCount(input: {
  mergedCount: number;
  bothLoaded: boolean;
  reviewCount: number;
  flaggedCount: number;
}): number {
  if (input.bothLoaded) return input.mergedCount;
  return reviewerReviewCount(input);
}

export function voyageCountLabel(count: number): string {
  return `${count} ${count === 1 ? "voyage" : "voyages"}`;
}

export function mergeReviewerQueueRuns<T extends { id: string; queue?: string; submittedAt?: string | null; startedAt?: string }>(
  reviewRuns: T[],
  flaggedRuns: T[],
): T[] {
  const byId = new Map<string, T>();
  for (const run of flaggedRuns) byId.set(run.id, run);
  for (const run of reviewRuns) {
    const existing = byId.get(run.id);
    if (!existing) {
      byId.set(run.id, run);
      continue;
    }
    if (existing.queue === "flagged" && run.queue !== "flagged") continue;
    byId.set(run.id, run);
  }
  return [...byId.values()].sort((left, right) => queueTime(right) - queueTime(left) || left.id.localeCompare(right.id));
}

export function combineReviewerReviewQueue<T extends { id: string; queue?: string; submittedAt?: string | null; startedAt?: string }>(input: {
  reviewRuns?: T[];
  flaggedRuns?: T[];
  reviewError?: string;
  flaggedError?: string;
  reviewLoading?: boolean;
  flaggedLoading?: boolean;
}): { runs: T[]; loading: boolean; error?: string; partialError?: string } {
  const runs = mergeReviewerQueueRuns(input.reviewRuns ?? [], input.flaggedRuns ?? []);
  const loading = Boolean((input.reviewLoading && input.reviewRuns == null) || (input.flaggedLoading && input.flaggedRuns == null));
  if ((input.reviewError || input.flaggedError) && runs.length === 0 && !loading) {
    return { runs, loading: false, error: input.reviewError || input.flaggedError };
  }
  if (input.reviewError || input.flaggedError) {
    return { runs, loading: loading && runs.length === 0, partialError: input.reviewError || input.flaggedError };
  }
  return { runs, loading: loading && runs.length === 0 };
}

function queueTime(run: { submittedAt?: string | null; startedAt?: string }): number {
  const value = Date.parse(run.submittedAt ?? run.startedAt ?? "");
  return Number.isNaN(value) ? 0 : value;
}

export function cargoQueueSummary(lines: ReviewerQueueRow["lines"]): string {
  return lines
    .map((line) => formatCargoAmountOrType(line.type, line.delivered ?? line.loaded))
    .join(" · ");
}

export function formatQueueElapsed(fromIso: string, nowMs = Date.now()): string {
  const started = new Date(fromIso).getTime();
  if (Number.isNaN(started)) return "";
  const delta = Math.max(0, nowMs - started);
  const minutes = Math.floor(delta / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h ${minutes % 60}m`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? "" : "s"}`;
}

export function formatQueueWhen(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

function requestStatus(run: ReviewerQueueRow): "open" | "answered" | null {
  if (run.openRequestStatus) return run.openRequestStatus;
  if (run.openRequest?.status === "answered") return "answered";
  if (run.openRequest?.status === "open") return "open";
  return null;
}

function evidenceReceived(run: ReviewerQueueRow): boolean {
  return Boolean(run.evidenceReceived) || requestStatus(run) === "answered";
}

function outstandingIssueCount(run: ReviewerQueueRow): number {
  if (typeof run.issueCount === "number") return run.issueCount;
  return (run.findings ?? []).filter((finding) => finding.status === "open" || (finding.status === "confirmed" && finding.class === "blocking")).length;
}

export type ReviewerQueueStatus = { label: string; tone: "gain" | "loss" | "muted"; outline?: boolean };

export function reviewerQueueStatus(run: ReviewerQueueRow, scope: ReviewerQueueScope): ReviewerQueueStatus {
  if (scope === "history" || isClosedState(run.state as CargoReviewerRun["state"])) {
    if (run.state === "paid") return { label: "Paid", tone: "gain" };
    if (run.state === "denied") return { label: "Denied", tone: "loss" };
    if (run.state === "loss_recorded") return { label: "Loss recorded", tone: "loss", outline: true };
    if (run.state === "cancelled") return { label: "Cancelled", tone: "muted" };
    if (run.state === "reversed") return { label: "Reversed", tone: "muted" };
  }
  if (requestStatus(run) === "open" || run.queue === "waiting") return { label: "Waiting for player", tone: "muted" };
  if (evidenceReceived(run)) return { label: "Evidence received", tone: "muted" };
  if (run.outcome === "cancel_request") return { label: "Cancellation requested", tone: "loss", outline: true };
  if (isFullLossOutcome(run.outcome) && run.state === "submitted") return { label: lossOutcomeLabel(run.outcome), tone: "loss", outline: true };
  if (run.overdue && (run.state === "active" || run.state === "paused" || run.state === "ended")) return { label: "Overdue", tone: "loss" };
  if (run.queue === "flagged" || scope === "flagged") {
    const count = outstandingIssueCount(run);
    if (count === 1) return { label: conciseIssueLabel(run.issueLabel) || "1 issue", tone: "loss" };
    if (count > 1) return { label: `${count} issues`, tone: "loss" };
    return { label: "Needs review", tone: "loss" };
  }
  if (scope === "live" || run.queue === "live") {
    if (run.state === "paused") return { label: "Paused", tone: "muted" };
    if (run.state === "ended") return { label: "Finishing", tone: "muted" };
    return { label: "Underway", tone: "muted" };
  }
  if (run.state === "submitted") return { label: "Ready to pay", tone: "gain" };
  return { label: "Review", tone: "muted" };
}

export function reviewerQueueDetail(run: ReviewerQueueRow, scope: ReviewerQueueScope): string {
  const status = reviewerQueueStatus(run, scope).label;
  if (evidenceReceived(run) && requestStatus(run) !== "open") {
    const extra = run.issueLabel && run.issueLabel !== "Evidence received" ? stripIssueCount(run.issueLabel.replace(/^Evidence received · /, "")) : null;
    const detail = extra ? `Evidence received · ${extra}` : "Evidence received";
    return detail === status ? "" : detail;
  }
  if (requestStatus(run) === "open") return status === "Waiting for player" ? "" : "Waiting for player";
  if (run.issueLabel) {
    const detail = stripIssueCount(run.issueLabel);
    return detail === status ? "" : detail;
  }
  if (scope === "flagged" || run.queue === "flagged") {
    const count = outstandingIssueCount(run);
    if (count > 0) {
      const detail = count === 1 ? "1 issue" : `${count} issues`;
      return detail === status ? "" : detail;
    }
  }
  if (run.outcome === "cancel_request") return status === "Cancellation requested" ? "" : "Cancellation requested";
  if (isFullLossOutcome(run.outcome)) {
    const detail = lossOutcomeLabel(run.outcome);
    return detail === status ? "" : detail;
  }
  if (run.overdue) return status === "Overdue" ? "" : "Overdue";
  return "";
}

export function reviewerQueuePayment(run: ReviewerQueueRow, scope: ReviewerQueueScope, money: ReviewerQueueMoney): { text: string; tone: "gain" | "loss" | "muted" } | null {
  if (scope === "history" || isClosedState(run.state as CargoReviewerRun["state"])) {
    if (run.state === "paid" && (run.payout != null || run.estimate != null)) {
      return { text: money.signed(run.payout ?? run.estimate ?? 0), tone: "gain" };
    }
    return null;
  }
  if (isReviewerReviewScope(scope) && run.queue !== "flagged" && run.state === "submitted" && !evidenceReceived(run) && requestStatus(run) !== "open") {
    const amount = run.payout ?? run.estimate;
    if (amount != null) return { text: money.money(amount), tone: "gain" };
  }
  if ((run.queue === "flagged" || scope === "flagged" || scope === "waiting") && (run.payout != null || run.estimate != null) && run.outcome === "delivered") {
    return { text: money.money(run.payout ?? run.estimate ?? 0), tone: "muted" };
  }
  return null;
}

function conciseIssueLabel(label: string | null | undefined): string | null {
  if (!label) return null;
  return stripIssueCount(label.replace(/^Evidence received · /, "").replace(/^Confirmed violation · /, "Confirmed · "));
}

function stripIssueCount(label: string): string {
  return label.replace(/^\d+ issues · /, "").replace(/^Evidence received · /, "");
}

export function reviewerQueueTime(run: ReviewerQueueRow, scope: ReviewerQueueScope, nowMs = Date.now()): string {
  if (scope === "history") return formatQueueWhen(run.closedAt ?? run.submittedAt ?? run.startedAt);
  if (scope === "live") return formatQueueElapsed(run.startedAt, nowMs);
  if (scope === "waiting") return formatQueueElapsed(run.submittedAt ?? run.startedAt, nowMs);
  return formatQueueWhen(run.submittedAt ?? run.startedAt);
}

export function asQueueRow(run: CargoReviewerQueueItem | CargoReviewerRun | ReviewerQueueRow | Record<string, unknown>): ReviewerQueueRow {
  const row = run as ReviewerQueueRow & Partial<CargoReviewerRun> & Partial<CargoReviewerQueueItem>;
  return {
    id: row.id,
    number: row.number,
    state: row.state,
    outcome: row.outcome,
    ownerName: row.ownerName ?? "",
    ownerUserId: row.ownerUserId,
    ownerUsername: row.ownerUsername,
    ownerAvatar: row.ownerAvatar,
    ownerGuildAvatar: row.ownerGuildAvatar,
    vesselName: row.vesselName,
    fromPort: row.fromPort,
    toPort: row.toPort,
    startedAt: row.startedAt,
    submittedAt: row.submittedAt,
    endedAt: row.endedAt,
    closedAt: row.closedAt,
    lines: row.lines,
    estimate: row.estimate,
    payout: row.payout ?? row.estimate,
    queue: row.queue,
    overdue: row.overdue,
    evidenceReceived: Boolean(row.evidenceReceived) || row.openRequest?.status === "answered",
    openRequestStatus: row.openRequestStatus ?? row.openRequest?.status ?? null,
    openRequest: row.openRequest ?? null,
    issueCount: row.issueCount,
    issueLabel: row.issueLabel,
    findings: row.findings,
  };
}
