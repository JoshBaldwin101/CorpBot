import { describe, expect, it } from "vitest";
import { DEFAULT_GUILD_SETTINGS, parseGuildSettings, parseGuildSettingsPatch } from "./settings.js";
import { canEditGuildSettings, canManageGuild, discordInviteUrl, withGuildInvite } from "./discord.js";

describe("guild settings", () => {
  it("accepts the seeded defaults", () => {
    const parsed = parseGuildSettings(DEFAULT_GUILD_SETTINGS);
    expect(parsed.ok).toBe(true);
  });

  it("rejects an inverted payout range and a negative cooldown", () => {
    expect(parseGuildSettings({ ...DEFAULT_GUILD_SETTINGS, workMin: 30, workMax: 10 }).ok).toBe(false);
    expect(parseGuildSettings({ ...DEFAULT_GUILD_SETTINGS, workCooldownSeconds: -1 }).ok).toBe(false);
  });

  it("accepts a zero filing fee and rejects an unsafe total", () => {
    expect(parseGuildSettings({ ...DEFAULT_GUILD_SETTINGS, filingFee: 0, minStartingCapital: 0 }).ok).toBe(true);
    expect(parseGuildSettings({ ...DEFAULT_GUILD_SETTINGS, filingFee: Number.MAX_SAFE_INTEGER, minStartingCapital: 1 }).ok).toBe(false);
    expect(parseGuildSettings({ ...DEFAULT_GUILD_SETTINGS, forumChannelId: "nope" }).ok).toBe(false);
    expect(parseGuildSettings({ ...DEFAULT_GUILD_SETTINGS, forumChannelId: "100000000000000099" }).ok).toBe(true);
  });

  it("defaults the corporation cap to 100 and rejects a fractional cap", () => {
    expect(DEFAULT_GUILD_SETTINGS.corporationCap).toBe(100);
    expect(parseGuildSettings({ ...DEFAULT_GUILD_SETTINGS, corporationCap: 0 }).ok).toBe(true);
    expect(parseGuildSettings({ ...DEFAULT_GUILD_SETTINGS, corporationCap: 50 }).ok).toBe(true);
    expect(parseGuildSettings({ ...DEFAULT_GUILD_SETTINGS, corporationCap: -1 }).ok).toBe(false);
    expect(parseGuildSettings({ ...DEFAULT_GUILD_SETTINGS, corporationCap: 1.5 }).ok).toBe(false);
  });

  it("defaults the member cap to 100 and rejects a cap below one", () => {
    expect(DEFAULT_GUILD_SETTINGS.memberCap).toBe(100);
    expect(parseGuildSettings({ ...DEFAULT_GUILD_SETTINGS, memberCap: 1 }).ok).toBe(true);
    expect(parseGuildSettings({ ...DEFAULT_GUILD_SETTINGS, memberCap: 100 }).ok).toBe(true);
    expect(parseGuildSettings({ ...DEFAULT_GUILD_SETTINGS, memberCap: 0 }).ok).toBe(false);
    expect(parseGuildSettings({ ...DEFAULT_GUILD_SETTINGS, memberCap: 1.5 }).ok).toBe(false);
  });

  it("defaults member names to the Discord display name and rejects an unknown style", () => {
    expect(DEFAULT_GUILD_SETTINGS.memberName).toBe("display_name");
    expect(parseGuildSettings({ ...DEFAULT_GUILD_SETTINGS, memberName: "nickname" }).ok).toBe(true);
    expect(parseGuildSettings({ ...DEFAULT_GUILD_SETTINGS, memberName: "username" }).ok).toBe(true);
    const rejected = parseGuildSettings({ ...DEFAULT_GUILD_SETTINGS, memberName: "handle" });
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.message).toBe("Choose a display name, a server nickname, or a username.");
  });

  it("defaults corporate revenue to nothing and stores a percent as basis points", () => {
    expect(DEFAULT_GUILD_SETTINGS.corporateRevenueRateBps).toBe(0);
    expect(parseGuildSettings({ ...DEFAULT_GUILD_SETTINGS, corporateRevenueRateBps: 0 }).ok).toBe(true);
    expect(parseGuildSettings({ ...DEFAULT_GUILD_SETTINGS, corporateRevenueRateBps: 10_000 }).ok).toBe(true);
    expect(parseGuildSettings({ ...DEFAULT_GUILD_SETTINGS, corporateRevenueRateBps: -1 }).ok).toBe(false);
    expect(parseGuildSettings({ ...DEFAULT_GUILD_SETTINGS, corporateRevenueRateBps: 10_001 }).ok).toBe(false);
    expect(parseGuildSettings({ ...DEFAULT_GUILD_SETTINGS, corporateRevenueRateBps: 10.5 }).ok).toBe(false);
    const parsed = parseGuildSettingsPatch(DEFAULT_GUILD_SETTINGS, { corporateRevenueRateBps: 1000 });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.corporateRevenueRateBps).toBe(1000);
      expect(parsed.value.currencySymbol).toBe("CR");
    }
  });

  it("allows a zero cooldown and merges a partial patch", () => {
    const parsed = parseGuildSettingsPatch(DEFAULT_GUILD_SETTINGS, { workCooldownSeconds: 0, workMin: 1, workMax: 1 });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.value.currencySymbol).toBe("CR");
  });

  it("defaults payroll to a daily cycle and rejects any other period", () => {
    expect(DEFAULT_GUILD_SETTINGS.payCycle).toBe("daily");
    expect(parseGuildSettings({ ...DEFAULT_GUILD_SETTINGS, payCycle: "daily" }).ok).toBe(true);
    const rejected = parseGuildSettings({ ...DEFAULT_GUILD_SETTINGS, payCycle: "weekly" });
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.message).toBe("Choose a daily pay cycle.");
    const patched = parseGuildSettingsPatch(DEFAULT_GUILD_SETTINGS, { payCycle: "daily" });
    expect(patched.ok).toBe(true);
    if (patched.ok) expect(patched.value.payCycle).toBe("daily");
  });
});

describe("discord helpers", () => {
  it("builds an invite url without embedding a token", () => {
    const url = discordInviteUrl("100000000000000001");
    expect(url).toContain("client_id=100000000000000001");
    expect(url).toContain("applications.commands");
    expect(url).not.toContain("secret");
    expect(url).not.toContain("guild_id=");
  });

  it("pins an install link to one guild", () => {
    const url = discordInviteUrl("100000000000000001", { guildId: "100000000000000099" });
    expect(url).toContain("guild_id=100000000000000099");
    expect(url).toContain("disable_guild_select=true");
    const derived = withGuildInvite(discordInviteUrl("100000000000000001"), "100000000000000099");
    expect(derived).toContain("guild_id=100000000000000099");
    expect(derived).not.toContain("secret");
  });

  it("treats owner, administrator, and manage guild as managers", () => {
    expect(canManageGuild(true, "0")).toBe(true);
    expect(canManageGuild(false, "8")).toBe(true);
    expect(canManageGuild(false, "32")).toBe(true);
    expect(canManageGuild(false, "2048")).toBe(false);
    expect(canEditGuildSettings(true, "0")).toBe(true);
    expect(canEditGuildSettings(false, "8")).toBe(true);
    expect(canEditGuildSettings(false, "32")).toBe(false);
  });
});
