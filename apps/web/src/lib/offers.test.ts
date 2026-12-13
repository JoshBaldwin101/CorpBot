import { describe, expect, it } from "vitest";
import { formatTimeRemaining } from "./offers.js";

const now = Date.parse("2026-12-12T12:00:00.000Z");

describe("time remaining on a job offer", () => {
  it("counts down by day, hour, and minute", () => {
    expect(formatTimeRemaining("2026-12-19T11:00:00.000Z", now)).toBe("6d 23h left");
    expect(formatTimeRemaining("2026-12-13T12:00:00.000Z", now)).toBe("1d left");
    expect(formatTimeRemaining("2026-12-12T16:12:00.000Z", now)).toBe("4h 12m left");
    expect(formatTimeRemaining("2026-12-12T14:00:00.000Z", now)).toBe("2h left");
    expect(formatTimeRemaining("2026-12-12T12:07:00.000Z", now)).toBe("7m left");
    expect(formatTimeRemaining("2026-12-12T12:00:30.000Z", now)).toBe("Under a minute left");
    expect(formatTimeRemaining("2026-12-12T12:00:00.000Z", now)).toBe("Expired");
    expect(formatTimeRemaining("not-a-date", now)).toBe("Expired");
  });
});
