import {
  Client,
  GatewayIntentBits,
  MessageFlags,
  Partials,
  REST,
  Routes,
  type ChatInputCommandInteraction,
  type Client as DiscordClient,
  type Guild,
  type GuildMember,
} from "discord.js";
import type { Services } from "../domains/services.js";
import { executePrefix, executeSlash, parsePrefix, type PersonRef } from "./execute.js";

const ADMINISTRATOR = 0x8n;
const MANAGE_GUILD = 0x20n;

export function createDiscordAdminChecker(token: string) {
  const rest = new REST({ version: "10" }).setToken(token);
  return async (guildId: string, userId: string): Promise<boolean> => {
    try {
      const [guild, member] = await Promise.all([
        rest.get(Routes.guild(guildId)) as Promise<GuildPayload>,
        rest.get(Routes.guildMember(guildId, userId)) as Promise<MemberPayload>,
      ]);
      if (guild.owner_id === userId) return true;
      let permissions = 0n;
      for (const role of guild.roles) {
        if (role.id === guildId || member.roles.includes(role.id)) permissions |= BigInt(role.permissions);
      }
      return (permissions & ADMINISTRATOR) === ADMINISTRATOR || (permissions & MANAGE_GUILD) === MANAGE_GUILD;
    } catch {
      return false;
    }
  };
}

type GuildPayload = { owner_id: string; roles: { id: string; permissions: string }[] };
type MemberPayload = { roles: string[] };

export async function startBot(input: {
  token: string;
  messageContent: boolean;
  origin: string;
  services: Services;
}): Promise<DiscordClient> {
  try {
    return await launch(input, input.messageContent);
  } catch (error) {
    if (!input.messageContent || !isDisallowedIntent(error)) throw error;
    console.error("Message Content intent is not enabled. Prefix !work is off until it is. Slash commands stay on.");
    return launch(input, false);
  }
}

async function launch(input: { token: string; origin: string; services: Services }, messageContent: boolean): Promise<DiscordClient> {
  const client = new Client({
    intents: messageContent ? [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent] : [GatewayIntentBits.Guilds],
    partials: [Partials.Channel],
    allowedMentions: { parse: [] },
  });
  wireBot(client, input.services, input.origin);
  await client.login(input.token);
  return client;
}

export function wireBot(client: DiscordClient, services: Services, origin: string): void {
  client.once("ready", () => {
    for (const guild of client.guilds.cache.values()) services.universe.ensureUniverse(guild.id, guild.name);
  });
  client.on("guildCreate", (guild: Guild) => {
    services.universe.ensureUniverse(guild.id, guild.name);
  });
  client.on("guildDelete", (guild: Guild) => {
    services.universe.markRemoved(guild.id);
  });
  client.on("interactionCreate", (interaction) => {
    if (!interaction.isChatInputCommand()) return;
    void replyToSlash(interaction, services, origin);
  });
  client.on("messageCreate", (message) => {
    if (message.author.bot) return;
    if (!parsePrefix(message.content)) {
      if (!message.guild) return;
      return;
    }
    if (!message.guild) {
      void message.reply(`Corp Inc. keeps a separate ledger in each server. Open ${origin} and choose one.`);
      return;
    }
    const text = executePrefix(services, {
      guildId: message.guild.id,
      user: personFromAuthor(message.author.id, message.author.username, message.author.bot, message.member),
      idempotencyKey: `msg:${message.id}`,
      origin,
    });
    void message.reply(text);
  });
}

async function replyToSlash(interaction: ChatInputCommandInteraction, services: Services, origin: string): Promise<void> {
  const user = interaction.options.getUser("user");
  const text = executeSlash(services, {
    name: interaction.commandName,
    subcommand: interaction.options.getSubcommand(false) ?? undefined,
    guildId: interaction.guildId,
    user: {
      userId: interaction.user.id,
      username: interaction.user.username,
      globalName: interaction.user.globalName,
      isBot: interaction.user.bot,
    },
    options: {
      name: interaction.options.getString("name") ?? undefined,
      company: interaction.options.getString("company") ?? undefined,
      amount: interaction.options.getInteger("amount") ?? undefined,
      page: interaction.options.getInteger("page") ?? undefined,
      user: user
        ? { userId: user.id, username: user.username, globalName: user.globalName, isBot: user.bot }
        : undefined,
    },
    idempotencyKey: `ix:${interaction.id}`,
    origin,
  });
  const ephemeral = /^(That |Name |Company names|Work is|Transfers are|Companies are|The balance|The CEO|You cannot|You do not|Only the CEO|Bots |Amount |A company)/.test(text);
  await interaction.reply({ content: text, flags: ephemeral ? MessageFlags.Ephemeral : undefined });
}

function personFromAuthor(id: string, username: string, isBot: boolean, member: GuildMember | null): PersonRef {
  return { userId: id, username, globalName: member?.displayName ?? null, isBot };
}

function isDisallowedIntent(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.toLowerCase().includes("disallowed intent") || message.toLowerCase().includes("privileged intent");
}
