import { describe, expect, it } from "vitest";
import type { CargoReviewerRun } from "@corpbot/shared";
import {
  calculatorNeedsManualVerification,
  calculatorUnreadable,
  confirmedBlockingFindings,
  defaultReviewerPhotoId,
  outstandingFindings,
  paymentBlocked,
  paymentHeld,
  readingSourceLabel,
  reviewerBreakdownRows,
  reviewerEvidenceProgress,
  reviewerGallerySlots,
  reviewerPaymentKind,
  reviewerPaymentLabel,
  arrivalMeasurement,
  reviewerStatusLabel,
} from "./cargo-review";
import { voyageRouteProgress } from "@corpbot/shared";

const money = {
  money: (amount: number) => `${amount} $MH`,
  exact: (millionths: string) => `${Number(millionths) / 1_000_000} $MH`,
};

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
      { id: "ev0123456789abcdef01234561", category: "before_loading", resized: false, removed: false, reviewerOnly: false, createdAt: "2026-12-28T12:10:00.000Z", readingStatus: "none" },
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
    quoteHash: "quote-1",
    payout: 605,
    breakdown: {
      baseMillionths: "525917000",
      distanceBps: "500",
      speedBps: "500",
      propulsionBps: "500",
      bonusBps: "1500",
      amount: "605",
    },
    ...partial,
  };
}

describe("reviewer presentation", () => {
  it("prioritizes the distance calculator and keeps missing required categories as empty slots", () => {
    const voyage = run();
    expect(defaultReviewerPhotoId(voyage)).toBe("ev0123456789abcdef01234567");
    const slots = reviewerGallerySlots(voyage);
    expect(slots.some((slot) => slot.kind === "missing" && slot.category === "arrival")).toBe(true);
    expect(slots.some((slot) => slot.kind === "photo" && slot.category === "distance_calculator")).toBe(true);
    expect(reviewerEvidenceProgress(voyage)).toEqual({ completed: 2, required: 7, fulfilled: ["before_loading", "distance_calculator"] });
  });

  it("keeps multiple photographs in the same category", () => {
    const voyage = run({
      evidence: [
        { id: "ev0123456789abcdef01234561", category: "before_loading", resized: false, removed: false, reviewerOnly: false, createdAt: "2026-12-28T12:10:00.000Z", readingStatus: "none" },
        { id: "ev0123456789abcdef01234562", category: "before_loading", resized: false, removed: false, reviewerOnly: false, createdAt: "2026-12-28T12:11:00.000Z", readingStatus: "none" },
        { id: "ev0123456789abcdef01234567", category: "distance_calculator", resized: true, removed: false, reviewerOnly: false, createdAt: "2026-12-28T16:00:00.000Z", readingStatus: "done" },
      ],
    });
    const labels = reviewerGallerySlots(voyage)
      .filter((slot) => slot.kind === "photo" && slot.category === "before_loading")
      .map((slot) => slot.label);
    expect(labels).toEqual(["Before loading 1", "Before loading 2"]);
  });

  it("labels a completed scan as Image scan rather than ai", () => {
    const voyage = run({
      readings: [{ field: "travelledKm", value: "37.4", source: "ai", actorUserId: null, createdAt: "2026-12-28T16:00:00.000Z" }],
    });
    expect(readingSourceLabel(voyage.evidence[1], voyage)).toBe("Image scan");
    expect(readingSourceLabel(voyage.evidence[1], voyage)).not.toBe("ai");
  });

  it("treats a ready delivery as eligible payment and a held voyage as an estimate", () => {
    expect(reviewerPaymentKind(run())).toBe("eligible");
    expect(reviewerPaymentLabel("eligible")).toBe("Payment");
    expect(reviewerStatusLabel(run())).toBe("Ready to pay");
    const flagged = run({
      queue: "flagged",
      findings: [
        {
          id: "fd0123456789abcdef01234567",
          ruleId: "component_mods",
          class: "blocking",
          status: "open",
          source: "reviewer",
          playerMessage: "Component mods reported during the voyage.",
          internalNote: null,
          reason: null,
        },
      ],
    });
    expect(reviewerPaymentKind(flagged)).toBe("estimated");
    expect(reviewerStatusLabel(flagged)).toBe("Payment on hold");
    expect(outstandingFindings(flagged)[0]?.detail).toBe("Component mods reported during the voyage.");
  });

  it("holds payment when a submitted delivery has no readable calculator", () => {
    const missing = run({
      evidence: [],
      calculatorEvidenceId: null,
      calculatorStatus: "missing",
      findings: [],
      queue: "review",
    });
    expect(paymentHeld(missing)).toBe(true);
    expect(reviewerPaymentKind(missing)).toBe("estimated");
    expect(reviewerStatusLabel(missing)).toBe("Payment on hold");
  });

  it("does not present a confirmed violation or a reported loss as an approved payout", () => {
    const blocked = run({
      queue: "flagged",
      findings: [
        {
          id: "fd0123456789abcdef01234567",
          ruleId: "declared_exception",
          class: "blocking",
          status: "confirmed",
          source: "player",
          playerMessage: null,
          internalNote: null,
          reason: "Confirmed during review.",
        },
      ],
    });
    expect(paymentBlocked(blocked)).toBe(true);
    expect(reviewerPaymentKind(blocked)).toBe("estimated");
    expect(confirmedBlockingFindings(blocked)).toHaveLength(1);

    const loss = run({
      outcome: "abandoned",
      estimate: null,
      payout: null,
      breakdown: null,
      queue: "flagged",
    });
    expect(reviewerPaymentKind(loss)).toBe("none");
    expect(reviewerStatusLabel(loss)).toBe("Vessel abandoned");
    expect(reviewerEvidenceProgress(loss).required).toBe(0);
  });

  it("uses authoritative breakdown values and mixed cargo quantities", () => {
    const mixed = run({
      lines: [
        { type: "coal", loaded: 10, delivered: 10, lost: 0 },
        { type: "oil", loaded: 20, delivered: 18, lost: 2 },
      ],
    });
    const rows = reviewerBreakdownRows(mixed, money);
    expect(rows[0]?.label).toContain("pieces of coal");
    expect(rows[0]?.label).toContain("litres of oil");
    expect(rows[0]?.value).toBe("525.917 $MH");
  });

  it("treats a failed scan as needing manual verification rather than unreadable evidence", () => {
    const failedScan = run({
      evidence: [{ id: "ev0123456789abcdef01234567", category: "distance_calculator", resized: true, removed: false, reviewerOnly: false, createdAt: "2026-12-28T16:00:00.000Z", readingStatus: "failed", decodedOk: true }],
      calculatorStatus: "scan_failed",
    });
    expect(calculatorUnreadable(failedScan)).toBe(false);
    expect(calculatorNeedsManualVerification(failedScan)).toBe(true);
    expect(calculatorUnreadable(run({ evidence: [], calculatorEvidenceId: null, calculatorStatus: "missing" }))).toBe(true);
  });

  it("labels a completed payment as paid", () => {
    expect(reviewerPaymentKind(run({ state: "paid", queue: "none" }))).toBe("paid");
    expect(reviewerStatusLabel(run({ state: "paid", queue: "none" }))).toBe("Paid");
  });

  it("shows evidence received after a player replies without treating the request as resolved", () => {
    const replied = run({
      queue: "review",
      openRequest: { id: "er0123456789abcdef01234567", status: "answered", question: "Need the calculator again." },
    });
    expect(reviewerStatusLabel(replied)).toBe("Evidence received");
    expect(reviewerPaymentKind(replied)).toBe("estimated");
  });

  it("keeps arrival text aligned with the destination indicator", () => {
    const arrivedLoss = run({
      outcome: "abandoned",
      evidence: [{ id: "ev0123456789abcdef01234565", category: "arrival", resized: false, removed: false, reviewerOnly: false, createdAt: "2026-12-28T15:50:00.000Z", readingStatus: "none" }],
    });
    expect(arrivalMeasurement(arrivedLoss)).toEqual({ label: "At destination", tone: "gain" });
    expect(voyageRouteProgress({ departure: arrivedLoss.departure, state: arrivedLoss.state, outcome: arrivedLoss.outcome, evidenceCategories: arrivedLoss.evidence.map((item) => item.category) }).destination).toBe("confirmed");

    const missed = run({ outcome: "abandoned", evidence: [], calculatorEvidenceId: null });
    expect(arrivalMeasurement(missed)).toEqual({ label: "Not reached", tone: "loss" });
    expect(voyageRouteProgress({ departure: missed.departure, state: missed.state, outcome: missed.outcome, evidenceCategories: [] }).destination).toBe("failed");

    const unknown = run({ outcome: "cargo_lost", evidence: [], calculatorEvidenceId: null });
    expect(arrivalMeasurement(unknown).label).toBe("Unconfirmed");
    expect(voyageRouteProgress({ departure: unknown.departure, state: unknown.state, outcome: unknown.outcome, evidenceCategories: [] }).destination).toBe("neutral");
  });
});
