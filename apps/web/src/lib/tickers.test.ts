import { describe, expect, it } from "vitest";
import {
  GAIN_COLOR,
  LOSS_COLOR,
  TICKERS,
  createTickerCursor,
  formatTicker,
  nextTicker,
  resolvePct,
  rollPct,
  type TickerSpec,
} from "./tickers";

describe("formatTicker", () => {
  it("prints a signed change and keeps the symbol white-ready", () => {
    expect(formatTicker("COPE", 12.87)).toEqual({
      label: "$COPE",
      change: "+12.87%",
      color: GAIN_COLOR,
    });
    expect(formatTicker("RUG", -99.99)).toEqual({
      label: "$RUG",
      change: "-99.99%",
      color: LOSS_COLOR,
    });
    expect(formatTicker("SEX", 69.69).change).toBe("+69.69%");
    expect(formatTicker("WAGE", -20.27).change).toBe("-20.27%");
  });

  it("treats zero as a gain and never prints -0", () => {
    for (const pct of [0, -0, -0.001, 0.001]) {
      const formatted = formatTicker("FLAT", pct);
      expect(formatted.change).toBe("+0.00%");
      expect(formatted.change.startsWith("-")).toBe(false);
      expect(formatted.color).toBe(GAIN_COLOR);
    }
  });

  it("uses the ticker colors", () => {
    expect(GAIN_COLOR).toBe("#98F87D");
    expect(LOSS_COLOR).toBe("#FF82A3");
    expect(formatTicker("UP", 0.01).color).toBe("#98F87D");
    expect(formatTicker("DOWN", -0.01).color).toBe("#FF82A3");
  });
});

describe("rollPct", () => {
  it("stays inside -100 to 100 for any rng output", () => {
    for (let step = 0; step <= 20; step += 1) {
      const pct = rollPct(() => step / 20);
      expect(pct).toBeGreaterThanOrEqual(-100);
      expect(pct).toBeLessThanOrEqual(100);
    }
    expect(rollPct(() => 0)).toBe(-100);
    expect(rollPct(() => 1)).toBe(100);
    expect(rollPct(() => 0.5)).toBe(0);
  });

  it("keeps a fixed percentage and rerolls a missing one", () => {
    const fixed: TickerSpec = { symbol: "RUG", pct: -99.99 };
    const open: TickerSpec = { symbol: "COPE" };
    expect(resolvePct(fixed, () => 0)).toBe(-99.99);
    expect(resolvePct(fixed, () => 1)).toBe(-99.99);
    expect(resolvePct(open, () => 0)).toBe(-100);
    expect(resolvePct(open, () => 1)).toBe(100);
    expect(resolvePct({ symbol: "NOPE", pct: Number.NaN }, () => 0.5)).toBe(0);
  });
});

describe("nextTicker", () => {
  it("plays the list in order and wraps", () => {
    const cursor = createTickerCursor();
    let call = 0;
    const rng = () => {
      call += 1;
      return call % 2 === 0 ? 0.25 : 0.9;
    };
    const seen: string[] = [];
    for (let i = 0; i < TICKERS.length + 1; i += 1) {
      seen.push(nextTicker(TICKERS, cursor, rng).label);
    }
    expect(seen).toEqual(["$COPE", "$SCAM", "$RUG", "$SEX", "$WAGE", "$SIMP", "$COPE"]);
  });

  it("keeps paired percentages and rerolls the others on each visit", () => {
    const cursor = createTickerCursor();
    let call = 0;
    const rng = () => {
      call += 1;
      return call % 2 === 0 ? 0.25 : 0.9;
    };

    expect(nextTicker(TICKERS, cursor, rng)).toEqual({
      label: "$COPE",
      change: "+80.00%",
      color: GAIN_COLOR,
    });
    expect(nextTicker(TICKERS, cursor, rng)).toEqual({
      label: "$SCAM",
      change: "-50.00%",
      color: LOSS_COLOR,
    });
    expect(nextTicker(TICKERS, cursor, rng)).toEqual({
      label: "$RUG",
      change: "-99.99%",
      color: LOSS_COLOR,
    });
    expect(nextTicker(TICKERS, cursor, rng)).toEqual({
      label: "$SEX",
      change: "+69.69%",
      color: GAIN_COLOR,
    });
    expect(nextTicker(TICKERS, cursor, rng)).toEqual({
      label: "$WAGE",
      change: "-20.27%",
      color: LOSS_COLOR,
    });
    expect(nextTicker(TICKERS, cursor, rng)).toEqual({
      label: "$SIMP",
      change: "+80.00%",
      color: GAIN_COLOR,
    });
    expect(nextTicker(TICKERS, cursor, rng).change).toBe("-50.00%");
  });
});
