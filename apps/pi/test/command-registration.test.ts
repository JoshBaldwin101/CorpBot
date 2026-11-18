import { describe, expect, it } from "vitest";
import {
  assertRegisterScope,
  otherInstalledApplications,
  parseRegisterScope,
  planGuildDuplicateRemoval,
  planLegacyRemoval,
  readRegisteredCommands,
  type RegisteredCommand,
} from "../src/command-registration.js";

const APP = "1572114727738548255";
const OTHER = "999";

function command(id: string, name: string, type = 1, applicationId: string | null = APP): RegisteredCommand {
  return { id, name, type, applicationId };
}

describe("command registration scope", () => {
  it("defaults production registration to global and keeps guild registration opt-in", () => {
    expect(parseRegisterScope(undefined)).toBe("global");
    expect(parseRegisterScope("")).toBe("global");
    expect(parseRegisterScope(" GLOBAL ")).toBe("global");
    expect(parseRegisterScope("guild")).toBe("guild");
    expect(parseRegisterScope("clear-guild")).toBe("clear-guild");
    expect(() => parseRegisterScope("local")).toThrow(/REGISTER_SCOPE/);
    expect(assertRegisterScope("global", null)).toBeNull();
    expect(() => assertRegisterScope("global", "123")).toThrow(/Unset REGISTER_GUILD_ID/);
    expect(assertRegisterScope("guild", "123")).toBe("123");
    expect(() => assertRegisterScope("clear-guild", null)).toThrow(/REGISTER_GUILD_ID is required/);
  });
});

describe("guild duplicate removal", () => {
  const globalCommands = [
    command("g-work", "work"),
    command("g-w", "w"),
    command("g-balance", "balance"),
    command("g-bal", "bal"),
  ];

  it("keeps aliases and removes only guild commands with the same name and type", () => {
    const guildCommands = [
      command("s-work", "work"),
      command("s-w", "w"),
      command("s-balance", "balance"),
      command("s-bal", "bal"),
      command("s-debug", "debug"),
      command("s-user-work", "work", 2),
    ];
    const plan = planGuildDuplicateRemoval(globalCommands, guildCommands, APP);
    expect(plan.matches.map((entry) => entry.id)).toEqual(["s-work", "s-w", "s-balance", "s-bal"]);
    expect(plan.skippedForeign).toEqual([]);
  });

  it("does not treat a different application as an overlapping CorpBot command", () => {
    const plan = planGuildDuplicateRemoval(globalCommands, [command("foreign-work", "work", 1, OTHER)], APP);
    expect(plan.matches).toEqual([]);
    expect(plan.skippedForeign.map((entry) => entry.id)).toEqual(["foreign-work"]);
  });

  it("reads Discord command payloads without collapsing aliases", () => {
    const commands = readRegisteredCommands([
      { id: "1", application_id: APP, name: "work", type: 1 },
      { id: "2", application_id: APP, name: "w", type: 1 },
    ]);
    expect(commands.map((entry) => entry.name)).toEqual(["work", "w"]);
  });

  it("removes a stale guild /company registration", () => {
    const plan = planLegacyRemoval([command("old", "company"), command("kept", "corporation"), command("foreign", "company", 1, OTHER)], APP);
    expect(plan.map((entry) => entry.id)).toEqual(["old"]);
  });

  it("lists integrations that are not this application", () => {
    const others = otherInstalledApplications(
      [
        { name: "CorpBot", application: { id: APP, name: "CorpBot" }, account: { id: APP, name: "CorpBot" } },
        { name: "OtherBot", application: { id: OTHER, name: "OtherBot" } },
      ],
      APP,
    );
    expect(others).toEqual([{ id: OTHER, name: "OtherBot" }]);
  });
});
