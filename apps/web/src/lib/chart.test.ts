import { describe, expect, it } from "vitest";
import { nearestPoint, plotSeries } from "./chart.js";

describe("balance chart geometry", () => {
  it("draws a straight segment between two values, with a gain moving up", () => {
    const plot = plotSeries(
      [
        { at: "2026-11-17T00:00:00.000Z", value: 25 },
        { at: "2026-11-17T15:00:00.000Z", value: 40 },
      ],
      640,
      260,
    );
    const start = plot?.points[0];
    const end = plot?.points[1];
    expect(start && end && plot?.d).toBe(`M ${start?.x} ${start?.y} L ${end?.x} ${end?.y}`);
    expect(plot?.d).not.toMatch(/[HV]/);
    expect(start && end && end.x !== start.x && end.y < start.y).toBe(true);
  });

  it("draws a flat line when the period does not move", () => {
    const plot = plotSeries(
      [
        { at: "2026-11-17T15:00:00.000Z", value: 10 },
        { at: "2026-11-17T15:00:00.000Z", value: 10 },
      ],
      100,
      40,
    );
    expect(plot?.d).toContain("H");
    expect(plot?.d).not.toContain("V");
    expect(plot?.points).toHaveLength(2);
  });

  it("picks the nearest inspected point", () => {
    const plot = plotSeries(
      [
        { at: "2026-11-17T00:00:00.000Z", value: 1 },
        { at: "2026-11-17T12:00:00.000Z", value: 2 },
      ],
      100,
      40,
    );
    expect(plot && nearestPoint(plot.points, 0)).toBe(0);
    expect(plot && nearestPoint(plot.points, 100)).toBe(1);
  });
});