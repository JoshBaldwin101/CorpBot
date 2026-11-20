import { describe, expect, it } from "vitest";
import { accentForChange, resolveOverviewAccent } from "./trend.js";

describe("accentForChange", () => {
  it("is a gain when the period is up", () => {
    expect(accentForChange(1)).toBe("gain");
  });

  it("is a loss when the period is down", () => {
    expect(accentForChange(-1)).toBe("loss");
  });

  it("treats a flat period as a gain", () => {
    expect(accentForChange(0)).toBe("gain");
  });

  it("treats a missing change as a gain", () => {
    expect(accentForChange(null)).toBe("gain");
  });
});

describe("resolveOverviewAccent", () => {
  const held = { guildId: "server", accent: "loss" as const };

  it("follows a chartable drop", () => {
    expect(resolveOverviewAccent("server", -20, true, false, held)).toBe("loss");
  });

  it("keeps the previous accent while the same server loads another range", () => {
    expect(resolveOverviewAccent("server", null, false, true, held)).toBe("loss");
  });

  it("does not carry a loss onto a different server", () => {
    expect(resolveOverviewAccent("other", null, false, true, held)).toBe("gain");
  });

  it("falls back to a gain when history is unavailable", () => {
    expect(resolveOverviewAccent("server", null, false, false, held)).toBe("gain");
  });
});
