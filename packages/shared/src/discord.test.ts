import { describe, expect, it } from "vitest";
import { discordAvatarHash, discordAvatarUrl } from "./discord.js";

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
});
