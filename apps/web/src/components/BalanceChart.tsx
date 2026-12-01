import { useState } from "react";
import type { PointerEvent } from "react";
import { plotSeries, pointerToPoint, type ChartInterpolation } from "../lib/chart";

const VIEW_W = 640;
const VIEW_H = 260;

export function BalanceChart({
  points,
  change,
  formatValue,
  formatTime,
  interpolation = "linear",
}: {
  points: { at: string; value: number }[];
  change: number;
  formatValue: (value: number) => string;
  formatTime: (iso: string) => string;
  interpolation?: ChartInterpolation;
}) {
  const plot = plotSeries(points, VIEW_W, VIEW_H, interpolation);
  const [active, setActive] = useState<number | null>(null);
  if (!plot) return null;
  const inspected = active === null ? null : plot.points[active];
  const readout = inspected ? `${formatTime(inspected.at)} · ${formatValue(inspected.value)}` : "";
  const plotted = plot.points;
  const tone = change > 0 ? "gain" : change < 0 ? "loss" : "";

  function inspect(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    setActive(pointerToPoint(plotted, event.clientX, rect.left, rect.width, VIEW_W));
  }

  return (
    <div className="chart-block">
      <div
        className="chart-plot"
        role="slider"
        tabIndex={0}
        aria-label="Balance history"
        aria-valuemin={0}
        aria-valuemax={Math.max(plot.points.length - 1, 0)}
        aria-valuenow={active ?? Math.max(plot.points.length - 1, 0)}
        aria-valuetext={readout}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          const current = active ?? plot.points.length - 1;
          const next = event.key === "ArrowRight" ? Math.min(plot.points.length - 1, current + 1) : Math.max(0, current - 1);
          setActive(next);
        }}
        onPointerMove={(event) => {
          if (event.pointerType === "touch") return;
          inspect(event);
        }}
        onPointerDown={inspect}
        onPointerLeave={() => setActive(null)}
        onBlur={() => setActive(null)}
      >
        <svg viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} preserveAspectRatio="none" aria-hidden="true">
          {[0.25, 0.5, 0.75].map((fraction) => (
            <line key={fraction} x1={0} x2={VIEW_W} y1={VIEW_H * fraction} y2={VIEW_H * fraction} className="chart-grid" />
          ))}
          <line x1={0} x2={VIEW_W} y1={plot.baselineY} y2={plot.baselineY} className="chart-baseline" />
          <path d={plot.d} className={tone ? `chart-line ${tone}` : "chart-line"} />
        </svg>
        {inspected ? (
          <span
            className="chart-dot"
            style={{ left: `${(inspected.x / VIEW_W) * 100}%`, top: `${(inspected.y / VIEW_H) * 100}%` }}
          />
        ) : null}
      </div>
      <p className="chart-readout" aria-live="polite">
        {inspected ? (
          <>
            <span>{formatTime(inspected.at)}</span>
            {" · "}
            <span className="chart-readout-value">{formatValue(inspected.value)}</span>
          </>
        ) : null}
      </p>
    </div>
  );
}
