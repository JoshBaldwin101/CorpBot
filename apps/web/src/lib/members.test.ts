import { describe, expect, it } from "vitest";
import { memberHitDisplayName, memberHitUsername, memberSearchMessage, memberSearchQuery } from "./members.js";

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
    expect(memberSearchQuery("@ada")).toEqual({ userId: null, query: "ada" });
  });

  it("explains pending screening instead of a blank miss", () => {
    expect(memberSearchMessage("empty")).toBe("No matching members.");
    expect(memberSearchMessage("empty", null, "They still need to accept this server's rules.")).toBe(
      "They still need to accept this server's rules.",
    );
  });
});
