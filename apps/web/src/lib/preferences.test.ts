import { describe, expect, it } from "vitest";
import type { GuildStorage } from "./guilds.js";
import { DEFAULT_PREFERENCES, loadPreferences, savePreferences } from "./preferences.js";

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

describe("preferences", () => {
  it("starts from defaults when nothing is stored", () => {
    expect(loadPreferences("user", memory())).toEqual(DEFAULT_PREFERENCES);
  });

  it("keeps valid fields when other fields are unusable", () => {
    const storage = memory({
      "corpbot.prefs.user": JSON.stringify({
        defaultGuild: "100000000000000002",
        chartStyle: "stepped",
        defaultRange: "1Y",
        timeFormat: "sometimes",
      }),
    });
    expect(loadPreferences("user", storage)).toEqual({
      defaultGuild: "100000000000000002",
      chartStyle: "stepped",
      defaultRange: "1Y",
      timeFormat: "12h",
    });
  });

  it("falls back completely when the stored value is not an object", () => {
    const storage = memory({
      "corpbot.prefs.user": JSON.stringify(["stepped"]),
      "corpbot.prefs.other": "{",
    });
    expect(loadPreferences("user", storage)).toEqual(DEFAULT_PREFERENCES);
    expect(loadPreferences("other", storage)).toEqual(DEFAULT_PREFERENCES);
    expect(loadPreferences("user", memory({ "corpbot.prefs.user": JSON.stringify({ chartStyle: "nope", timeFormat: "24h" }) }))).toEqual({
      ...DEFAULT_PREFERENCES,
      timeFormat: "24h",
    });
  });

  it("stores one copy per user and ignores a blank default server", () => {
    const storage = memory();
    savePreferences(
      "user",
      { defaultGuild: "   ", chartStyle: "stepped", defaultRange: "ALL", timeFormat: "24h" },
      storage,
    );
    savePreferences("other", { ...DEFAULT_PREFERENCES, defaultRange: "1M" }, storage);
    expect(loadPreferences("user", storage)).toEqual({
      defaultGuild: "last",
      chartStyle: "stepped",
      defaultRange: "ALL",
      timeFormat: "24h",
    });
    expect(loadPreferences("other", storage).defaultRange).toBe("1M");
    expect(loadPreferences("user", storage)).not.toBe(DEFAULT_PREFERENCES);
  });
});
