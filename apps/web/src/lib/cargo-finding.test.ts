import { describe, expect, it } from "vitest";
import { allowedFindingAction, type CargoReviewerRun } from "@corpbot/shared";
import {
  associatedFindingPhoto,
  findingContext,
  missingEvidenceLabels,
  nextOutstandingFindingId,
  permittedFindingActions,
} from "./cargo-finding";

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
    maxSpeedHundredths: 2410,
    estimate: 605,
    photosRemoved: false,
    evidence: [
      { id: "ev0123456789abcdef01234562", category: "during_loading", resized: false, removed: false, reviewerOnly: false, createdAt: "2026-12-28T12:20:00.000Z", readingStatus: "none" },
      { id: "ev0123456789abcdef01234567", category: "distance_calculator", resized: true, removed: false, reviewerOnly: false, createdAt: "2026-12-28T16:00:00.000Z", readingStatus: "done" },
    ],
    messages: [],
    openRequest: null,
    queue: "flagged",
    calculatorEvidenceId: "ev0123456789abcdef01234567",
    ownerUserId: "200000000000000002",
    ownerName: "oMoxxie",
    findings: [],
    attendanceSummary: "Voice absent 3 min · 100%",
    quoteHash: "quote-1",
    payout: 605,
    breakdown: null,
    ...partial,
  };
}

function finding(partial: Partial<CargoReviewerRun["findings"][number]>): CargoReviewerRun["findings"][number] {
  return {
    id: "fd0123456789abcdef01234567",
    ruleId: "component_mods",
    class: "blocking",
    status: "open",
    source: "reviewer",
    playerMessage: null,
    internalNote: null,
    reason: null,
    ...partial,
  };
}

describe("finding resolution helpers", () => {
  it("offers only the actions allowed for each rule classification", () => {
    expect(permittedFindingActions(finding({ class: "blocking" }), false)).toEqual(["dismiss", "confirm"]);
    expect(permittedFindingActions(finding({ class: "check", ruleId: "speed_high" }), false)).toEqual(["dismiss", "confirm"]);
    expect(permittedFindingActions(finding({ class: "adjusting", ruleId: "nav_assist" }), false)).toEqual(["dismiss", "confirm"]);
    expect(permittedFindingActions(finding({ class: "information", ruleId: "registration_pending" }), false)).toEqual(["dismiss", "confirm"]);
    expect(permittedFindingActions(finding({ class: "discretionary", ruleId: "attendance" }), false)).toEqual(["dismiss", "except"]);
    expect(permittedFindingActions(finding({ status: "confirmed" }), false)).toEqual(["reopen"]);
    expect(permittedFindingActions(finding({ status: "open" }), true)).toEqual([]);
    expect(allowedFindingAction("blocking", "except")).toBe(false);
    expect(allowedFindingAction("discretionary", "confirm")).toBe(false);
  });

  it("identifies missing required categories without inventing photographs", () => {
    const voyage = run();
    expect(missingEvidenceLabels(voyage)).toEqual(["Before loading", "Departure", "During voyage", "Arrival", "Cargo amount"]);
    expect(associatedFindingPhoto(voyage, finding({ ruleId: "missing_photo", class: "discretionary" })).photoId).toBeNull();
  });

  it("associates calculator findings with the calculator photo and does not treat inspection photos as readings", () => {
    const voyage = run();
    expect(associatedFindingPhoto(voyage, finding({ ruleId: "calculator_missing" })).photoId).toBe("ev0123456789abcdef01234567");
    expect(
      associatedFindingPhoto(
        run({
          evidence: [{ id: "ev0123456789abcdef01234567", category: "distance_calculator", resized: true, removed: false, reviewerOnly: false, createdAt: "2026-12-28T16:00:00.000Z", readingStatus: "failed" }],
        }),
        finding({ ruleId: "calculator_missing" }),
      ).note,
    ).toContain("Automatic reading failed");
    const speed = associatedFindingPhoto(voyage, finding({ ruleId: "speed_high", class: "check" }));
    expect(speed.photoId).toBe("ev0123456789abcdef01234567");
    expect(speed.note).toContain("inspection");
    const equipment = associatedFindingPhoto(voyage, finding({ ruleId: "forbidden_equipment" }));
    expect(equipment.photoId).toBe("ev0123456789abcdef01234562");
    expect(equipment.note).toContain("not treated as a measurement source");
  });

  it("does not claim a calculator photo is the source of a reviewer-corrected reading", () => {
    const voyage = run({
      readings: [{ field: "maxSpeedKn", value: "24.1", source: "reviewer", actorUserId: "200000000000000003", createdAt: "2026-12-28T16:10:00.000Z" }],
    });
    expect(associatedFindingPhoto(voyage, finding({ ruleId: "speed_high", class: "check" })).note).toContain("reviewer correction");
  });

  it("builds finding-specific context from actual voyage data", () => {
    const voyage = run({ playerStatement: "I used a different seed.", declarations: ["seed_or_host"] });
    expect(findingContext(voyage, finding({ ruleId: "declared_exception" })).lines).toContain("I used a different seed.");
    expect(findingContext(voyage, finding({ ruleId: "declared_exception" })).lines[0]).toBe("Raised by a reviewer.");
    expect(findingContext(voyage, finding({ ruleId: "speed_high", class: "check" })).lines.join(" ")).toContain("24.1 kn");
    expect(findingContext(voyage, finding({ ruleId: "speed_high", class: "check" })).lines.join(" ")).toContain("20.0 kn");
    expect(
      findingContext(voyage, finding({ ruleId: "attendance", class: "discretionary" }), {
        attendance: {
          summary: {
            totals: { activeMs: 180_000, voiceAbsentMs: 180_000, voiceUnknownMs: 0, streamAbsentMs: 180_000, streamUnknownMs: 0 },
          },
        },
      }).lines.join(" "),
    ).toContain("Voice absent 3 min (100%)");
    expect(findingContext(voyage, finding({ ruleId: "missing_photo", class: "discretionary" })).title).toBe("5 missing photos");
    expect(findingContext(voyage, finding({ ruleId: "missing_photo", class: "discretionary" })).lines.join(" ")).not.toContain("One finding covers every missing required category.");
    expect(findingContext(voyage, finding({ ruleId: "component_mods" })).lines.join(" ")).not.toContain("No additional finding details are available.");
  });

  it("advances to the next outstanding finding", () => {
    const voyage = run({
      findings: [
        finding({ id: "fd0123456789abcdef01234561", ruleId: "component_mods" }),
        finding({ id: "fd0123456789abcdef01234562", ruleId: "attendance", class: "discretionary" }),
      ],
    });
    expect(nextOutstandingFindingId(voyage, "fd0123456789abcdef01234561")).toBe("fd0123456789abcdef01234562");
  });
});
