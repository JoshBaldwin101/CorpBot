import { describe, expect, it } from "vitest";
import { discordDefaultAvatarUrl, discordMemberAvatarSources } from "@corpbot/shared";
import { avatarSourceAfterFailures } from "./member-identity-overlay";

describe("avatar fallback", () => {
  it("walks guild, global, default, then initials without skipping on repeated failures", () => {
    const sources = discordMemberAvatarSources({
      guildId: "100000000000000001",
      userId: "200000000000000001",
      guildAvatar: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      avatar: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    });
    const failed = new Set<string>();
    expect(avatarSourceAfterFailures(sources, failed)).toBe(sources[0]);
    failed.add(sources[0]!);
    failed.add(sources[0]!);
    expect(avatarSourceAfterFailures(sources, failed)).toBe(sources[1]);
    failed.add(sources[1]!);
    expect(avatarSourceAfterFailures(sources, failed)).toBe(discordDefaultAvatarUrl("200000000000000001"));
    failed.add(sources[2]!);
    expect(avatarSourceAfterFailures(sources, failed)).toBeNull();
  });
});
