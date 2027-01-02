import { describe, expect, it } from "vitest";
import type { CargoReviewerRun } from "@corpbot/shared";
import {
  reviewerCanApprove,
  reviewerCanClose,
  reviewerCanDeny,
  reviewerCanRecordLoss,
  reviewerDecisionSummary,
  reviewerPrimaryAction,
  reviewerSecondaryActions,
} from "./cargo-decision";

function run(partial: Partial<CargoReviewerRun> = {}): CargoReviewerRun {
  return {
    id: "v0123456789abcdef01234567",
    number: 1048,
    state: "submitted",
    outcome: "delivered",
    departure: "yes",
    version: 4,
    editVersion: 3,
    vesselName: "Oconomowoc",
    propulsion: "steam",
    fromPort: "North Harbour",
    toPort: "FJ Warner Docks",
    startedAt: "2026-12-28T12:00:00.000Z",
    endedAt: "2026-12-28T16:00:00.000Z",
    submittedAt: "2026-12-28T16:05:00.000Z",
    closedAt: null,
    lines: [{ type: "coal", loaded: 150262, delivered: 150262, lost: 0 }],
    travelledMetres: 37400,
    directMetres: 22500,
    maxSpeedHundredths: 1410,
    estimate: 605,
    photosRemoved: false,
    evidence: [
      { id: "ev0123456789abcdef01234567", category: "distance_calculator", resized: true, removed: false, reviewerOnly: false, createdAt: "2026-12-28T16:00:00.000Z", readingStatus: "done" },
    ],
    messages: [],
    openRequest: null,
    queue: "review",
    calculatorEvidenceId: "ev0123456789abcdef01234567",
    ownerUserId: "200000000000000002",
    ownerName: "oMoxxie",
    findings: [],
    attendanceSummary: "Complete",
    attendanceVerified: true,
    attendanceVerificationRequired: false,
    quoteHash: "quote-1",
    payout: 605,
    breakdown: { amount: "605" },
    ...partial,
  };
}

describe("reviewer primary action", () => {
  it("offers Approve & Pay only for an eligible delivery", () => {
    expect(reviewerPrimaryAction(run())?.kind).toBe("approve");
    expect(reviewerCanApprove(run())).toBe(true);
  });

  it("reviews outstanding findings before payment", () => {
    const flagged = run({
      queue: "flagged",
      findings: [{ id: "fd0123456789abcdef01234567", ruleId: "component_mods", class: "blocking", status: "open", source: "reviewer", playerMessage: null, internalNote: null, reason: null }],
    });
    expect(reviewerPrimaryAction(flagged)?.kind).toBe("review-issues");
    expect(reviewerCanApprove(flagged)).toBe(false);
  });

  it("denies payment after a confirmed blocking violation", () => {
    const blocked = run({
      queue: "flagged",
      findings: [{ id: "fd0123456789abcdef01234567", ruleId: "declared_exception", class: "blocking", status: "confirmed", source: "player", playerMessage: null, internalNote: "secret", reason: "Confirmed" }],
    });
    expect(reviewerPrimaryAction(blocked)?.kind).toBe("deny");
    expect(reviewerCanDeny(blocked)).toBe(true);
  });

  it("records a reported loss and keeps cancellation separate", () => {
    expect(reviewerPrimaryAction(run({ outcome: "abandoned", queue: "flagged", payout: null, estimate: null }))?.kind).toBe("record-loss");
    expect(reviewerPrimaryAction(run({ outcome: "sunk", queue: "flagged", payout: null }))?.kind).toBe("record-loss");
    expect(reviewerPrimaryAction(run({ outcome: "cargo_lost", queue: "flagged", payout: null }))?.kind).toBe("record-loss");
    expect(reviewerPrimaryAction(run({ outcome: "cancel_request", queue: "flagged", payout: null }))?.kind).toBe("confirm-cancel");
    expect(reviewerCanRecordLoss(run({ outcome: "abandoned", queue: "flagged" }))).toBe(true);
    expect(reviewerCanClose(run({ outcome: "cancel_request" }))).toBe(true);
  });

  it("requests a calculator, verifies attendance, and handles evidence requests", () => {
    const unreadable = run({
      queue: "flagged",
      evidence: [],
      calculatorEvidenceId: null,
      calculatorStatus: "missing",
      findings: [{ id: "fd0123456789abcdef01234569", ruleId: "calculator_missing", class: "blocking", status: "open", source: "automatic", playerMessage: null, internalNote: null, reason: null }],
    });
    expect(reviewerPrimaryAction(unreadable)?.kind).toBe("request-calculator");

    const failedScan = run({
      queue: "flagged",
      evidence: [{ id: "ev0123456789abcdef01234567", category: "distance_calculator", resized: true, removed: false, reviewerOnly: false, createdAt: "2026-12-28T16:00:00.000Z", readingStatus: "failed", decodedOk: true }],
      calculatorStatus: "scan_failed",
    });
    expect(reviewerPrimaryAction(failedScan)?.kind).toBe("verify-calculator");

    const attendance = run({
      queue: "flagged",
      attendanceVerified: false,
      attendanceVerificationRequired: true,
    });
    expect(reviewerPrimaryAction(attendance)?.kind).toBe("verify-attendance");

    const excusedAbsence = run({
      attendanceSummary: "Voice absent 3m · 100% · Stream absent 3m · 100%",
      attendanceVerified: false,
      attendanceVerificationRequired: false,
      findings: [{ id: "fd0123456789abcdef01234571", ruleId: "attendance", class: "discretionary", status: "excepted", source: "automatic", playerMessage: null, internalNote: null, reason: "Permitted" }],
    });
    expect(reviewerPrimaryAction(excusedAbsence)?.kind).toBe("approve");
    expect(reviewerCanApprove(excusedAbsence)).toBe(true);

    const mixedUnknown = run({
      queue: "flagged",
      attendanceVerified: false,
      attendanceVerificationRequired: true,
      findings: [{ id: "fd0123456789abcdef01234571", ruleId: "attendance", class: "discretionary", status: "excepted", source: "automatic", playerMessage: null, internalNote: null, reason: "Permitted" }],
    });
    expect(reviewerPrimaryAction(mixedUnknown)?.kind).toBe("verify-attendance");
    expect(reviewerCanApprove(mixedUnknown)).toBe(false);

    const waiting = run({
      queue: "waiting",
      openRequest: { id: "rq1", status: "open", question: "Need arrival photo" },
    });
    expect(reviewerPrimaryAction(waiting)?.kind).toBe("view-request");

    const replied = run({
      queue: "waiting",
      openRequest: { id: "rq1", status: "answered", question: "Need arrival photo" },
    });
    expect(reviewerPrimaryAction(replied)?.kind).toBe("review-evidence");
  });

  it("resolves overlapping holds by prototype precedence", () => {
    const lossAndRequest = run({
      outcome: "abandoned",
      queue: "waiting",
      payout: null,
      openRequest: { id: "rq1", status: "open", question: "Where is the wreck?" },
      findings: [{ id: "fd0123456789abcdef01234567", ruleId: "missing_photo", class: "discretionary", status: "open", source: "automatic", playerMessage: null, internalNote: null, reason: null }],
    });
    expect(reviewerPrimaryAction(lossAndRequest)?.kind).toBe("record-loss");
    expect(reviewerSecondaryActions(lossAndRequest, reviewerPrimaryAction(lossAndRequest)).some((item) => item.kind === "view-request")).toBe(true);

    const requestAndBlock = run({
      queue: "waiting",
      openRequest: { id: "rq1", status: "answered", question: "Need photos" },
      findings: [{ id: "fd0123456789abcdef01234567", ruleId: "declared_exception", class: "blocking", status: "confirmed", source: "player", playerMessage: null, internalNote: null, reason: "Confirmed" }],
    });
    expect(reviewerPrimaryAction(requestAndBlock)?.kind).toBe("review-evidence");

    const blockAndIssues = run({
      queue: "flagged",
      findings: [
        { id: "fd0123456789abcdef01234567", ruleId: "declared_exception", class: "blocking", status: "confirmed", source: "player", playerMessage: null, internalNote: null, reason: "Confirmed" },
        { id: "fd0123456789abcdef01234568", ruleId: "missing_photo", class: "discretionary", status: "open", source: "automatic", playerMessage: null, internalNote: null, reason: null },
      ],
    });
    expect(reviewerPrimaryAction(blockAndIssues)?.kind).toBe("deny");

    const calculatorAndAttendance = run({
      queue: "flagged",
      attendanceVerified: false,
      attendanceVerificationRequired: true,
      evidence: [],
      calculatorEvidenceId: null,
      calculatorStatus: "missing",
      findings: [{ id: "fd0123456789abcdef01234569", ruleId: "calculator_missing", class: "blocking", status: "open", source: "automatic", playerMessage: null, internalNote: null, reason: null }],
    });
    expect(reviewerPrimaryAction(calculatorAndAttendance)?.kind).toBe("request-calculator");
  });

  it("keeps manual denial available without making it the primary action on a clean delivery", () => {
    const eligible = run();
    expect(reviewerCanDeny(eligible)).toBe(true);
    expect(reviewerSecondaryActions(eligible, reviewerPrimaryAction(eligible)).some((item) => item.kind === "deny")).toBe(true);
  });

  it("closes overdue unsubmitted voyages and records a confirmed deemed sinking", () => {
    const overdue = run({
      state: "active",
      outcome: null,
      submittedAt: null,
      queue: "flagged",
      overdue: true,
      quoteHash: null,
      payout: null,
    });
    expect(reviewerPrimaryAction(overdue)?.kind).toBe("close");
    expect(reviewerCanClose(overdue)).toBe(true);

    const deemed = run({
      state: "active",
      outcome: null,
      submittedAt: null,
      queue: "flagged",
      overdue: true,
      findings: [{ id: "fd0123456789abcdef01234570", ruleId: "deemed_sunk", class: "blocking", status: "confirmed", source: "automatic", playerMessage: null, internalNote: null, reason: "Confirmed" }],
    });
    expect(reviewerPrimaryAction(deemed)?.kind).toBe("deny");
    expect(reviewerSecondaryActions(deemed, reviewerPrimaryAction(deemed)).some((item) => item.kind === "record-loss")).toBe(true);
  });

  it("requires a status check while payment is uncertain", () => {
    expect(reviewerPrimaryAction(run(), { paymentUncertain: true })?.kind).toBe("check-payment");
  });

  it("summarises closed voyages without exposing internal notes", () => {
    const paid = reviewerDecisionSummary(
      run({
        state: "paid",
        queue: "none",
        closedAt: "2026-12-28T16:20:00.000Z",
        decisionAt: "2026-12-28T16:20:00.000Z",
        decisionActorName: "Rae",
        payoutTxId: "tx-1",
      }),
      (amount) => `${amount} $MH`,
    );
    expect(paid?.outcome).toBe("Paid");
    expect(paid?.tone).toBe("gain");
    expect(paid?.paymentValue).toBe("605 $MH");
    expect(paid?.recipient).toBe("oMoxxie");
    expect(reviewerDecisionSummary(run({ state: "loss_recorded", outcome: "abandoned", queue: "none", playerStatement: "Took on water." }), (amount) => `${amount}`)?.recipient).toBeNull();
    expect(paid?.reviewerName).toBe("Rae");

    const denied = reviewerDecisionSummary(
      run({
        state: "denied",
        queue: "none",
        decisionReason: "Confirmed exception.",
        decisionActorName: "Rae",
        findings: [{ id: "fd0123456789abcdef01234567", ruleId: "declared_exception", class: "blocking", status: "superseded", source: "player", playerMessage: null, internalNote: "do not show", reason: "Confirmed" }],
      }),
      (amount) => `${amount} $MH`,
    );
    expect(denied?.outcome).toBe("Denied");
    expect(denied?.tone).toBe("loss");
    expect(denied?.decisionReason).toBe("Confirmed exception.");
    expect(JSON.stringify(denied)).not.toContain("do not show");

    expect(reviewerDecisionSummary(run({ state: "loss_recorded", outcome: "sunk", queue: "none", decisionReason: "Wreck confirmed" }), (amount) => `${amount}`)?.outcome).toBe("Loss recorded");
    expect(reviewerDecisionSummary(run({ state: "cancelled", outcome: "cancel_request", queue: "none" }), (amount) => `${amount}`)?.outcome).toBe("Cancelled");
    expect(reviewerDecisionSummary(run({ state: "reversed", queue: "none", decisionReason: "Duplicate payout" }), (amount) => `${amount}`)?.tone).toBe("muted");
    expect(reviewerPrimaryAction(run({ state: "paid", queue: "none" }))).toBeNull();
  });
});
