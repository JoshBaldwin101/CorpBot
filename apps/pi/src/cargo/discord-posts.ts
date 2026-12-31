import { ChannelType, type Client } from "discord.js";
import type { SqliteDatabase } from "../db/connection.js";
import type { CargoSettingsDomain } from "../domains/cargo/settings.js";

export type CargoDiscordAdapter = {
  sendAnnouncement(channelId: string, content: string, runId: string | null): Promise<string | null>;
  editMessage(channelId: string, messageId: string, content: string): Promise<boolean>;
  reply(channelId: string, messageId: string, content: string): Promise<string | null>;
  createForumThread(channelId: string, name: string, content: string, tagIds: string[]): Promise<string | null>;
  replyThread(threadId: string, content: string): Promise<string | null>;
};

export function createDiscordCargoAdapter(client: Client): CargoDiscordAdapter {
  return {
    async sendAnnouncement(channelId, content, runId) {
      const channel = await client.channels.fetch(channelId).catch(() => null);
      if (!channel || !channel.isTextBased() || channel.isDMBased()) return null;
      const sent = await channel.send({
        content,
        allowedMentions: { parse: [] },
        components: runId
          ? [{ type: 1, components: [{ type: 2, style: 2, custom_id: `cg:open:${runId}`, label: "Manage run" }] }]
          : [],
      });
      return sent.id;
    },
    async editMessage(channelId, messageId, content) {
      const channel = await client.channels.fetch(channelId).catch(() => null);
      if (!channel || !channel.isTextBased() || channel.isDMBased()) return false;
      const message = await channel.messages.fetch(messageId).catch(() => null);
      if (!message) return false;
      await message.edit({ content, allowedMentions: { parse: [] } });
      return true;
    },
    async reply(channelId, messageId, content) {
      const channel = await client.channels.fetch(channelId).catch(() => null);
      if (!channel || !channel.isTextBased() || channel.isDMBased()) return null;
      const message = await channel.messages.fetch(messageId).catch(() => null);
      if (!message) {
        const sent = await channel.send({ content, allowedMentions: { parse: [] } });
        return sent.id;
      }
      const sent = await message.reply({ content, allowedMentions: { parse: [] } });
      return sent.id;
    },
    async createForumThread(channelId, name, content, tagIds) {
      const channel = await client.channels.fetch(channelId).catch(() => null);
      if (!channel || channel.type !== ChannelType.GuildForum) return null;
      const blocker = cargoForumBlocker(
        {
          guildId: channel.guildId,
          isForum: true,
          requiresTag: channel.availableTags.length > 0 && tagIds.length === 0,
          canView: true,
          canPost: true,
          canAttach: true,
          canReadHistory: true,
        },
        channel.guildId,
        tagIds,
      );
      if (blocker) return null;
      const thread = await channel.threads.create({
        name: name.slice(0, 100) || "Cargo run",
        message: { content, allowedMentions: { parse: [] } },
        appliedTags: tagIds.slice(0, 5),
        reason: "CorpBot cargo submission",
      });
      return thread.id;
    },
    async replyThread(threadId, content) {
      const thread = await client.channels.fetch(threadId).catch(() => null);
      if (!thread || !thread.isThread()) return null;
      const sent = await thread.send({ content, allowedMentions: { parse: [] } });
      return sent.id;
    },
  };
}

export function createCargoDiscordSender(
  sqlite: SqliteDatabase,
  settings: CargoSettingsDomain,
  adapter: CargoDiscordAdapter | null,
) {
  return async (guildId: string, kind: string, payload: Record<string, unknown>): Promise<string | null> => {
    if (!adapter) return null;
    const channelId = typeof payload.channelId === "string" ? payload.channelId : null;
    const content = typeof payload.content === "string" ? payload.content : "";
    const runId = typeof payload.runId === "string" ? payload.runId : null;
    if (!channelId) return null;
    const run = runId
      ? (sqlite.prepare("SELECT announcement_message_id, forum_thread_id, number FROM cargo_runs WHERE guild_id = ? AND id = ?").get(guildId, runId) as
          | { announcement_message_id: string | null; forum_thread_id: string | null; number: number }
          | undefined)
      : undefined;
    if (kind === "announce") {
      if (run?.announcement_message_id) return run.announcement_message_id;
      const id = await adapter.sendAnnouncement(channelId, content, runId);
      if (id && runId) sqlite.prepare("UPDATE cargo_runs SET announcement_message_id = ? WHERE guild_id = ? AND id = ?").run(id, guildId, runId);
      return id;
    }
    if (kind === "announce_edit") {
      if (!run?.announcement_message_id) return null;
      const edited = await adapter.editMessage(channelId, run.announcement_message_id, content);
      return edited ? run.announcement_message_id : null;
    }
    if (kind === "announce_reply") {
      if (!run?.announcement_message_id) return adapter.sendAnnouncement(channelId, content, null);
      return adapter.reply(channelId, run.announcement_message_id, content);
    }
    if (kind === "forum") {
      if (run?.forum_thread_id) return adapter.replyThread(run.forum_thread_id, content);
      const tags = settings.get(guildId).forumTagIds;
      const threadId = await adapter.createForumThread(channelId, content, content, tags);
      if (threadId && runId) sqlite.prepare("UPDATE cargo_runs SET forum_thread_id = ? WHERE guild_id = ? AND id = ?").run(threadId, guildId, runId);
      return threadId;
    }
    return adapter.sendAnnouncement(channelId, content, null);
  };
}

export function cargoForumBlocker(
  forum: { guildId: string; isForum: boolean; requiresTag: boolean; canView: boolean; canPost: boolean; canAttach: boolean; canReadHistory: boolean } | null,
  guildId: string,
  tagIds: string[],
): string | null {
  if (!forum || forum.guildId !== guildId) return "That forum is not in this server.";
  if (!forum.isForum) return "That channel is not a forum.";
  if (forum.requiresTag && tagIds.length === 0) return "That forum requires a tag. Choose one CorpBot can use.";
  if (!forum.canView || !forum.canPost || !forum.canReadHistory) {
    return "CorpBot needs View Channel, Send Messages, and Read Message History in that forum.";
  }
  return null;
}
