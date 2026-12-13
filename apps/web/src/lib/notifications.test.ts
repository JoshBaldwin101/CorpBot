import { describe, expect, it } from "vitest";
import { bellActionLabel, corporationHref, relativeTime, unreadBadge, viaLabel } from "./notifications.js";

describe("notification presentation", () => {
  it("shows Review only for interactive rows", () => {
    expect(bellActionLabel({ interactive: true })).toBe("Review");
    expect(bellActionLabel({ interactive: false })).toBeNull();
  });

  it("caps the unread badge and formats relative time", () => {
    expect(unreadBadge(0)).toBeNull();
    expect(unreadBadge(2)).toBe("2");
    expect(unreadBadge(120)).toBe("99+");
    const now = Date.parse("2026-12-12T12:00:00.000Z");
    expect(relativeTime("2026-12-12T11:50:00.000Z", now)).toBe("10m ago");
    expect(relativeTime("2026-12-12T11:00:00.000Z", now)).toBe("1h ago");
    expect(relativeTime("2026-12-11T12:00:00.000Z", now)).toBe("1d ago");
  });

  it("links a corporation detail to its page", () => {
    expect(corporationHref("100000000000000001", "c0123456789abcdef01234567")).toBe(
      "/app/100000000000000001/corporations/c0123456789abcdef01234567",
    );
    expect(corporationHref("100000000000000001", null)).toBeNull();
    expect(corporationHref("100000000000000001", "Ada Co")).toBeNull();
    expect(corporationHref("not-a-guild", "c0123456789abcdef01234567")).toBeNull();
  });

  it("names where a notification was resolved", () => {
    expect(viaLabel("discord")).toBe("in Discord");
    expect(viaLabel("web")).toBe("on the website");
    expect(viaLabel("system")).toBe("automatically");
  });
});
