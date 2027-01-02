import { describe, expect, it } from "vitest";
import { cargoNumberDraftAllowed, nextCargoNumberDraft, parseCargoMeasurement, sanitizeCargoNumberInput } from "./cargo-number.js";
import { genuineCargoPlayerStatement } from "./cargo-statement.js";
import { holdsPayment } from "./cargo.js";

describe("cargo numeric input", () => {
  it("accepts decimals for distance and speed and whole numbers for cargo", () => {
    expect(parseCargoMeasurement("37.4", "travelled", "Travelled distance")).toEqual({ ok: true, value: 37.4 });
    expect(parseCargoMeasurement("14.10", "speed", "Maximum speed")).toEqual({ ok: true, value: 14.1 });
    expect(parseCargoMeasurement("150262", "delivered", "Coal delivered")).toEqual({ ok: true, value: 150262 });
    expect(parseCargoMeasurement("0", "travelled", "Travelled distance")).toEqual({ ok: true, value: 0 });
    expect(parseCargoMeasurement("", "travelled", "Travelled distance")).toEqual({ ok: true, value: null });
  });

  it("rejects letters, malformed values and pasted junk", () => {
    expect(parseCargoMeasurement("37km", "travelled", "Travelled distance").ok).toBe(false);
    expect(parseCargoMeasurement("12.5", "delivered", "Coal delivered").ok).toBe(false);
    expect(parseCargoMeasurement("1e2", "speed", "Maximum speed").ok).toBe(false);
    expect(sanitizeCargoNumberInput("37.4km", "decimal")).toBe("");
    expect(sanitizeCargoNumberInput("12.5", "integer")).toBe("");
    expect(cargoNumberDraftAllowed("37.", "decimal")).toBe(true);
    expect(cargoNumberDraftAllowed("abc", "decimal")).toBe(false);
  });

  it("does not turn pasted junk into a different valid measurement", () => {
    expect(nextCargoNumberDraft("37.4", "1a2", "decimal")).toBe("37.4");
    expect(nextCargoNumberDraft("", "1a2", "decimal")).toBe("");
    expect(nextCargoNumberDraft("150262", "12.5", "integer")).toBe("150262");
    expect(nextCargoNumberDraft("37", "37.", "decimal")).toBe("37.");
    expect(nextCargoNumberDraft("37.", "37.4", "decimal")).toBe("37.4");
    expect(nextCargoNumberDraft("37.4", "37.", "decimal")).toBe("37.");
    expect(nextCargoNumberDraft("0", "", "decimal")).toBe("");
  });
});

describe("player statement and calculator holds", () => {
  it("drops the hardcoded followed-rules statement", () => {
    expect(genuineCargoPlayerStatement("This voyage followed the cargo rules")).toBeNull();
    expect(genuineCargoPlayerStatement("This voyage followed the cargo rules.")).toBeNull();
    expect(genuineCargoPlayerStatement("Hit a rock")).toBe("Hit a rock");
  });

  it("holds payment until a failed calculator scan is verified", () => {
    expect(
      holdsPayment({
        findings: [],
        failedCheck: false,
        outcome: "delivered",
        attendanceVerificationRequired: false,
        attendanceVerified: true,
        calculatorVerificationRequired: true,
        calculatorVerified: false,
      }),
    ).toBe(true);
  });
});
