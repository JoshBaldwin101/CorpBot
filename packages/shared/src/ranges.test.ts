import { describe, expect, it } from "vitest";
import { boundStepPoints } from "./breakdown.js";
import { formatChartTime, isOverviewRange, rangeWindow } from "./ranges.js";

describe("overview ranges", () => {
  const asOf = new Date("2026-03-31T15:04:05.000Z");

  it("uses the UTC calendar day for 1D", () => {
    const window = rangeWindow("1D", asOf);
    expect(window.start).toBe("2026-03-31T00:00:00.000Z");
    expect(window.end).toBe("2026-03-31T15:04:05.000Z");
    expect(window.label).toBe("Today's change");
    expect(window.detail).toBe("UTC day");
    expect(isOverviewRange("1D")).toBe(true);
    expect(isOverviewRange("2D")).toBe(false);
  });

  it("clamps a calendar month and year back onto a real day", () => {
    expect(rangeWindow("1M", asOf).start).toBe("2026-02-28T15:04:05.000Z");
    expect(rangeWindow("1M", new Date("2024-03-31T08:00:00.000Z")).start).toBe("2024-02-29T08:00:00.000Z");
    expect(rangeWindow("1Y", new Date("2024-02-29T08:00:00.000Z")).start).toBe("2023-02-28T08:00:00.000Z");
    expect(rangeWindow("1W", asOf).start).toBe("2026-03-24T15:04:05.000Z");
    expect(rangeWindow("ALL", asOf).start).toBeNull();
    expect(rangeWindow("ALL", asOf).label).toBe("All-time change");
  });

  it("labels chart instants in UTC", () => {
    expect(formatChartTime("2026-11-17T15:04:00.000Z")).toBe("Nov 17, 2026, 3:04 PM UTC");
    expect(formatChartTime("2026-11-17T15:04:00.000Z", "24h")).toBe("Nov 17, 2026, 15:04 UTC");
    expect(formatChartTime("2026-11-17T00:00:00.000Z")).toBe("Nov 17, 2026, 12:00 AM UTC");
    expect(formatChartTime("2026-11-17T00:05:00.000Z")).toBe("Nov 17, 2026, 12:05 AM UTC");
    expect(formatChartTime("2026-11-17T12:00:00.000Z")).toBe("Nov 17, 2026, 12:00 PM UTC");
    expect(formatChartTime("2026-11-17T12:30:00.000Z", "24h")).toBe("Nov 17, 2026, 12:30 UTC");
    expect(formatChartTime("not-a-date")).toBe("not-a-date");
  });

  it("keeps the opening and closing points when a series is bounded", () => {
    const points = Array.from({ length: 500 }, (_, index) => ({
      at: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
      value: index,
    }));
    const bounded = boundStepPoints(points, 12);
    expect(bounded.length).toBeLessThanOrEqual(12);
    expect(bounded[0]).toEqual(points[0]);
    expect(bounded[bounded.length - 1]).toEqual(points[points.length - 1]);
    expect(boundStepPoints([{ at: points[0]?.at ?? "", value: 4 }], 12)).toHaveLength(1);
  });
});
