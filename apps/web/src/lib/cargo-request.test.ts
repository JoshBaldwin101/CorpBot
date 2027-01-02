import { describe, expect, it } from "vitest";
import type { CargoReviewerRun } from "@corpbot/shared";
import { CALCULATOR_EVIDENCE_REQUEST, correctionEvidenceNote, suggestedEvidenceRequest } from "./cargo-request";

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
    evidence: [{ id: "ev0123456789abcdef01234567", category: "distance_calculator", resized: true, removed: false, reviewerOnly: false, createdAt: "2026-12-28T16:00:00.000Z", readingStatus: "done" }],
    messages: [],
    openRequest: null,
    queue: "flagged",
    calculatorEvidenceId: "ev0123456789abcdef01234567",
    ownerUserId: "200000000000000002",
    ownerName: "oMoxxie",
    findings: [],
    attendanceSummary: "Complete",
    quoteHash: "quote-1",
    payout: 605,
    breakdown: { amount: "605" },
    ...partial,
  };
}

describe("evidence request suggestions", () => {
  it("asks specifically for a calculator even when other photographs are missing", () => {
    const voyage = run({
      evidence: [],
      calculatorEvidenceId: null,
      calculatorStatus: "missing",
      findings: [
        { id: "fd0123456789abcdef01234569", ruleId: "calculator_missing", class: "blocking", status: "open", source: "automatic", playerMessage: null, internalNote: null, reason: null },
        { id: "fd0123456789abcdef01234568", ruleId: "missing_photo", class: "discretionary", status: "open", source: "automatic", playerMessage: null, internalNote: null, reason: null },
      ],
    });
    expect(suggestedEvidenceRequest(voyage, null, "calculator")).toBe(CALCULATOR_EVIDENCE_REQUEST);
    expect(suggestedEvidenceRequest(voyage, voyage.findings[0])).toContain("distance calculator");
  });

  it("does not request photographs that were already excused", () => {
    const voyage = run({
      findings: [{ id: "fd0123456789abcdef01234568", ruleId: "missing_photo", class: "discretionary", status: "excepted", source: "automatic", playerMessage: null, internalNote: null, reason: "Player was offline" }],
    });
    expect(suggestedEvidenceRequest(voyage)).toBe("");
  });

  it("shows a supporting calculator screenshot when a player-entered reading has no bound photograph", () => {
    const voyage = run({
      readings: [{ field: "travelledKm", value: "37.4", source: "player", actorUserId: "200000000000000002", createdAt: "2026-12-28T16:00:00.000Z", evidenceId: null }],
    });
    const evidence = correctionEvidenceNote(voyage, "travelledKm");
    expect(evidence.photoId).toBe("ev0123456789abcdef01234567");
    expect(evidence.provenance).toContain("Player-entered");
    expect(evidence.caption).toContain("Supporting");
  });
});
