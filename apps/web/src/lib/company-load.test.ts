import { describe, expect, it } from "vitest";
import { companyLoadFailure } from "./company-load.js";

describe("corporation load errors", () => {
  it("separates a missing corporation from other failures", () => {
    expect(companyLoadFailure(404)).toEqual({ missing: true, title: "That corporation is not in this server." });
    expect(companyLoadFailure(503).missing).toBe(false);
    expect(companyLoadFailure(403).title).toBe("This corporation could not be loaded.");
    expect(companyLoadFailure(undefined).missing).toBe(false);
  });
});
