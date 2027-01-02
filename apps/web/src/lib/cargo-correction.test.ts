import { describe, expect, it } from "vitest";
import { applyCorrectionRefresh, buildCorrectionPayload, correctionFormsEqual, initialCorrectionState } from "./cargo-correction";

const pilot = {
  travelledMetres: 37_400,
  directMetres: 22_500,
  maxSpeedHundredths: 1410,
  outcome: "delivered",
  departure: "yes" as const,
  lines: [{ type: "coal", loaded: 150_262, delivered: 150_262, lost: 0 }],
};

describe("cargo reviewer corrections", () => {
  it("populates the Executor pilot values, including reviewer overrides", () => {
    const state = initialCorrectionState({
      ...pilot,
      travelledMetres: null,
      readings: [{ field: "travelledKm", value: "37.4", source: "reviewer" }],
    });
    expect(state.travelled).toBe("37.4");
    expect(state.direct).toBe("22.5");
    expect(state.speed).toBe("14.1");
    expect(state.delivered.coal).toBe("150262");
    expect(state.departure).toBe("yes");
    expect(state.outcome).toBe("delivered");
  });

  it("submits only the departure field when that is the only change", () => {
    const baseline = initialCorrectionState(pilot);
    const form = { ...baseline, departure: "yes" as const };
    const result = buildCorrectionPayload({ run: pilot, form: { ...form, departure: "no" }, baseline });
    expect(result).toEqual({ payload: { departure: "no" } });
  });

  it("does not treat a blank numeric field as zero", () => {
    const baseline = initialCorrectionState(pilot);
    const form = { ...baseline, travelled: "" };
    const result = buildCorrectionPayload({ run: pilot, form, baseline });
    expect(result).toEqual({ error: "Travelled distance cannot be blank. Enter the current value, including 0 if that is correct." });
  });

  it("rejects alphabetic and malformed pasted numeric values", () => {
    const baseline = initialCorrectionState(pilot);
    expect(buildCorrectionPayload({ run: pilot, form: { ...baseline, travelled: "37km" }, baseline })).toEqual({ error: "Travelled distance must be a number." });
    expect(buildCorrectionPayload({ run: pilot, form: { ...baseline, speed: "14.1 knots" }, baseline })).toEqual({ error: "Maximum speed must be a number." });
    expect(buildCorrectionPayload({ run: pilot, form: { ...baseline, delivered: { coal: "12.5" } }, baseline })).toEqual({ error: "coal delivered must be a whole number." });
  });

  it("preserves an intentionally entered zero", () => {
    const baseline = initialCorrectionState(pilot);
    const form = { ...baseline, speed: "0" };
    expect(buildCorrectionPayload({ run: pilot, form, baseline })).toEqual({ payload: { maxSpeedHundredths: 0 } });
  });

  it("keeps unsaved edits when a delayed refresh arrives", () => {
    const baseline = initialCorrectionState(pilot);
    const edited = { ...baseline, departure: "no" as const };
    const refreshed = initialCorrectionState(pilot);
    expect(applyCorrectionRefresh(edited, refreshed, true)).toEqual(edited);
    expect(applyCorrectionRefresh(edited, refreshed, false)).toEqual(refreshed);
    expect(correctionFormsEqual(edited, baseline)).toBe(false);
  });
});
