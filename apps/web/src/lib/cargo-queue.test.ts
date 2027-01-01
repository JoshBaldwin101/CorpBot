import { describe, expect, it } from "vitest";
import {
  cargoQueueSummary,
  formatQueueElapsed,
  reviewerQueueDetail,
  reviewerQueuePayment,
  reviewerQueueStatus,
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
    expect(cargoQueueSummary(clean.lines)).toContain("Coal");
  });

  it("shows outstanding issues on a flagged delivery", () => {
    const flagged = row({
      queue: "flagged",
      issueCount: 2,
      issueLabel: "2 issues · Component mods during transport",
    });
    expect(reviewerQueueStatus(flagged, "flagged").label).toBe("2 issues");
    expect(reviewerQueueDetail(flagged, "flagged")).toContain("Component mods");
    expect(reviewerQueueStatus(flagged, "flagged").tone).toBe("loss");
  });

  it("shows reported abandonment and waiting evidence without payment actions", () => {
    const abandoned = row({ queue: "flagged", outcome: "abandoned", issueLabel: "Vessel abandoned", payout: null, estimate: null });
    expect(reviewerQueueStatus(abandoned, "flagged").label).toBe("Vessel abandoned");
    const waiting = row({ queue: "waiting", openRequestStatus: "open", issueLabel: "Waiting for player" });
    expect(reviewerQueueStatus(waiting, "waiting").label).toBe("Waiting for player");
    expect(reviewerQueuePayment(waiting, "waiting", money)?.tone).toBe("muted");
  });

  it("marks evidence received after a player reply", () => {
    const replied = row({ queue: "review", evidenceReceived: true, openRequestStatus: "answered", issueLabel: "Evidence received" });
    expect(reviewerQueueStatus(replied, "review").label).toBe("Evidence received");
    expect(reviewerQueueDetail(replied, "review")).toBe("Evidence received");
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
});
