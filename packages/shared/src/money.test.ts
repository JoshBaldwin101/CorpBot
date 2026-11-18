import { describe, expect, it } from "vitest";
import {
  formatChangePercent,
  formatMoney,
  formatOwnership,
  formatSignedMoney,
  moneyUnitFor,
  ownershipPercent,
  showAvailableCash,
} from "./money.js";

describe("money", () => {
  it("formats whole fictional dollars with two decimals", () => {
    expect(moneyUnitFor("Credits", "CR")).toBe("usd");
    expect(moneyUnitFor("credits", "cr")).toBe("usd");
    expect(moneyUnitFor("Dollars", "$")).toBe("usd");
    expect(formatMoney(25, "usd")).toBe("$25.00");
    expect(formatSignedMoney(15, "usd")).toBe("+$15.00");
    expect(formatSignedMoney(-5, "usd")).toBe("-$5.00");
    expect(formatSignedMoney(0, "usd")).toBe("$0.00");
    expect(formatChangePercent(60)).toBe("+60.00%");
    expect(formatChangePercent(-1.5)).toBe("-1.50%");
  });

  it("does not relabel an incompatible denomination as dollars", () => {
    expect(moneyUnitFor("Credits", "CX")).toBe("custom");
    expect(moneyUnitFor("Gold", "GP")).toBe("custom");
    expect(formatMoney(25, "custom", "GP")).toBe("25 GP");
    expect(formatSignedMoney(-5, "custom", "GP")).toBe("-5 GP");
    expect(formatMoney(25, "custom", "GP")).not.toContain("$");
  });

  it("omits a percentage when issued shares are missing or invalid", () => {
    expect(ownershipPercent(100, 100)).toBe(100);
    expect(ownershipPercent(0, 100)).toBe(0);
    expect(ownershipPercent(100, 0)).toBeNull();
    expect(ownershipPercent(100, null)).toBeNull();
    expect(ownershipPercent(1.5, 100)).toBeNull();
    expect(formatOwnership(100)).toBe("100%");
    expect(formatOwnership(33.333)).toBe("33.33%");
  });

  it("hides available cash while the headline is already the cash balance", () => {
    expect(showAvailableCash("cash", 2100)).toBe(false);
    expect(showAvailableCash("cash", null)).toBe(false);
    expect(showAvailableCash("portfolio", 2100)).toBe(true);
  });
});
