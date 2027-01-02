import { GatewayIntentBits, Options, Partials, type Client, type ClientOptions } from "discord.js";

export const GUILD_MEMBER_CACHE_LIMIT = 50;
export const DIRECTORY_RESYNC_MS = 15 * 60 * 1000;

export function discordIntentList(input: { messageContent: boolean; guildMembers: boolean }): GatewayIntentBits[] {
  const intents = [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates];
  if (input.messageContent) intents.push(GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent);
  if (input.guildMembers) intents.push(GatewayIntentBits.GuildMembers);
  return intents;
}

export function discordClientOptions(input: { messageContent: boolean; guildMembers: boolean; selfId?: () => string | undefined }): ClientOptions {
  return {
    intents: discordIntentList(input),
    partials: [Partials.Channel, Partials.GuildMember, Partials.User],
    allowedMentions: { parse: [] },
    makeCache: Options.cacheWithLimits({
      ...Options.DefaultMakeCacheSettings,
      GuildMemberManager: {
        maxSize: GUILD_MEMBER_CACHE_LIMIT,
        keepOverLimit: (member) => member.id === (input.selfId?.() ?? member.client.user?.id) || Boolean(member.voice.channelId),
      },
    }),
    sweepers: {
      ...Options.DefaultSweeperSettings,
      guildMembers: {
        interval: 300,
        filter: () => (member) => member.id !== member.client.user?.id && !member.voice.channelId,
      },
    },
  };
}

export function isDisallowedIntent(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  const code = typeof error === "object" && error && "code" in error ? Number((error as { code: unknown }).code) : 0;
  return (
    code === 4014 ||
    code === 4013 ||
    message.toLowerCase().includes("disallowed intent") ||
    message.toLowerCase().includes("privileged intent")
  );
}

export function intentAttempts(messageContent: boolean): Array<{ messageContent: boolean; guildMembers: boolean }> {
  const attempts = [
    { messageContent, guildMembers: true },
    { messageContent, guildMembers: false },
    { messageContent: false, guildMembers: true },
    { messageContent: false, guildMembers: false },
  ];
  return attempts.filter(
    (attempt, index) =>
      (messageContent || !attempt.messageContent) &&
      attempts.findIndex((other) => other.messageContent === attempt.messageContent && other.guildMembers === attempt.guildMembers) === index,
  );
}

export async function loginDiscordClient(client: Pick<Client, "login" | "on">, token: string): Promise<void> {
  let settled = false;
  await new Promise<void>((resolve, reject) => {
    const failIfDisallowed = (error: unknown) => {
      if (settled || !isDisallowedIntent(error)) return;
      settled = true;
      reject(error instanceof Error ? error : new Error("Used disallowed intents"));
    };
    client.on("shardError", failIfDisallowed);
    client.on("shardDisconnect", (event: { code?: number }) => {
      if (event?.code === 4014 || event?.code === 4013) {
        failIfDisallowed(Object.assign(new Error("Used disallowed intents"), { code: event.code }));
      }
    });
    void client.login(token).then(
      () => {
        if (settled) return;
        settled = true;
        resolve();
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        reject(error);
      },
    );
  });
}
