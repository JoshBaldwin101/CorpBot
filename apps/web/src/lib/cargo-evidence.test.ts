import { describe, expect, it } from "vitest";
import { requiredPhotoCategories } from "@corpbot/shared";
import {
  batchReady,
  canEditEvidence,
  canRemoveEvidence,
  categorizedCount,
  elapsedLabel,
  requiredCategories,
  startRequiredCategories,
  voyageEvidenceProgress,
  type PendingPhoto,
} from "./cargo-evidence";
import type { CargoPlayerRun } from "@corpbot/shared";

function run(partial: Partial<CargoPlayerRun> = {}): CargoPlayerRun {
  return {
    id: "v0123456789abcdef01234567",
    number: 2,
    state: "active",
    outcome: null,
    departure: "unknown",
    version: 1,
    editVersion: 1,
    vesselName: "The Executor",
    fromPort: "Arrakeen",
    toPort: "New Caprica Port",
    startedAt: "2026-12-31T16:00:00.000Z",
    endedAt: null,
    submittedAt: null,
    closedAt: null,
    lines: [{ type: "car", loaded: null, delivered: null, lost: null }],
    travelledMetres: null,
    directMetres: null,
    maxSpeedHundredths: null,
    estimate: null,
    photosRemoved: false,
    evidence: [],
    messages: [],
    openRequest: null,
    ...partial,
  };
}

function pending(partial: Partial<PendingPhoto> = {}): PendingPhoto {
  return {
    id: "p1",
    file: new File(["x"], "a.jpg", { type: "image/jpeg" }),
    previewUrl: "blob:1",
    category: "",
    cargoType: "",
    requestId: "req-1",
    status: "pending",
    error: null,
    resized: false,
    ...partial,
  };
}

describe("cargo evidence helpers", () => {
  it("counts fulfilled categories rather than photographs", () => {
    const voyage = run({
      evidence: [
        { id: "ev0123456789abcdef01234561", category: "before_loading", resized: false, removed: false, reviewerOnly: false, createdAt: "2026-12-31T16:01:00.000Z", readingStatus: "none" },
        { id: "ev0123456789abcdef01234562", category: "before_loading", resized: false, removed: false, reviewerOnly: false, createdAt: "2026-12-31T16:02:00.000Z", readingStatus: "none" },
        { id: "ev0123456789abcdef01234563", category: "departure", resized: false, removed: false, reviewerOnly: false, createdAt: "2026-12-31T16:03:00.000Z", readingStatus: "none" },
      ],
    });
    expect(requiredPhotoCategories(["car"])).toHaveLength(8);
    expect(voyageEvidenceProgress(voyage)).toEqual({
      completed: 2,
      required: 8,
      fulfilled: ["before_loading", "departure"],
    });
  });

  it("does not treat a batch as ready until every remaining photo has a category", () => {
    expect(batchReady([pending(), pending({ id: "p2", category: "arrival" })])).toBe(false);
    expect(batchReady([pending({ category: "before_loading" }), pending({ id: "p2", category: "arrival" })])).toBe(true);
    expect(categorizedCount([pending({ category: "before_loading" }), pending({ id: "p2" })])).toBe(1);
  });

  it("keeps independent categories on each pending photo", () => {
    const photos = [pending({ category: "before_loading" }), pending({ id: "p2", category: "during_voyage" })];
    expect(photos.map((photo) => photo.category)).toEqual(["before_loading", "during_voyage"]);
    expect(batchReady(photos)).toBe(true);
  });

  it("allows evidence edits before submission and during an open request", () => {
    expect(canEditEvidence(run({ state: "ended" }), false)).toBe(true);
    expect(canRemoveEvidence(run({ state: "ended" }), false)).toBe(true);
    expect(canEditEvidence(run({ state: "submitted" }), false)).toBe(false);
    expect(canRemoveEvidence(run({ state: "submitted" }), false)).toBe(false);
    expect(
      canEditEvidence(
        run({
          state: "submitted",
          openRequest: { id: "er0123456789abcdef01234567", status: "open", question: "Need arrival" },
        }),
        false,
      ),
    ).toBe(true);
  });

  it("formats elapsed voyage time", () => {
    expect(elapsedLabel("2026-12-31T16:00:00.000Z", Date.parse("2026-12-31T16:32:00.000Z"))).toBe("32 min elapsed");
  });

  it("previews start-run evidence from cargo selection and custom cars", () => {
    expect(startRequiredCategories(["coal"], false)).toEqual(requiredPhotoCategories(["coal"]));
    expect(startRequiredCategories(["coal", "car"], false)).toEqual(requiredPhotoCategories(["coal", "car"]));
    expect(startRequiredCategories(["car"], true)).toContain("proof_of_mass");
  });

  it("does not keep ordinary delivery categories outstanding after a full-loss report", () => {
    expect(requiredCategories(run({ state: "submitted", outcome: "abandoned" }))).toEqual([]);
    expect(requiredCategories(run({ state: "active", outcome: null }))).toContain("fully_unloaded");
  });
});
