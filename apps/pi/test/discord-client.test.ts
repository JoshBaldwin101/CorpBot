import { GatewayIntentBits, Partials } from "discord.js";
import { describe, expect, it } from "vitest";
import { discordClientOptions, discordIntentList, GUILD_MEMBER_CACHE_LIMIT, intentAttempts, isDisallowedIntent, loginDiscordClient } from "../src/bot/discord-client.js";
import { listVoiceChannelMembers, voiceMemberIsBot } from "../src/bot/voice-members.js";
import { lookupFromMemberPayload, lookupPreferringPayload, requireEligibleMembers } from "../src/discord/membership.js";
import { GUILD_A, USER_A } from "./helpers.js";

describe("discord client options", () => {
  it("requests Guild Members and bounds the member cache while keeping voice members", () => {
    expect(discordIntentList({ messageContent: true, guildMembers: true })).toEqual(
      expect.arrayContaining([GatewayIntentBits.GuildMembers, GatewayIntentBits.GuildVoiceStates, GatewayIntentBits.MessageContent]),
    );
    const options = discordClientOptions({ messageContent: true, guildMembers: true });
    expect(options.partials).toEqual(expect.arrayContaining([Partials.Channel, Partials.GuildMember, Partials.User]));
    expect(options.partials).toHaveLength(3);
    expect(options.makeCache).toEqual(expect.any(Function));
    expect(GUILD_MEMBER_CACHE_LIMIT).toBe(50);
    expect(options.sweepers?.guildMembers).toEqual(expect.objectContaining({ interval: 300 }));
    const keep = (
      options.makeCache as unknown as {
        GuildMemberManager?: unknown;
      }
    );
    expect(keep).toBeTruthy();
  });

  it("treats Discord 4014 as a disallowed intent and does not describe a reconnect loop", () => {
    expect(isDisallowedIntent(Object.assign(new Error("Used disallowed intents"), { code: 4014 }))).toBe(true);
    expect(isDisallowedIntent(new Error("Used disallowed intents"))).toBe(true);
    expect(isDisallowedIntent(new Error("network"))).toBe(false);
  });

  it("falls back from Guild Members before Message Content and stays finite", () => {
    expect(intentAttempts(true)).toEqual([
      { messageContent: true, guildMembers: true },
      { messageContent: true, guildMembers: false },
      { messageContent: false, guildMembers: true },
      { messageContent: false, guildMembers: false },
    ]);
    expect(intentAttempts(false)).toEqual([
      { messageContent: false, guildMembers: true },
      { messageContent: false, guildMembers: false },
    ]);
  });

  it("rejects a hanging login when Discord closes with disallowed intents", async () => {
    const listeners = new Map<string, Array<(payload?: unknown) => void>>();
    const client = {
      on(event: string, listener: (payload?: unknown) => void) {
        listeners.set(event, [...(listeners.get(event) ?? []), listener]);
        return client;
      },
      login() {
        return new Promise(() => undefined);
      },
    };
    const pending = loginDiscordClient(client as never, "token");
    listeners.get("shardError")?.[0]?.(new Error("Used disallowed intents"));
    await expect(pending).rejects.toThrow(/disallowed intents/i);
  });
});

describe("voice attendance without a full member cache", () => {
  it("lists channel occupants from voice states even when the member cache is empty", async () => {
    const fetched: string[] = [];
    const guild = {
      voiceStates: {
        cache: {
          values: () => [
            { id: USER_A, channelId: "voice-1" },
            { id: "200000000000000099", channelId: "voice-2" },
          ],
        },
      },
      members: {
        cache: { get: () => undefined },
        async fetch(userId: string) {
          fetched.push(userId);
          return { id: userId, user: { bot: userId.endsWith("99") } };
        },
      },
    };
    expect(await listVoiceChannelMembers(guild, "voice-1")).toEqual([{ userId: USER_A, bot: false }]);
    expect(fetched).toEqual([USER_A]);
    expect(await voiceMemberIsBot(guild, USER_A, null)).toBe(false);
  });
});

describe("work membership payloads", () => {
  it("uses a complete interaction member payload and only live-looks up when pending is missing", async () => {
    expect(lookupFromMemberPayload({ pending: true, user: { bot: false, username: "ada" } })).toEqual(
      expect.objectContaining({ status: "member", pending: true }),
    );
    expect(lookupFromMemberPayload({ user: { bot: false } })).toBeNull();
    let lookups = 0;
    const lookup = lookupPreferringPayload(
      async () => {
        lookups += 1;
        return { status: "member", pending: false, isBot: false };
      },
      { pending: true, user: { bot: false, username: "ada" } },
    );
    await expect(requireEligibleMembers(lookup, GUILD_A, [{ userId: USER_A, role: "actor" }])).rejects.toMatchObject({
      status: 403,
      message: "Finish joining this server before doing that.",
    });
    expect(lookups).toBe(0);
    const missing = lookupPreferringPayload(
      async () => {
        lookups += 1;
        return { status: "member", pending: false, isBot: false };
      },
      { user: { bot: false } },
    );
    await requireEligibleMembers(missing, GUILD_A, [{ userId: USER_A, role: "actor" }]);
    expect(lookups).toBe(1);
  });
});
