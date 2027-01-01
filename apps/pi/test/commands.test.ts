import { afterEach, describe, expect, it } from "vitest";
import { commandDefinitions } from "../src/bot/definitions.js";
import { executePrefix, executeSlash, helpText, parsePrefix, WORK_SLASH_NAMES } from "../src/bot/execute.js";
import { GUILD_A, USER_A, USER_B, person, primeWork, tempApp, walletBalance } from "./helpers.js";

const apps: { close(): void }[] = [];
afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

describe("command adapters", () => {
  it("registers work aliases and routes them through the same ledger operation", () => {
    const names = commandDefinitions.map((command) => command.name);
    expect(names).toEqual(expect.arrayContaining(["work", "balance", "pay", "corporation", "setup"]));
    expect(names).not.toContain("w");
    expect(names).not.toContain("bal");
    expect(names).not.toContain("status");
    expect(names).not.toContain("company");
    expect(WORK_SLASH_NAMES).toEqual(["work"]);
    expect(parsePrefix("!W")).toEqual({ command: "work" });
    expect(parsePrefix("!work")).toEqual({ command: "work" });
    expect(parsePrefix("!work please")).toBeNull();
    expect(parsePrefix("!pay")).toBeNull();
    expect(parsePrefix("!BALANCE")).toEqual({ command: "balance" });
    expect(parsePrefix("!bal")).toEqual({ command: "balance" });
    expect(parsePrefix("!setup")).toEqual({ command: "setup" });
    expect(parsePrefix("!STATUS")).toEqual({ command: "status" });
    expect(parsePrefix("!help")).toEqual({ command: "help" });
    expect(parsePrefix("!Help extra")).toBeNull();
    expect(parsePrefix("!setup now")).toBeNull();
    expect(parsePrefix("!status please")).toBeNull();
    expect(parsePrefix(`!balance <@${USER_B}>`)).toEqual({ command: "balance", targetUserId: USER_B });
    expect(parsePrefix(`!bal <@!${USER_B}>`)).toEqual({ command: "balance", targetUserId: USER_B });
    expect(parsePrefix("!balance foo")).toBeNull();
    expect(parsePrefix(`!balance <@${USER_B}> extra`)).toBeNull();
    expect(parsePrefix("!nope")).toBeNull();

    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 10, 0);
    const call = {
      guildId: GUILD_A,
      user: person(USER_A, "ada"),
      idempotencyKey: "same-interaction",
      origin: "https://corpbot.app",
      options: {},
    };
    const slash = executeSlash(app.services, { ...call, name: "work" });
    const prefix = executePrefix(app.services, { ...call, invocation: parsePrefix("!work")! });
    const short = executePrefix(app.services, { ...call, invocation: parsePrefix("!w")! });
    expect(slash).toBe("Worked independently. Earned 10 CR. Your balance is 10 CR.");
    expect(executeSlash(app.services, { ...call, name: "w" })).toBe("That command is now /work.");
    expect(prefix).toBe(slash);
    expect(short).toBe(slash);
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(10);

    const balance = executeSlash(app.services, { ...call, name: "balance" });
    expect(executeSlash(app.services, { ...call, name: "bal" })).toBe("That command is now /balance.");
    expect(executePrefix(app.services, { ...call, invocation: parsePrefix("!balance")! })).toBe(balance);
    expect(executePrefix(app.services, { ...call, invocation: parsePrefix("!bal")! })).toBe(balance);

    const setup = executeSlash(app.services, { ...call, name: "setup", guildOwnerId: USER_A });
    expect(setup).toContain("https://corpbot.app/app/");
    expect(executePrefix(app.services, { ...call, guildOwnerId: USER_A, invocation: parsePrefix("!setup")! })).toBe(setup);
    expect(executeSlash(app.services, { ...call, name: "setup", user: person(USER_B, "bea"), memberPermissions: 0n })).toBe(
      "The server owner or an Administrator has to open settings.",
    );
    expect(executeSlash(app.services, { ...call, name: "setup", user: person(USER_B, "bea"), memberPermissions: 0x8n })).toContain(
      "https://corpbot.app/app/",
    );

    const status = executeSlash(app.services, { ...call, name: "status" });
    expect(executePrefix(app.services, { ...call, invocation: parsePrefix("!status")! })).toBe(status);

    const help = helpText();
    expect(help).toContain("/");
    expect(executePrefix(app.services, { ...call, invocation: { command: "help" } })).toBe(help);
    expect(executePrefix(app.services, { ...call, guildId: null, invocation: { command: "help" } })).toBe(help);
    expect(executeSlash(app.services, { ...call, name: "work", guildId: null })).toContain("separate ledger");
    expect(executePrefix(app.services, { ...call, guildId: null, invocation: { command: "balance" } })).toContain("separate ledger");

    app.services.universe.updateSettings(GUILD_A, USER_A, { workMin: 25, workMax: 25 });
    app.services.economy.work({ guildId: GUILD_A, person: person(USER_B, "bea"), idempotencyKey: "bea-wage" });
    const lookedUp = executePrefix(app.services, {
      ...call,
      invocation: { command: "balance", targetUserId: USER_B },
      target: person(USER_B, "bea"),
    });
    expect(lookedUp).toBe("bea has 25 CR.");
    expect(executeSlash(app.services, { ...call, name: "balance" })).toBe("Balance 10 CR.");
    expect(walletBalance(app.sqlite, GUILD_A, USER_B)).toBe(25);
  });
});
