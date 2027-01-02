import {
  CARGO_RULE_BY_ID,
  genuineCargoPlayerStatement,
  isClosedState,
  isFullLossOutcome,
  isOverdue,
  lossOutcomeLabel,
  type CargoReviewerRun,
} from "@corpbot/shared";
import { calculatorNeedsManualVerification, calculatorUnreadable, outstandingFindings, paymentBlocked, reviewerPaymentKind } from "./cargo-review";

export type ReviewerPrimaryKind =
  | "approve"
  | "review-issues"
  | "deny"
  | "record-loss"
  | "confirm-cancel"
  | "request-calculator"
  | "verify-calculator"
  | "review-evidence"
  | "view-request"
  | "verify-attendance"
  | "close"
  | "check-payment";

export type ReviewerPrimaryAction = {
  kind: ReviewerPrimaryKind;
  label: string;
  tone: "pay" | "danger" | "outline" | "neutral";
};

export type ReviewerSecondaryAction = {
  kind: "deny" | "record-loss" | "close" | "view-request" | "confirm-cancel";
  label: string;
};

export type ReviewerDecisionSummary = {
  outcome: string;
  tone: "gain" | "loss" | "muted";
  paymentLabel: string;
  paymentValue: string | null;
  recipient: string | null;
  playerStatement: string | null;
  decisionReason: string | null;
  reviewerName: string | null;
  decidedAt: string | null;
};

const PRIMARY_COPY: Record<ReviewerPrimaryKind, { label: string; tone: ReviewerPrimaryAction["tone"] }> = {
  approve: { label: "Approve & Pay", tone: "pay" },
  "review-issues": { label: "Review issues", tone: "outline" },
  deny: { label: "Deny payment", tone: "danger" },
  "record-loss": { label: "Record loss", tone: "danger" },
  "confirm-cancel": { label: "Confirm cancellation", tone: "danger" },
  "request-calculator": { label: "Request calculator", tone: "outline" },
  "verify-calculator": { label: "Verify calculator", tone: "outline" },
  "review-evidence": { label: "Review evidence", tone: "neutral" },
  "view-request": { label: "View request", tone: "neutral" },
  "verify-attendance": { label: "Verify attendance", tone: "outline" },
  close: { label: "Close without payment", tone: "danger" },
  "check-payment": { label: "Check payment status", tone: "neutral" },
};

export function reviewerVoyageOverdue(run: CargoReviewerRun, nowIso = new Date().toISOString()): boolean {
  if (typeof run.overdue === "boolean") return run.overdue;
  return isOverdue(run.startedAt, nowIso, Boolean(run.submittedAt));
}

export function reviewerConfirmedBlocking(run: CargoReviewerRun): boolean {
  return paymentBlocked(run);
}

export function reviewerConfirmedSunk(run: CargoReviewerRun): boolean {
  return run.findings.some((finding) => finding.ruleId === "deemed_sunk" && finding.status === "confirmed");
}

export function reviewerCanApprove(run: CargoReviewerRun): boolean {
  if (run.state !== "submitted") return false;
  if (run.outcome && run.outcome !== "delivered") return false;
  if (run.queue !== "review") return false;
  if (!run.quoteHash) return false;
  if (run.payout == null || run.payout < 1) return false;
  if (calculatorUnreadable(run) || calculatorNeedsManualVerification(run)) return false;
  if (run.openRequest) return false;
  if (outstandingFindings(run).length > 0) return false;
  if (reviewerConfirmedBlocking(run)) return false;
  if (attendanceNeedsVerification(run)) return false;
  return reviewerPaymentKind(run) === "eligible";
}

export function reviewerCanDeny(run: CargoReviewerRun): boolean {
  if (isClosedState(run.state)) return false;
  return run.state === "submitted" || reviewerConfirmedBlocking(run);
}

export function reviewerCanRecordLoss(run: CargoReviewerRun): boolean {
  if (isClosedState(run.state)) return false;
  const lossOutcome = isFullLossOutcome(run.outcome);
  return (run.state === "submitted" && lossOutcome) || reviewerConfirmedSunk(run) || reviewerVoyageOverdue(run);
}

export function reviewerCanClose(run: CargoReviewerRun): boolean {
  if (isClosedState(run.state)) return false;
  const cancelRequest = run.state === "submitted" && run.outcome === "cancel_request";
  return cancelRequest || reviewerVoyageOverdue(run) || reviewerConfirmedBlocking(run);
}

export function attendanceNeedsVerification(run: CargoReviewerRun): boolean {
  return Boolean(run.attendanceVerificationRequired) && !run.attendanceVerified;
}

export function reviewerPrimaryAction(
  run: CargoReviewerRun,
  options: { paymentUncertain?: boolean } = {},
): ReviewerPrimaryAction | null {
  if (options.paymentUncertain) return action("check-payment");
  if (isClosedState(run.state)) return null;

  if (run.state === "submitted" && isFullLossOutcome(run.outcome) && reviewerCanRecordLoss(run)) {
    return action("record-loss");
  }
  if (run.state === "submitted" && run.outcome === "cancel_request" && reviewerCanClose(run)) {
    return action("confirm-cancel");
  }
  if (run.openRequest?.status === "answered") return action("review-evidence");
  if (run.openRequest) return action("view-request");
  if (reviewerConfirmedBlocking(run) && reviewerCanDeny(run)) return action("deny");
  if (calculatorHold(run)) return action("request-calculator");
  if (outstandingFindings(run).length > 0) return action("review-issues");
  if (calculatorVerifyHold(run)) return action("verify-calculator");
  if (attendanceNeedsVerification(run)) return action("verify-attendance");
  if (reviewerCanApprove(run)) return action("approve");
  if (reviewerConfirmedSunk(run) && reviewerCanRecordLoss(run)) return action("record-loss");
  if (reviewerVoyageOverdue(run) && reviewerCanClose(run)) return action("close");
  if (reviewerVoyageOverdue(run) && reviewerCanRecordLoss(run)) return action("record-loss");
  return null;
}

export function reviewerSecondaryActions(run: CargoReviewerRun, primary: ReviewerPrimaryAction | null): ReviewerSecondaryAction[] {
  if (isClosedState(run.state)) return [];
  const items: ReviewerSecondaryAction[] = [];
  if (run.openRequest && primary?.kind !== "view-request" && primary?.kind !== "review-evidence") {
    items.push({ kind: "view-request", label: "View request" });
  }
  if (reviewerCanDeny(run) && primary?.kind !== "deny") {
    items.push({ kind: "deny", label: "Deny payment" });
  }
  if (reviewerCanRecordLoss(run) && primary?.kind !== "record-loss") {
    items.push({ kind: "record-loss", label: "Record loss" });
  }
  if (run.state === "submitted" && run.outcome === "cancel_request" && reviewerCanClose(run) && primary?.kind !== "confirm-cancel") {
    items.push({ kind: "confirm-cancel", label: "Confirm cancellation" });
  } else if (reviewerCanClose(run) && primary?.kind !== "close" && primary?.kind !== "confirm-cancel") {
    items.push({ kind: "close", label: "Close without payment" });
  }
  return items;
}

export function reviewerDecisionSummary(run: CargoReviewerRun, money: (amount: number) => string): ReviewerDecisionSummary | null {
  if (!isClosedState(run.state)) return null;
  if (run.state === "paid") {
    return {
      outcome: "Paid",
      tone: "gain",
      paymentLabel: "Payment",
      paymentValue: run.payout != null ? money(run.payout) : null,
      recipient: run.ownerName,
      playerStatement: genuineCargoPlayerStatement(run.playerStatement),
      decisionReason: run.decisionReason ?? null,
      reviewerName: run.decisionActorName ?? (run.decisionActorUserId ? "Reviewer" : null),
      decidedAt: run.decisionAt ?? run.closedAt,
    };
  }
  if (run.state === "reversed") {
    return {
      outcome: "Payment reversed",
      tone: "muted",
      paymentLabel: "Payment",
      paymentValue: run.payout != null ? money(run.payout) : "Reversed",
      recipient: run.ownerName,
      playerStatement: genuineCargoPlayerStatement(run.playerStatement),
      decisionReason: run.decisionReason ?? null,
      reviewerName: run.decisionActorName ?? (run.decisionActorUserId ? "Reviewer" : null),
      decidedAt: run.decisionAt ?? run.closedAt,
    };
  }
  const outcome =
    run.state === "denied"
      ? "Denied"
      : run.state === "loss_recorded"
        ? "Loss recorded"
        : run.state === "cancelled"
          ? "Cancelled"
          : run.state;
  return {
    outcome,
    tone: "loss",
    paymentLabel: "Payment",
    paymentValue: "No payment issued",
    recipient: null,
    playerStatement: genuineCargoPlayerStatement(run.playerStatement),
    decisionReason: run.decisionReason ?? null,
    reviewerName: run.decisionActorName ?? (run.decisionActorUserId ? "Reviewer" : null),
    decidedAt: run.decisionAt ?? run.closedAt,
  };
}

export function reviewerLossPresentation(run: CargoReviewerRun): {
  title: string;
  statement: string | null;
  submittedAt: string | null;
  consequence: string;
} | null {
  if (!(isFullLossOutcome(run.outcome) || run.state === "loss_recorded")) return null;
  return {
    title: lossOutcomeLabel(run.outcome),
    statement: genuineCargoPlayerStatement(run.playerStatement),
    submittedAt: run.submittedAt,
    consequence: "Recording this loss closes the voyage without payment.",
  };
}

export function reviewerCancelPresentation(run: CargoReviewerRun): {
  title: string;
  statement: string | null;
  declarations: string[];
  submittedAt: string | null;
  consequence: string;
} | null {
  if (run.outcome !== "cancel_request" && run.state !== "cancelled") return null;
  return {
    title: run.state === "cancelled" ? "Cancelled" : "Cancellation requested",
    statement: genuineCargoPlayerStatement(run.playerStatement),
    declarations: (run.declarations ?? []).map((ruleId) => CARGO_RULE_BY_ID.get(ruleId)?.label ?? ruleId),
    submittedAt: run.submittedAt,
    consequence: "Confirming cancellation closes the voyage without payment.",
  };
}

export function reviewerPaymentConsequence(run: CargoReviewerRun): string {
  if (isFullLossOutcome(run.outcome) || run.outcome === "cancel_request") {
    return "No payment will be issued for this voyage.";
  }
  return "Payment is unavailable until the outstanding review is complete.";
}

export function formatReviewerWhen(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function calculatorHold(run: CargoReviewerRun): boolean {
  if (run.state !== "submitted") return false;
  if (run.outcome && run.outcome !== "delivered") return false;
  return calculatorUnreadable(run);
}

function calculatorVerifyHold(run: CargoReviewerRun): boolean {
  if (run.state !== "submitted") return false;
  if (run.outcome && run.outcome !== "delivered") return false;
  return calculatorNeedsManualVerification(run);
}

function action(kind: ReviewerPrimaryKind): ReviewerPrimaryAction {
  return { kind, ...PRIMARY_COPY[kind] };
}
