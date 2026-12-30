import { describe, expect, it } from "vitest";
import { bellActionLabel, corporationHref, isReceivedAmount, notificationIconTone, outcomeLine, receivedAmountDisplay, relativeTime, unreadBadge, viaLabel } from "./notifications.js";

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
    expect(viaLabel("web")).toBeNull();
    expect(viaLabel("system")).toBe("automatically");
  });

  it("describes a withdrawn offer without changing other outcomes", () => {
    const now = Date.parse("2026-12-12T12:00:00.000Z");
    const resolvedAt = "2026-12-12T11:50:00.000Z";
    expect(outcomeLine({ resolution: "rescinded", label: "Rescinded", via: "web", resolvedAt }, now)).toBe("Withdrawn by the corporation · 10m ago");
    expect(outcomeLine({ resolution: "accepted", label: "Accepted", via: "discord", resolvedAt }, now)).toBe("Accepted in Discord · 10m ago");
    expect(outcomeLine({ resolution: "declined", label: "Declined", via: "web", resolvedAt }, now)).toBe("Declined · 10m ago");
  });

  it("colors share offer outcomes and marks completed receipts", () => {
    expect(notificationIconTone("check")).toBe("gain");
    expect(notificationIconTone("x")).toBe("loss");
    expect(notificationIconTone("undo")).toBe("loss");
    expect(notificationIconTone("clock")).toBe("muted");
    expect(notificationIconTone("info")).toBeUndefined();
    const accepted = { kind: "share_offer_outcome" };
    expect(receivedAmountDisplay(accepted, { label: "Amount received", value: "20", display: "20 CR" })).toBe("+20 CR");
    expect(isReceivedAmount(accepted, { label: "Amount received", value: "20" })).toBe(true);
    expect(receivedAmountDisplay(accepted, { label: "Amount received", value: "Gift", display: "Gift" })).toBe("Gift");
    expect(isReceivedAmount(accepted, { label: "Total price", value: "20" })).toBe(false);
  });
});
