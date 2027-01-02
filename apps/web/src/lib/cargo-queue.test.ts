import { describe, expect, it } from "vitest";
import {
  cargoQueueSummary,
  formatQueueElapsed,
  combineReviewerReviewQueue,
  mergeReviewerQueueRuns,
  reviewerQueueDetail,
  reviewerQueuePayment,
  reviewerQueueStatus,
  reviewerReviewCount,
  reviewerReviewTabCount,
  voyageCountLabel,
  type ReviewerQueueRow,
} from "./cargo-queue";

const money = {
  money: (amount: number) => `${amount} $MH`,
  signed: (amount: number) => `+${amount} $MH`,
};

function row(partial: Partial<ReviewerQueueRow> = {}): ReviewerQueueRow {
  return {
    id: "v0123456789abcdef01234567",
    number: 1048,
    state: "submitted",
    outcome: "delivered",
    ownerName: "oMoxxie",
    vesselName: "Oconomowoc",
    fromPort: "North Harbour",
    toPort: "FJ Warner Docks",
    startedAt: "2026-12-28T12:00:00.000Z",
    submittedAt: "2026-12-28T16:05:00.000Z",
    endedAt: "2026-12-28T16:00:00.000Z",
    closedAt: null,
    lines: [{ type: "coal", loaded: 150262, delivered: 150262, lost: 0 }],
    estimate: 605,
    payout: 605,
    queue: "review",
    overdue: false,
    evidenceReceived: false,
    openRequestStatus: null,
    issueCount: 0,
    issueLabel: null,
    ...partial,
  };
}

describe("reviewer queue rows", () => {
  it("shows eligible payment for a clean pending delivery", () => {
    const clean = row();
    expect(reviewerQueueStatus(clean, "review")).toEqual({ label: "Ready to pay", tone: "gain" });
    expect(reviewerQueuePayment(clean, "review", money)).toEqual({ text: "605 $MH", tone: "gain" });
    expect(cargoQueueSummary(clean.lines)).toBe("150,262 pieces of coal");
    expect(cargoQueueSummary([{ type: "large_crate", loaded: 50, delivered: 50, lost: 0 }])).toBe("50 large crates");
  });

  it("shows outstanding issues on a flagged delivery without repeating the count", () => {
    const flagged = row({
      queue: "flagged",
      issueCount: 2,
      issueLabel: "2 issues · Component mods during transport",
    });
    expect(reviewerQueueStatus(flagged, "review").label).toBe("2 issues");
    expect(reviewerQueueDetail(flagged, "review")).toBe("Component mods during transport");
    expect(reviewerQueueStatus(flagged, "review").tone).toBe("loss");
  });

  it("shows reported abandonment and waiting evidence without payment actions", () => {
    const abandoned = row({ queue: "flagged", outcome: "abandoned", issueLabel: "Vessel abandoned", payout: null, estimate: null });
    expect(reviewerQueueStatus(abandoned, "review")).toEqual({ label: "Vessel abandoned", tone: "loss", outline: true });
    const waiting = row({ queue: "waiting", openRequestStatus: "open", issueLabel: "Waiting for player" });
    expect(reviewerQueueStatus(waiting, "waiting").label).toBe("Waiting for player");
    expect(reviewerQueuePayment(waiting, "waiting", money)?.tone).toBe("muted");
  });

  it("marks evidence received after a player reply", () => {
    const replied = row({ queue: "review", evidenceReceived: true, openRequestStatus: "answered", issueLabel: "Evidence received" });
    expect(reviewerQueueStatus(replied, "review").label).toBe("Evidence received");
    expect(reviewerQueueDetail(replied, "review")).toBe("");
    expect(reviewerQueuePayment(replied, "review", money)).toBeNull();
  });

  it("shows underway elapsed time and history payment", () => {
    const live = row({ state: "paused", queue: "live", submittedAt: null, endedAt: null });
    expect(reviewerQueueStatus(live, "live").label).toBe("Paused");
    expect(formatQueueElapsed("2026-12-28T12:00:00.000Z", Date.parse("2026-12-28T15:12:00.000Z"))).toBe("3h 12m");
    const paid = row({ state: "paid", queue: "none", closedAt: "2026-12-28T16:20:00.000Z" });
    expect(reviewerQueueStatus(paid, "history")).toEqual({ label: "Paid", tone: "gain" });
    expect(reviewerQueuePayment(paid, "history", money)).toEqual({ text: "+605 $MH", tone: "gain" });
  });

  it("combines review counts and removes duplicate voyages", () => {
    expect(reviewerReviewCount({ reviewCount: 2, flaggedCount: 3 })).toBe(5);
    expect(reviewerReviewTabCount({ mergedCount: 4, bothLoaded: true, reviewCount: 2, flaggedCount: 3 })).toBe(4);
    expect(reviewerReviewTabCount({ mergedCount: 1, bothLoaded: false, reviewCount: 2, flaggedCount: 3 })).toBe(5);
    expect(voyageCountLabel(1)).toBe("1 voyage");
    expect(voyageCountLabel(0)).toBe("0 voyages");
    const merged = mergeReviewerQueueRuns(
      [row({ id: "v0123456789abcdef01234567", queue: "review" })],
      [row({ id: "v0123456789abcdef01234567", queue: "flagged" }), row({ id: "v0123456789abcdef01234571", queue: "flagged", submittedAt: "2026-12-28T17:00:00.000Z" })],
    );
    expect(merged.map((item) => item.id)).toEqual(["v0123456789abcdef01234571", "v0123456789abcdef01234567"]);
    expect(merged[1]?.queue).toBe("flagged");
  });

  it("keeps loaded Review voyages visible when one backend queue fails", () => {
    const partial = combineReviewerReviewQueue({
      reviewRuns: [row({ id: "v0123456789abcdef01234567", queue: "review" })],
      flaggedError: "Flagged voyages could not be loaded.",
      flaggedLoading: false,
    });
    expect(partial.runs.map((item) => item.id)).toEqual(["v0123456789abcdef01234567"]);
    expect(partial.error).toBeUndefined();
    expect(partial.partialError).toContain("Flagged");

    const failed = combineReviewerReviewQueue({
      reviewError: "Review voyages could not be loaded.",
      flaggedError: "Flagged voyages could not be loaded.",
    });
    expect(failed.runs).toEqual([]);
    expect(failed.error).toContain("Review");
  });

  it("keeps a voyage visible while it moves between review and flagged", () => {
    const moved = mergeReviewerQueueRuns(
      [row({ id: "v0123456789abcdef01234567", queue: "review", submittedAt: "2026-12-28T16:05:00.000Z" })],
      [],
    );
    expect(moved).toHaveLength(1);
    const overdue = mergeReviewerQueueRuns(
      [],
      [row({ id: "v0123456789abcdef01234580", queue: "flagged", state: "active", submittedAt: null, startedAt: "2026-12-20T12:00:00.000Z", overdue: true })],
    );
    expect(overdue[0]?.id).toBe("v0123456789abcdef01234580");
  });
});
