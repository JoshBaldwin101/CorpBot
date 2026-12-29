import { describe, expect, it } from "vitest";
import { parsePercentSetting, parseWholeSetting } from "./settings-form.js";

describe("settings numeric fields", () => {
  it("keeps zero and rejects a blank or incomplete amount", () => {
    expect(parseWholeSetting("0")).toBe(0);
    expect(parseWholeSetting("25")).toBe(25);
    expect(parseWholeSetting("")).toBeNull();
    expect(parseWholeSetting("  ")).toBeNull();
    expect(parseWholeSetting("1.5")).toBeNull();
    expect(parseWholeSetting("-1")).toBeNull();
  });

  it("stores a revenue percent as basis points and rejects a blank rate", () => {
    expect(parsePercentSetting("0")).toBe(0);
    expect(parsePercentSetting("10")).toBe(1000);
    expect(parsePercentSetting("10.5")).toBe(1050);
    expect(parsePercentSetting("")).toBeNull();
    expect(parsePercentSetting("  ")).toBeNull();
  });
});
