export const GAIN_COLOR = "#98F87D";
export const LOSS_COLOR = "#FF82A3";
export const TICKER_INK = "#ffffff";

export type TickerSpec = {
  symbol: string;
  /** Fixed change. Omitted entries are rolled from -100 to 100 each time they spawn. */
  pct?: number;
};

export const TICKERS: readonly TickerSpec[] = [
  { symbol: "COPE" },
  { symbol: "MOGD" },
  { symbol: "RUG", pct: -99.99 },
  { symbol: "LMAO" },
  { symbol: "SLOP" },
  { symbol: "GMOD" },
  { symbol: "WAGE", pct: -20.27 },
  { symbol: "SMH" },
  { symbol: "GOON" },
  { symbol: "YAP" },
  { symbol: "SEX", pct: 69.69 },
  { symbol: "SIMP" },
  { symbol: "MUTE" },
  { symbol: "RIZZ" },
  { symbol: "WEED", pct: 420.69 },
  { symbol: "EGRL" },
  { symbol: "GANG" },
  { symbol: "CRNG" },
  { symbol: "SCAM" },
  { symbol: "SKIB" },
  { symbol: "FYOU" },
  { symbol: "MODS" },
  { symbol: "GARY" },
  { symbol: "PUMP", pct: 30.12 },
  { symbol: "DUMP", pct: -10.10 },
  { symbol: "MEOW" },
  { symbol: "LURK" },
];

export type FormattedTicker = {
  label: string;
  change: string;
  color: string;
};

export type TickerCursor = { index: number };

function cents(pct: number): number {
  const rounded = Math.round(pct * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** Uniform roll across [-100, 100], rounded to cents. `rng` returns a value in [0, 1]. */
export function rollPct(rng: () => number): number {
  const rolled = rng() * 200 - 100;
  return Math.min(100, Math.max(-100, cents(rolled)));
}

export function resolvePct(spec: TickerSpec, rng: () => number): number {
  if (typeof spec.pct === "number" && Number.isFinite(spec.pct)) return cents(spec.pct);
  return rollPct(rng);
}

export function formatTicker(symbol: string, pct: number): FormattedTicker {
  const value = cents(pct);
  const negative = value < 0;
  return {
    label: symbol.startsWith("$") ? symbol : `$${symbol}`,
    change: `${negative ? "-" : "+"}${Math.abs(value).toFixed(2)}%`,
    color: negative ? LOSS_COLOR : GAIN_COLOR,
  };
}

export function createTickerCursor(): TickerCursor {
  return { index: 0 };
}

/** Next ticker in order, wrapping to the start. Missing percentages are rolled again each visit. */
export function nextTicker(
  specs: readonly TickerSpec[],
  cursor: TickerCursor,
  rng: () => number = Math.random,
): FormattedTicker {
  if (specs.length === 0) throw new Error("empty ticker list");
  const index = ((cursor.index % specs.length) + specs.length) % specs.length;
  cursor.index = index + 1;
  const spec = specs[index];
  if (!spec) throw new Error("empty ticker list");
  return formatTicker(spec.symbol, resolvePct(spec, rng));
}
