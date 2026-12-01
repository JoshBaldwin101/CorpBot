import { describe, expect, it } from "vitest";
import { PAD_X, nearestPoint, plotSeries, pointerToPoint } from "./chart.js";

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

  it("holds a value flat, then climbs vertically", () => {
    const series = [
      { at: "2026-11-17T00:00:00.000Z", value: 8 },
      { at: "2026-11-17T15:00:00.000Z", value: 20 },
    ];
    const plot = plotSeries(series, 640, 260, "stepped");
    const linear = plotSeries(series, 640, 260, "linear");
    const start = plot?.points[0];
    const end = plot?.points[1];
    expect(start && end && plot?.d).toBe(`M ${start?.x} ${start?.y} H ${end?.x} V ${end?.y}`);
    expect(plot?.d).not.toMatch(/ L /);
    expect(start && end && end.x !== start.x && end.y < start.y).toBe(true);
    expect(plot?.points).toEqual(linear?.points);
  });

  it("steps through later points without diagonals", () => {
    const plot = plotSeries(
      [
        { at: "2026-11-17T00:00:00.000Z", value: 8 },
        { at: "2026-11-17T08:00:00.000Z", value: 20 },
        { at: "2026-11-17T16:00:00.000Z", value: 12 },
      ],
      640,
      260,
      "stepped",
    );
    expect(plot?.d.startsWith("M ")).toBe(true);
    expect(plot?.d.match(/ H /g)).toHaveLength(2);
    expect(plot?.d.match(/ V /g)).toHaveLength(2);
    expect(plot?.d).not.toMatch(/ L /);
    const last = plot?.points[2];
    expect(last && plot?.d.endsWith(`H ${last.x} V ${last.y}`)).toBe(true);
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
    const stepped = plotSeries(
      [
        { at: "2026-11-17T15:00:00.000Z", value: 10 },
        { at: "2026-11-17T15:00:00.000Z", value: 10 },
      ],
      100,
      40,
      "stepped",
    );
    expect(stepped?.d).toBe(plot?.d);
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

describe("pointer hit testing", () => {
  const viewW = 640;
  const rectLeft = 200;
  const rectWidth = 800;
  const plot = plotSeries(
    [
      { at: "2026-11-17T00:00:00.000Z", value: 1 },
      { at: "2026-11-17T10:00:00.000Z", value: 3 },
      { at: "2026-11-17T18:00:00.000Z", value: 2 },
    ],
    viewW,
    260,
  );
  const points = plot?.points ?? [];
  const at = (viewX: number) => rectLeft + (viewX / viewW) * rectWidth;

  it("clears 30px outside the plot and just outside either padded edge", () => {
    expect(pointerToPoint(points, rectLeft - 30, rectLeft, rectWidth, viewW)).toBeNull();
    expect(pointerToPoint(points, rectLeft + rectWidth + 30, rectLeft, rectWidth, viewW)).toBeNull();
    expect(pointerToPoint(points, at(PAD_X) - 0.01, rectLeft, rectWidth, viewW)).toBeNull();
    expect(pointerToPoint(points, at(viewW - PAD_X) + 0.01, rectLeft, rectWidth, viewW)).toBeNull();
  });

  it("selects the end point just inside each padded edge", () => {
    expect(points[0]?.x).toBe(PAD_X);
    expect(points[points.length - 1]?.x).toBe(viewW - PAD_X);
    expect(pointerToPoint(points, at(PAD_X), rectLeft, rectWidth, viewW)).toBe(0);
    expect(pointerToPoint(points, at(viewW - PAD_X), rectLeft, rectWidth, viewW)).toBe(points.length - 1);
    expect(pointerToPoint(points, at(PAD_X - 1e-6), rectLeft, rectWidth, viewW)).toBe(0);
    expect(pointerToPoint(points, at(viewW - PAD_X + 1e-6), rectLeft, rectWidth, viewW)).toBe(points.length - 1);
  });

  it("selects the horizontally closest point across uneven gaps", () => {
    const [first, middle, last] = points;
    const midFirst = ((first?.x ?? 0) + (middle?.x ?? 0)) / 2;
    const midLast = ((middle?.x ?? 0) + (last?.x ?? 0)) / 2;
    expect(midFirst - (first?.x ?? 0)).not.toBe(midLast - (middle?.x ?? 0));
    expect(pointerToPoint(points, at(midFirst - 0.01), rectLeft, rectWidth, viewW)).toBe(0);
    expect(pointerToPoint(points, at(midFirst + 0.01), rectLeft, rectWidth, viewW)).toBe(1);
    expect(pointerToPoint(points, at(midLast - 0.01), rectLeft, rectWidth, viewW)).toBe(1);
    expect(pointerToPoint(points, at(midLast + 0.01), rectLeft, rectWidth, viewW)).toBe(2);
  });

  it("returns null when the plot has no width", () => {
    expect(pointerToPoint(points, rectLeft, rectLeft, 0, viewW)).toBeNull();
  });

  it("clears outside the padded line when every point shares one timestamp", () => {
    const flat = plotSeries(
      [
        { at: "2026-11-17T15:00:00.000Z", value: 10 },
        { at: "2026-11-17T15:00:00.000Z", value: 10 },
      ],
      viewW,
      260,
    );
    const flatPoints = flat?.points ?? [];
    expect(flatPoints.every((point) => point.x === viewW / 2)).toBe(true);
    expect(pointerToPoint(flatPoints, at(viewW / 2), rectLeft, rectWidth, viewW)).toBe(0);
    expect(pointerToPoint(flatPoints, at(PAD_X), rectLeft, rectWidth, viewW)).toBe(0);
    expect(pointerToPoint(flatPoints, at(viewW - PAD_X), rectLeft, rectWidth, viewW)).toBe(0);
    expect(pointerToPoint(flatPoints, at(PAD_X) - 0.01, rectLeft, rectWidth, viewW)).toBeNull();
    expect(pointerToPoint(flatPoints, at(viewW - PAD_X) + 0.01, rectLeft, rectWidth, viewW)).toBeNull();
  });
});