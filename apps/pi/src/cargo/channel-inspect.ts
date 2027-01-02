import { ChannelFlags, ChannelType, PermissionFlagsBits, type Client, type GuildBasedChannel } from "discord.js";

const VIEW = PermissionFlagsBits.ViewChannel;
const SEND = PermissionFlagsBits.SendMessages;
const HISTORY = PermissionFlagsBits.ReadMessageHistory;
const THREADS = PermissionFlagsBits.SendMessagesInThreads;
const MANAGE_THREADS = PermissionFlagsBits.ManageThreads;
const EMBED = PermissionFlagsBits.EmbedLinks;
const ADMINISTRATOR = PermissionFlagsBits.Administrator;
const UNKNOWN_CHANNEL = 10003;
const UNKNOWN_GUILD = 10004;

function discordCode(error: unknown): number {
  return typeof error === "object" && error && "code" in error ? Number((error as { code: unknown }).code) : 0;
}

function isMissingDiscord(error: unknown): boolean {
  const code = discordCode(error);
  return code === UNKNOWN_CHANNEL || code === UNKNOWN_GUILD;
}

export type CargoChannelInspection = {
  id: string;
  guildId: string;
  name: string;
  type: number;
  tags: { id: string; name: string }[];
  requiresTag: boolean;
  canView: boolean;
  canPost: boolean;
  canReadHistory: boolean;
  canSendInThreads: boolean;
  canManageThreads: boolean;
  canEmbed: boolean;
};

function bitsFor(channel: GuildBasedChannel, meId: string): bigint {
  const me = channel.guild.members.me ?? channel.client.guilds.cache.get(channel.guildId)?.members.me;
  const permissions = me ? channel.permissionsFor(me) : channel.permissionsFor(meId);
  return permissions?.bitfield ?? 0n;
}

export async function inspectCargoChannel(client: Client, guildId: string, channelId: string): Promise<CargoChannelInspection | null> {
  const guild = await client.guilds.fetch(guildId).catch((error: unknown) => {
    if (isMissingDiscord(error)) return null;
    throw error;
  });
  if (!guild) return null;
  const channel = await guild.channels.fetch(channelId).catch((error: unknown) => {
    if (isMissingDiscord(error)) return null;
    throw error;
  });
  if (!channel) return null;
  const me = await guild.members.fetchMe().catch((error: unknown) => {
    if (isMissingDiscord(error)) return null;
    throw error;
  });
  if (!me) return null;
  const bits = bitsFor(channel, me.id);
  const admin = (bits & ADMINISTRATOR) === ADMINISTRATOR;
  const forum = channel.type === ChannelType.GuildForum;
  return {
    id: channel.id,
    guildId: channel.guildId,
    name: channel.name,
    type: channel.type,
    tags: forum && "availableTags" in channel ? channel.availableTags.map((tag) => ({ id: tag.id, name: tag.name })) : [],
    requiresTag: forum && "flags" in channel && channel.flags.has(ChannelFlags.RequireTag),
    canView: admin || (bits & VIEW) === VIEW,
    canPost: admin || (bits & SEND) === SEND,
    canReadHistory: admin || (bits & HISTORY) === HISTORY,
    canSendInThreads: admin || (bits & THREADS) === THREADS,
    canManageThreads: admin || (bits & MANAGE_THREADS) === MANAGE_THREADS,
    canEmbed: admin || (bits & EMBED) === EMBED,
  };
}

export function cargoAnnouncementBlocker(channel: CargoChannelInspection | null, guildId: string): string | null {
  if (!channel || channel.guildId !== guildId) return "That announcement channel is not in this server.";
  if (channel.type !== ChannelType.GuildText && channel.type !== ChannelType.GuildAnnouncement) {
    return "Choose a text or announcement channel.";
  }
  if (!channel.canView || !channel.canPost || !channel.canReadHistory || !channel.canEmbed) {
    return "CorpBot needs View Channel, Send Messages, Embed Links, and Read Message History in that announcement channel.";
  }
  return null;
}

export function cargoForumSettingsBlocker(
  forum: CargoChannelInspection | null,
  guildId: string,
  tagIds: string[],
): string | null {
  if (!forum || forum.guildId !== guildId) return "That forum is not in this server.";
  if (forum.type !== ChannelType.GuildForum) return "That channel is not a forum.";
  if (tagIds.length > 5) return "Choose at most five forum tags.";
  if (tagIds.some((id) => !forum.tags.some((tag) => tag.id === id))) return "Choose tags that belong to that forum.";
  if (forum.requiresTag && tagIds.length === 0) return "That forum requires a tag. Choose one CorpBot can use.";
  if (!forum.canView || !forum.canPost || !forum.canReadHistory) {
    return "CorpBot needs View Channel, Send Messages, and Read Message History in that forum.";
  }
  if (!forum.canSendInThreads) return "CorpBot needs Send Messages in Threads in that forum.";
  return null;
}
