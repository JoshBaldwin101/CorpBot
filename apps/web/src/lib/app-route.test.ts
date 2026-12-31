import { describe, expect, it } from "vitest";
import { classifyAppPath, isCompanyId, isGuildId, isNotificationId } from "./app-route.js";

describe("application routes", () => {
  it("accepts Discord snowflakes and CorpBot resource ids", () => {
    expect(isGuildId("100000000000000001")).toBe(true);
    expect(isGuildId("not-a-server")).toBe(false);
    expect(isGuildId("123")).toBe(false);
    expect(isCompanyId("c0123456789abcdef01234567")).toBe(true);
    expect(isCompanyId("harbor")).toBe(false);
    expect(isNotificationId("n0123456789abcdef01234567")).toBe(true);
    expect(isNotificationId("notice")).toBe(false);
  });

  it("classifies valid application screens", () => {
    expect(classifyAppPath("/app")).toEqual({ kind: "app" });
    expect(classifyAppPath("/app/preferences")).toEqual({ kind: "app" });
    expect(classifyAppPath("/app/add-server")).toEqual({ kind: "app" });
    expect(classifyAppPath("/app/100000000000000001")).toEqual({ kind: "guild", guildId: "100000000000000001" });
    expect(classifyAppPath("/app/100000000000000001/corporations")).toEqual({
      kind: "guild",
      guildId: "100000000000000001",
    });
    expect(classifyAppPath("/app/100000000000000001/corporations/c0123456789abcdef01234567")).toEqual({
      kind: "guild",
      guildId: "100000000000000001",
    });
    expect(classifyAppPath("/app/100000000000000001/notifications/n0123456789abcdef01234567")).toEqual({
      kind: "guild",
      guildId: "100000000000000001",
    });
    expect(classifyAppPath("/app/100000000000000001/settings/")).toEqual({
      kind: "guild",
      guildId: "100000000000000001",
    });
    expect(classifyAppPath("/app/100000000000000001/cargo")).toEqual({
      kind: "guild",
      guildId: "100000000000000001",
    });
    expect(classifyAppPath("/app/100000000000000001/cargo/v0123456789abcdef01234567")).toEqual({
      kind: "guild",
      guildId: "100000000000000001",
    });
    expect(classifyAppPath("/app/100000000000000001/companies/c0123456789abcdef01234567")).toEqual({
      kind: "guild",
      guildId: "100000000000000001",
    });
  });

  it("treats malformed ids and unknown screens as missing pages", () => {
    expect(classifyAppPath("/app/not-a-server")).toEqual({ kind: "not-found" });
    expect(classifyAppPath("/app/123")).toEqual({ kind: "not-found" });
    expect(classifyAppPath("/app/100000000000000001/missing")).toEqual({ kind: "not-found" });
    expect(classifyAppPath("/app/100000000000000001/corporations/harbor")).toEqual({ kind: "not-found" });
    expect(classifyAppPath("/app/100000000000000001/notifications/notice")).toEqual({ kind: "not-found" });
    expect(classifyAppPath("/app/preferences/extra")).toEqual({ kind: "not-found" });
    expect(classifyAppPath("/missing")).toEqual({ kind: "not-found" });
  });
});
