export type MarketPoint = { x: number; d: number };

/**
 * The green line is an invisible straight trend plus a signed deviation.
 * `d` is pixels above the trend. Positive `d` is a rally. Points are the
 * corners of straight runs; the trend itself is not stored on them.
 */
export type MarketConfig = {
  /** Long-run uptrend, degrees above the horizontal. */
  trendAngleDeg: number;
  /** Horizontal scroll in px/s. Vertical scroll is `speed * tan(trendAngleDeg)`. */
  speed: number;
  /** Viewport fraction the trend passes through. */
  anchorX: number;
  anchorY: number;
  /** Shortest and longest run, in px, before regime scaling. Drawn log-uniformly. */
  runLengthMin: number;
  runLengthMax: number;
  /** Added to a coin-flip when a run does not continue. 0 is balanced, higher favors rallies. */
  upBias: number;
  /** Chance a run keeps the previous direction, before the regime scale. */
  momentum: number;
  /** Chance of a sideways run, before the regime scale. */
  flatChance: number;
  /** Scales the steepness of every run. */
  volatility: number;
  /** Mean number of runs a regime lasts. */
  regimeLength: number;
  /** How hard the path is turned back once it leaves the free band around the trend. */
  bandPull: number;
  /** Half-width of the free band, as a fraction of viewport height. */
  maxDeviation: number;
  /** Draws the invisible trend. For tuning only. */
  showTrendLine: boolean;
};

const ANGLE_MIN = 5;
const ANGLE_MAX = 75;
const SPEED_MAX = 400;
const DEVIATION_MIN = 0.05;
const DEVIATION_MAX = 0.85;
const RUN_MIN_PX = 8;
const RUN_MAX_PX = 4000;

export const DEFAULT_MARKET_CONFIG: MarketConfig = {
  trendAngleDeg: 30,
  speed: 42,
  anchorX: 0.7,
  anchorY: 0.58,
  runLengthMin: 26,
  runLengthMax: 640,
  upBias: 0.17,
  momentum: 0.34,
  flatChance: 0.07,
  volatility: 1,
  regimeLength: 8,
  bandPull: 0.85,
  maxDeviation: 0.46,
  showTrendLine: false,
};

const MARGIN = 160;
const DEFAULT_HEIGHT = 900;
const MIN_RUN_PX = 12;
const DEAD_ZONE = 0.2;
/** Rises run longer than declines, so selloffs read as sharper. */
const UP_LENGTH = 1.28;
const DOWN_LENGTH = 0.6;
/** A single run may cross at most this fraction of the band, so steep moves stay short. */
const MAX_STEP = 0.5;
/** Added to rallies so the long-run average stays on the trend angle. Declines are left intact. */
const SLOPE_LIFT = 0.16;

const SLOPE_BANDS: readonly (readonly [number, number])[] = [
  [0.12, 0.42],
  [0.42, 1.05],
  [1.05, 2.4],
];

type Regime = "consolidation" | "normal" | "volatile";

type Profile = {
  lengthScale: number;
  momentumScale: number;
  flatMul: number;
  rise: readonly [number, number, number];
  fall: readonly [number, number, number];
};

const PROFILES: Record<Regime, Profile> = {
  consolidation: {
    lengthScale: 0.78,
    momentumScale: 0.75,
    flatMul: 2.6,
    rise: [0.6, 0.34, 0.06],
    fall: [0.7, 0.26, 0.04],
  },
  normal: {
    lengthScale: 1,
    momentumScale: 1,
    flatMul: 1,
    rise: [0.32, 0.4, 0.28],
    fall: [0.48, 0.34, 0.18],
  },
  volatile: {
    lengthScale: 0.88,
    momentumScale: 1.25,
    flatMul: 0.35,
    rise: [0.1, 0.32, 0.58],
    fall: [0.08, 0.24, 0.68],
  },
};

const REGIME_NEXT: Record<Regime, readonly [number, number, number]> = {
  consolidation: [0.22, 0.53, 0.25],
  normal: [0.32, 0.38, 0.3],
  volatile: [0.24, 0.46, 0.3],
};

const REGIMES: readonly Regime[] = ["consolidation", "normal", "volatile"];

export type MarketPath = {
  points: MarketPoint[];
  rng: () => number;
  config: MarketConfig;
  direction: 1 | -1;
  regime: Regime;
  regimeRunsLeft: number;
  logVol: number;
  height: number;
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function num(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function resolveMarketConfig(partial?: Partial<MarketConfig>): MarketConfig {
  const defaults = DEFAULT_MARKET_CONFIG;
  const trendAngleDeg = clamp(num(partial?.trendAngleDeg, defaults.trendAngleDeg), ANGLE_MIN, ANGLE_MAX);
  const speed = clamp(num(partial?.speed, defaults.speed), 0, SPEED_MAX);
  const anchorX = clamp(num(partial?.anchorX, defaults.anchorX), 0, 1);
  const anchorY = clamp(num(partial?.anchorY, defaults.anchorY), 0, 1);
  const maxDeviation = clamp(num(partial?.maxDeviation, defaults.maxDeviation), DEVIATION_MIN, DEVIATION_MAX);

  const runLengthMin = clamp(num(partial?.runLengthMin, defaults.runLengthMin), RUN_MIN_PX, RUN_MAX_PX);
  let runLengthMax = clamp(num(partial?.runLengthMax, defaults.runLengthMax), RUN_MIN_PX, RUN_MAX_PX);
  if (runLengthMax < runLengthMin) runLengthMax = runLengthMin;

  const upBias = clamp(num(partial?.upBias, defaults.upBias), 0, 0.4);
  const momentum = clamp(num(partial?.momentum, defaults.momentum), 0, 0.9);
  const flatChance = clamp(num(partial?.flatChance, defaults.flatChance), 0, 0.6);
  const volatility = clamp(num(partial?.volatility, defaults.volatility), 0.25, 3);
  const regimeLength = clamp(num(partial?.regimeLength, defaults.regimeLength), 2, 40);
  const bandPull = clamp(num(partial?.bandPull, defaults.bandPull), 0, 1);
  const showTrendLine =
    typeof partial?.showTrendLine === "boolean" ? partial.showTrendLine : defaults.showTrendLine;

  return {
    trendAngleDeg,
    speed,
    anchorX,
    anchorY,
    runLengthMin,
    runLengthMax,
    upBias,
    momentum,
    flatChance,
    volatility,
    regimeLength,
    bandPull,
    maxDeviation,
    showTrendLine,
  };
}

/** Rise over run. Canvas y grows downward, so screen y falls as x grows. */
export function trendSlope(config: MarketConfig): number {
  return Math.tan((config.trendAngleDeg * Math.PI) / 180);
}

/** Screen y of the invisible trend at horizontal pixel `x`. */
export function trendY(x: number, width: number, height: number, config: MarketConfig): number {
  const anchorX = config.anchorX * width;
  const anchorY = config.anchorY * height;
  return anchorY - (x - anchorX) * trendSlope(config);
}

/** Screen y of the drawn line at horizontal pixel `x`, interpolated between corners. */
export function lineYAt(
  path: MarketPath,
  x: number,
  width: number,
  height: number,
  config: MarketConfig,
): number {
  const points = path.points;
  const yOf = (point: MarketPoint) => trendY(point.x, width, height, config) - point.d;
  const first = points[0];
  if (!first) return trendY(x, width, height, config);
  if (points.length === 1 || x <= first.x) return yOf(first);
  const last = points[points.length - 1] ?? first;
  if (x >= last.x) return yOf(last);

  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    const midPoint = points[mid];
    if (!midPoint || midPoint.x <= x) lo = mid;
    else hi = mid;
  }
  const left = points[lo] ?? first;
  const right = points[hi] ?? last;
  const span = right.x - left.x;
  if (span === 0) return yOf(left);
  const t = (x - left.x) / span;
  return yOf(left) + (yOf(right) - yOf(left)) * t;
}

function lastPoint(path: MarketPath): MarketPoint {
  const point = path.points[path.points.length - 1];
  if (!point) throw new Error("empty market path");
  return point;
}

function bandLimit(path: MarketPath): number {
  const height = path.height > 1 ? path.height : DEFAULT_HEIGHT;
  return Math.max(48, path.config.maxDeviation * height);
}

/** Positive when the line is high and the next run should prefer down. Zero inside the dead zone. */
function bandPressure(d: number, band: number): number {
  const dead = DEAD_ZONE * band;
  const past = Math.abs(d) - dead;
  if (past <= 0) return 0;
  return Math.sign(d) * clamp(past / (band - dead), 0, 1);
}

function pickIndex(rng: () => number, weights: readonly number[]): number {
  let total = 0;
  for (const weight of weights) total += weight;
  let cursor = rng() * total;
  for (let i = 0; i < weights.length; i += 1) {
    cursor -= weights[i] ?? 0;
    if (cursor <= 0) return i;
  }
  return weights.length - 1;
}

function logUniform(rng: () => number, min: number, max: number): number {
  const lo = Math.log(Math.max(min, 1e-6));
  const hi = Math.log(Math.max(max, min + 1e-6));
  return Math.exp(lo + rng() * (hi - lo));
}

function regimeDuration(mean: number, rng: () => number): number {
  const u = Math.min(rng(), 0.999);
  return Math.max(2, Math.round(-mean * Math.log(1 - u)));
}

function advanceRegime(path: MarketPath): void {
  path.regimeRunsLeft -= 1;
  if (path.regimeRunsLeft > 0) return;
  const next = REGIMES[pickIndex(path.rng, REGIME_NEXT[path.regime])] ?? "normal";
  path.regime = next;
  path.regimeRunsLeft = regimeDuration(path.config.regimeLength, path.rng);
}

function advanceVol(path: MarketPath): number {
  const shock = (path.rng() - 0.5) * 0.42;
  path.logVol = clamp(0.97 * path.logVol + shock, -0.75, 0.9);
  return Math.exp(path.logVol) * path.config.volatility;
}

function sampleSlope(rng: () => number, weights: readonly number[], vol: number): number {
  const index = pickIndex(rng, weights);
  const band = SLOPE_BANDS[index] ?? ([0.42, 1.05] as const);
  const mag = (band[0] + rng() * (band[1] - band[0])) * vol;
  return clamp(mag, 0.04, 3.6);
}

function pushRun(path: MarketPath): void {
  const last = lastPoint(path);
  const cfg = path.config;
  advanceRegime(path);
  const vol = advanceVol(path);
  const profile = PROFILES[path.regime];
  const band = bandLimit(path);
  const pressure = bandPressure(last.d, band);

  const flatP = clamp(cfg.flatChance * profile.flatMul, 0, 0.55);
  const isFlat = path.rng() < flatP;

  let continueP = clamp(cfg.momentum * profile.momentumScale, 0, 0.88);
  if (pressure !== 0 && path.direction === Math.sign(pressure)) {
    continueP *= 1 - cfg.bandPull * Math.abs(pressure);
  }
  if (Math.abs(pressure) > 0.55) continueP *= 0.3;
  let dir = path.direction;
  if (path.rng() >= continueP) {
    const up = clamp(0.5 + cfg.upBias - cfg.bandPull * pressure * 0.65, 0.06, 0.94);
    dir = path.rng() < up ? 1 : -1;
  }

  let screenSlope = (path.rng() * 2 - 1) * 0.07;
  if (!isFlat) {
    const weights = dir > 0 ? profile.rise : profile.fall;
    const mag = sampleSlope(path.rng, weights, vol);
    screenSlope = dir > 0 ? mag + SLOPE_LIFT : -mag;
  }

  let length = logUniform(path.rng, cfg.runLengthMin, cfg.runLengthMax) * profile.lengthScale;
  if (!isFlat) length *= dir > 0 ? UP_LENGTH : DOWN_LENGTH;
  else length *= 0.9;
  if (!isFlat && pressure !== 0 && dir === Math.sign(pressure)) {
    length *= 1 - 0.55 * cfg.bandPull * Math.abs(pressure);
  }
  length = clamp(length, MIN_RUN_PX, cfg.runLengthMax * profile.lengthScale * UP_LENGTH);

  const drift = trendSlope(cfg);
  const perPx = screenSlope - drift;
  if (Math.abs(perPx) > 1e-4 && Math.abs(perPx * length) > band * MAX_STEP) {
    length = Math.max(MIN_RUN_PX, (band * MAX_STEP) / Math.abs(perPx));
  }
  let nextD = last.d + perPx * length;
  if (nextD > band || nextD < -band) {
    const bound = nextD > band ? band : -band;
    const room = bound - last.d;
    const fit = Math.abs(perPx) > 1e-4 ? room / perPx : -1;
    if (fit >= MIN_RUN_PX) {
      length = fit;
      nextD = bound;
    } else {
      const inward: 1 | -1 = last.d >= 0 ? -1 : 1;
      screenSlope = inward * clamp(Math.abs(screenSlope), 0.35, 2.2);
      length = clamp(Math.max(length, MIN_RUN_PX), MIN_RUN_PX, 140);
      nextD = clamp(last.d + (screenSlope - drift) * length, -band, band);
    }
  }

  path.points.push({ x: last.x + length, d: nextD });
  if (!isFlat) path.direction = dir;
}

export function createMarketPath(
  width: number,
  rng: () => number = Math.random,
  config?: Partial<MarketConfig>,
  height?: number,
): MarketPath {
  const resolved = resolveMarketConfig(config);
  const regime = REGIMES[Math.floor(rng() * REGIMES.length)] ?? "normal";
  const path: MarketPath = {
    points: [{ x: -MARGIN, d: 0 }],
    rng,
    config: resolved,
    direction: rng() < 0.5 ? 1 : -1,
    regime,
    regimeRunsLeft: regimeDuration(resolved.regimeLength, rng),
    logVol: 0,
    height: height && height > 1 ? height : DEFAULT_HEIGHT,
  };
  extendMarketPath(path, width, path.height);
  return path;
}

export function extendMarketPath(path: MarketPath, rightEdge: number, height?: number): void {
  if (typeof height === "number" && height > 1) path.height = height;
  const edge = rightEdge + MARGIN;
  let end = path.points[path.points.length - 1];
  let guard = 0;
  while (end && end.x < edge) {
    pushRun(path);
    end = path.points[path.points.length - 1];
    guard += 1;
    if (guard > 200_000) break;
  }
}

export function shiftMarketPath(path: MarketPath, dx: number, leftEdge = 0): void {
  if (dx <= 0) return;
  for (const point of path.points) point.x -= dx;
  let drop = 0;
  while (drop < path.points.length - 1) {
    const next = path.points[drop + 1];
    if (!next || next.x >= leftEdge) break;
    drop += 1;
  }
  if (drop > 0) path.points.splice(0, drop);
}
