import { afterEach, describe, expect, it } from "vitest";
import { commandDefinitions } from "../src/bot/definitions.js";
import { executePrefix, executeSlash, parsePrefix, WORK_SLASH_NAMES } from "../src/bot/execute.js";
import { GUILD_A, USER_A, person, primeWork, tempApp, walletBalance } from "./helpers.js";

const apps: { close(): void }[] = [];
afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

describe("command adapters", () => {
  it("registers work aliases and routes them through the same ledger operation", () => {
    const names = commandDefinitions.map((command) => command.name);
    expect(names).toEqual(expect.arrayContaining(["work", "w", "balance", "bal", "pay", "corporation", "setup", "status"]));
    expect(names).not.toContain("company");
    expect(WORK_SLASH_NAMES).toEqual(["work", "w"]);
    expect(parsePrefix("!W")).toBe("work");
    expect(parsePrefix("!work")).toBe("work");
    expect(parsePrefix("!work please")).toBeNull();
    expect(parsePrefix("!pay")).toBeNull();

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
    const alias = executeSlash(app.services, { ...call, name: "w" });
    const prefix = executePrefix(app.services, call);
    expect(alias).toBe(slash);
    expect(prefix).toBe(slash);
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(10);
    expect(executeSlash(app.services, { ...call, name: "setup" })).toContain("https://corpbot.app/app/");
    expect(executeSlash(app.services, { ...call, name: "work", guildId: null })).toContain("separate ledger");
  });
});
