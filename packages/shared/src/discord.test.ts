import { describe, expect, it } from "vitest";
import {
  discordAvatarHash,
  discordAvatarUrl,
  discordDefaultAvatarUrl,
  discordGuildAvatarUrl,
  discordGuildIconUrl,
  discordMemberAvatarSources,
  nextMemberAvatarSource,
} from "./discord.js";

describe("discord avatars", () => {
  it("builds a profile picture url and falls back to the default avatar", () => {
    expect(discordAvatarHash("a1b2c3d4e5f6789012345678abcdef01")).toBe("a1b2c3d4e5f6789012345678abcdef01");
    expect(discordAvatarHash("not-a-hash")).toBeNull();
    expect(discordAvatarUrl("200000000000000001", "a1b2c3d4e5f6789012345678abcdef01")).toBe(
      "https://cdn.discordapp.com/avatars/200000000000000001/a1b2c3d4e5f6789012345678abcdef01.png?size=128",
    );
    expect(discordAvatarUrl("200000000000000001", "a_a1b2c3d4e5f6789012345678abcdef01")).toBe(
      "https://cdn.discordapp.com/avatars/200000000000000001/a_a1b2c3d4e5f6789012345678abcdef01.gif?size=128",
    );
    expect(discordAvatarUrl("200000000000000001", null)).toBe(
      `https://cdn.discordapp.com/embed/avatars/${Number((200000000000000001n >> 22n) % 6n)}.png`,
    );
  });

  it("builds a static server icon url and skips missing or invalid hashes", () => {
    expect(discordGuildIconUrl("100000000000000001", "a1b2c3d4e5f6789012345678abcdef01")).toBe(
      "https://cdn.discordapp.com/icons/100000000000000001/a1b2c3d4e5f6789012345678abcdef01.png?size=64",
    );
    expect(discordGuildIconUrl("100000000000000001", "a_a1b2c3d4e5f6789012345678abcdef01")).toBe(
      "https://cdn.discordapp.com/icons/100000000000000001/a_a1b2c3d4e5f6789012345678abcdef01.png?size=64",
    );
    expect(discordGuildIconUrl("100000000000000001", null)).toBeNull();
    expect(discordGuildIconUrl("100000000000000001", "not-a-hash")).toBeNull();
    expect(discordGuildIconUrl("not-a-guild", "a1b2c3d4e5f6789012345678abcdef01")).toBeNull();
  });

  it("builds a guild member avatar url and skips missing hashes", () => {
    expect(discordGuildAvatarUrl("100000000000000001", "200000000000000001", "a1b2c3d4e5f6789012345678abcdef01")).toBe(
      "https://cdn.discordapp.com/guilds/100000000000000001/users/200000000000000001/avatars/a1b2c3d4e5f6789012345678abcdef01.png?size=128",
    );
    expect(discordGuildAvatarUrl("100000000000000001", "200000000000000001", "a_a1b2c3d4e5f6789012345678abcdef01")).toBe(
      "https://cdn.discordapp.com/guilds/100000000000000001/users/200000000000000001/avatars/a_a1b2c3d4e5f6789012345678abcdef01.gif?size=128",
    );
    expect(discordGuildAvatarUrl("100000000000000001", "200000000000000001", null)).toBeNull();
  });

  it("orders guild, global, and default avatar sources", () => {
    const sources = discordMemberAvatarSources({
      guildId: "100000000000000001",
      userId: "200000000000000001",
      guildAvatar: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      avatar: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    });
    expect(sources).toEqual([
      "https://cdn.discordapp.com/guilds/100000000000000001/users/200000000000000001/avatars/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png?size=128",
      "https://cdn.discordapp.com/avatars/200000000000000001/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.png?size=128",
      discordDefaultAvatarUrl("200000000000000001"),
    ]);
    expect(nextMemberAvatarSource(sources, sources[0] ?? null)).toBe(sources[1]);
    expect(nextMemberAvatarSource(sources, sources[1] ?? null)).toBe(sources[2]);
    expect(nextMemberAvatarSource(sources, sources[2] ?? null)).toBeNull();
  });
});
