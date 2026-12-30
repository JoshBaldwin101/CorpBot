export type WageChangeTone = "gain" | "loss";

export type WageChangeDisplay = {
  tone: WageChangeTone;
  label: string;
};

export function wageChangePercent(previous: number, next: number): number | null {
  if (!Number.isSafeInteger(previous) || !Number.isSafeInteger(next) || previous === 0) return null;
  return ((next - previous) / previous) * 100;
}

export function formatSignedWagePercent(percent: number): string {
  if (!Number.isFinite(percent)) return "0%";
  const rounded = Math.round(percent * 100) / 100;
  const magnitude = Math.abs(rounded);
  const formatted = Number.isInteger(magnitude)
    ? String(magnitude)
    : magnitude.toLocaleString("en-US", { maximumFractionDigits: 2 });
  if (rounded > 0) return `+${formatted}%`;
  if (rounded < 0) return `-${formatted}%`;
  return "0%";
}

export function describeWageChange(
  previous: number,
  next: number,
  formatAmount: (amount: number) => string,
): WageChangeDisplay | null {
  if (!Number.isSafeInteger(previous) || !Number.isSafeInteger(next) || previous === next) return null;
  const tone: WageChangeTone = next > previous ? "gain" : "loss";
  if (previous === 0) {
    return { tone, label: `+${formatAmount(next - previous)}` };
  }
  const percent = wageChangePercent(previous, next);
  if (percent === null) return null;
  return { tone, label: formatSignedWagePercent(percent) };
}
