import { OVERVIEW_RANGES, type OverviewRange } from "@corpbot/shared";

export function RangeTabs({ value, onChange }: { value: OverviewRange; onChange: (range: OverviewRange) => void }) {
  return (
    <div className="ranges" role="group" aria-label="Chart range">
      {OVERVIEW_RANGES.map((range) => (
        <button key={range} type="button" aria-pressed={range === value} onClick={() => onChange(range)}>
          {range}
        </button>
      ))}
    </div>
  );
}
