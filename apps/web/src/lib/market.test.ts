import { describe, expect, it } from "vitest";
import {
  DEFAULT_MARKET_CONFIG,
  createMarketPath,
  extendMarketPath,
  lineYAt,
  resolveMarketConfig,
  shiftMarketPath,
  trendSlope,
  trendY,
  type MarketPath,
  type MarketPoint,
} from "./market";

const HEIGHT = 900;
const WIDTH = 1440;

function at(points: MarketPoint[], index: number): MarketPoint {
  const point = points[index];
  if (!point) throw new Error(`missing point ${index}`);
  return point;
}

function mulberry32(seed: number): () => number {
  let state = seed;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function acf(values: number[], lag: number): number {
  const n = values.length;
  let mean = 0;
  for (const value of values) mean += value;
  mean /= n;
  let variance = 0;
  let crossed = 0;
  for (let i = 0; i < n; i += 1) {
    const delta = (values[i] ?? 0) - mean;
    variance += delta * delta;
    if (i >= lag) crossed += delta * ((values[i - lag] ?? 0) - mean);
  }
  return variance === 0 ? 0 : crossed / variance;
}

type Run = { dx: number; slope: number };

function runsOf(points: MarketPoint[], drift: number): Run[] {
  const runs: Run[] = [];
  for (let i = 1; i < points.length; i += 1) {
    const point = at(points, i);
    const previous = at(points, i - 1);
    const dx = point.x - previous.x;
    runs.push({ dx, slope: drift + (point.d - previous.d) / dx });
  }
  return runs;
}

function fitAngle(points: MarketPoint[]): number {
  const cfg = resolveMarketConfig();
  let n = 0;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  for (const point of points) {
    const y = trendY(point.x, WIDTH, HEIGHT, cfg) - point.d;
    n += 1;
    sx += point.x;
    sy += y;
    sxx += point.x * point.x;
    sxy += point.x * y;
  }
  const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
  return (Math.atan(-slope) * 180) / Math.PI;
}

function build(seed: number) {
  const path = createMarketPath(0, mulberry32(seed), undefined, HEIGHT);
  extendMarketPath(path, 200_000, HEIGHT);
  return path;
}

describe("market path", () => {
  it("builds an irregular path around a 30 degree trend", () => {
    const cfg = resolveMarketConfig();
    const band = cfg.maxDeviation * HEIGHT;
    const drift = trendSlope(cfg);

    for (const seed of [1, 7, 42, 99, 256, 2024]) {
      const path = build(seed);
      const points = path.points;
      const runs = runsOf(points, drift);
      expect(runs.length, `seed ${seed}`).toBeGreaterThan(800);

      let sumD = 0;
      for (let i = 1; i < points.length; i += 1) {
        const point = at(points, i);
        const previous = at(points, i - 1);
        expect(point.x).toBeGreaterThan(previous.x);
        expect(Math.abs(point.d)).toBeLessThanOrEqual(band + 1e-4);
        sumD += point.d;
      }
      expect(Math.abs(sumD / points.length) / band, `seed ${seed} mean`).toBeLessThan(0.4);
      expect(Math.abs(fitAngle(points) - cfg.trendAngleDeg), `seed ${seed} angle`).toBeLessThan(3);

      let shortN = 0;
      let longN = 0;
      let gradual = 0;
      let steep = 0;
      let flats = 0;
      let upLen = 0;
      let upN = 0;
      let downLen = 0;
      let downN = 0;
      for (const run of runs) {
        if (run.dx < 70) shortN += 1;
        if (run.dx > 300) longN += 1;
        if (Math.abs(run.slope) < 0.1) flats += 1;
        else if (Math.abs(run.slope) < 0.45) gradual += 1;
        if (Math.abs(run.slope) > 1.3) steep += 1;
        if (run.slope >= 0.1) {
          upLen += run.dx;
          upN += 1;
        } else if (run.slope <= -0.1) {
          downLen += run.dx;
          downN += 1;
        }
      }
      expect(shortN, `seed ${seed}`).toBeGreaterThan(80);
      expect(longN, `seed ${seed}`).toBeGreaterThan(40);
      expect(gradual, `seed ${seed}`).toBeGreaterThan(40);
      expect(steep, `seed ${seed}`).toBeGreaterThan(40);
      expect(flats / runs.length, `seed ${seed} flats`).toBeGreaterThan(0.03);
      expect(upN, `seed ${seed}`).toBeGreaterThan(100);
      expect(downN, `seed ${seed}`).toBeGreaterThan(80);
      expect(upLen / upN / (downLen / downN), `seed ${seed} length mix`).toBeGreaterThan(1.25);

      const dirs = runs.filter((run) => Math.abs(run.slope) >= 0.12).map((run) => Math.sign(run.slope));
      let same = 0;
      let streak = 1;
      let maxStreak = 1;
      for (let i = 1; i < dirs.length; i += 1) {
        if (dirs[i] === dirs[i - 1]) {
          same += 1;
          streak += 1;
          maxStreak = Math.max(maxStreak, streak);
        } else streak = 1;
      }
      const sameFrac = same / (dirs.length - 1);
      expect(sameFrac, `seed ${seed}`).toBeGreaterThan(0.25);
      expect(sameFrac, `seed ${seed}`).toBeLessThan(0.85);
      expect(maxStreak, `seed ${seed}`).toBeGreaterThanOrEqual(3);

      const lengths = runs.map((run) => run.dx);
      for (const lag of [1, 2, 3]) {
        expect(Math.abs(acf(lengths, lag)), `seed ${seed} length lag ${lag}`).toBeLessThan(0.3);
      }
      expect(acf(dirs, 1), `seed ${seed}`).toBeGreaterThan(-0.1);
      expect(acf(dirs, 1), `seed ${seed}`).toBeLessThan(0.55);
      expect(Math.abs(acf(dirs, 2)), `seed ${seed}`).toBeLessThan(0.3);
      expect(Math.abs(acf(dirs, 3)), `seed ${seed}`).toBeLessThan(0.3);

      const windows: number[] = [];
      let covered = 0;
      let absRise = 0;
      for (const run of runs) {
        covered += run.dx;
        absRise += Math.abs(run.slope) * run.dx;
        if (covered >= 8_000) {
          windows.push(absRise / covered);
          covered = 0;
          absRise = 0;
        }
      }
      const quiet = Math.min(...windows);
      const loud = Math.max(...windows);
      expect(loud / quiet, `seed ${seed} volatility`).toBeGreaterThan(1.45);
    }
  });

  it("keeps the path covering the viewport as it scrolls", () => {
    const path = createMarketPath(800, mulberry32(7), undefined, HEIGHT);
    expect(at(path.points, path.points.length - 1).x).toBeGreaterThanOrEqual(800);
    expect(at(path.points, 0).x).toBeLessThan(0);

    shiftMarketPath(path, 200);
    expect(at(path.points, 0).x).toBeLessThanOrEqual(0);
    expect(at(path.points, 1).x).toBeGreaterThanOrEqual(0);

    extendMarketPath(path, 800, HEIGHT);
    expect(at(path.points, path.points.length - 1).x).toBeGreaterThanOrEqual(800);

    for (let step = 0; step < 40; step += 1) {
      shiftMarketPath(path, 45);
      extendMarketPath(path, 800, HEIGHT);
      const points = path.points;
      expect(at(points, 0).x).toBeLessThanOrEqual(0);
      expect(at(points, points.length - 1).x).toBeGreaterThanOrEqual(800);
      for (let i = 1; i < points.length; i += 1) {
        expect(at(points, i).x).toBeGreaterThan(at(points, i - 1).x);
      }
    }
  });
});

describe("market config", () => {
  it("clamps partial input and fills defaults", () => {
    expect(resolveMarketConfig().trendAngleDeg).toBe(DEFAULT_MARKET_CONFIG.trendAngleDeg);
    expect(resolveMarketConfig({ trendAngleDeg: Number.NaN }).trendAngleDeg).toBe(30);
    expect(resolveMarketConfig({ trendAngleDeg: 0 }).trendAngleDeg).toBe(5);
    expect(resolveMarketConfig({ trendAngleDeg: 90 }).trendAngleDeg).toBe(75);
    expect(resolveMarketConfig({ speed: -3 }).speed).toBe(0);
    expect(resolveMarketConfig({ speed: 900 }).speed).toBe(400);
    expect(resolveMarketConfig({ anchorX: 2, anchorY: -1 })).toMatchObject({ anchorX: 1, anchorY: 0 });
    expect(resolveMarketConfig({ maxDeviation: 4 }).maxDeviation).toBe(0.85);
    expect(resolveMarketConfig({ maxDeviation: 0 }).maxDeviation).toBe(0.05);
    expect(resolveMarketConfig({ upBias: 5 }).upBias).toBe(0.4);
    expect(resolveMarketConfig({ upBias: -1 }).upBias).toBe(0);
    expect(resolveMarketConfig({ momentum: 4 }).momentum).toBe(0.9);
    expect(resolveMarketConfig({ flatChance: 3 }).flatChance).toBe(0.6);
    expect(resolveMarketConfig({ volatility: 0 }).volatility).toBe(0.25);
    expect(resolveMarketConfig({ volatility: 9 }).volatility).toBe(3);
    expect(resolveMarketConfig({ regimeLength: 0 }).regimeLength).toBe(2);
    expect(resolveMarketConfig({ regimeLength: 100 }).regimeLength).toBe(40);
    expect(resolveMarketConfig({ bandPull: -1 }).bandPull).toBe(0);
    expect(resolveMarketConfig({ bandPull: 2 }).bandPull).toBe(1);
    expect(resolveMarketConfig({ showTrendLine: true }).showTrendLine).toBe(true);

    const runs = resolveMarketConfig({ runLengthMin: 5000, runLengthMax: 2 });
    expect(runs.runLengthMin).toBeGreaterThanOrEqual(8);
    expect(runs.runLengthMax).toBeGreaterThanOrEqual(runs.runLengthMin);
    expect(runs.runLengthMax).toBeLessThanOrEqual(4000);
  });

  it("interpolates the drawn line between corners", () => {
    const cfg = resolveMarketConfig({ trendAngleDeg: 30, anchorX: 0.5, anchorY: 0.5 });
    const points: MarketPoint[] = [
      { x: 0, d: 0 },
      { x: 100, d: 40 },
      { x: 300, d: -20 },
    ];
    const path: MarketPath = {
      points,
      rng: () => 0,
      config: cfg,
      direction: 1,
      regime: "normal",
      regimeRunsLeft: 1,
      logVol: 0,
      height: HEIGHT,
    };
    const yOf = (point: MarketPoint) => trendY(point.x, WIDTH, HEIGHT, cfg) - point.d;
    const first = at(points, 0);
    const mid = at(points, 1);
    const last = at(points, 2);

    expect(lineYAt(path, 0, WIDTH, HEIGHT, cfg)).toBeCloseTo(yOf(first), 6);
    expect(lineYAt(path, 100, WIDTH, HEIGHT, cfg)).toBeCloseTo(yOf(mid), 6);
    expect(lineYAt(path, 50, WIDTH, HEIGHT, cfg)).toBeCloseTo((yOf(first) + yOf(mid)) / 2, 6);
    expect(lineYAt(path, 200, WIDTH, HEIGHT, cfg)).toBeCloseTo((yOf(mid) + yOf(last)) / 2, 6);
    expect(lineYAt(path, -40, WIDTH, HEIGHT, cfg)).toBeCloseTo(yOf(first), 6);
    expect(lineYAt(path, 800, WIDTH, HEIGHT, cfg)).toBeCloseTo(yOf(last), 6);
    expect(lineYAt({ ...path, points: [] }, 20, WIDTH, HEIGHT, cfg)).toBeCloseTo(trendY(20, WIDTH, HEIGHT, cfg), 6);
    expect(lineYAt({ ...path, points: [mid] }, 20, WIDTH, HEIGHT, cfg)).toBeCloseTo(yOf(mid), 6);
  });

  it("places the trend on a 30 degree climb through the anchor", () => {
    const cfg = resolveMarketConfig({ trendAngleDeg: 30, anchorX: 0.5, anchorY: 0.5 });
    const rise = trendY(0, 1000, 800, cfg) - trendY(1000, 1000, 800, cfg);
    expect(rise / 1000).toBeCloseTo(Math.tan((30 * Math.PI) / 180), 8);
    expect(trendSlope(cfg)).toBeCloseTo(Math.tan((30 * Math.PI) / 180), 8);
    expect(trendY(500, 1000, 800, cfg)).toBeCloseTo(400, 6);
    expect(trendY(1000, 1000, 800, cfg)).toBeLessThan(trendY(0, 1000, 800, cfg));
  });
});
