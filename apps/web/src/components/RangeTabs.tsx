import { OVERVIEW_RANGES, type OverviewRange } from "@corpbot/shared";
import type { Accent } from "../lib/trend";

export function RangeTabs({
  value,
  onChange,
  accent = "gain",
  label = "Chart range",
}: {
  value: OverviewRange;
  onChange: (range: OverviewRange) => void;
  accent?: Accent;
  label?: string;
}) {
  return (
    <div className="ranges" role="group" aria-label={label} data-accent={accent}>
      {OVERVIEW_RANGES.map((range) => (
        <button key={range} type="button" aria-pressed={range === value} onClick={() => onChange(range)}>
          {range}
        </button>
      ))}
    </div>
  );
}
