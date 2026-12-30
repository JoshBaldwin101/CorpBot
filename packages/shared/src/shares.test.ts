import { describe, expect, it } from "vitest";
import { shareCountLabel } from "./shares.js";

describe("share counts", () => {
  it("pluralizes one share and larger quantities", () => {
    expect(shareCountLabel(1)).toBe("1 share");
    expect(shareCountLabel(2)).toBe("2 shares");
    expect(shareCountLabel(1000)).toBe("1,000 shares");
  });
});
