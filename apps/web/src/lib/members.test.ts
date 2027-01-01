import { describe, expect, it } from "vitest";
import { memberHitDisplayName, memberHitUsername, memberSearchQuery } from "./members.js";

describe("member search", () => {
  it("prefers a display name and keeps the Discord username", () => {
    expect(memberHitDisplayName({ globalName: "Ensign", username: "ensign" })).toBe("Ensign");
    expect(memberHitDisplayName({ displayName: "Harbour", globalName: "Ensign", username: "ensign" })).toBe("Harbour");
    expect(memberHitDisplayName({ globalName: "  ", username: "ensign" })).toBe("ensign");
    expect(memberHitUsername({ username: " ensign " })).toBe("ensign");
    expect(memberHitUsername({ username: null })).toBeNull();
  });

  it("searches by name, user id, or Discord mention", () => {
    expect(memberSearchQuery("ens")).toEqual({ userId: null, query: "ens" });
    expect(memberSearchQuery("200000000000000002")).toEqual({
      userId: "200000000000000002",
      query: "200000000000000002",
    });
    expect(memberSearchQuery("<@200000000000000002>")).toEqual({
      userId: "200000000000000002",
      query: "200000000000000002",
    });
    expect(memberSearchQuery("a")).toEqual({ userId: null, query: null });
  });
});
