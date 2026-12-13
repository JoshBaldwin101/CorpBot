import { describe, expect, it } from "vitest";
import { commandDefinitions } from "../src/bot/definitions.js";
import {
  assertCommandShapes,
  assertRegisterScope,
  describeCommandShapes,
  otherInstalledApplications,
  parseRegisterScope,
  planDuplicateCleanup,
  planGuildDuplicateRemoval,
  planLegacyRemoval,
  readCommandShapes,
  readGuildIds,
  readRegisteredCommands,
  type CommandOptionShape,
  type CommandShape,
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

  it("requires a match only for the explicit cleanup", () => {
    const plan = planGuildDuplicateRemoval(globalCommands, [command("foreign-work", "work", 1, OTHER)], APP);
    expect(planDuplicateCleanup(plan, "required")).toEqual({ remove: [], error: "foreign" });
    expect(planDuplicateCleanup(plan, "if-present")).toEqual({ remove: [], error: null });
    const unrelated = planGuildDuplicateRemoval(globalCommands, [command("s-debug", "debug")], APP);
    expect(planDuplicateCleanup(unrelated, "required").error).toBe("unrelated");
    expect(planDuplicateCleanup(unrelated, "if-present")).toEqual({ remove: [], error: null });
    const overlap = planGuildDuplicateRemoval(globalCommands, [command("s-work", "work")], APP);
    expect(planDuplicateCleanup(overlap, "if-present").remove.map((entry) => entry.id)).toEqual(["s-work"]);
  });

  it("reads guild ids and rejects a list entry without one", () => {
    expect(readGuildIds([{ id: "1572068792794877983", name: "Server" }])).toEqual(["1572068792794877983"]);
    expect(readGuildIds([])).toEqual([]);
    expect(() => readGuildIds([{ name: "Server" }])).toThrow(/missing an id/);
  });
});

describe("registered command shapes", () => {
  const expected = readCommandShapes(commandDefinitions);

  it("keeps the unified /pay options and the retired corporation subcommands out of the definition", () => {
    const pay = expected.find((command) => command.name === "pay");
    expect(pay?.options.map((option) => option.name)).toEqual(["amount", "user", "corporation", "from", "memo"]);
    expect(pay?.options[0]).toMatchObject({ required: true, autocomplete: false });
    expect(pay?.options.find((option) => option.name === "corporation")?.autocomplete).toBe(true);
    expect(pay?.options.find((option) => option.name === "from")?.autocomplete).toBe(true);
    const corporation = expected.find((command) => command.name === "corporation");
    expect(corporation?.options.map((option) => option.name)).toEqual([
      "create",
      "info",
      "leave",
      "offer-employment",
      "members",
      "profile-edit",
    ]);
    const profileEdit = corporation?.options.find((option) => option.name === "profile-edit");
    expect(profileEdit?.options.map((option) => option.name)).toEqual(["corporation", "intro", "logo", "remove-logo"]);
    expect(profileEdit?.options.find((option) => option.name === "remove-logo")).toMatchObject({
      type: 5,
      required: false,
      autocomplete: false,
    });
    expect(expected.map((command) => command.name).sort()).toEqual(["bal", "balance", "corporation", "pay", "setup", "w", "work"]);
    expect(describeCommandShapes(expected)).toContain("/pay amount* user corporation+ from+ memo");
    const work = expected.find((entry) => entry.name === "work");
    expect(work?.options.map((option) => option.name)).toEqual(["employer"]);
    expect(work?.options[0]).toMatchObject({ required: false, autocomplete: true });
    expect(expected.find((entry) => entry.name === "w")?.options).toEqual([]);
    expect(describeCommandShapes(expected)).toContain("/work employer+");
    expect(describeCommandShapes(expected)).not.toContain("/w employer");
  });

  it("accepts a Discord payload that omits false flags and rejects stale payment commands", () => {
    assertCommandShapes(expected, readCommandShapes(expected.map(toWireCommand)));
    const stale = structuredClone(expected);
    const pay = stale.find((command) => command.name === "pay");
    if (!pay) throw new Error("missing pay");
    pay.options = [
      option("user", 6, true),
      option("amount", 4, true),
    ];
    const corporation = stale.find((command) => command.name === "corporation");
    corporation?.options.push(option("deposit", 1, false), option("pay", 1, false));
    expect(() => assertCommandShapes(expected, stale)).toThrow(/\/pay options: expected amount\* user corporation\+ from\+ memo/);
    expect(() => assertCommandShapes(expected, stale)).toThrow(/ deposit pay$/);
  });
});

function option(name: string, type: number, required: boolean): CommandOptionShape {
  return { name, type, required, autocomplete: false, options: [] };
}

function toWireCommand(command: CommandShape) {
  return {
    id: "command-id",
    application_id: APP,
    type: command.type,
    name: command.name,
    description: "ignored",
    options: command.options.map(toWireOption),
  };
}

function toWireOption(optionShape: CommandOptionShape): Record<string, unknown> {
  const wire: Record<string, unknown> = { name: optionShape.name, type: optionShape.type, description: "ignored" };
  if (optionShape.required) wire.required = true;
  if (optionShape.autocomplete) wire.autocomplete = true;
  if (optionShape.options.length > 0) wire.options = optionShape.options.map(toWireOption);
  return wire;
}

describe("installed applications", () => {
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
