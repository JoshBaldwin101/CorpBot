import {
  ChannelFlags,
  ChannelType,
  MessageFlags,
  type Client,
  type ForumChannel,
  type GuildBasedChannel,
  type MessageCreateOptions,
  type MessageEditOptions,
  type ThreadChannel,
} from "discord.js";
import { ForumError, type ForumAdapter, type ForumInfo, type ForumMessage, type ForumPostRef } from "./forum.js";

const VIEW_CHANNEL = 1n << 10n;
const SEND_MESSAGES = 1n << 11n;
const ATTACH_FILES = 1n << 15n;
const READ_MESSAGE_HISTORY = 1n << 16n;
const ADMINISTRATOR = 1n << 3n;

export function createDiscordForums(client: Client): ForumAdapter {
  async function describe(guildId: string, channel: GuildBasedChannel): Promise<ForumInfo> {
    const guild = channel.guild;
    const me = await guild.members.fetchMe();
    const permissions = channel.permissionsFor(me);
    const bits = permissions?.bitfield ?? 0n;
    const admin = (bits & ADMINISTRATOR) === ADMINISTRATOR;
    const forum = channel.type === ChannelType.GuildForum;
    return {
      id: channel.id,
      name: channel.name,
      guildId,
      isForum: forum,
      requiresTag: forum && "flags" in channel && channel.flags.has(ChannelFlags.RequireTag),
      canView: admin || (bits & VIEW_CHANNEL) === VIEW_CHANNEL,
      canPost: admin || (bits & SEND_MESSAGES) === SEND_MESSAGES,
      canAttach: admin || (bits & ATTACH_FILES) === ATTACH_FILES,
      canReadHistory: admin || (bits & READ_MESSAGE_HISTORY) === READ_MESSAGE_HISTORY,
    };
  }

  async function asForum(forumId: string): Promise<ForumChannel> {
    const channel = await client.channels.fetch(forumId).catch((error: unknown) => {
      throw mapDiscordError(error, "missing");
    });
    if (!channel || channel.type !== ChannelType.GuildForum) {
      throw new ForumError("missing", "That forum is not available.");
    }
    return channel;
  }

  return {
    async listForums(guildId) {
      const guild = await client.guilds.fetch(guildId).catch(() => null);
      if (!guild) return [];
      const channels = await guild.channels.fetch().catch(() => null);
      if (!channels) return [];
      const forums = [...channels.values()].filter((channel): channel is ForumChannel => channel?.type === ChannelType.GuildForum);
      return Promise.all(forums.map((channel) => describe(guildId, channel)));
    },
    async getForum(guildId, channelId) {
      const guild = await client.guilds.fetch(guildId).catch(() => null);
      if (!guild) return null;
      const channel = await guild.channels.fetch(channelId).catch(() => null);
      if (!channel) return null;
      return describe(guildId, channel);
    },
    async createPost(forumId, message) {
      const forum = await asForum(forumId);
      try {
        const thread = await forum.threads.create({
          name: message.title.slice(0, 100),
          message: messageOptions(message),
          reason: "CorpBot corporation listing",
        });
        const starter = await thread.fetchStarterMessage();
        if (!starter) throw new ForumError("ambiguous", "The forum post couldn't be matched. Link the existing post or retry.");
        return { threadId: thread.id, messageId: starter.id };
      } catch (error) {
        if (error instanceof ForumError) throw error;
        throw mapDiscordError(error, "create");
      }
    },
    async editPost(threadId, messageId, message, logo) {
      const thread = await fetchThread(client, threadId);
      if (thread.locked) throw new ForumError("locked", "That corporation thread is locked.");
      if (thread.archived) {
        await thread.setArchived(false).catch((error: unknown) => {
          throw mapDiscordError(error, "edit");
        });
      }
      const starter = await thread.messages.fetch(messageId).catch((error: unknown) => {
        throw mapDiscordError(error, "missing");
      });
      const edit: MessageEditOptions = {
        content: message.body,
        flags: MessageFlags.SuppressEmbeds,
        allowedMentions: { parse: [] },
      };
      if (logo === "remove") edit.attachments = [];
      if (logo === "replace" && message.logo) {
        edit.attachments = [];
        edit.files = [{ attachment: message.logo.bytes, name: message.logo.filename }];
      }
      await starter.edit(edit).catch((error: unknown) => {
        throw mapDiscordError(error, "edit");
      });
    },
    async findByProfile(forumId, profileUrl) {
      try {
        const forum = await asForum(forumId);
        const active = await forum.threads.fetchActive();
        const archived = await forum.threads.fetchArchived();
        const threads = [...active.threads.values(), ...archived.threads.values()];
        for (const thread of threads) {
          const starter = await thread.fetchStarterMessage().catch(() => null);
          if (!starter || starter.author.id !== client.user?.id) continue;
          if (!starter.content.includes(profileUrl)) continue;
          return { threadId: thread.id, messageId: starter.id };
        }
        return null;
      } catch (error) {
        if (error instanceof ForumError && error.code === "missing") return null;
        return "unknown";
      }
    },
    async inspectThread(threadId) {
      try {
        const thread = await fetchThread(client, threadId);
        return { parentId: thread.parentId, locked: Boolean(thread.locked), archived: Boolean(thread.archived) };
      } catch (error) {
        if (error instanceof ForumError && error.code === "missing") return null;
        throw error;
      }
    },
    async readStarter(threadId, messageId) {
      try {
        const thread = await fetchThread(client, threadId);
        const starter = await thread.messages.fetch(messageId);
        return { authorIsBot: starter.author.id === client.user?.id, content: starter.content };
      } catch (error) {
        if (error instanceof ForumError && (error.code === "missing" || error.code === "forbidden")) return null;
        throw error;
      }
    },
  };
}

function messageOptions(message: ForumMessage): MessageCreateOptions {
  return {
    content: message.body,
    flags: MessageFlags.SuppressEmbeds,
    allowedMentions: { parse: [] },
    files: message.logo ? [{ attachment: message.logo.bytes, name: message.logo.filename }] : undefined,
  };
}

async function fetchThread(client: Client, threadId: string): Promise<ThreadChannel> {
  const channel = await client.channels.fetch(threadId).catch((error: unknown) => {
    throw mapDiscordError(error, "missing");
  });
  if (!channel || !channel.isThread()) throw new ForumError("missing", "That corporation thread is gone.");
  return channel;
}

function mapDiscordError(error: unknown, during: "create" | "edit" | "missing"): ForumError {
  if (error instanceof ForumError) return error;
  const code = typeof error === "object" && error && "code" in error ? Number((error as { code: unknown }).code) : 0;
  const text = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  if (code === 50001 || code === 50013 || code === 50009) {
    return new ForumError("forbidden", "CorpBot cannot post in that forum.");
  }
  if (code === 10003 || code === 10008 || during === "missing") {
    return new ForumError("missing", "That forum or post is gone.");
  }
  if (text.includes("locked") || code === 160005) return new ForumError("locked", "That corporation thread is locked.");
  if (text.includes("timeout") || text.includes("aborted") || text.includes("timed out")) {
    return new ForumError("timeout", "Discord didn't respond. It will be tried again.");
  }
  if (during === "create" && text.includes("unknown")) {
    return new ForumError("ambiguous", "The forum post couldn't be matched. Link the existing post or retry.");
  }
  return new ForumError("unavailable", "Discord didn't accept the post. It will be tried again.");
}

export type { ForumPostRef };
