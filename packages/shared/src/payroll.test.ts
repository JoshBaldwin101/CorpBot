import { describe, expect, it } from "vitest";
import { cashMovementKey, cashMovementLabel } from "./breakdown.js";
import { allocatePayroll } from "./payroll.js";

describe("payroll allocation", () => {
  it("pays wages in full when the treasury covers them and ignores a zero wage", () => {
    const paid = allocatePayroll(50, [
      { userId: "b", wage: 30 },
      { userId: "a", wage: 0 },
      { userId: "c", wage: 10 },
    ]);
    expect(paid).toEqual([
      { userId: "b", wage: 30, paid: 30 },
      { userId: "c", wage: 10, paid: 10 },
    ]);
  });

  it("pays nobody when the treasury is empty", () => {
    expect(allocatePayroll(0, [{ userId: "a", wage: 10 }])).toEqual([{ userId: "a", wage: 10, paid: 0 }]);
    expect(allocatePayroll(40, [])).toEqual([]);
  });

  it("splits a shortfall in proportion to wages", () => {
    const paid = allocatePayroll(20, [
      { userId: "b", wage: 30 },
      { userId: "c", wage: 10 },
    ]);
    expect(paid).toEqual([
      { userId: "b", wage: 30, paid: 15 },
      { userId: "c", wage: 10, paid: 5 },
    ]);
    expect(paid.reduce((sum, line) => sum + line.paid, 0)).toBe(20);
  });

  it("gives a remainder to the higher wage, then the lowest user id", () => {
    expect(
      allocatePayroll(2, [
        { userId: "a", wage: 1 },
        { userId: "b", wage: 3 },
      ]),
    ).toEqual([
      { userId: "a", wage: 1, paid: 0 },
      { userId: "b", wage: 3, paid: 2 },
    ]);
    expect(
      allocatePayroll(1, [
        { userId: "b", wage: 1 },
        { userId: "a", wage: 1 },
      ]),
    ).toEqual([
      { userId: "b", wage: 1, paid: 0 },
      { userId: "a", wage: 1, paid: 1 },
    ]);
  });

  it("never pays more than a wage and uses every available unit", () => {
    const wages = [
      { userId: "m", wage: 900_719_925_474_099 },
      { userId: "n", wage: 1 },
    ];
    const paid = allocatePayroll(3, wages);
    expect(paid.every((line) => line.paid <= line.wage && line.paid >= 0)).toBe(true);
    expect(paid.reduce((sum, line) => sum + line.paid, 0)).toBe(3);
    expect(cashMovementKey("payroll", 3)).toBe("payroll");
    expect(cashMovementKey("payroll", -3)).toBe("other");
    expect(cashMovementLabel("payroll")).toBe("Payroll");
  });
});
