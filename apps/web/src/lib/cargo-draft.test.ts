import { describe, expect, it } from "vitest";
import { buildDraftPayload, initialDraftState, nextSubmitEditVersion, previewEstimate } from "./cargo-draft";

const coalOil = [
  { type: "coal", loaded: 1000, delivered: 800, lost: 200 },
  { type: "oil", loaded: 5000, delivered: 5000, lost: 0 },
];

describe("cargo draft integrity", () => {
  it("reopens an existing partial loss", () => {
    const state = initialDraftState({ travelledMetres: 20_000, maxSpeedHundredths: 1400, lines: coalOil });
    expect(state.lostCargo).toBe(true);
    expect(state.loaded.coal).toBe("1000");
    expect(state.delivered.coal).toBe("800");
  });

  it("sends only genuinely changed fields and keeps untouched AI values out of the payload", () => {
    const run = { travelledMetres: 37_400, maxSpeedHundredths: 1410, lines: [{ type: "coal", loaded: 10, delivered: 10, lost: 0 }], editVersion: 4 };
    const form = initialDraftState(run);
    form.speed = "14.2";
    const payload = buildDraftPayload({ run, form, pinnedEditVersion: 4 });
    expect(payload.travelledMetres).toBeUndefined();
    expect(payload.lines).toBeUndefined();
    expect(payload.maxSpeedHundredths).toBe(1420);
  });

  it("keeps explicit clears distinct from zero and untouched blanks", () => {
    const run = { travelledMetres: 10_000, maxSpeedHundredths: 1400, lines: [{ type: "coal", loaded: 10, delivered: 10, lost: 0 }], editVersion: 2 };
    const cleared = initialDraftState(run);
    cleared.travelled = "";
    expect(buildDraftPayload({ run, form: cleared, pinnedEditVersion: 2 }).travelledMetres).toBeNull();
    const zero = initialDraftState(run);
    zero.travelled = "0";
    expect(buildDraftPayload({ run, form: zero, pinnedEditVersion: 2 }).travelledMetres).toBe(0);
  });

  it("pins the edit version from when editing began", () => {
    const run = { travelledMetres: 10_000, maxSpeedHundredths: 1400, lines: [{ type: "coal", loaded: 10, delivered: 10, lost: 0 }], editVersion: 9 };
    const form = initialDraftState(run);
    form.speed = "13";
    expect(buildDraftPayload({ run, form, pinnedEditVersion: 3 }).expectedEditVersion).toBe(3);
  });

  it("uses the returned edit version after save rather than adding one", () => {
    expect(nextSubmitEditVersion(4, 7)).toBe(7);
  });

  it("estimates payout from the current visible values", () => {
    expect(
      previewEstimate({
        lines: [{ type: "coal", loaded: 150_262, delivered: 150_262, lost: 0 }],
        travelled: "37.4",
        speed: "14.1",
        propulsion: "steam",
      }),
    ).toBe(605);
  });
});
