import { ChannelType, type APIEmbed, type Client, type ForumChannel, type GuildTextBasedChannel, type Message, type ThreadChannel } from "discord.js";
import type { SqliteDatabase } from "../db/connection.js";
import type { CargoSettingsDomain } from "../domains/cargo/settings.js";
import { renderCargoAnnouncement, type CargoAnnouncementButton } from "./announcement.js";
import { cargoForumSettingsBlocker, inspectCargoChannel } from "./channel-inspect.js";
import { cargoVoyageMarker } from "./voyage-marker.js";

export type CargoForumCreateResult = { threadId: string; starterMessageId: string };

export type CargoDiscordPost = {
  content: string;
  embeds?: APIEmbed[];
  buttonLabel?: CargoAnnouncementButton | null;
};

export type CargoDiscordMessage = string | CargoDiscordPost;

export function cargoDiscordPost(message: CargoDiscordMessage): CargoDiscordPost {
  return typeof message === "string" ? { content: message } : message;
}

export function cargoDiscordPreview(message: CargoDiscordMessage): string {
  const post = cargoDiscordPost(message);
  const embed = post.embeds?.[0];
  if (!embed) return post.content;
  return [embed.author?.name, embed.title, embed.description, embed.footer?.text, post.buttonLabel ?? ""].filter(Boolean).join("\n");
}

export type CargoDiscordAdapter = {
  sendAnnouncement(channelId: string, message: CargoDiscordMessage, runId: string | null): Promise<string | null>;
  editMessage(channelId: string, messageId: string, message: CargoDiscordMessage, runId?: string | null): Promise<boolean>;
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

function voyageButtonComponents(runId: string, label: string) {
  return [{ type: 1, components: [{ type: 2, style: 2, custom_id: `cg:open:${runId}`, label }] }];
}

function announcementButtonId(message: Message): string | null {
  for (const row of message.components) {
    if (!("components" in row)) continue;
    for (const component of row.components) {
      if ("customId" in component && typeof component.customId === "string" && component.customId.startsWith("cg:open:")) {
        return component.customId;
      }
    }
  }
  return null;
}

function announcementMatches(message: Message, botId: string | undefined, runId: string): boolean {
  if (message.author.id !== botId) return false;
  if (announcementButtonId(message) === `cg:open:${runId}`) return true;
  return false;
}

function announcementBody(message: CargoDiscordMessage, runId: string | null) {
  const post = cargoDiscordPost(message);
  return {
    content: post.content,
    embeds: post.embeds ?? [],
    allowedMentions: { parse: [] as const },
    components: runId ? voyageButtonComponents(runId, post.buttonLabel ?? "Manage run") : [],
  };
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
    async sendAnnouncement(channelId, message, runId) {
      const channel = await client.channels.fetch(channelId).catch((error: unknown) => {
        if (isMissingDiscord(error)) return null;
        throw error;
      });
      if (!channel || !channel.isTextBased() || channel.isDMBased()) return null;
      const inspection = channel.guildId ? await inspectCargoChannel(client, channel.guildId, channelId) : null;
      if (!inspection || !inspection.canView || !inspection.canPost || !inspection.canReadHistory) return null;
      const post = cargoDiscordPost(message);
      if (post.embeds?.length && !inspection.canEmbed) return null;
      const sent = await channel.send(announcementBody(message, runId));
      return sent.id;
    },
    async editMessage(channelId, messageId, message, runId) {
      const channel = await client.channels.fetch(channelId).catch((error: unknown) => {
        if (isMissingDiscord(error)) return null;
        throw error;
      });
      if (!channel || !channel.isTextBased() || channel.isDMBased()) return false;
      const post = cargoDiscordPost(message);
      if (post.embeds?.length) {
        const inspection = channel.guildId ? await inspectCargoChannel(client, channel.guildId, channelId) : null;
        if (!inspection || !inspection.canView || !inspection.canPost || !inspection.canReadHistory || !inspection.canEmbed) {
          throw new Error("CorpBot needs View Channel, Send Messages, Embed Links, and Read Message History in that announcement channel.");
        }
      }
      const stored = await channel.messages.fetch(messageId).catch((error: unknown) => {
        if (isMissingDiscord(error)) return null;
        throw error;
      });
      if (!stored) return false;
      await stored.edit({
        content: post.content,
        embeds: post.embeds ?? [],
        allowedMentions: { parse: [] },
        ...(runId ? { components: voyageButtonComponents(runId, post.buttonLabel ?? "Manage run") } : {}),
      });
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

export function createCargoDiscordSender(
  sqlite: SqliteDatabase,
  settings: CargoSettingsDomain,
  adapter: CargoDiscordAdapter | null,
) {
  function liveAnnouncement(
    guildId: string,
    runId: string | null,
    fallback: string,
  ): { post: CargoDiscordMessage; fingerprint: string; editVersion: number } {
    if (!runId) return { post: fallback, fingerprint: fallback, editVersion: 0 };
    const rendered = renderCargoAnnouncement(sqlite, guildId, runId);
    if (!rendered) return { post: fallback, fingerprint: fallback, editVersion: 0 };
    return {
      post: { content: rendered.content, embeds: [rendered.embed], buttonLabel: rendered.buttonLabel },
      fingerprint: rendered.fingerprint,
      editVersion: rendered.editVersion,
    };
  }

  async function recoverAnnouncement(guildId: string, channelId: string, runId: string, post: CargoDiscordMessage): Promise<string | null> {
    if (!adapter) return null;
    const found = adapter.findAnnouncement ? await adapter.findAnnouncement(channelId, runId) : null;
    if (found) {
      storeAnnouncement(sqlite, guildId, runId, found);
      return found;
    }
    const created = await adapter.sendAnnouncement(channelId, post, runId);
    if (created) storeAnnouncement(sqlite, guildId, runId, created);
    return created;
  }

  async function syncAnnouncement(guildId: string, channelId: string, runId: string | null, fallback: string): Promise<string | null> {
    if (!adapter) return null;
    let lastId: string | null = null;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const snap = liveAnnouncement(guildId, runId, fallback);
      const run = runId
        ? (sqlite
            .prepare("SELECT announcement_message_id, forum_thread_id, forum_starter_message_id, number FROM cargo_runs WHERE guild_id = ? AND id = ?")
            .get(guildId, runId) as RunDelivery | undefined)
        : undefined;
      let messageId = run?.announcement_message_id ?? null;
      if (messageId && adapter.messageExists && !(await adapter.messageExists(channelId, messageId))) messageId = null;
      if (!messageId && runId) {
        messageId = await recoverAnnouncement(guildId, channelId, runId, snap.post);
      }
      if (!messageId) {
        const created = await adapter.sendAnnouncement(channelId, snap.post, runId);
        if (created && runId) storeAnnouncement(sqlite, guildId, runId, created);
        messageId = created;
      } else {
        const edited = await adapter.editMessage(channelId, messageId, snap.post, runId);
        if (!edited) {
          if (runId) sqlite.prepare("UPDATE cargo_runs SET announcement_message_id = NULL WHERE guild_id = ? AND id = ?").run(guildId, runId);
          messageId = runId ? await recoverAnnouncement(guildId, channelId, runId, snap.post) : null;
          if (messageId) {
            const recoveredEdit = await adapter.editMessage(channelId, messageId, snap.post, runId);
            if (!recoveredEdit) return null;
          }
        }
      }
      if (!messageId) return null;
      lastId = messageId;
      const after = liveAnnouncement(guildId, runId, fallback);
      if (after.fingerprint === snap.fingerprint && after.editVersion === snap.editVersion) return lastId;
    }
    throw new Error("Cargo announcement changed during delivery.");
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
    const runId = typeof payload.runId === "string" ? payload.runId : null;
    if (!channelId) return null;
    const run = runId
      ? (sqlite
          .prepare("SELECT announcement_message_id, forum_thread_id, forum_starter_message_id, number FROM cargo_runs WHERE guild_id = ? AND id = ?")
          .get(guildId, runId) as RunDelivery | undefined)
      : undefined;

    if (kind === "announce" || kind === "announce_edit") {
      return syncAnnouncement(guildId, channelId, runId, content);
    }

    if (kind === "announce_reply") {
      return "skipped-announce-reply";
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
