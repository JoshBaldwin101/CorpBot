import { describe, expect, it } from "vitest";
import { corporateEfficiency, corporateRevenue, formatCorporateEfficiency } from "./corporate-efficiency.js";

describe("corporate efficiency", () => {
  it("stays at full efficiency through a quarter of the member cap, then falls", () => {
    const rows = [
      { members: 1, efficiency: 1, efficiencyText: "100.00%", effectiveText: "10.00%" },
      { members: 5, efficiency: 1, efficiencyText: "100.00%", effectiveText: "10.00%" },
      { members: 10, efficiency: 0.3535533905932738, efficiencyText: "35.36%", effectiveText: "3.54%" },
      { members: 15, efficiency: (1 / 3) ** 1.5, efficiencyText: "19.25%", effectiveText: "1.92%" },
      { members: 20, efficiency: 0.125, efficiencyText: "12.50%", effectiveText: "1.25%" },
    ];
    for (const row of rows) {
      const efficiency = corporateEfficiency(20, row.members);
      expect(efficiency).toBeCloseTo(row.efficiency, 10);
      expect(formatCorporateEfficiency(efficiency)).toBe(row.efficiencyText);
      expect(formatCorporateEfficiency(0.1 * efficiency)).toBe(row.effectiveText);
    }
  });

  it("treats an empty roster as one member and keeps a one-seat corporation fully efficient", () => {
    expect(corporateEfficiency(1, 0)).toBe(1);
    expect(corporateEfficiency(1, 1)).toBe(1);
    expect(formatCorporateEfficiency(1)).toBe("100.00%");
  });

  it("rounds only the final currency amount", () => {
    expect(corporateRevenue(10, 1000, 1)).toBe(1);
    expect(corporateRevenue(25, 1000, 1)).toBe(3);
    expect(corporateRevenue(10, 1000, 0.125)).toBe(0);
    expect(corporateRevenue(10, 0, 1)).toBe(0);
  });
});
