import { describe, expect, it } from "vitest";
import { forgetGuild, installedGuilds, manageableUninstalled, rememberGuild, selectGuild, type GuildStorage } from "./guilds.js";

function memory(initial: Record<string, string> = {}): GuildStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (key) => data[key] ?? null,
    setItem: (key, value) => {
      data[key] = value;
    },
    removeItem: (key) => {
      delete data[key];
    },
  };
}

const guilds = [
  { id: "100000000000000003", name: "Zeta", botInstalled: true, canManage: false },
  { id: "100000000000000001", name: "Alpha", botInstalled: false, canManage: true },
  { id: "100000000000000002", name: "Beta", botInstalled: true, canManage: true },
];

describe("guild selection", () => {
  it("lists installed servers and manageable installs separately", () => {
    expect(installedGuilds(guilds).map((guild) => guild.name)).toEqual(["Beta", "Zeta"]);
    expect(manageableUninstalled(guilds).map((guild) => guild.name)).toEqual(["Alpha"]);
  });

  it("prefers a deep link, then the last accessible choice, then a stable default", () => {
    const storage = memory();
    expect(selectGuild(guilds, { userId: "user", deepLink: "100000000000000003", storage })?.name).toBe("Zeta");
    expect(selectGuild(guilds, { userId: "user", deepLink: "100000000000000001", storage })?.name).toBe("Beta");
    rememberGuild("user", "100000000000000003", storage);
    expect(selectGuild(guilds, { userId: "user", storage })?.name).toBe("Zeta");
    forgetGuild("user", storage);
    expect(selectGuild(guilds, { userId: "user", storage })?.name).toBe("Beta");
    rememberGuild("user", "100000000000000001", storage);
    expect(selectGuild(guilds, { userId: "user", storage })?.name).toBe("Beta");
  });

  it("opens a pinned server when it is still installed, and otherwise keeps the last visit", () => {
    const storage = memory();
    rememberGuild("user", "100000000000000003", storage);
    expect(selectGuild(guilds, { userId: "user", storage, defaultGuild: "100000000000000002" })?.name).toBe("Beta");
    expect(selectGuild(guilds, { userId: "user", storage, defaultGuild: "last" })?.name).toBe("Zeta");
    expect(selectGuild(guilds, { userId: "user", storage, defaultGuild: "100000000000000001" })?.name).toBe("Zeta");
    expect(selectGuild(guilds, { userId: "user", storage, defaultGuild: "999" })?.name).toBe("Zeta");
    expect(
      selectGuild(guilds, {
        userId: "user",
        deepLink: "100000000000000003",
        storage,
        defaultGuild: "100000000000000002",
      })?.name,
    ).toBe("Zeta");
  });
});
