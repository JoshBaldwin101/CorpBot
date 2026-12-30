import { describe, expect, it } from "vitest";
import { formatEfficiencyStat, memberRoleLabel } from "./company-format.js";

describe("corporation page formatting", () => {
  it("drops unused efficiency decimals", () => {
    expect(formatEfficiencyStat(1)).toBe("100%");
    expect(formatEfficiencyStat(0.875)).toBe("87.5%");
    expect(formatEfficiencyStat(0.8753)).toBe("87.53%");
  });

  it("labels CEO, founder, and employee roles", () => {
    expect(memberRoleLabel({ userId: "1", ceoUserId: "1", founderUserId: "1" })).toBe("CEO · Founder");
    expect(memberRoleLabel({ userId: "2", ceoUserId: "1", founderUserId: "1" })).toBe("Employee");
    expect(memberRoleLabel({ userId: "1", ceoUserId: "1", founderUserId: "2" })).toBe("CEO");
  });
});
