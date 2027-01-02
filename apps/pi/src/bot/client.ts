import {
  Client,
  MessageFlags,
  REST,
  Routes,
  type AutocompleteInteraction,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Client as DiscordClient,
  type Guild,
  type GuildMember,
  type Interaction,
  type PartialGuildMember,
} from "discord.js";
import type { Services } from "../domains/services.js";
import { createAttestation, type MemberLookup } from "../governance/attestation.js";
import { lookupPreferringPayload, requireEligibleMembers, type MembershipLookup } from "../discord/membership.js";
import type { GuildDirectory } from "../discord/guild-directory.js";
import type { DirectoryMember, GuildMemberLister } from "../discord/guild-directory.js";
import { DIRECTORY_RESYNC_MS, discordClientOptions, intentAttempts, isDisallowedIntent, loginDiscordClient } from "./discord-client.js";
import { AppError } from "../errors.js";
import type { DiscordProfile, GuildNickname } from "../domains/universe.js";
import { readDiscordAttachment } from "./attachments.js";
import { executeCommand, executePrefix, parsePrefix, type PersonRef } from "./execute.js";
import { renderNotificationDm } from "../notifications/discord.js";
import { confirmRow, parseConfirmId, parseNotificationAction, parsePayIntentId, payConfirmRow, renderFoundingPreview } from "./preview.js";
import { handleManageInteraction, parseManageCustomId, replyToManageCommand } from "./manage.js";
import { replyToCargoAutocomplete, replyToCargoComponent, replyToCargoSlash, wireCargoVoice } from "./cargo.js";
import { QuoteChangedError, type CorporationSuggestScope } from "../domains/companies.js";
import { SELF_EMPLOYMENT_NAME, SELF_EMPLOYMENT_VALUE } from "../domains/economy.js";
import { PAY_FROM_WALLET_NAME, PAY_FROM_WALLET_VALUE } from "../domains/payments.js";

const ADMINISTRATOR = 0x8n;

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
      return (permissions & ADMINISTRATOR) === ADMINISTRATOR;
    } catch {
      return false;
    }
  };
}

type GuildPayload = { owner_id: string; roles: { id: string; permissions: string }[] };
type MemberPayload = { roles: string[] };

export async function fetchDiscordProfiles(client: DiscordClient, userIds: string[]): Promise<DiscordProfile[]> {
  const ids = [...new Set(userIds)].slice(0, 50);
  const profiles: DiscordProfile[] = [];
  await Promise.all(
    ids.map(async (userId) => {
      try {
        const user = await client.users.fetch(userId, { force: true });
        if (user.bot) return;
        profiles.push({ userId: user.id, username: user.username, globalName: user.globalName, avatar: user.avatar });
      } catch {
        // Leave the hash unknown so the next page view can try again.
      }
    }),
  );
  return profiles;
}

async function lookupNotificationMember(
  lookupMember: MembershipLookup | undefined,
  client: DiscordClient,
  guildId: string,
  userId: string,
): Promise<MemberLookup> {
  try {
    return await (lookupMember ?? ((id, subject) => fetchGuildMember(client, id, subject)))(guildId, userId);
  } catch {
    return { status: "unknown" };
  }
}

export async function fetchGuildMember(client: DiscordClient, guildId: string, userId: string): Promise<MemberLookup> {
  try {
    const guild = client.guilds.cache.get(guildId) ?? (await client.guilds.fetch(guildId));
    const member = await guild.members.fetch({ user: userId, force: true });
    return {
      status: "member",
      isBot: member.user.bot,
      pending: member.pending === true,
      username: member.user.username,
      globalName: member.user.globalName,
    };
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? Number(error.code) : 0;
    if (code === 10007 || code === 10013) return { status: "absent" };
    return { status: "unknown" };
  }
}

export async function fetchGuildNicknames(client: DiscordClient, guildId: string, userIds: string[]): Promise<GuildNickname[]> {
  const ids = [...new Set(userIds)].slice(0, 50);
  const guild = client.guilds.cache.get(guildId) ?? (await client.guilds.fetch(guildId).catch(() => null));
  if (!guild || ids.length === 0) return [];
  const found: GuildNickname[] = [];
  await Promise.all(
    ids.map(async (userId) => {
      try {
        const member = await guild.members.fetch({ user: userId, force: true });
        found.push({ userId: member.id, nickname: member.nickname, guildAvatar: member.avatar });
      } catch {
        // Keep the stored nickname when Discord does not answer for this member.
      }
    }),
  );
  return found;
}

function rememberSeenUser(
  services: Services,
  user: { id: string; username?: string; globalName?: string | null; avatar?: string | null; bot?: boolean; partial?: boolean },
): void {
  if (user.bot || user.partial || typeof user.username !== "string" || user.username.trim().length === 0) return;
  try {
    services.universe.rememberUsers([
      { userId: user.id, username: user.username, globalName: user.globalName, avatar: user.avatar },
    ]);
  } catch {
    // A profile picture is not worth failing the command.
  }
}

export async function startBot(input: {
  token: string;
  messageContent: boolean;
  origin: string;
  services: Services;
  onGuildReady?: (guildId: string) => void;
  onPublicationQueued?: () => void;
  onNotificationQueued?: () => void;
  lookupMember?: MembershipLookup;
  directory?: GuildDirectory;
  listMembers?: GuildMemberLister;
}): Promise<DiscordClient> {
  const attempts = intentAttempts(input.messageContent);
  const wanted = attempts[0]!;
  let lastError: unknown;
  for (const [index, attempt] of attempts.entries()) {
    try {
      const client = await launch(input, attempt);
      if (!attempt.guildMembers && wanted.guildMembers) {
        console.error("Server Members intent is not enabled. Member discovery stays on Discord search until it is. Slash commands stay on.");
      }
      if (!attempt.messageContent && wanted.messageContent) {
        console.error("Message Content intent is not enabled. Prefix commands are off until it is. Slash commands stay on.");
      }
      return client;
    } catch (error) {
      lastError = error;
      if (!isDisallowedIntent(error) || index === attempts.length - 1) throw error;
    }
  }
  throw lastError;
}

async function launch(
  input: {
    token: string;
    origin: string;
    services: Services;
    onGuildReady?: (guildId: string) => void;
    onPublicationQueued?: () => void;
    onNotificationQueued?: () => void;
    lookupMember?: MembershipLookup;
    directory?: GuildDirectory;
    listMembers?: GuildMemberLister;
  },
  intents: { messageContent: boolean; guildMembers: boolean },
): Promise<DiscordClient> {
  const client = new Client(discordClientOptions(intents));
  wireBot(
    client,
    input.services,
    input.origin,
    input.onGuildReady,
    input.onPublicationQueued,
    input.onNotificationQueued,
    input.lookupMember,
    input.directory,
    intents.guildMembers ? input.listMembers : undefined,
  );
  try {
    await loginDiscordClient(client, input.token);
    return client;
  } catch (error) {
    client.destroy();
    throw error;
  }
}

export function wireBot(
  client: DiscordClient,
  services: Services,
  origin: string,
  onGuildReady?: (guildId: string) => void,
  onPublicationQueued?: () => void,
  onNotificationQueued?: () => void,
  lookupMember?: MembershipLookup,
  directory?: GuildDirectory,
  listMembers?: GuildMemberLister,
): void {
  const lookup = lookupMember ?? ((guildId: string, userId: string) => fetchGuildMember(client, guildId, userId));
  const syncGuild = (guildId: string) => {
    if (!directory || !listMembers) return Promise.resolve();
    return directory.syncGuild(guildId, listMembers).then((status) => {
      if (status !== "complete") console.error("guild member discovery sync failed", guildId);
      sweepGuildMemberCache(client, guildId);
    });
  };
  client.once("ready", () => {
    for (const guild of client.guilds.cache.values()) {
      services.universe.ensureUniverse(guild.id, guild.name);
      onGuildReady?.(guild.id);
      void syncGuild(guild.id);
    }
    if (directory && listMembers) {
      let resyncing = false;
      setInterval(() => {
        if (resyncing) return;
        resyncing = true;
        void (async () => {
          for (const guild of client.guilds.cache.values()) {
            await syncGuild(guild.id);
          }
        })().finally(() => {
          resyncing = false;
        });
      }, DIRECTORY_RESYNC_MS).unref();
    }
  });
  client.on("guildCreate", (guild: Guild) => {
    services.universe.ensureUniverse(guild.id, guild.name);
    onGuildReady?.(guild.id);
    void syncGuild(guild.id);
  });
  client.on("guildDelete", (guild: Guild) => {
    services.universe.markRemoved(guild.id);
    directory?.clearGuild(guild.id);
    try {
      services.cargo.settings.saveCommand(guild.id, null, null);
    } catch {
      // Settings may not exist yet.
    }
    for (const run of services.cargo.runs.activeInGuild(guild.id)) {
      services.cargo.attendance.closeOpen(guild.id, run.id, new Date().toISOString());
    }
  });
  if (directory) {
    client.on("guildMemberAdd", (member) => rememberDirectoryMember(services, directory, member));
    client.on("guildMemberUpdate", (_previous, member) => rememberDirectoryMember(services, directory, member));
    client.on("guildMemberAvailable", (member) => rememberDirectoryMember(services, directory, member));
    client.on("guildMemberRemove", (member) => {
      directory.removeMember(member.guild.id, member.id);
    });
  }
  wireCargoVoice(client, services);
  client.on("interactionCreate", (interaction) => {
    if (interaction.isButton() || interaction.isAnySelectMenu() || interaction.isModalSubmit()) {
      if (interaction.customId.startsWith("cg:") && (interaction.isButton() || interaction.isModalSubmit() || interaction.isStringSelectMenu() || interaction.isUserSelectMenu())) {
        void replyToCargoComponent(interaction, services, origin, lookup).catch((error: unknown) => {
          console.error("cargo component failed", error instanceof Error ? error.message : "error");
        });
        return;
      }
      void replyToComponent(interaction, services, origin, client, onPublicationQueued, onNotificationQueued, lookup);
      return;
    }
    if (interaction.isAutocomplete()) {
      if (interaction.commandName === "cargo") {
        void replyToCargoAutocomplete(interaction, services).catch((error: unknown) => {
          console.error("cargo autocomplete failed", error instanceof Error ? error.message : "error");
        });
        return;
      }
      void replyToAutocomplete(interaction, services);
      return;
    }
    if (!interaction.isChatInputCommand()) return;
    if (interaction.commandName === "cargo") {
      void replyToCargoSlash(interaction, services, origin, lookup).catch((error: unknown) => {
        console.error("cargo command failed", error instanceof Error ? error.message : "error");
      });
      return;
    }
    void replyToSlash(interaction, services, origin, onPublicationQueued, onNotificationQueued, lookup);
  });
  client.on("messageCreate", (message) => {
    if (message.author.bot) return;
    const invocation = parsePrefix(message.content);
    if (!invocation) return;
    void (async () => {
      if (invocation.command === "work" && message.guild) {
        try {
          await requireEligibleMembers(lookupPreferringPayload(lookup, message.member, message.author), message.guild.id, [
            { userId: message.author.id, role: "actor" },
          ]);
        } catch (error) {
          const text = error instanceof Error ? error.message : "Discord could not confirm that member. Try again.";
          await message.reply(text);
          return;
        }
      }
      rememberSeenUser(services, message.author);
      const mentioned = invocation.targetUserId ? message.mentions.users.get(invocation.targetUserId) : undefined;
      if (mentioned) rememberSeenUser(services, mentioned);
      const target = mentioned
        ? { userId: mentioned.id, username: mentioned.username, globalName: mentioned.globalName, isBot: mentioned.bot }
        : undefined;
      const text = executePrefix(services, {
        invocation,
        target,
        guildId: message.guild?.id ?? null,
        user: personFromAuthor(message.author.id, message.author.username, message.author.globalName, message.author.bot),
        idempotencyKey: `msg:${message.id}`,
        origin,
        guildOwnerId: message.guild?.ownerId ?? null,
        memberPermissions: message.member?.permissions.bitfield ?? null,
      });
      noteServerNickname(services, message.guild?.id ?? null, message.author.id, message.member);
      const mentionedMember = invocation.targetUserId ? message.mentions.members?.get(invocation.targetUserId) : undefined;
      if (mentionedMember) noteServerNickname(services, message.guild?.id ?? null, mentionedMember.id, mentionedMember);
      await message.reply(text);
    })().catch((error: unknown) => {
      console.error("prefix command failed", error instanceof Error ? error.message : "error");
    });
  });
}

function showsPersonalWallet(query: string): boolean {
  const typed = query.trim().replace(/\s+/g, " ").toLowerCase();
  if (!typed) return true;
  return PAY_FROM_WALLET_NAME.toLowerCase().includes(typed);
}

function showsSelfEmployment(query: string): boolean {
  const typed = query.trim().replace(/\s+/g, " ").toLowerCase();
  if (!typed) return true;
  return SELF_EMPLOYMENT_NAME.toLowerCase().includes(typed);
}

export function corporationSuggestScope(subcommand: string | null): CorporationSuggestScope | null {
  switch (subcommand) {
    case "info":
    case "members":
      return "all";
    default:
      return null;
  }
}

export async function replyToAutocomplete(interaction: AutocompleteInteraction, services: Services): Promise<void> {
  try {
    const focused = interaction.options.getFocused(true);
    if (!interaction.guildId) {
      await interaction.respond([]);
      return;
    }
    const workEmployer = interaction.commandName === "work" && focused.name === "employer";
    const scope = workEmployer
      ? "employer"
      : interaction.commandName === "pay"
        ? focused.name === "corporation"
          ? "all"
          : focused.name === "from"
            ? "ceo"
            : null
        : interaction.commandName === "corporation" && focused.name === "corporation"
          ? interaction.options.getSubcommand(false) === "manage"
            ? "manage"
            : corporationSuggestScope(interaction.options.getSubcommand(false))
          : null;
    if (!scope) {
      await interaction.respond([]);
      return;
    }
    if (scope === "manage") {
      const choices = services.manage
        .suggest({
          guildId: interaction.guildId,
          query: focused.value,
          userId: interaction.user.id,
        })
        .map((choice) => ({ name: choice.name, value: choice.id }));
      await interaction.respond(choices);
      return;
    }
    const payFromWallet = interaction.commandName === "pay" && focused.name === "from" && showsPersonalWallet(focused.value);
    const selfEmployment = workEmployer && showsSelfEmployment(focused.value);
    const choices = services.companies
      .suggest({
        guildId: interaction.guildId,
        query: focused.value,
        userId: interaction.user.id,
        scope,
      })
      .map((choice) => ({ name: choice.name, value: choice.id }));
    // Discord accepts at most 25 autocomplete choices. A leading sentinel takes one of them.
    const limited = payFromWallet || selfEmployment ? choices.slice(0, 24) : choices;
    const sentinel = selfEmployment
      ? [{ name: SELF_EMPLOYMENT_NAME, value: SELF_EMPLOYMENT_VALUE }]
      : payFromWallet
        ? [{ name: PAY_FROM_WALLET_NAME, value: PAY_FROM_WALLET_VALUE }]
        : [];
    await interaction.respond([...sentinel, ...limited]);
  } catch {
    await interaction.respond([]).catch(() => undefined);
  }
}

async function replyToSlash(
  interaction: ChatInputCommandInteraction,
  services: Services,
  origin: string,
  onPublicationQueued?: () => void,
  onNotificationQueued?: () => void,
  lookup?: MembershipLookup,
): Promise<void> {
  rememberSeenUser(services, interaction.user);
  if (interaction.commandName === "company") {
    await interaction.reply({ content: "That command is now /corporation.", flags: MessageFlags.Ephemeral });
    return;
  }
  const sub = interaction.options.getSubcommand(false);
  if (interaction.commandName === "corporation" && sub === "manage") {
    await replyToManageCommand(interaction, services, origin);
    noteServerNickname(services, interaction.guildId, interaction.user.id, interaction.member);
    return;
  }
  if (interaction.commandName === "corporation" && sub === "create") {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      await previewCreate(interaction, services);
    } catch (error) {
      const message = error instanceof Error ? error.message : "That corporation action failed.";
      await interaction.editReply({ content: message });
    }
    noteServerNickname(services, interaction.guildId, interaction.user.id, interaction.member);
    return;
  }
  const user = interaction.options.getUser("user");
  if (user) rememberSeenUser(services, user);
  if (interaction.commandName === "work" && interaction.guildId) {
    try {
      await requireEligibleMembers(lookupPreferringPayload(lookup, interaction.member, interaction.user), interaction.guildId, [
        { userId: interaction.user.id, role: "actor" },
      ]);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Discord could not confirm that member. Try again.";
      await interaction.reply({ content: message, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
      return;
    }
  }
  if (interaction.commandName === "pay" && interaction.guildId) {
    try {
      await requireEligibleMembers(lookup, interaction.guildId, [
        { userId: interaction.user.id, role: "payer" },
        ...(user ? [{ userId: user.id, role: "recipient" as const }] : []),
      ]);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Discord could not confirm that member. Try again.";
      await interaction.reply({ content: message, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
      return;
    }
  }
  const reply = executeCommand(services, {
    name: interaction.commandName,
    subcommand: sub ?? undefined,
    guildId: interaction.guildId,
    user: {
      userId: interaction.user.id,
      username: interaction.user.username,
      globalName: interaction.user.globalName,
      isBot: interaction.user.bot,
    },
    options: {
      name: interaction.options.getString("name") ?? undefined,
      corporation: interaction.options.getString("corporation") ?? interaction.options.getString("company") ?? undefined,
      from: interaction.options.getString("from") ?? undefined,
      employer: interaction.options.getString("employer") ?? undefined,
      memo: interaction.options.getString("memo") ?? undefined,
      amount: interaction.options.getInteger("amount") ?? undefined,
      wage: interaction.options.getInteger("wage") ?? undefined,
      page: interaction.options.getInteger("page") ?? undefined,
      user: user ? { userId: user.id, username: user.username, globalName: user.globalName, isBot: user.bot } : undefined,
    },
    idempotencyKey: `ix:${interaction.id}`,
    origin,
    guildOwnerId: interaction.guild?.ownerId ?? null,
    memberPermissions: interaction.memberPermissions?.bitfield ?? null,
  });
  if (reply.queuedNotification) onNotificationQueued?.();
  await interaction.reply({
    content: reply.content,
    flags: reply.ephemeral ? MessageFlags.Ephemeral : undefined,
    components: reply.confirmIntentId ? [payConfirmRow(reply.confirmIntentId)] : undefined,
    allowedMentions: interaction.commandName === "pay" ? { parse: [] } : undefined,
  });
  noteServerNickname(services, interaction.guildId, interaction.user.id, interaction.member);
}

async function previewCreate(interaction: ChatInputCommandInteraction, services: Services): Promise<void> {
  if (!interaction.guildId) {
    await interaction.editReply({ content: "Open this in a server." });
    return;
  }
  const logo = interaction.options.getAttachment("logo");
  const draft = await services.companies.openDraft({
    guildId: interaction.guildId,
    founder: {
      userId: interaction.user.id,
      username: interaction.user.username,
      globalName: interaction.user.globalName,
      isBot: interaction.user.bot,
    },
    name: interaction.options.getString("name", true),
    intro: interaction.options.getString("intro") ?? "",
    deposit: interaction.options.getInteger("deposit") ?? undefined,
    logo: logo ? await readDiscordAttachment(logo) : null,
  });
  await interaction.editReply({ content: renderFoundingPreview(draft.preview), components: [confirmRow(draft.draftId, draft.preview.quoteHash)] });
}

async function replyToComponent(
  interaction: Interaction,
  services: Services,
  origin: string,
  client: DiscordClient,
  onPublicationQueued?: () => void,
  onNotificationQueued?: () => void,
  lookup?: MembershipLookup,
): Promise<void> {
  const customId = "customId" in interaction && typeof interaction.customId === "string" ? interaction.customId : "";
  if (parseManageCustomId(customId)) {
    await handleManageInteraction(
      interaction,
      services,
      origin,
      lookup ?? ((guildId, userId) => fetchGuildMember(client, guildId, userId)),
      onPublicationQueued,
      onNotificationQueued,
    );
    return;
  }
  if (interaction.isButton()) {
    await replyToButton(interaction, services, origin, onNotificationQueued, lookup);
  }
}

async function replyToButton(
  interaction: ButtonInteraction,
  services: Services,
  origin: string,
  onNotificationQueued?: () => void,
  lookup?: MembershipLookup,
): Promise<void> {
  rememberSeenUser(services, interaction.user);
  const notification = parseNotificationAction(interaction.customId);
  if (notification) {
    await replyToNotification(interaction, services, origin, notification, onNotificationQueued, lookup);
    return;
  }
  const payment = parsePayIntentId(interaction.customId);
  if (payment) {
    await replyToPayment(interaction, services, payment, lookup);
    return;
  }
  const parsed = parseConfirmId(interaction.customId);
  if (!parsed || !interaction.guildId) return;
  const member = await interaction.guild?.members.fetch(interaction.user.id).catch(() => null);
  if (!member) {
    await interaction.reply({ content: "You need to be in this server. Nothing was charged.", flags: MessageFlags.Ephemeral });
    return;
  }
  noteServerNickname(services, interaction.guildId, interaction.user.id, member);
  if (parsed.action === "cancel") {
    try {
      services.companies.cancelDraft({ guildId: interaction.guildId, userId: interaction.user.id, draftId: parsed.draftId });
      await interaction.update({ content: "Incorporation cancelled. Nothing was charged.", components: [] });
    } catch (error) {
      await interaction.reply({ content: error instanceof Error ? error.message : "Nothing was charged.", flags: MessageFlags.Ephemeral });
    }
    return;
  }
  try {
    const created = services.companies.confirmDraft({
      guildId: interaction.guildId,
      userId: interaction.user.id,
      draftId: parsed.draftId,
      quoteHash: parsed.quoteHash,
    });
    const publication =
      created.publication === "pending"
        ? "The forum post is on its way."
        : `Profile: ${origin}${created.profilePath} The forum post waits until a forum is set.`;
    await interaction.update({
      content: `${created.name} is incorporated. You hold ${created.founderShares} of ${created.issuedShares} common shares. ${publication}`,
      components: [],
    });
  } catch (error) {
    if (error instanceof QuoteChangedError) {
      await interaction.update({ content: renderFoundingPreview(error.preview), components: [confirmRow(parsed.draftId, error.preview.quoteHash)] });
      return;
    }
    const message = error instanceof Error ? error.message : "Nothing was charged.";
    await interaction.reply({ content: message, flags: MessageFlags.Ephemeral });
  }
}

async function replyToNotification(
  interaction: ButtonInteraction,
  services: Services,
  origin: string,
  notification: { action: "accept" | "decline"; guildId: string; notificationId: string },
  onNotificationQueued?: () => void,
  lookupMember?: MembershipLookup,
): Promise<void> {
  const guildName = services.universe.getGuild(notification.guildId)?.name || "Server";
  try {
    const existing = services.notifications.presentById(notification.guildId, notification.notificationId);
    const purpose =
      existing?.kind === "ceo_offer" ? "ceo_recipient" : existing?.kind === "share_offer" ? "share_buyer" : existing?.kind === "job_offer" ? "job_recipient" : null;
    const attestation =
      notification.action === "accept" && purpose
        ? createAttestation({
            guildId: notification.guildId,
            subjectUserId: interaction.user.id,
            purpose,
            lookup: await lookupNotificationMember(lookupMember, interaction.client, notification.guildId, interaction.user.id),
          })
        : undefined;
    const view = services.notifications.respond({
      guildId: notification.guildId,
      userId: interaction.user.id,
      id: notification.notificationId,
      action: notification.action,
      via: "discord",
      attestation,
    });
    const rendered = renderNotificationDm(view, { origin, guildName });
    await interaction.update({ embeds: rendered.embeds, components: rendered.components, allowedMentions: { parse: [] } });
    services.notifications.noteRendered(notification.guildId, interaction.message.id, view.stateRevision);
    onNotificationQueued?.();
  } catch (error) {
    if (error instanceof AppError && error.status === 409) {
      try {
        const view = services.notifications.get(notification.guildId, interaction.user.id, notification.notificationId);
        const rendered = renderNotificationDm(view, { origin, guildName });
        await interaction.update({ embeds: rendered.embeds, components: rendered.components, allowedMentions: { parse: [] } });
        services.notifications.noteRendered(notification.guildId, interaction.message.id, view.stateRevision);
      } catch {
        await interaction.reply({ content: error.message, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
      }
      onNotificationQueued?.();
      return;
    }
    const message = error instanceof Error ? error.message : "That offer could not be updated.";
    await interaction.reply({ content: message, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  }
}

async function replyToPayment(
  interaction: ButtonInteraction,
  services: Services,
  payment: { action: "confirm" | "cancel"; intentId: string },
  lookup?: MembershipLookup,
): Promise<void> {
  if (!interaction.guildId) {
    await interaction.reply({
      content: "That confirmation is not in this server.",
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] },
    });
    return;
  }
  try {
    if (payment.action === "confirm") {
      const intent = services.payments.inspect(interaction.guildId, payment.intentId);
      if (intent && intent.state === "open") {
        await requireEligibleMembers(lookup, interaction.guildId, [
          { userId: interaction.user.id, role: "payer" },
          ...(intent.recipientUserId ? [{ userId: intent.recipientUserId, role: "recipient" as const }] : []),
        ]);
      }
    }
    const result =
      payment.action === "confirm"
        ? services.payments.confirm({ guildId: interaction.guildId, userId: interaction.user.id, intentId: payment.intentId })
        : services.payments.cancel({ guildId: interaction.guildId, userId: interaction.user.id, intentId: payment.intentId });
    await interaction.update({
      content: result.announced ? "Paid." : result.content,
      components: [],
      allowedMentions: { parse: [] },
    });
    if (result.announced) {
      try {
        await interaction.followUp({
          content: result.content,
          ephemeral: false,
          allowedMentions: { parse: [], users: result.mentions },
        });
      } catch {
        await interaction.editReply({ content: result.content, allowedMentions: { parse: [] } });
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Nothing was moved.";
    await interaction.reply({ content: message, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  }
  noteServerNickname(services, interaction.guildId, interaction.user.id, interaction.member);
}

function personFromAuthor(id: string, username: string, globalName: string | null, isBot: boolean): PersonRef {
  return { userId: id, username, globalName, isBot };
}

function noteServerNickname(
  services: Services,
  guildId: string | null,
  userId: string,
  member: { nickname?: string | null; nick?: string | null; avatar?: string | null } | null,
): void {
  if (!guildId || !member) return;
  const nickname = "nickname" in member ? member.nickname ?? null : member.nick ?? null;
  try {
    services.universe.rememberNicknames(guildId, [
      { userId, nickname, ...(member.avatar !== undefined ? { guildAvatar: member.avatar } : {}) },
    ]);
  } catch {
    // A server nickname is not worth failing the command.
  }
}

function rememberDirectoryMember(services: Services, directory: GuildDirectory, member: GuildMember | PartialGuildMember): void {
  const record = directoryRecord(member, directory.get(member.guild.id, member.id));
  if (!record) return;
  directory.upsertEvent(member.guild.id, record);
  try {
    services.universe.rememberUsers([{ userId: record.userId, username: record.username, globalName: record.globalName, avatar: record.avatar }]);
    services.universe.rememberNicknames(member.guild.id, [{ userId: record.userId, nickname: record.nickname, guildAvatar: record.guildAvatar }]);
  } catch {
    // Identity cache writes must not fail a membership event.
  }
}

function directoryRecord(member: GuildMember | PartialGuildMember, existing: DirectoryMember | null): DirectoryMember | null {
  if (!member.user || member.user.partial || !member.user.username) return null;
  return {
    userId: member.id,
    username: member.user.username,
    globalName: member.user.globalName,
    nickname: member.partial ? (existing?.nickname ?? member.nickname) : member.nickname,
    avatar: member.user.avatar,
    guildAvatar: member.partial ? (existing?.guildAvatar ?? member.avatar) : member.avatar,
    bot: member.user.bot,
    pending: typeof member.pending === "boolean" ? member.pending : (existing?.pending ?? false),
  };
}

function sweepGuildMemberCache(client: DiscordClient, guildId: string): void {
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return;
  guild.members.cache.sweep((member) => member.id !== client.user?.id && !member.voice.channelId);
}
