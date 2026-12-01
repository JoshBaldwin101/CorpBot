import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BalanceChart } from "./BalanceChart.js";

const rising = [
  { at: "2026-11-17T00:00:00.000Z", value: 25 },
  { at: "2026-11-17T15:00:00.000Z", value: 40 },
];
const mixed = [
  { at: "2026-11-17T00:00:00.000Z", value: 40 },
  { at: "2026-11-17T08:00:00.000Z", value: 55 },
  { at: "2026-11-17T15:00:00.000Z", value: 20 },
];

function chart(change: number, points: { at: string; value: number }[], interpolation?: "linear" | "stepped") {
  return renderToStaticMarkup(
    createElement(BalanceChart, {
      points,
      change,
      formatValue: (value: number) => String(value),
      formatTime: (iso: string) => iso,
      interpolation,
    }),
  );
}

function line(markup: string) {
  const path = markup.match(/<path[^>]*>/)?.[0] ?? "";
  return { path, d: path.match(/d="([^"]+)"/)?.[1] ?? "" };
}

describe("balance chart stroke", () => {
  it("uses the net change for one stroke on the whole line", () => {
    expect(line(chart(15, rising)).path).toContain('class="chart-line gain"');
    expect(line(chart(-20, mixed)).path).toContain('class="chart-line loss"');
    expect(line(chart(-1, rising)).path).toContain('class="chart-line loss"');
    const flat = line(chart(0, rising)).path;
    expect(flat).toContain('class="chart-line"');
    expect(flat).not.toContain("gain");
    expect(flat).not.toContain("loss");
  });

  it("stretches the plot across its container without an idle dot", () => {
    const markup = chart(15, rising);
    expect(markup).toContain('preserveAspectRatio="none"');
    expect(markup).not.toContain("<circle");
    expect(markup).not.toContain("chart-dot");
  });

  it("draws changing balances as diagonal segments", () => {
    const { d } = line(chart(-20, mixed));
    expect(d.startsWith("M ")).toBe(true);
    expect(d.match(/ L /g)).toHaveLength(2);
    expect(d).not.toMatch(/[HV]/);
    const coords = d.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
    expect(coords).toHaveLength(6);
    expect(coords[0]).not.toBe(coords[2]);
    expect(coords[1]).not.toBe(coords[3]);
    expect(coords[2]).not.toBe(coords[4]);
    expect(coords[3]).not.toBe(coords[5]);
  });

  it("draws a vertical step when interpolation is stepped", () => {
    const { d } = line(chart(15, rising, "stepped"));
    expect(d.startsWith("M ")).toBe(true);
    expect(d.match(/ H /g)).toHaveLength(1);
    expect(d.match(/ V /g)).toHaveLength(1);
    expect(d).not.toMatch(/ L /);
  });
});
