import { describe, expect, it } from "vitest";
import { confirmedConsent } from "./cargo-consent";

describe("cargo consent", () => {
  it("uses only the server-confirmed consent state", () => {
    expect(confirmedConsent({ accepted: false }, true)).toBe(false);
    expect(confirmedConsent({ accepted: true }, false)).toBe(true);
  });

  it("does not treat a failed update as success", () => {
    expect(confirmedConsent({ accepted: false }, true, new Error("no"))).toBe(false);
  });
});
