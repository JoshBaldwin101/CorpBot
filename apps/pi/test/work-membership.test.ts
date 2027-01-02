import { afterEach, describe, expect, it } from "vitest";
import type { Client } from "discord.js";
import { wireBot } from "../src/bot/client.js";
import { parsePrefix } from "../src/bot/execute.js";
import { GUILD_A, USER_A, eligibleLookup, primeWork, tempApp, walletBalance } from "./helpers.js";

const apps: { close(): void }[] = [];

afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe("work screening", () => {
  it("maps every work alias onto the same command", () => {
    expect(parsePrefix("!work")).toEqual({ command: "work" });
    expect(parsePrefix("!w")).toEqual({ command: "work" });
    expect(parsePrefix("!W")).toEqual({ command: "work" });
  });

  it("refuses pending members for /work, !work and !w without minting", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 7, 0);
    let interactionHandler: ((interaction: unknown) => void) | undefined;
    let messageHandler: ((message: unknown) => void) | undefined;
    const client = {
      once() {},
      on(event: string, listener: (payload: unknown) => void) {
        if (event === "interactionCreate") interactionHandler = listener;
        if (event === "messageCreate") messageHandler = listener;
      },
      guilds: { cache: { values: () => [] } },
    };
    wireBot(
      client as unknown as Client,
      app.services,
      "https://corpbot.test",
      undefined,
      undefined,
      undefined,
      eligibleLookup({ [USER_A]: { status: "member", pending: true } }),
    );

    const slashCaptured: { content?: string } = {};
    interactionHandler?.({
      commandName: "work",
      guildId: GUILD_A,
      id: "work-pending",
      user: { id: USER_A, username: "ada", globalName: "Ada", bot: false },
      member: { pending: true, user: { bot: false, username: "ada" } },
      isButton: () => false,
      isAnySelectMenu: () => false,
      isModalSubmit: () => false,
      isAutocomplete: () => false,
      isChatInputCommand: () => true,
      options: { getSubcommand: () => null, getUser: () => null, getString: () => null, getInteger: () => null },
      reply: async (payload: { content: string }) => {
        slashCaptured.content = payload.content;
      },
    });
    await flush();
    expect(slashCaptured.content).toBe("Finish joining this server before doing that.");

    for (const content of ["!work", "!w"]) {
      const captured: { content?: string } = {};
      messageHandler?.({
        id: `msg-${content}`,
        content,
        author: { id: USER_A, username: "ada", globalName: "Ada", bot: false },
        guild: { id: GUILD_A, ownerId: USER_A },
        member: { pending: true, user: { bot: false, username: "ada" } },
        mentions: { users: new Map(), members: new Map() },
        reply: async (text: string) => {
          captured.content = text;
        },
      });
      await flush();
      expect(captured.content).toBe("Finish joining this server before doing that.");
    }

    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(0);
    expect(app.sqlite.prepare("SELECT COUNT(*) AS count FROM accounts WHERE owner_user_id = ?").get(USER_A)).toEqual({ count: 0 });
  });

  it("still pays an eligible member and keeps the work cooldown", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 7, 60);
    let interactionHandler: ((interaction: unknown) => void) | undefined;
    const client = {
      once() {},
      on(event: string, listener: (payload: unknown) => void) {
        if (event === "interactionCreate") interactionHandler = listener;
      },
      guilds: { cache: { values: () => [] } },
    };
    wireBot(client as unknown as Client, app.services, "https://corpbot.test", undefined, undefined, undefined, eligibleLookup());
    const captured: { content?: string } = {};
    const work = {
      commandName: "work",
      guildId: GUILD_A,
      id: "work-ok",
      user: { id: USER_A, username: "ada", globalName: "Ada", bot: false },
      member: { pending: false, user: { bot: false, username: "ada", globalName: "Ada" } },
      isButton: () => false,
      isAnySelectMenu: () => false,
      isModalSubmit: () => false,
      isAutocomplete: () => false,
      isChatInputCommand: () => true,
      options: { getSubcommand: () => null, getUser: () => null, getString: () => null, getInteger: () => null },
      reply: async (payload: { content: string }) => {
        captured.content = payload.content;
      },
    };
    interactionHandler?.(work);
    await flush();
    expect(captured.content).toContain("Earned 7 CR");
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(7);
    interactionHandler?.({ ...work, id: "work-again" });
    await flush();
    expect(captured.content).toMatch(/again|cooldown|Next wage/i);
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(7);
  });
});
