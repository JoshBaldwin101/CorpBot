import { discordDefaultAvatarUrl, discordMemberAvatarSources } from "@corpbot/shared";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MemberIdentity } from "./MemberIdentity.js";

const person = {
  userId: "200000000000000001",
  name: "Ada",
  username: "ada",
  avatar: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  guildAvatar: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
};

describe("member identity", () => {
  it("renders a compact interactive chip", () => {
    const html = renderToStaticMarkup(createElement(MemberIdentity, { guildId: "100000000000000001", person }));
    expect(html).toContain("Ada");
    expect(html).toContain("Identity for Ada");
    expect(html).toContain(
      "https://cdn.discordapp.com/guilds/100000000000000001/users/200000000000000001/avatars/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png?size=128",
    );
  });

  it("renders a non-interactive chip without a button", () => {
    const html = renderToStaticMarkup(createElement(MemberIdentity, { guildId: "100000000000000001", person, interactive: false }));
    expect(html).toContain("Ada");
    expect(html).not.toContain("<button");
  });

  it("falls through guild, global, and default avatar sources", () => {
    const sources = discordMemberAvatarSources({
      guildId: "100000000000000001",
      userId: person.userId,
      guildAvatar: person.guildAvatar,
      avatar: person.avatar,
    });
    expect(sources[0]).toContain("/guilds/");
    expect(sources[1]).toContain("/avatars/");
    expect(sources[2]).toBe(discordDefaultAvatarUrl(person.userId));
  });

  it("does not render a raw Discord user ID on the closed chip", () => {
    const html = renderToStaticMarkup(createElement(MemberIdentity, { guildId: "100000000000000001", person }));
    expect(html).toContain("Identity for Ada");
    expect(html).not.toContain("Copy user ID");
    expect(html).not.toContain(`>${person.userId}<`);
  });
});
