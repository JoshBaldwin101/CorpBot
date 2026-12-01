export type SeriesPoint = { at: string; value: number };
export type PlottedPoint = SeriesPoint & { x: number; y: number };
export type ChartInterpolation = "linear" | "stepped";

export const PAD_X = 2;
const PAD_Y = 12;

export function plotSeries(
  points: SeriesPoint[],
  width: number,
  height: number,
  interpolation: ChartInterpolation = "linear",
): { d: string; baselineY: number; points: PlottedPoint[] } | null {
  if (points.length === 0 || width <= 0 || height <= 0) return null;
  const times = points.map((point) => Date.parse(point.at));
  const values = points.map((point) => point.value);
  const minT = Math.min(...times);
  const maxT = Math.max(...times);
  const minV = Math.min(...values);
  const maxV = Math.max(...values);
  const spanT = maxT - minT;
  const spanV = maxV - minV;
  const xAt = (time: number) => (spanT > 0 ? PAD_X + ((time - minT) / spanT) * (width - PAD_X * 2) : PAD_X);
  const yAt = (value: number) => (spanV > 0 ? PAD_Y + (1 - (value - minV) / spanV) * (height - PAD_Y * 2) : height / 2);
  if (spanT <= 0) {
    const y = yAt(points[points.length - 1]?.value ?? 0);
    return {
      d: `M ${PAD_X} ${y} H ${width - PAD_X}`,
      baselineY: y,
      points: points.map((point) => ({ ...point, x: width / 2, y })),
    };
  }
  const plotted = points.map((point, index) => ({ ...point, x: xAt(times[index] ?? minT), y: yAt(point.value) }));
  const first = plotted[0];
  if (!first) return null;
  let d = `M ${first.x} ${first.y}`;
  for (const point of plotted.slice(1)) {
    d += interpolation === "stepped" ? ` H ${point.x} V ${point.y}` : ` L ${point.x} ${point.y}`;
  }
  return { d, baselineY: first.y, points: plotted };
}

export function nearestPoint(points: PlottedPoint[], x: number): number {
  let best = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  points.forEach((point, index) => {
    const distance = Math.abs(point.x - x);
    if (distance < bestDistance) {
      best = index;
      bestDistance = distance;
    }
  });
  return best;
}

export function pointerToPoint(
  points: PlottedPoint[],
  clientX: number,
  rectLeft: number,
  rectWidth: number,
  viewW: number,
): number | null {
  if (rectWidth === 0) return null;
  const x = ((clientX - rectLeft) / rectWidth) * viewW;
  // The rendered endpoint can land a few ulps outside the padded edge.
  const slop = 1e-3;
  if (x < PAD_X - slop || x > viewW - PAD_X + slop) return null;
  return nearestPoint(points, x);
}
