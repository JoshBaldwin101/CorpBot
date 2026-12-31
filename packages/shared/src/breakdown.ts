export const CASH_MOVEMENTS = [
  { key: "wages", label: "Wages earned" },
  { key: "payroll", label: "Payroll" },
  { key: "received", label: "Payments received" },
  { key: "sent", label: "Payments sent" },
  { key: "deposits", label: "Deposits to corporations" },
  { key: "founding", label: "Incorporation" },
  { key: "company_payments", label: "Payments from corporations" },
  { key: "share_trades", label: "Share trades" },
  { key: "cargo", label: "Cargo runs" },
  { key: "other", label: "Other activity" },
] as const;

export type CashMovementKey = (typeof CASH_MOVEMENTS)[number]["key"];

export function cashMovementKey(operation: string, delta: number): CashMovementKey {
  if (operation === "work" && delta > 0) return "wages";
  if (operation === "payroll" && delta > 0) return "payroll";
  if (operation === "transfer" && delta > 0) return "received";
  if (operation === "transfer" && delta < 0) return "sent";
  if (operation === "company_deposit" && delta < 0) return "deposits";
  if (operation === "corporation_founding" && delta < 0) return "founding";
  if (operation === "company_pay" && delta > 0) return "company_payments";
  if (operation === "share_trade") return "share_trades";
  if (operation === "cargo_payout" || operation === "cargo_reversal") return "cargo";
  return "other";
}

export function cashMovementLabel(key: string): string {
  return CASH_MOVEMENTS.find((movement) => movement.key === key)?.label ?? "Other activity";
}

export const MAX_SERIES_POINTS = 400;

export function boundStepPoints<T extends { at: string; value: number }>(points: T[], max = MAX_SERIES_POINTS): T[] {
  if (points.length <= max) return points;
  const first = points[0];
  const last = points[points.length - 1];
  if (!first || !last) return points;
  const buckets = max - 2;
  const start = Date.parse(first.at);
  const end = Date.parse(last.at);
  const span = end - start;
  if (!Number.isFinite(span) || span <= 0 || buckets < 1) return [first, last];
  const chosen = new Map<number, T>();
  for (const point of points.slice(1, -1)) {
    const offset = Date.parse(point.at) - start;
    const index = Math.min(buckets - 1, Math.max(0, Math.floor((offset / span) * buckets)));
    chosen.set(index, point);
  }
  const middle = [...chosen.keys()]
    .sort((left, right) => left - right)
    .map((key) => chosen.get(key))
    .filter((point): point is T => point !== undefined);
  return [first, ...middle, last];
}
