import {
  cargoTypeLabel,
  formatCargoQuantity,
  isClosedState,
  isFullLossOutcome,
  lossOutcomeLabel,
  type CargoReviewerQueueItem,
  type CargoReviewerRun,
  type ReviewerQueueScope,
} from "@corpbot/shared";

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
  { scope: "review", label: "Pending review", group: "action" },
  { scope: "flagged", label: "Flagged", group: "action" },
  { scope: "waiting", label: "Awaiting evidence", group: "action" },
  { scope: "live", label: "Underway", group: "monitor" },
  { scope: "history", label: "History", group: "history" },
];

export function reviewerQueueCountKey(scope: ReviewerQueueScope): "reviewCount" | "flaggedCount" | "waitingCount" | "liveCount" | "historyCount" {
  if (scope === "flagged") return "flaggedCount";
  if (scope === "waiting") return "waitingCount";
  if (scope === "live") return "liveCount";
  if (scope === "history") return "historyCount";
  return "reviewCount";
}

export function cargoQueueSummary(lines: ReviewerQueueRow["lines"]): string {
  return lines
    .map((line) => {
      const amount = line.delivered ?? line.loaded;
      return amount == null ? cargoTypeLabel(line.type) : `${cargoTypeLabel(line.type)} ${formatCargoQuantity(line.type, amount)}`;
    })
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

export function reviewerQueueStatus(run: ReviewerQueueRow, scope: ReviewerQueueScope): { label: string; tone: "gain" | "loss" | "muted" } {
  if (scope === "history" || isClosedState(run.state as CargoReviewerRun["state"])) {
    if (run.state === "paid") return { label: "Paid", tone: "gain" };
    if (run.state === "denied") return { label: "Denied", tone: "loss" };
    if (run.state === "loss_recorded") return { label: "Loss recorded", tone: "loss" };
    if (run.state === "cancelled") return { label: "Cancelled", tone: "muted" };
    if (run.state === "reversed") return { label: "Reversed", tone: "muted" };
  }
  if (requestStatus(run) === "open" || run.queue === "waiting") return { label: "Waiting for player", tone: "muted" };
  if (evidenceReceived(run)) return { label: "Evidence received", tone: "muted" };
  if (run.outcome === "cancel_request") return { label: "Cancellation requested", tone: "loss" };
  if (isFullLossOutcome(run.outcome) && run.state === "submitted") return { label: lossOutcomeLabel(run.outcome), tone: "loss" };
  if (run.overdue && (run.state === "active" || run.state === "paused" || run.state === "ended")) return { label: "Overdue", tone: "loss" };
  if (scope === "flagged" || run.queue === "flagged") {
    const count = outstandingIssueCount(run);
    if (count === 1) return { label: run.issueLabel?.replace(/^Evidence received · /, "") || "1 issue", tone: "loss" };
    if (count > 1) return { label: `${count} issues`, tone: "loss" };
    return { label: "Needs review", tone: "loss" };
  }
  if (scope === "live" || run.queue === "live") {
    if (run.state === "paused") return { label: "Paused", tone: "muted" };
    if (run.state === "ended") return { label: "Finishing", tone: "muted" };
    return { label: "Underway", tone: "muted" };
  }
  if (run.state === "submitted") return { label: "Ready to pay", tone: "gain" };
  return { label: "Pending review", tone: "muted" };
}

export function reviewerQueueDetail(run: ReviewerQueueRow, scope: ReviewerQueueScope): string {
  if (evidenceReceived(run) && requestStatus(run) !== "open") {
    const extra = run.issueLabel && run.issueLabel !== "Evidence received" ? run.issueLabel.replace(/^Evidence received · /, "") : null;
    return extra ? `Evidence received · ${extra}` : "Evidence received";
  }
  if (requestStatus(run) === "open") return "Waiting for player";
  if (run.issueLabel) return run.issueLabel;
  if (scope === "flagged") {
    const count = outstandingIssueCount(run);
    if (count > 0) return count === 1 ? "1 issue" : `${count} issues`;
  }
  if (run.outcome === "cancel_request") return "Cancellation requested";
  if (isFullLossOutcome(run.outcome)) return lossOutcomeLabel(run.outcome);
  if (run.overdue) return "Overdue";
  return "";
}

export function reviewerQueuePayment(run: ReviewerQueueRow, scope: ReviewerQueueScope, money: ReviewerQueueMoney): { text: string; tone: "gain" | "loss" | "muted" } | null {
  if (scope === "history" || isClosedState(run.state as CargoReviewerRun["state"])) {
    if (run.state === "paid" && (run.payout != null || run.estimate != null)) {
      return { text: money.signed(run.payout ?? run.estimate ?? 0), tone: "gain" };
    }
    return null;
  }
  if (scope === "review" && run.state === "submitted" && !evidenceReceived(run) && requestStatus(run) !== "open") {
    const amount = run.payout ?? run.estimate;
    if (amount != null) return { text: money.money(amount), tone: "gain" };
  }
  if ((scope === "flagged" || scope === "waiting") && (run.payout != null || run.estimate != null) && run.outcome === "delivered") {
    return { text: money.money(run.payout ?? run.estimate ?? 0), tone: "muted" };
  }
  return null;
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
