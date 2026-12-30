import { describe, expect, it } from "vitest";
import { formatMoney } from "./money.js";
import { describeWageChange, formatSignedWagePercent, wageChangePercent } from "./wage-change.js";

const money = (amount: number) => formatMoney(amount, "custom", "$MH");

describe("wage change", () => {
  it("formats signed percentage changes and omits a percent from zero", () => {
    expect(wageChangePercent(50, 25)).toBe(-50);
    expect(wageChangePercent(0, 25)).toBeNull();
    expect(formatSignedWagePercent(-50)).toBe("-50%");
    expect(formatSignedWagePercent(100)).toBe("+100%");
    expect(formatSignedWagePercent(100 / 3)).toBe("+33.33%");
    expect(describeWageChange(50, 25, money)).toEqual({ tone: "loss", label: "-50%" });
    expect(describeWageChange(25, 50, money)).toEqual({ tone: "gain", label: "+100%" });
    expect(describeWageChange(0, 25, money)).toEqual({ tone: "gain", label: "+25 $MH" });
    expect(describeWageChange(50, 50, money)).toBeNull();
  });
});
