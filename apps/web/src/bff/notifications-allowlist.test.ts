import { encodeNotificationCursor } from "@corpbot/shared";
import { describe, expect, it } from "vitest";
import { isAllowed, notificationResponse, toPiPath } from "./allowlist.js";

const GUILD = "100000000000000001";
const ID = "n0123456789abcdef01234567";

describe("notification routes", () => {
  it("allows the inbox routes and rejects a bad filter or cursor", () => {
    expect(isAllowed("GET", `/api/guilds/${GUILD}/notifications/summary`)).toBe(true);
    expect(isAllowed("GET", `/api/guilds/${GUILD}/notifications`)).toBe(true);
    expect(isAllowed("GET", `/api/guilds/${GUILD}/notifications/${ID}`)).toBe(true);
    expect(isAllowed("POST", `/api/guilds/${GUILD}/notifications/${ID}/read`)).toBe(true);
    expect(isAllowed("POST", `/api/guilds/${GUILD}/notifications/${ID}/respond`)).toBe(true);
    expect(isAllowed("POST", `/api/guilds/${GUILD}/notifications/${ID}`)).toBe(false);
    expect(toPiPath(`/api/guilds/${GUILD}/notifications/summary`, new URLSearchParams())).toBe(`/v1/guilds/${GUILD}/notifications/summary`);
    const cursor = encodeNotificationCursor("2026-12-12T20:00:00.000Z", ID);
    expect(toPiPath(`/api/guilds/${GUILD}/notifications`, new URLSearchParams({ filter: "unread", limit: "20", cursor }))).toBe(
      `/v1/guilds/${GUILD}/notifications?filter=unread&limit=20&cursor=${encodeURIComponent(cursor)}`,
    );
    expect(toPiPath(`/api/guilds/${GUILD}/notifications`, new URLSearchParams("filter=secret"))).toBeNull();
    expect(toPiPath(`/api/guilds/${GUILD}/notifications`, new URLSearchParams("limit=0"))).toBeNull();
    expect(toPiPath(`/api/guilds/${GUILD}/notifications`, new URLSearchParams("cursor=not-a-cursor"))).toBeNull();
    expect(toPiPath(`/api/guilds/${GUILD}/notifications/${ID}/respond`, new URLSearchParams())).toBe(
      `/v1/guilds/${GUILD}/notifications/${ID}/respond`,
    );
    const offerPath = `/api/guilds/${GUILD}/corporations/c0123456789abcdef01234567/offers/o0123456789abcdef01234567/rescind`;
    expect(isAllowed("POST", offerPath)).toBe(true);
    expect(isAllowed("GET", offerPath)).toBe(false);
    expect(toPiPath(offerPath, new URLSearchParams())).toBe(
      `/v1/guilds/${GUILD}/corporations/c0123456789abcdef01234567/offers/o0123456789abcdef01234567/rescind`,
    );
  });

  it("accepts only accept and decline", () => {
    expect(notificationResponse({ action: "accept" })).toEqual({ action: "accept" });
    expect(notificationResponse({ action: "decline" })).toEqual({ action: "decline" });
    expect(notificationResponse({ action: "rescind" })).toBeNull();
    expect(notificationResponse(null)).toBeNull();
  });
});
