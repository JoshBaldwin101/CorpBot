import { describe, expect, it } from "vitest";
import { displayPerson, parseMemberQuery, staleGovernanceResponse, uncommittedShares, votePercent } from "./governance.js";

describe("governance display", () => {
  it("prefers a readable name over a blank label", () => {
    expect(displayPerson("Ada Lovelace")).toBe("Ada Lovelace");
    expect(displayPerson("  ")).toBe("Member");
    expect(displayPerson(null)).toBe("Member");
  });

  it("reads a Discord mention or user id and searches known names", () => {
    expect(parseMemberQuery("<@200000000000000002>")).toEqual({ userId: "200000000000000002", search: null });
    expect(parseMemberQuery("<@!200000000000000002>")).toEqual({ userId: "200000000000000002", search: null });
    expect(parseMemberQuery("200000000000000002")).toEqual({ userId: "200000000000000002", search: null });
    expect(parseMemberQuery("ada_b")).toEqual({ userId: null, search: "ada_b" });
    expect(parseMemberQuery("@ada")).toEqual({ userId: null, search: "ada" });
    expect(parseMemberQuery("a")).toEqual({ userId: null, search: null });
  });

  it("compares votes with outstanding shares and separates uncommitted power", () => {
    expect(votePercent(501, 1000)).toBe(50);
    expect(votePercent(500, 1000)).toBe(50);
    expect(votePercent(51, 101)).toBe(50);
    expect(uncommittedShares(60, 40)).toBe(20);
    expect(uncommittedShares(40, 40)).toBe(0);
    expect(staleGovernanceResponse(409)).toBe(true);
    expect(staleGovernanceResponse(403)).toBe(false);
  });
});
