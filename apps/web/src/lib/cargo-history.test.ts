import { describe, expect, it } from "vitest";
import type { CargoReviewerRun } from "@corpbot/shared";
import { reviewerHistoryItems, reviewerTechnicalHistory } from "./cargo-history";
import { attendanceStatusLines } from "./cargo-attendance-view";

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
    fromPort: "North Harbour",
    toPort: "FJ Warner Docks",
    startedAt: "2026-12-28T12:00:00.000Z",
    endedAt: "2026-12-28T16:00:00.000Z",
    submittedAt: "2026-12-28T16:05:00.000Z",
    closedAt: null,
    lines: [{ type: "coal", loaded: 10, delivered: 10, lost: 0 }],
    travelledMetres: 37400,
    directMetres: 22500,
    maxSpeedHundredths: 1410,
    estimate: 605,
    photosRemoved: false,
    evidence: [],
    messages: [],
    openRequest: null,
    ownerUserId: "200000000000000002",
    ownerName: "oMoxxie",
    findings: [],
    attendanceSummary: "Complete",
    quoteHash: "quote-1",
    payout: 605,
    breakdown: null,
    events: [
      { actorUserId: "200000000000000002", action: "submit", details: { text: "submit" }, createdAt: "2026-12-28T16:05:00.000Z" },
      { actorUserId: "200000000000000003", action: "correct", details: { travelledMetres: 38000 }, createdAt: "2026-12-28T16:10:00.000Z" },
      { actorUserId: "200000000000000003", action: "approve", details: {}, createdAt: "2026-12-28T16:20:00.000Z" },
    ],
    readings: [
      { field: "travelledKm", value: "37.4", source: "ai", actorUserId: null, createdAt: "2026-12-28T16:00:00.000Z", evidenceId: "ev0123456789abcdef01234567" },
      { field: "maxSpeedKn", value: "14.1", source: "ai", actorUserId: null, createdAt: "2026-12-28T16:00:10.000Z", evidenceId: "ev0123456789abcdef01234567" },
      { field: "travelledKm", value: "38.0", source: "reviewer", actorUserId: "200000000000000003", createdAt: "2026-12-28T16:10:00.000Z", evidenceId: null },
    ],
    ...partial,
  };
}

describe("reviewer history", () => {
  it("uses human-readable events and groups image-scan readings", () => {
    const items = reviewerHistoryItems(run(), (amount) => `${amount} $MH`);
    expect(items.some((item) => item.title === "Voyage submitted")).toBe(true);
    expect(items.some((item) => item.title === "Measurement corrected" && item.detail?.includes("38.0 km"))).toBe(true);
    expect(items.some((item) => item.title === "Payment approved")).toBe(true);
    expect(items.some((item) => item.title === "Image scan" && item.detail?.includes("Travelled 37.4 km"))).toBe(true);
    expect(items.some((item) => item.title === "submit")).toBe(false);
    expect(JSON.stringify(items)).not.toContain('"ai"');
  });

  it("keeps technical readings available with evidence associations and Image scan labels", () => {
    const technical = reviewerTechnicalHistory(run());
    expect(technical[0]?.detail).toContain("Image scan");
    expect(technical[0]?.detail).toContain("Photograph associated");
    expect(technical.find((item) => item.detail?.includes("Reviewer"))?.detail).not.toContain("Photograph associated");
  });
});

describe("attendance presentation", () => {
  it("does not treat missing observation as confirmed absence", () => {
    const lines = attendanceStatusLines(
      {
        summary: {
          totals: {
            activeMs: 0,
            voiceAbsentMs: 0,
            voiceUnknownMs: 0,
            streamAbsentMs: 0,
            streamUnknownMs: 0,
            voiceObserved: false,
            streamObserved: false,
          },
          verificationRequired: true,
        },
      },
      false,
      null,
    );
    expect(lines.join(" ")).toContain("unavailable");
    expect(lines.join(" ")).not.toContain("Voice absent");
    expect(lines.join(" ")).toContain("Manual verification is required");
    expect(lines.join(" ")).toContain("unavailable or unknown");
  });

  it("reports present, absent and unknown separately", () => {
    const lines = attendanceStatusLines(
      {
        summary: {
          totals: {
            activeMs: 180000,
            voicePresentMs: 120000,
            voiceAbsentMs: 60000,
            voiceUnknownMs: 0,
            streamPresentMs: 0,
            streamAbsentMs: 0,
            streamUnknownMs: 180000,
            voiceObserved: true,
            streamObserved: false,
          },
        },
      },
      true,
      "Checked the recording",
    );
    expect(lines[0]).toContain("Voice present");
    expect(lines[0]).toContain("absent");
    expect(lines[1]).toContain("Stream");
    expect(lines[1]).toContain("unknown");
    expect(lines.join(" ")).toContain("Checked the recording");
  });
});

describe("compact attendance summary", () => {
  it("hides zero and negligible unknown categories and keeps excused absences distinct from presence", async () => {
    const { attendanceCompactSummary } = await import("./cargo-attendance-view");
    const absent = attendanceCompactSummary(
      {
        summary: {
          totals: {
            activeMs: 180000,
            voicePresentMs: 0,
            voiceAbsentMs: 180000,
            voiceUnknownMs: 200,
            streamPresentMs: 0,
            streamAbsentMs: 180000,
            streamUnknownMs: 200,
          },
        },
      },
      { verified: false, fallback: "Voice absent 3m · 100%" },
    );
    expect(absent.text).toBe("Voice absent 3 min · Stream absent 3 min");
    expect(absent.text).not.toContain("unknown");
    expect(absent.tone).toBe("loss");

    const excused = attendanceCompactSummary(
      {
        summary: {
          totals: {
            activeMs: 180000,
            voiceAbsentMs: 180000,
            voiceUnknownMs: 0,
            streamAbsentMs: 180000,
            streamUnknownMs: 0,
          },
        },
      },
      { verified: false, excused: true },
    );
    expect(excused.text).toContain("Exception allowed");
    expect(excused.text).not.toContain("Complete");
    expect(excused.tone).toBe("muted");
  });
});
