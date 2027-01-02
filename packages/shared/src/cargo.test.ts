import { describe, expect, it } from "vitest";
import {
  allowedFindingAction,
  assertNoBigInt,
  attendanceComplete,
  attendanceVerificationRequired,
  attendanceAbsenceRestriction,
  attendanceRow,
  calculateCargoPayout,
  calendarMonthAfter,
  calendarMonthInTimeZone,
  canPlayerUploadEvidence,
  cargoMonthLabel,
  capacityExceeded,
  currentCalendarMonth,
  resolveCargoTimeZone,
  voyageHistoryMonth,
  CARGO_RULES,
  departureStatus,
  evaluateChecks,
  holdsPayment,
  jsonSafe,
  moreThan30DaysAtSea,
  olderThanCalendarMonth,
  queueOf,
  reviewerScopeOf,
  normalizeReviewerScope,
  evidenceCategoryProgress,
  optionalPhotoCategories,
  requiredPhotoCategories,
  voyageRequiredPhotoCategories,
  cargoTypeLabel,
  isFullLossOutcome,
  lossOutcomeLabel,
  voyageRouteProgress,
  cargoQuantityUnit,
  formatCargoKm,
  formatCargoKnots,
  formatCargoQuantity,
  formatCargoReading,
  type FindingView,
  type QueueInput,
} from "./cargo.js";
import { cashMovementKey, cashMovementLabel } from "./breakdown.js";
import { guildSummarySchema } from "./api.js";
import { notificationDetailSchema } from "./notifications.js";

describe("cargo payout", () => {
  it("matches the December examples", () => {
    const oconomowoc = calculateCargoPayout({
      lines: [{ type: "coal", delivered: 150_262 }],
      travelledMetres: 37_400,
      maxSpeedHundredths: 1_410,
      propulsion: "steam",
    });
    expect(oconomowoc.amount).toBe(605);
    expect(
      calculateCargoPayout({
        lines: [{ type: "coal", delivered: 150_262 }],
        travelledMetres: 37_400,
        maxSpeedHundredths: 1_410,
        propulsion: "steam",
        distanceBonusRemoved: true,
      }).amount,
    ).toBe(579);
    expect(
      calculateCargoPayout({
        lines: [{ type: "coal", delivered: 1_000 }],
        travelledMetres: 19_990,
        maxSpeedHundredths: 1_500,
        propulsion: "diesel",
      }).amount,
    ).toBe(4);
    expect(
      calculateCargoPayout({
        lines: [
          { type: "large_crate", delivered: 10 },
          { type: "small_crate", delivered: 5 },
        ],
        travelledMetres: 40_000,
        maxSpeedHundredths: 1_490,
        propulsion: "sail",
      }).amount,
    ).toBe(218);
    expect(
      calculateCargoPayout({
        lines: [
          { type: "oil", delivered: 1_000_000 },
          { type: "car", delivered: 3 },
          { type: "log_10m", delivered: 4 },
          { type: "log_5m", delivered: 2 },
        ],
        travelledMetres: 20_000,
        maxSpeedHundredths: 2_000,
        propulsion: "steam",
      }).amount,
    ).toBe(317);
    expect(
      calculateCargoPayout({
        lines: [{ type: "coal", delivered: 80_000 }],
        travelledMetres: 10_000,
        maxSpeedHundredths: 1_600,
        propulsion: "diesel",
      }).amount,
    ).toBe(280);
  });

  it("applies distance, speed and sail boundaries", () => {
    const base = { lines: [{ type: "coal" as const, delivered: 10_000 }], propulsion: "diesel" as const, maxSpeedHundredths: 1_600 };
    expect(calculateCargoPayout({ ...base, travelledMetres: 9_990 }).distanceBps).toBe(0);
    expect(calculateCargoPayout({ ...base, travelledMetres: 10_000 }).distanceBps).toBe(0);
    expect(calculateCargoPayout({ ...base, travelledMetres: 19_990 }).distanceBps).toBe(0);
    expect(calculateCargoPayout({ ...base, travelledMetres: 20_000 }).distanceBps).toBe(500);
    expect(calculateCargoPayout({ ...base, travelledMetres: 40_000 }).distanceBps).toBe(1_000);
    expect(calculateCargoPayout({ ...base, travelledMetres: 20_000, maxSpeedHundredths: 1_490 }).speedBps).toBe(500);
    expect(calculateCargoPayout({ ...base, travelledMetres: 20_000, maxSpeedHundredths: 1_500 }).speedBps).toBe(0);
    expect(calculateCargoPayout({ ...base, travelledMetres: 20_000, maxSpeedHundredths: 2_000 }).speedBps).toBe(0);
    expect(calculateCargoPayout({ ...base, travelledMetres: 20_000, maxSpeedHundredths: 2_010 }).speedBps).toBe(0);
    expect(calculateCargoPayout({ ...base, travelledMetres: 20_000, propulsion: "sail", auxiliaryEngine: true }).propulsionBps).toBe(0);
  });

  it("never lets a BigInt reach JSON", () => {
    const result = jsonSafe(
      calculateCargoPayout({
        lines: [{ type: "coal", delivered: 150_262 }],
        travelledMetres: 37_400,
        maxSpeedHundredths: 1_410,
        propulsion: "steam",
      }),
    );
    expect(() => assertNoBigInt(result)).not.toThrow();
    expect(() => JSON.stringify(result)).not.toThrow();
  });
});

describe("capacity and age", () => {
  it("allows each capacity at the limit and flags just above", () => {
    expect(capacityExceeded([{ type: "coal", loaded: 200_000 }])).toBe(false);
    expect(capacityExceeded([{ type: "coal", loaded: 200_001 }])).toBe(true);
    expect(capacityExceeded([{ type: "oil", loaded: 2_000_000 }])).toBe(false);
    expect(capacityExceeded([{ type: "oil", loaded: 2_000_001 }])).toBe(true);
    expect(capacityExceeded([{ type: "car", loaded: 30 }])).toBe(false);
    expect(capacityExceeded([{ type: "car", loaded: 31 }])).toBe(true);
    expect(capacityExceeded([{ type: "large_crate", loaded: 40 }, { type: "small_crate", loaded: 20 }])).toBe(false);
    expect(capacityExceeded([{ type: "large_crate", loaded: 40 }, { type: "small_crate", loaded: 21 }])).toBe(true);
    expect(capacityExceeded([{ type: "log_10m", loaded: 20 }, { type: "log_5m", loaded: 10 }])).toBe(false);
    expect(capacityExceeded([{ type: "log_10m", loaded: 20 }, { type: "log_5m", loaded: 11 }])).toBe(true);
  });

  it("clamps calendar months and keeps the two age rules separate", () => {
    expect(calendarMonthAfter("2026-01-31T12:00:00.000Z").toISOString()).toBe("2026-02-28T12:00:00.000Z");
    expect(calendarMonthAfter("2024-01-31T12:00:00.000Z").toISOString()).toBe("2024-02-29T12:00:00.000Z");
    expect(olderThanCalendarMonth("2026-01-31T12:00:00.000Z", "2026-02-28T12:00:00.000Z")).toBe(false);
    expect(olderThanCalendarMonth("2026-01-31T12:00:00.000Z", "2026-02-28T12:00:00.001Z")).toBe(true);
    expect(moreThan30DaysAtSea("2026-01-01T00:00:00.000Z", "2026-01-31T00:00:00.000Z")).toBe(false);
    expect(moreThan30DaysAtSea("2026-01-01T00:00:00.000Z", "2026-01-31T00:00:00.001Z")).toBe(true);
  });

  it("assigns calendar months in the player's time zone across year and DST boundaries", () => {
    expect(calendarMonthInTimeZone("2027-01-01T02:00:00.000Z", "America/Los_Angeles")).toBe("2026-12");
    expect(calendarMonthInTimeZone("2027-01-01T02:00:00.000Z", "UTC")).toBe("2027-01");
    expect(calendarMonthInTimeZone("2026-12-31T16:00:00.000Z", "America/Los_Angeles")).toBe("2026-12");
    expect(calendarMonthInTimeZone("2026-12-31T16:00:00.000Z", "Asia/Tokyo")).toBe("2027-01");
    expect(currentCalendarMonth(new Date("2027-01-01T02:10:00.000Z"), "America/Los_Angeles")).toBe("2026-12");
    expect(cargoMonthLabel("2026-12")).toBe("December");
    expect(calendarMonthInTimeZone("2026-03-08T10:30:00.000Z", "America/Los_Angeles")).toBe("2026-03");
    expect(calendarMonthInTimeZone("2026-11-01T08:30:00.000Z", "America/Los_Angeles")).toBe("2026-11");
    expect(voyageHistoryMonth({ closedAt: "2027-01-01T02:00:00.000Z", submittedAt: "2026-12-31T20:00:00.000Z", startedAt: "2026-12-31T18:00:00.000Z" }, "America/Los_Angeles")).toBe(
      "2026-12",
    );
    expect(resolveCargoTimeZone("")).toBe("UTC");
    expect(() => resolveCargoTimeZone("Not/AZone")).toThrow(/invalid time zone/);
    expect(canPlayerUploadEvidence("submitted", null)).toBe(false);
    expect(canPlayerUploadEvidence("submitted", "open")).toBe(true);
    expect(canPlayerUploadEvidence("paid", "open")).toBe(false);
    expect(canPlayerUploadEvidence("ended")).toBe(true);
  });
});

describe("departure, queues and findings", () => {
  it("sets departure from evidence, never from upload time", () => {
    expect(departureStatus({ categories: ["departure"], travelledMetres: null })).toBe("yes");
    expect(departureStatus({ categories: ["distance_calculator"], travelledMetres: 12_000 })).toBe("yes");
    expect(departureStatus({ categories: [], travelledMetres: 0, outcome: "sunk" })).toBe("yes");
    expect(
      departureStatus({
        categories: ["before_loading"],
        travelledMetres: null,
        cancelled: true,
        startedAt: "2026-12-30T10:00:00.000Z",
        cancelledAt: "2026-12-30T10:09:00.000Z",
      }),
    ).toBe("no");
    expect(
      departureStatus({
        categories: ["departure"],
        travelledMetres: null,
        cancelled: true,
        startedAt: "2026-12-30T10:00:00.000Z",
        cancelledAt: "2026-12-30T10:09:00.000Z",
      }),
    ).toBe("yes");
    expect(departureStatus({ categories: [], travelledMetres: null })).toBe("unknown");
  });

  it("places every voyage in exactly one queue", () => {
    const base: QueueInput = {
      state: "submitted",
      openEvidenceRequest: false,
      holding: false,
      overdue: false,
      openOrBlockingConfirmedFinding: false,
    };
    expect(queueOf({ ...base, state: "paid" })).toBe("none");
    expect(queueOf({ ...base, state: "denied" })).toBe("none");
    expect(queueOf({ ...base, state: "cancelled" })).toBe("none");
    expect(queueOf({ ...base, state: "loss_recorded" })).toBe("none");
    expect(queueOf({ ...base, state: "reversed" })).toBe("none");
    expect(reviewerScopeOf(queueOf({ ...base, state: "paid" }))).toBe("history");
    expect(queueOf({ ...base, openEvidenceRequest: true, holding: true })).toBe("waiting");
    expect(queueOf({ ...base, openEvidenceRequest: true, overdue: true, state: "active" })).toBe("waiting");
    expect(queueOf({ ...base, holding: true })).toBe("flagged");
    expect(queueOf(base)).toBe("review");
    expect(queueOf({ ...base, state: "active", overdue: true })).toBe("flagged");
    expect(queueOf({ ...base, state: "paused", overdue: true })).toBe("flagged");
    expect(queueOf({ ...base, state: "ended", overdue: true })).toBe("flagged");
    expect(queueOf({ ...base, state: "active", openOrBlockingConfirmedFinding: true })).toBe("flagged");
    expect(queueOf({ ...base, state: "active" })).toBe("live");
    expect(queueOf({ ...base, state: "paused" })).toBe("live");
    expect(queueOf({ ...base, state: "ended" })).toBe("live");
    expect(normalizeReviewerScope("underway")).toBe("live");
    expect(normalizeReviewerScope("review")).toBe("review");
  });

  it("returns an answered evidence request to the remaining actionable queue", () => {
    const submitted: QueueInput = {
      state: "submitted",
      openEvidenceRequest: false,
      holding: false,
      overdue: false,
      openOrBlockingConfirmedFinding: false,
    };
    expect(queueOf({ ...submitted, openEvidenceRequest: true })).toBe("waiting");
    expect(queueOf(submitted)).toBe("review");
    expect(queueOf({ ...submitted, holding: true, openOrBlockingConfirmedFinding: true })).toBe("flagged");
    expect(queueOf({ ...submitted, state: "active", overdue: true })).toBe("flagged");
  });

  it("keeps confirmed component mods out of Review and refuses discretionary confirmation", () => {
    const confirmed: FindingView = { ruleId: "component_mods", class: "blocking", status: "confirmed" };
    expect(holdsPayment({ findings: [confirmed], failedCheck: false, outcome: "delivered", attendanceVerificationRequired: false, attendanceVerified: false })).toBe(true);
    expect(
      queueOf({
        state: "submitted",
        openEvidenceRequest: false,
        holding: true,
        overdue: false,
        openOrBlockingConfirmedFinding: true,
      }),
    ).toBe("flagged");
    expect(allowedFindingAction("discretionary", "confirm")).toBe(false);
    expect(allowedFindingAction("discretionary", "except")).toBe(true);
    expect(allowedFindingAction("blocking", "except")).toBe(false);
    expect(CARGO_RULES.some((rule) => rule.id === "component_mods" && rule.class === "blocking")).toBe(true);
  });

  it("never puts a loss report or cancel request in Review", () => {
    expect(holdsPayment({ findings: [], failedCheck: false, outcome: "sunk", attendanceVerificationRequired: false, attendanceVerified: true })).toBe(true);
    expect(holdsPayment({ findings: [], failedCheck: false, outcome: "cancel_request", attendanceVerificationRequired: false, attendanceVerified: true })).toBe(true);
    expect(
      queueOf({
        state: "submitted",
        openEvidenceRequest: false,
        holding: true,
        overdue: false,
        openOrBlockingConfirmedFinding: false,
      }),
    ).toBe("flagged");
  });
});

describe("attendance, photos and checks", () => {
  it("sums short interruptions and never treats unknown as present", () => {
    expect(attendanceComplete(3_600_000, 20_000, 10_000)).toBe(true);
    expect(attendanceComplete(3_600_000, 70_000, 0)).toBe(false);
    const row = attendanceRow({
      activeMs: 3_600_000,
      voiceAbsentMs: 40_000 + 40_000 + 40_000,
      voiceUnknownMs: 0,
      streamAbsentMs: 0,
      streamUnknownMs: 0,
    });
    expect(row.complete).toBe(false);
    expect(row.text).toContain("Voice absent");
    const unknown = attendanceRow({
      activeMs: 3_600_000,
      voiceAbsentMs: 0,
      voiceUnknownMs: 120_000,
      streamAbsentMs: 0,
      streamUnknownMs: 0,
    });
    expect(unknown.complete).toBe(false);
    expect(unknown.text).toContain("unknown");
  });

  it("requires verification for unknown coverage and not for known absence", () => {
    const absent = {
      activeMs: 180_000,
      voicePresentMs: 0,
      voiceAbsentMs: 180_000,
      voiceUnknownMs: 0,
      streamPresentMs: 0,
      streamAbsentMs: 180_000,
      streamUnknownMs: 0,
    };
    expect(attendanceVerificationRequired(absent)).toBe(false);
    expect(attendanceAbsenceRestriction(absent)).toBe(true);

    const unknown = {
      activeMs: 180_000,
      voicePresentMs: 0,
      voiceAbsentMs: 0,
      voiceUnknownMs: 180_000,
      streamPresentMs: 0,
      streamAbsentMs: 0,
      streamUnknownMs: 180_000,
    };
    expect(attendanceVerificationRequired(unknown)).toBe(true);
    expect(attendanceAbsenceRestriction(unknown)).toBe(false);

    const mixed = {
      activeMs: 180_000,
      voicePresentMs: 0,
      voiceAbsentMs: 180_000,
      voiceUnknownMs: 0,
      streamPresentMs: 0,
      streamAbsentMs: 0,
      streamUnknownMs: 180_000,
    };
    expect(attendanceVerificationRequired(mixed)).toBe(true);
    expect(attendanceAbsenceRestriction(mixed)).toBe(true);

    const present = {
      activeMs: 180_000,
      voicePresentMs: 180_000,
      voiceAbsentMs: 0,
      voiceUnknownMs: 0,
      streamPresentMs: 180_000,
      streamAbsentMs: 0,
      streamUnknownMs: 0,
    };
    expect(attendanceVerificationRequired(present)).toBe(false);
    expect(attendanceAbsenceRestriction(present)).toBe(false);

    const partialUnknownAfterPresence = {
      activeMs: 180_000,
      voicePresentMs: 120_000,
      voiceAbsentMs: 0,
      voiceUnknownMs: 60_000,
      streamPresentMs: 150_000,
      streamAbsentMs: 0,
      streamUnknownMs: 30_000,
    };
    expect(attendanceVerificationRequired(partialUnknownAfterPresence)).toBe(false);
    expect(attendanceAbsenceRestriction(partialUnknownAfterPresence)).toBe(false);
    expect(attendanceVerificationRequired(null)).toBe(true);
    expect(
      attendanceVerificationRequired({
        activeMs: 0,
        voicePresentMs: 0,
        voiceAbsentMs: 0,
        voiceUnknownMs: 0,
        streamPresentMs: 0,
        streamAbsentMs: 0,
        streamUnknownMs: 0,
        voiceObserved: true,
        streamObserved: true,
      }),
    ).toBe(false);
  });

  it("ignores negligible unknown coverage beside known absence for verification only", () => {
    const voyage3 = {
      activeMs: 160_309,
      voicePresentMs: 0,
      voiceAbsentMs: 160_254,
      voiceUnknownMs: 55,
      streamPresentMs: 0,
      streamAbsentMs: 160_254,
      streamUnknownMs: 55,
      voiceObserved: false,
      streamObserved: false,
    };
    expect(attendanceVerificationRequired(voyage3)).toBe(false);
    expect(attendanceAbsenceRestriction(voyage3)).toBe(true);
    expect(voyage3.voiceUnknownMs).toBe(55);
    expect(voyage3.streamUnknownMs).toBe(55);

    const underBothThresholds = {
      ...voyage3,
      voiceUnknownMs: 499,
      streamUnknownMs: 499,
      voiceAbsentMs: 159_810,
      streamAbsentMs: 159_810,
    };
    expect(attendanceVerificationRequired(underBothThresholds)).toBe(false);

    const atMillisecondCap = {
      ...voyage3,
      voiceUnknownMs: 500,
      streamUnknownMs: 55,
    };
    expect(attendanceVerificationRequired(atMillisecondCap)).toBe(true);

    const shortVoyage = {
      activeMs: 80_000,
      voicePresentMs: 0,
      voiceAbsentMs: 79_601,
      voiceUnknownMs: 399,
      streamPresentMs: 0,
      streamAbsentMs: 79_601,
      streamUnknownMs: 399,
    };
    expect(attendanceVerificationRequired(shortVoyage)).toBe(false);
    expect(attendanceVerificationRequired({ ...shortVoyage, voiceUnknownMs: 400, streamUnknownMs: 400 })).toBe(true);

    const unknownOnly = {
      activeMs: 160_309,
      voicePresentMs: 0,
      voiceAbsentMs: 0,
      voiceUnknownMs: 55,
      streamPresentMs: 0,
      streamAbsentMs: 0,
      streamUnknownMs: 55,
    };
    expect(attendanceVerificationRequired(unknownOnly)).toBe(true);
    expect(attendanceAbsenceRestriction(unknownOnly)).toBe(false);

    const mixedGenuineUnknown = {
      ...voyage3,
      streamAbsentMs: 0,
      streamUnknownMs: 160_309,
    };
    expect(attendanceVerificationRequired(mixedGenuineUnknown)).toBe(true);
    expect(attendanceAbsenceRestriction(mixedGenuineUnknown)).toBe(true);
  });

  it("requires the union of photo categories for mixed cargo", () => {
    expect(requiredPhotoCategories(["coal", "car"])).toEqual([
      "before_loading",
      "during_loading",
      "departure",
      "during_voyage",
      "arrival",
      "distance_calculator",
      "cargo_amount",
      "during_unloading",
      "fully_unloaded",
    ]);
  });

  it("counts fulfilled evidence categories rather than photographs", () => {
    const required = requiredPhotoCategories(["car"]);
    expect(required).toHaveLength(8);
    expect(evidenceCategoryProgress(required, [{ category: "before_loading" }, { category: "before_loading" }, { category: "departure" }])).toEqual({
      completed: 2,
      required: 8,
      fulfilled: ["before_loading", "departure"],
    });
    expect(optionalPhotoCategories(["coal"])).toContain("during_unloading");
    expect(optionalPhotoCategories(["car"], true)).not.toContain("proof_of_mass");
  });

  it("fails checks until values are corrected", () => {
    expect(
      evaluateChecks({
        travelledMetres: 9_000,
        maxSpeedHundredths: 2_100,
        lines: [{ type: "coal", loaded: 10, delivered: 10, lost: 0 }],
        payoutAmount: 1,
      }),
    ).toEqual(["distance_short", "speed_high"]);
    expect(
      evaluateChecks({
        travelledMetres: 12_000,
        maxSpeedHundredths: 1_400,
        lines: [{ type: "coal", loaded: 10, delivered: 8, lost: 1 }],
        payoutAmount: 1,
      }),
    ).toContain("quantities");
  });
});

describe("shared cargo contracts", () => {
  it("defaults cargoVisible to false and maps cargo ledger rows", () => {
    const guild = guildSummarySchema.parse({
      id: "100000000000000001",
      name: "Test",
      icon: null,
      canManage: false,
      canEditSettings: false,
      botInstalled: true,
      status: "active",
    });
    expect(guild.cargoVisible).toBe(false);
    expect(cashMovementKey("cargo_payout", 605)).toBe("cargo");
    expect(cashMovementKey("cargo_reversal", -605)).toBe("cargo");
    expect(cashMovementLabel("cargo")).toBe("Cargo runs");
    expect(notificationDetailSchema.parse({ label: "Voyage", type: "text", value: "1048", display: "#1048", voyageId: "v0123456789abcdef01234567" }).voyageId).toBe(
      "v0123456789abcdef01234567",
    );
  });

  it("formats cargo distances, speeds, and quantities with gameplay units", () => {
    expect(formatCargoKm(37400)).toBe("37.4 km");
    expect(formatCargoKnots(1410)).toBe("14.1 kn");
    expect(cargoQuantityUnit("coal", 1)).toBe("piece");
    expect(formatCargoQuantity("coal", 150262)).toBe("150,262 pieces");
    expect(formatCargoQuantity("oil", 12)).toBe("12 litres");
    expect(formatCargoQuantity("log_10m", 2)).toBe("2 10 m log bundles");
    expect(formatCargoReading("travelledKm", "37.4")).toEqual({ label: "Travelled", display: "37.4 km" });
    expect(formatCargoReading("maxSpeedKn", "14.1")).toEqual({ label: "Max speed", display: "14.1 kn" });
    expect(formatCargoReading("cargoAmount:coal", "150262")).toEqual({ label: "Coal delivered", display: "150,262 pieces" });
    expect(cargoTypeLabel("car")).toBe("Cars");
    expect(formatCargoQuantity("car", 1)).toBe("1 car");
    expect(formatCargoQuantity("car", 2)).toBe("2 cars");
  });

  it("drops ordinary delivery photo requirements after a full-loss report", () => {
    expect(voyageRequiredPhotoCategories(["coal"], false, "abandoned", "submitted")).toEqual([]);
    expect(voyageRequiredPhotoCategories(["coal"], false, "delivered", "submitted")).toContain("arrival");
    expect(isFullLossOutcome("sunk")).toBe(true);
    expect(lossOutcomeLabel("abandoned")).toBe("Vessel abandoned");
    expect(lossOutcomeLabel("sunk")).toBe("Vessel sank");
    expect(lossOutcomeLabel("cargo_lost")).toBe("All cargo lost");
  });

  it("colours route stops from confirmed journey milestones", () => {
    expect(voyageRouteProgress({ departure: "unknown", state: "active", outcome: null, evidenceCategories: [] })).toEqual({
      departure: "neutral",
      destination: "neutral",
    });
    expect(voyageRouteProgress({ departure: "yes", state: "active", outcome: null, evidenceCategories: ["departure"] })).toEqual({
      departure: "confirmed",
      destination: "neutral",
    });
    expect(voyageRouteProgress({ departure: "yes", state: "ended", outcome: null, evidenceCategories: ["departure", "arrival"] })).toEqual({
      departure: "confirmed",
      destination: "confirmed",
    });
    expect(voyageRouteProgress({ departure: "yes", state: "loss_recorded", outcome: "sunk", evidenceCategories: ["departure"] })).toEqual({
      departure: "confirmed",
      destination: "failed",
    });
    expect(voyageRouteProgress({ departure: "yes", state: "submitted", outcome: "abandoned", evidenceCategories: ["departure"] })).toEqual({
      departure: "confirmed",
      destination: "failed",
    });
    expect(voyageRouteProgress({ departure: "yes", state: "loss_recorded", outcome: "cargo_lost", evidenceCategories: ["arrival"] })).toEqual({
      departure: "confirmed",
      destination: "confirmed",
    });
    expect(voyageRouteProgress({ departure: "yes", state: "loss_recorded", outcome: "cargo_lost", evidenceCategories: [] })).toEqual({
      departure: "confirmed",
      destination: "neutral",
    });
    expect(voyageRouteProgress({ departure: "no", state: "cancelled", outcome: null, evidenceCategories: [] })).toEqual({
      departure: "neutral",
      destination: "neutral",
    });
    expect(voyageRouteProgress({ departure: "unknown", state: "submitted", outcome: "abandoned", evidenceCategories: ["arrival"] })).toEqual({
      departure: "neutral",
      destination: "confirmed",
    });
    expect(voyageRouteProgress({ departure: "unknown", state: "submitted", outcome: "abandoned", evidenceCategories: [] })).toEqual({
      departure: "neutral",
      destination: "failed",
    });
    expect(voyageRouteProgress({ departure: "yes", state: "submitted", outcome: "abandoned", evidenceCategories: ["arrival"] })).toEqual({
      departure: "confirmed",
      destination: "confirmed",
    });
  });
});
