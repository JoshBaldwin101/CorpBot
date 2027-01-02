import { ChannelType, type Client, type ForumChannel, type GuildTextBasedChannel, type Message, type ThreadChannel } from "discord.js";
import type { SqliteDatabase } from "../db/connection.js";
import type { CargoSettingsDomain } from "../domains/cargo/settings.js";
import { cargoForumSettingsBlocker, inspectCargoChannel } from "./channel-inspect.js";
import { cargoEventContent, cargoVoyageMarker } from "./voyage-marker.js";

export type CargoForumCreateResult = { threadId: string; starterMessageId: string };

export type CargoDiscordAdapter = {
  sendAnnouncement(channelId: string, content: string, runId: string | null): Promise<string | null>;
  editMessage(channelId: string, messageId: string, content: string): Promise<boolean>;
  reply(channelId: string, messageId: string, content: string): Promise<string | null>;
  createForumThread(channelId: string, name: string, content: string, tagIds: string[]): Promise<string | CargoForumCreateResult | null>;
  replyThread(threadId: string, content: string): Promise<string | null>;
  messageExists?(channelId: string, messageId: string): Promise<boolean>;
  threadExists?(threadId: string): Promise<boolean>;
  findAnnouncement?(channelId: string, runId: string): Promise<string | null>;
  findForumThread?(channelId: string, runId: string): Promise<CargoForumCreateResult | null>;
  findChannelPost?(channelId: string, content: string, claimedIds: ReadonlySet<string>): Promise<string | null>;
  findThreadPost?(threadId: string, content: string, claimedIds: ReadonlySet<string>): Promise<string | null>;
};

const DISCORD_PAGE = 100;
const UNKNOWN_CHANNEL = 10003;
const UNKNOWN_MESSAGE = 10008;

function createdThread(result: string | CargoForumCreateResult | null): CargoForumCreateResult | null {
  if (!result) return null;
  if (typeof result === "string") return { threadId: result, starterMessageId: result };
  return result;
}

function discordCode(error: unknown): number {
  return typeof error === "object" && error && "code" in error ? Number((error as { code: unknown }).code) : 0;
}

function isMissingDiscord(error: unknown): boolean {
  const code = discordCode(error);
  return code === UNKNOWN_CHANNEL || code === UNKNOWN_MESSAGE;
}

async function prepareThread(thread: { archived: boolean | null; locked: boolean | null; setArchived: (archived: boolean) => Promise<unknown> }): Promise<boolean> {
  if (!thread.archived) return true;
  if (thread.locked) return false;
  await thread.setArchived(false);
  return true;
}

function announcementMatches(message: Message, botId: string | undefined, runId: string): boolean {
  return (
    message.author.id === botId &&
    message.components.some((row) => "components" in row && row.components.some((component) => "customId" in component && component.customId === `cg:open:${runId}`))
  );
}

function starterMatches(starter: Message, botId: string | undefined, runId: string): boolean {
  if (starter.author.id !== botId) return false;
  return starter.content.includes(cargoVoyageMarker(runId)) || starter.content.includes(runId);
}

async function readStarter(thread: ThreadChannel): Promise<Message | null> {
  try {
    return await thread.fetchStarterMessage();
  } catch (error) {
    if (isMissingDiscord(error)) return null;
    throw error;
  }
}

async function findUnclaimedPost(
  fetchPage: (before?: string) => Promise<Message[]>,
  botId: string | undefined,
  content: string,
  claimedIds: ReadonlySet<string>,
): Promise<string | null> {
  let before: string | undefined;
  for (;;) {
    const recent = await fetchPage(before);
    const match = recent.find((message) => message.author.id === botId && message.content === content && !claimedIds.has(message.id));
    if (match) return match.id;
    if (recent.length < DISCORD_PAGE) return null;
    const oldest = recent.reduce((current, message) => (message.id < current.id ? message : current));
    if (!oldest || oldest.id === before) throw new Error("Discord reply lookup was inconclusive.");
    before = oldest.id;
  }
}

export function createDiscordCargoAdapter(client: Client): CargoDiscordAdapter {
  return {
    async sendAnnouncement(channelId, content, runId) {
      const channel = await client.channels.fetch(channelId).catch((error: unknown) => {
        if (isMissingDiscord(error)) return null;
        throw error;
      });
      if (!channel || !channel.isTextBased() || channel.isDMBased()) return null;
      const inspection = channel.guildId ? await inspectCargoChannel(client, channel.guildId, channelId) : null;
      if (!inspection || !inspection.canView || !inspection.canPost || !inspection.canReadHistory) return null;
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
      const channel = await client.channels.fetch(channelId).catch((error: unknown) => {
        if (isMissingDiscord(error)) return null;
        throw error;
      });
      if (!channel || !channel.isTextBased() || channel.isDMBased()) return false;
      const message = await channel.messages.fetch(messageId).catch((error: unknown) => {
        if (isMissingDiscord(error)) return null;
        throw error;
      });
      if (!message) return false;
      await message.edit({ content, allowedMentions: { parse: [] } });
      return true;
    },
    async reply(channelId, messageId, content) {
      const channel = await client.channels.fetch(channelId).catch((error: unknown) => {
        if (isMissingDiscord(error)) return null;
        throw error;
      });
      if (!channel || !channel.isTextBased() || channel.isDMBased()) return null;
      const message = await channel.messages.fetch(messageId).catch((error: unknown) => {
        if (isMissingDiscord(error)) return null;
        throw error;
      });
      if (!message) return null;
      const sent = await message.reply({ content, allowedMentions: { parse: [] } });
      return sent.id;
    },
    async createForumThread(channelId, name, content, tagIds) {
      const channel = await client.channels.fetch(channelId).catch((error: unknown) => {
        if (isMissingDiscord(error)) return null;
        throw error;
      });
      if (!channel || channel.type !== ChannelType.GuildForum) return null;
      const inspection = await inspectCargoChannel(client, channel.guildId, channelId);
      const blocker = cargoForumSettingsBlocker(inspection, channel.guildId, tagIds);
      if (blocker) return null;
      const thread = await (channel as ForumChannel).threads.create({
        name: name.slice(0, 100) || "Cargo run",
        message: { content, allowedMentions: { parse: [] } },
        appliedTags: tagIds.slice(0, 5),
        reason: "CorpBot cargo submission",
      });
      const starter = await thread.fetchStarterMessage().catch(() => null);
      return { threadId: thread.id, starterMessageId: starter?.id ?? thread.id };
    },
    async replyThread(threadId, content) {
      const thread = await client.channels.fetch(threadId).catch((error: unknown) => {
        if (isMissingDiscord(error)) return null;
        throw error;
      });
      if (!thread || !thread.isThread()) return null;
      if (!(await prepareThread(thread))) return null;
      const sent = await thread.send({ content, allowedMentions: { parse: [] } });
      return sent.id;
    },
    async messageExists(channelId, messageId) {
      const channel = await client.channels.fetch(channelId).catch((error: unknown) => {
        if (isMissingDiscord(error)) return null;
        throw error;
      });
      if (!channel || !channel.isTextBased() || channel.isDMBased()) return false;
      const message = await channel.messages.fetch(messageId).catch((error: unknown) => {
        if (isMissingDiscord(error)) return null;
        throw error;
      });
      return Boolean(message);
    },
    async threadExists(threadId) {
      const thread = await client.channels.fetch(threadId).catch((error: unknown) => {
        if (isMissingDiscord(error)) return null;
        throw error;
      });
      return Boolean(thread && thread.isThread());
    },
    async findAnnouncement(channelId, runId) {
      const channel = await client.channels.fetch(channelId).catch((error: unknown) => {
        if (isMissingDiscord(error)) return null;
        throw error;
      });
      if (!channel || !channel.isTextBased() || channel.isDMBased()) return null;
      let before: string | undefined;
      for (;;) {
        const recent = await (channel as GuildTextBasedChannel).messages.fetch({ limit: DISCORD_PAGE, ...(before ? { before } : {}) });
        const match = [...recent.values()].find((message) => announcementMatches(message, client.user?.id, runId));
        if (match) return match.id;
        if (recent.size < DISCORD_PAGE) return null;
        const oldest = [...recent.values()].reduce((current, message) => (message.id < current.id ? message : current));
        if (!oldest || oldest.id === before) throw new Error("Discord announcement lookup was inconclusive.");
        before = oldest.id;
      }
    },
    async findForumThread(channelId, runId) {
      const channel = await client.channels.fetch(channelId).catch((error: unknown) => {
        if (isMissingDiscord(error)) return null;
        throw error;
      });
      if (!channel || channel.type !== ChannelType.GuildForum) return null;
      const forum = channel as ForumChannel;
      const active = await forum.threads.fetchActive();
      const threads: ThreadChannel[] = [...active.threads.values()];
      let before: Date | undefined;
      for (;;) {
        const archived = await forum.threads.fetchArchived({ limit: DISCORD_PAGE, before });
        threads.push(...archived.threads.values());
        if (!archived.hasMore || archived.threads.size === 0) break;
        const oldest = [...archived.threads.values()].reduce((current, thread) => {
          const currentAt = current.archivedAt?.getTime() ?? 0;
          const nextAt = thread.archivedAt?.getTime() ?? 0;
          return nextAt < currentAt ? thread : current;
        });
        if (!oldest.archivedAt) throw new Error("Discord archived thread lookup was inconclusive.");
        if (before && oldest.archivedAt.getTime() >= before.getTime()) throw new Error("Discord archived thread lookup was inconclusive.");
        before = oldest.archivedAt;
      }
      for (const thread of threads) {
        const starter = await readStarter(thread);
        if (!starter || !starterMatches(starter, client.user?.id, runId)) continue;
        return { threadId: thread.id, starterMessageId: starter.id };
      }
      return null;
    },
    async findChannelPost(channelId, content, claimedIds) {
      const channel = await client.channels.fetch(channelId).catch((error: unknown) => {
        if (isMissingDiscord(error)) return null;
        throw error;
      });
      if (!channel || !channel.isTextBased() || channel.isDMBased()) return null;
      return findUnclaimedPost(
        async (before) => [...(await (channel as GuildTextBasedChannel).messages.fetch({ limit: DISCORD_PAGE, ...(before ? { before } : {}) })).values()],
        client.user?.id,
        content,
        claimedIds,
      );
    },
    async findThreadPost(threadId, content, claimedIds) {
      const thread = await client.channels.fetch(threadId).catch((error: unknown) => {
        if (isMissingDiscord(error)) return null;
        throw error;
      });
      if (!thread || !thread.isThread()) return null;
      return findUnclaimedPost(
        async (before) => [...(await thread.messages.fetch({ limit: DISCORD_PAGE, ...(before ? { before } : {}) })).values()],
        client.user?.id,
        content,
        claimedIds,
      );
    },
  };
}

type RunDelivery = {
  announcement_message_id: string | null;
  forum_thread_id: string | null;
  forum_starter_message_id: string | null;
  number: number;
};

function storeAnnouncement(sqlite: SqliteDatabase, guildId: string, runId: string, messageId: string): void {
  sqlite.prepare("UPDATE cargo_runs SET announcement_message_id = ? WHERE guild_id = ? AND id = ?").run(messageId, guildId, runId);
}

function storeForum(sqlite: SqliteDatabase, guildId: string, runId: string, created: CargoForumCreateResult): void {
  sqlite
    .prepare("UPDATE cargo_runs SET forum_thread_id = ?, forum_starter_message_id = ? WHERE guild_id = ? AND id = ?")
    .run(created.threadId, created.starterMessageId, guildId, runId);
}

function claimedDiscordIds(sqlite: SqliteDatabase, guildId: string): Set<string> {
  const rows = sqlite.prepare("SELECT discord_id FROM cargo_outbox WHERE guild_id = ? AND discord_id IS NOT NULL").all(guildId) as { discord_id: string }[];
  return new Set(rows.map((row) => row.discord_id));
}

function originalAnnouncementContent(sqlite: SqliteDatabase, guildId: string, runId: string, fallback: string): string {
  const row = sqlite
    .prepare("SELECT payload_json FROM cargo_outbox WHERE guild_id = ? AND run_id = ? AND kind = 'announce' ORDER BY created_at LIMIT 1")
    .get(guildId, runId) as { payload_json: string } | undefined;
  if (!row) return fallback;
  try {
    const payload = JSON.parse(row.payload_json) as { content?: unknown };
    return typeof payload.content === "string" && payload.content ? payload.content : fallback;
  } catch {
    return fallback;
  }
}

export function createCargoDiscordSender(
  sqlite: SqliteDatabase,
  settings: CargoSettingsDomain,
  adapter: CargoDiscordAdapter | null,
) {
  async function recoverAnnouncement(guildId: string, channelId: string, runId: string, content: string): Promise<string | null> {
    if (!adapter) return null;
    const found = adapter.findAnnouncement ? await adapter.findAnnouncement(channelId, runId) : null;
    if (found) {
      storeAnnouncement(sqlite, guildId, runId, found);
      return found;
    }
    const created = await adapter.sendAnnouncement(channelId, content, runId);
    if (created) storeAnnouncement(sqlite, guildId, runId, created);
    return created;
  }

  async function recoverChannelReply(guildId: string, channelId: string, messageId: string, content: string): Promise<string | null> {
    if (!adapter) return null;
    if (adapter.findChannelPost) {
      const found = await adapter.findChannelPost(channelId, content, claimedDiscordIds(sqlite, guildId));
      if (found) return found;
    }
    return adapter.reply(channelId, messageId, content);
  }

  async function recoverThreadReply(guildId: string, threadId: string, content: string): Promise<string | null> {
    if (!adapter) return null;
    if (adapter.findThreadPost) {
      const found = await adapter.findThreadPost(threadId, content, claimedDiscordIds(sqlite, guildId));
      if (found) return found;
    }
    return adapter.replyThread(threadId, content);
  }

  return async (guildId: string, kind: string, payload: Record<string, unknown>): Promise<string | null> => {
    if (!adapter) return null;
    const channelId = typeof payload.channelId === "string" ? payload.channelId : null;
    const content = typeof payload.content === "string" ? payload.content : "";
    const eventKey = typeof payload.eventKey === "string" ? payload.eventKey : "";
    const runId = typeof payload.runId === "string" ? payload.runId : null;
    if (!channelId) return null;
    const run = runId
      ? (sqlite
          .prepare("SELECT announcement_message_id, forum_thread_id, forum_starter_message_id, number FROM cargo_runs WHERE guild_id = ? AND id = ?")
          .get(guildId, runId) as RunDelivery | undefined)
      : undefined;

    if (kind === "announce") {
      if (run?.announcement_message_id) {
        const exists = adapter.messageExists ? await adapter.messageExists(channelId, run.announcement_message_id) : true;
        if (exists) return run.announcement_message_id;
      }
      if (runId) {
        const recovered = await recoverAnnouncement(guildId, channelId, runId, content);
        if (recovered) storeAnnouncement(sqlite, guildId, runId, recovered);
        return recovered;
      }
      return adapter.sendAnnouncement(channelId, content, runId);
    }

    if (kind === "announce_edit") {
      if (run?.announcement_message_id) {
        const edited = await adapter.editMessage(channelId, run.announcement_message_id, content);
        if (edited) return run.announcement_message_id;
      }
      if (!runId) return null;
      const recovered = await recoverAnnouncement(guildId, channelId, runId, content);
      if (!recovered) return null;
      storeAnnouncement(sqlite, guildId, runId, recovered);
      return (await adapter.editMessage(channelId, recovered, content)) ? recovered : null;
    }

    if (kind === "announce_reply") {
      let messageId = run?.announcement_message_id ?? null;
      if (messageId && adapter.messageExists && !(await adapter.messageExists(channelId, messageId))) messageId = null;
      if (!messageId && runId) {
        messageId = await recoverAnnouncement(guildId, channelId, runId, originalAnnouncementContent(sqlite, guildId, runId, content));
        if (messageId) storeAnnouncement(sqlite, guildId, runId, messageId);
      }
      if (!messageId) return null;
      return recoverChannelReply(guildId, channelId, messageId, eventKey ? cargoEventContent(content, eventKey) : content);
    }

    if (kind === "forum") {
      if (run?.forum_thread_id) {
        const exists = adapter.threadExists ? await adapter.threadExists(run.forum_thread_id) : true;
        if (exists) return recoverThreadReply(guildId, run.forum_thread_id, content);
      }
      if (runId && adapter.findForumThread) {
        const found = await adapter.findForumThread(channelId, runId);
        if (found) {
          storeForum(sqlite, guildId, runId, found);
          const prior = sqlite
            .prepare("SELECT 1 AS ok FROM cargo_outbox WHERE guild_id = ? AND run_id = ? AND kind = 'forum' AND status = 'sent' LIMIT 1")
            .get(guildId, runId) as { ok: number } | undefined;
          if (run?.forum_thread_id || prior) return recoverThreadReply(guildId, found.threadId, content);
          return found.threadId;
        }
      }
      const tags = settings.get(guildId).forumTagIds;
      const created = createdThread(await adapter.createForumThread(channelId, content, content, tags));
      if (created && runId) storeForum(sqlite, guildId, runId, created);
      return created?.threadId ?? null;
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
