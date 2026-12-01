export const OVERVIEW_RANGES = ["1D", "1W", "1M", "1Y", "ALL"] as const;

export type OverviewRange = (typeof OVERVIEW_RANGES)[number];

export type RangeWindow = {
  range: OverviewRange;
  start: string | null;
  end: string;
  label: string;
  detail: string;
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function isOverviewRange(value: string): value is OverviewRange {
  return (OVERVIEW_RANGES as readonly string[]).includes(value);
}

export function rangeWindow(range: OverviewRange, asOf: Date): RangeWindow {
  const end = asOf.toISOString();
  if (range === "1D") {
    const start = new Date(Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth(), asOf.getUTCDate()));
    return { range, start: start.toISOString(), end, label: "Today's change", detail: "UTC day" };
  }
  if (range === "1W") {
    return {
      range,
      start: new Date(asOf.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString(),
      end,
      label: "Past week's change",
      detail: "Trailing 7 days",
    };
  }
  if (range === "1M") {
    return { range, start: addUtcMonths(asOf, -1).toISOString(), end, label: "Past month's change", detail: "Calendar month back" };
  }
  if (range === "1Y") {
    return { range, start: addUtcMonths(asOf, -12).toISOString(), end, label: "Past year's change", detail: "Calendar year back" };
  }
  return { range, start: null, end, label: "All-time change", detail: "Available lifetime" };
}

export type ChartTimeFormat = "12h" | "24h";

export function formatChartTime(iso: string, format: ChartTimeFormat = "12h"): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const hours = date.getUTCHours();
  const minutes = String(date.getUTCMinutes()).padStart(2, "0");
  const clock =
    format === "24h"
      ? `${String(hours).padStart(2, "0")}:${minutes}`
      : `${hours % 12 || 12}:${minutes} ${hours < 12 ? "AM" : "PM"}`;
  return `${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}, ${date.getUTCFullYear()}, ${clock} UTC`;
}

function addUtcMonths(asOf: Date, months: number): Date {
  const shifted = new Date(Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth() + months, 1));
  const dim = new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(
    Date.UTC(
      shifted.getUTCFullYear(),
      shifted.getUTCMonth(),
      Math.min(asOf.getUTCDate(), dim),
      asOf.getUTCHours(),
      asOf.getUTCMinutes(),
      asOf.getUTCSeconds(),
      asOf.getUTCMilliseconds(),
    ),
  );
}
