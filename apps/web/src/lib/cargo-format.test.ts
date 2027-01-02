import { describe, expect, it } from "vitest";
import { formatCargoAmount } from "./cargo-format";

describe("cargo amount formatting", () => {
  it("uses natural quantities without repeating the cargo type", () => {
    expect(formatCargoAmount("large_crate", 50)).toBe("50 large crates");
    expect(formatCargoAmount("large_crate", 1)).toBe("1 large crate");
    expect(formatCargoAmount("coal", 150262)).toBe("150,262 pieces of coal");
    expect(formatCargoAmount("oil", 12)).toBe("12 litres of oil");
    expect(formatCargoAmount("car", 2)).toBe("2 cars");
  });
});
