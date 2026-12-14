import { describe, expect, it } from "vitest";
import { initiationThreshold, winningWeight } from "./governance.js";

function winningOracle(outstanding: bigint): bigint {
  return outstanding / 2n + 1n;
}

function initiationOracle(outstanding: bigint): bigint {
  return outstanding / 10n + (outstanding % 10n === 0n ? 0n : 1n);
}

describe("governance thresholds", () => {
  it("matches a bigint oracle without multiplying by 2 or 10", () => {
    const samples = [1, 2, 9, 10, 11, 100, 101, 777, 1000, Number.MAX_SAFE_INTEGER - 1, Number.MAX_SAFE_INTEGER];
    for (const outstanding of samples) {
      expect(winningWeight(outstanding)).toBe(Number(winningOracle(BigInt(outstanding))));
      expect(initiationThreshold(outstanding)).toBe(Number(initiationOracle(BigInt(outstanding))));
    }
  });

  it("rejects empty or unsafe outstanding totals", () => {
    expect(() => winningWeight(0)).toThrow(/positive/);
    expect(() => initiationThreshold(-1)).toThrow(/positive/);
    expect(() => winningWeight(Number.MAX_SAFE_INTEGER + 1)).toThrow(/safe integer/);
    expect(() => initiationThreshold(1.5)).toThrow(/safe integer/);
  });
});
