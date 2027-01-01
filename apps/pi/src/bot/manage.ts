import { formatMoney, MAX_MONEY, moneyUnitFor, shareCountLabel } from "@corpbot/shared";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuBuilder,
  type APIEmbed,
  type Attachment,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Interaction,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
  type UserSelectMenuInteraction,
} from "discord.js";
import { createAttestation } from "../governance/attestation.js";
import { requireEligibleMembers } from "../discord/membership.js";
import { AppError } from "../errors.js";
import type { Services } from "../domains/services.js";
import { relationshipLabel, type ManageContext, type ManageCorporation } from "../domains/manage.js";
import type { MemberLookup } from "../governance/attestation.js";
import { readDiscordAttachment } from "./attachments.js";
import { confirmRow, renderFoundingPreview } from "./preview.js";
import { profileUrl } from "../publish/message.js";
import { randomBytes } from "node:crypto";

export const MANAGE_ACCENT = 0xff8665;
const SESSION_TTL_MS = 15 * 60 * 1000;
const SELECT_LIMIT = 25;
const CUSTOM_ID = /^mg:([a-f0-9]{16}):([a-z0-9]{1,4}):([a-z0-9:_-]{1,40})$/;

type Person = { userId: string; username: string; globalName?: string | null; isBot?: boolean };

type ManageStep =
  | "home"
  | "pick"
  | "empty"
  | "leave"
  | "hire"
  | "hire-wage"
  | "hire-confirm"
  | "hire-pending"
  | "profile"
  | "profile-remove"
  | "shares"
  | "shares-recipient"
  | "shares-terms"
  | "shares-confirm"
  | "create-preview";

type ManageSession = {
  id: string;
  nonce: string;
  guildId: string;
  userId: string;
  companyId: string | null;
  step: ManageStep;
  recipientUserId: string | null;
  recipientName: string | null;
  wage: number | null;
  shares: number | null;
  price: number | null;
  offerId: string | null;
  draftId: string | null;
  expiresAt: number;
};

type ManageView = {
  content: string | null;
  embeds: APIEmbed[];
  components: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder | UserSelectMenuBuilder>[];
};

const sessions = new Map<string, ManageSession>();

export function resetManageSessions(): void {
  sessions.clear();
}

export function expireManageSessions(): void {
  for (const session of sessions.values()) session.expiresAt = 0;
  pruneSessions();
}

export function parseManageCustomId(customId: string): { sessionId: string; nonce: string; action: string } | null {
  const match = CUSTOM_ID.exec(customId);
  if (!match?.[1] || !match[2] || !match[3]) return null;
  return { sessionId: match[1], nonce: match[2], action: match[3] };
}

function newToken(): string {
  return randomBytes(8).toString("hex");
}

function nextNonce(nonce: string): string {
  const value = Number.parseInt(nonce, 36);
  return ((Number.isSafeInteger(value) ? value : 0) + 1).toString(36);
}

function pruneSessions(now = Date.now()): void {
  for (const [id, session] of sessions) {
    if (session.expiresAt <= now) sessions.delete(id);
  }
}

function saveSession(session: ManageSession): ManageSession {
  pruneSessions();
  session.expiresAt = Date.now() + SESSION_TTL_MS;
  sessions.set(session.id, session);
  return session;
}

function loadSession(sessionId: string, guildId: string, userId: string, nonce: string): ManageSession {
  pruneSessions();
  const session = sessions.get(sessionId);
  if (!session || session.guildId !== guildId || session.userId !== userId) {
    throw new AppError("NOT_FOUND", "That management menu expired. Run /corporation manage again.", 404);
  }
  if (session.nonce !== nonce) {
    throw new AppError("CONFLICT", "That management menu was already updated. Use the latest buttons.", 409);
  }
  return session;
}

function customId(session: ManageSession, action: string): string {
  return `mg:${session.id}:${session.nonce}:${action}`;
}

function moneyFormatter(services: Services, guildId: string): (amount: number) => string {
  const settings = services.universe.getSettings(guildId);
  const unit = moneyUnitFor(settings.currencyName, settings.currencySymbol);
  return (amount) => formatMoney(amount, unit, settings.currencySymbol);
}

function corporationsPage(origin: string, guildId: string): string {
  return `${origin.replace(/\/$/, "")}/app/${guildId}/corporations`;
}

function backRow(session: ManageSession): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(customId(session, "back")).setLabel("Back").setStyle(ButtonStyle.Secondary),
  );
}

function confirmButtons(session: ManageSession, confirmAction: string, confirmLabel: string, danger = false): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(customId(session, confirmAction))
      .setLabel(confirmLabel)
      .setStyle(danger ? ButtonStyle.Danger : ButtonStyle.Success),
    new ButtonBuilder().setCustomId(customId(session, "back")).setLabel("Cancel").setStyle(ButtonStyle.Secondary),
  );
}

function switchRow(session: ManageSession, corporations: ManageCorporation[]): ActionRowBuilder<StringSelectMenuBuilder> | null {
  if (corporations.length < 2) return null;
  const options = corporations.slice(0, SELECT_LIMIT).map((corporation) => ({
    label: corporation.name.slice(0, 100),
    value: corporation.companyId,
    description: relationshipLabel(corporation).slice(0, 100),
    default: corporation.companyId === session.companyId,
  }));
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder().setCustomId(customId(session, "switch")).setPlaceholder("Switch corporation").addOptions(options),
  );
}

function homeButtons(session: ManageSession, context: ManageContext, origin: string): ActionRowBuilder<ButtonBuilder>[] {
  const primary = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel("Open Dashboard").setURL(profileUrl(origin, session.guildId, context.companyId)),
  );
  if (servicesCanOfferShares(context)) {
    primary.addComponents(new ButtonBuilder().setCustomId(customId(session, "shares")).setLabel("Manage Shares").setStyle(ButtonStyle.Secondary));
  }
  if (context.canLeave) {
    primary.addComponents(new ButtonBuilder().setCustomId(customId(session, "leave")).setLabel("Leave Corporation").setStyle(ButtonStyle.Secondary));
  }
  const rows = [primary];
  if (context.canOfferEmployment || context.canEditProfile) {
    const executive = new ActionRowBuilder<ButtonBuilder>();
    if (context.canOfferEmployment) {
      executive.addComponents(new ButtonBuilder().setCustomId(customId(session, "hire")).setLabel("Offer Employment").setStyle(ButtonStyle.Secondary));
    }
    if (context.canEditProfile) {
      executive.addComponents(new ButtonBuilder().setCustomId(customId(session, "profile")).setLabel("Edit Profile").setStyle(ButtonStyle.Secondary));
    }
    rows.push(executive);
  }
  return rows;
}

function servicesCanOfferShares(context: ManageContext): boolean {
  return context.canCreateShareOffer || context.canReviewShareOffers;
}

function embed(title: string, description: string): APIEmbed {
  return new EmbedBuilder().setTitle(title).setDescription(description).setColor(MANAGE_ACCENT).toJSON();
}

function renderHome(services: Services, session: ManageSession, origin: string): ManageView {
  if (!session.companyId) throw new AppError("INVALID", "Choose a corporation.", 422);
  const context = services.manage.context(session.guildId, session.userId, session.companyId);
  const relevant = services.manage.listRelevant(session.guildId, session.userId);
  const rows: ManageView["components"] = [...homeButtons(session, context, origin)];
  const picker = switchRow(session, relevant);
  if (picker) rows.push(picker);
  const extra =
    relevant.length > SELECT_LIMIT
      ? "More corporations match than this menu can list. Use /corporation manage corporation: to open another."
      : null;
  return {
    content: extra,
    embeds: [embed(context.name, relationshipLabel(context))],
    components: rows,
  };
}

function renderEmpty(session: ManageSession, origin: string): ManageView {
  return {
    content: null,
    embeds: [embed("Corporations", "You are not employed, serving as chief executive, or holding shares in this server.")],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(customId(session, "create")).setLabel("Create Corporation").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel("Open Dashboard").setURL(corporationsPage(origin, session.guildId)),
      ),
    ],
  };
}

function renderPicker(session: ManageSession, corporations: ManageCorporation[]): ManageView {
  const limited = corporations.slice(0, SELECT_LIMIT);
  const extra =
    corporations.length > SELECT_LIMIT
      ? "More corporations match than this menu can list. Use /corporation manage corporation: to open another."
      : null;
  return {
    content: extra,
    embeds: [embed("Corporations", "Choose a corporation to manage.")],
    components: [
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(customId(session, "pick"))
          .setPlaceholder("Choose a corporation")
          .addOptions(
            limited.map((corporation) => ({
              label: corporation.name.slice(0, 100),
              value: corporation.companyId,
              description: relationshipLabel(corporation).slice(0, 100),
            })),
          ),
      ),
    ],
  };
}

function renderLeave(session: ManageSession, context: ManageContext): ManageView {
  return {
    content: null,
    embeds: [embed(context.name, `Leave ${context.name}? You will keep any shares you own.`)],
    components: [confirmButtons(session, "leave:ok", "Leave Corporation", true)],
  };
}

function renderHire(session: ManageSession, context: ManageContext): ManageView {
  const rows: ManageView["components"] = [
    new ActionRowBuilder<UserSelectMenuBuilder>().addComponents(
      new UserSelectMenuBuilder().setCustomId(customId(session, "hire:user")).setPlaceholder("Choose a member").setMinValues(1).setMaxValues(1),
    ),
  ];
  if (context.pendingJobOffers > 0) {
    rows.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(customId(session, "hire:pending")).setLabel("Pending Offers").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(customId(session, "back")).setLabel("Back").setStyle(ButtonStyle.Secondary),
      ),
    );
  } else {
    rows.push(backRow(session));
  }
  return {
    content: null,
    embeds: [embed(context.name, "Offer employment")],
    components: rows,
  };
}

function renderHireConfirm(services: Services, session: ManageSession, context: ManageContext): ManageView {
  const money = moneyFormatter(services, session.guildId);
  return {
    content: null,
    embeds: [
      embed(
        context.name,
        [`Recipient: ${session.recipientName ?? "Member"}`, `Corporation: ${context.name}`, `Daily wage: ${money(session.wage ?? 0)}`].join("\n"),
      ),
    ],
    components: [confirmButtons(session, "hire:ok", "Offer Employment")],
  };
}

function renderHirePending(services: Services, session: ManageSession, context: ManageContext): ManageView {
  const detail = services.companies.detail(session.guildId, context.companyId, session.userId);
  const money = moneyFormatter(services, session.guildId);
  const pending = detail.pendingOffers.slice(0, SELECT_LIMIT);
  const rows: ManageView["components"] = [];
  if (pending.length > 0) {
    rows.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(customId(session, "hire:rescind"))
          .setPlaceholder("Rescind an offer")
          .addOptions(
            pending.map((offer) => ({
              label: offer.name.slice(0, 100),
              value: offer.id,
              description: `${money(offer.wage)} a day`.slice(0, 100),
            })),
          ),
      ),
    );
  }
  rows.push(backRow(session));
  return {
    content: null,
    embeds: [embed(context.name, pending.length > 0 ? "Pending employment offers" : "No pending employment offers.")],
    components: rows,
  };
}

function renderProfile(session: ManageSession, context: ManageContext): ManageView {
  const buttons = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(customId(session, "profile:intro")).setLabel("Edit Introduction").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(customId(session, "profile:logo")).setLabel(context.hasLogo ? "Replace Logo" : "Upload Logo").setStyle(ButtonStyle.Secondary),
  );
  if (context.hasLogo) {
    buttons.addComponents(new ButtonBuilder().setCustomId(customId(session, "profile:remove")).setLabel("Remove Logo").setStyle(ButtonStyle.Secondary));
  }
  buttons.addComponents(new ButtonBuilder().setCustomId(customId(session, "back")).setLabel("Back").setStyle(ButtonStyle.Secondary));
  return {
    content: null,
    embeds: [embed(context.name, context.intro.trim() ? context.intro : "No introduction yet.")],
    components: [buttons],
  };
}

function renderProfileRemove(session: ManageSession, context: ManageContext): ManageView {
  return {
    content: null,
    embeds: [embed(context.name, `Remove the logo for ${context.name}?`)],
    components: [confirmButtons(session, "profile:remove:ok", "Remove Logo", true)],
  };
}

function outboundOffers(services: Services, session: ManageSession) {
  if (!session.companyId || !services.governanceGate.canRead()) return [];
  return services.governance
    .listShareOffers(session.guildId, session.companyId, session.userId)
    .offers.filter((offer) => offer.outbound && offer.status === "pending" && Date.parse(offer.expiresAt) > services.clock().getTime());
}

function renderShares(services: Services, session: ManageSession, context: ManageContext): ManageView {
  const pending = outboundOffers(services, session);
  const rows: ManageView["components"] = [];
  const buttons = new ActionRowBuilder<ButtonBuilder>();
  if (context.canCreateShareOffer) {
    buttons.addComponents(new ButtonBuilder().setCustomId(customId(session, "shares:new")).setLabel("Offer Shares").setStyle(ButtonStyle.Primary));
  }
  buttons.addComponents(new ButtonBuilder().setCustomId(customId(session, "back")).setLabel("Back").setStyle(ButtonStyle.Secondary));
  rows.push(buttons);
  if (pending.length > 0) {
    const money = moneyFormatter(services, session.guildId);
    rows.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(customId(session, "shares:rescind"))
          .setPlaceholder("Rescind an offer")
          .addOptions(
            pending.slice(0, SELECT_LIMIT).map((offer) => ({
              label: offer.recipientName.slice(0, 100),
              value: offer.id,
              description: `${shareCountLabel(offer.shares)} · ${offer.price === 0 ? "Gift" : money(offer.price)}`.slice(0, 100),
            })),
          ),
      ),
    );
  }
  const lines = [
    context.personalShares > 0 ? `Your shares: ${shareCountLabel(context.personalShares)}` : "You have no transferable shares.",
    pending.length > 0 ? "Pending offers do not reserve shares." : null,
  ].filter((line): line is string => Boolean(line));
  return {
    content: null,
    embeds: [embed(context.name, lines.join("\n"))],
    components: rows,
  };
}

function renderShareRecipient(session: ManageSession, context: ManageContext): ManageView {
  return {
    content: null,
    embeds: [embed(context.name, `Offer your shares in ${context.name}`)],
    components: [
      new ActionRowBuilder<UserSelectMenuBuilder>().addComponents(
        new UserSelectMenuBuilder().setCustomId(customId(session, "shares:user")).setPlaceholder("Choose a recipient").setMinValues(1).setMaxValues(1),
      ),
      backRow(session),
    ],
  };
}

function perShareText(price: number, shares: number, money: (amount: number) => string, symbol: string): string | null {
  if (price <= 0 || shares <= 0) return null;
  if (price % shares === 0) return money(price / shares);
  const value = price / shares;
  const formatted = value.toLocaleString("en-US", { maximumFractionDigits: 4 });
  return symbol.trim() ? `${formatted} ${symbol.trim()}` : formatted;
}

function renderShareConfirm(services: Services, session: ManageSession, context: ManageContext): ManageView {
  const settings = services.universe.getSettings(session.guildId);
  const money = moneyFormatter(services, session.guildId);
  const shares = session.shares ?? 0;
  const price = session.price ?? 0;
  const lines = [
    `Corporation: ${context.name}`,
    `Seller: You`,
    `Recipient: ${session.recipientName ?? "Member"}`,
    `Shares: ${shareCountLabel(shares)}`,
    price === 0 ? "Total asking price: Gift" : `Total asking price: ${money(price)}`,
  ];
  const perShare = perShareText(price, shares, money, settings.currencySymbol);
  if (perShare) lines.push(`Price per share: ${perShare}`);
  if (price === 0) lines.push("The recipient will receive these shares for free.");
  return {
    content: null,
    embeds: [embed(context.name, lines.join("\n"))],
    components: [confirmButtons(session, "shares:ok", "Offer Shares")],
  };
}

export function renderManage(services: Services, session: ManageSession, origin: string): ManageView {
  if (session.step === "empty") return renderEmpty(session, origin);
  if (session.step === "pick") return renderPicker(session, services.manage.listRelevant(session.guildId, session.userId));
  if (!session.companyId) return renderEmpty(session, origin);
  let context: ManageContext;
  try {
    context = services.manage.context(session.guildId, session.userId, session.companyId);
  } catch (error) {
    const remaining = services.manage.listRelevant(session.guildId, session.userId);
    session.companyId = remaining[0]?.companyId ?? null;
    session.step = remaining.length === 0 ? "empty" : remaining.length === 1 ? "home" : "pick";
    if (session.step === "home") return renderHome(services, session, origin);
    if (session.step === "pick") return renderPicker(session, remaining);
    if (error instanceof AppError && session.step === "empty") return renderEmpty(session, origin);
    return renderEmpty(session, origin);
  }
  switch (session.step) {
    case "leave":
      return context.canLeave ? renderLeave(session, context) : renderHome(services, Object.assign(session, { step: "home" }), origin);
    case "hire":
      return context.canOfferEmployment ? renderHire(session, context) : renderHome(services, Object.assign(session, { step: "home" }), origin);
    case "hire-confirm":
      return context.canOfferEmployment ? renderHireConfirm(services, session, context) : renderHome(services, Object.assign(session, { step: "home" }), origin);
    case "hire-pending":
      return context.canOfferEmployment ? renderHirePending(services, session, context) : renderHome(services, Object.assign(session, { step: "home" }), origin);
    case "profile":
      return context.canEditProfile ? renderProfile(session, context) : renderHome(services, Object.assign(session, { step: "home" }), origin);
    case "profile-remove":
      return context.canEditProfile ? renderProfileRemove(session, context) : renderHome(services, Object.assign(session, { step: "home" }), origin);
    case "shares":
      return servicesCanOfferShares(context) ? renderShares(services, session, context) : renderHome(services, Object.assign(session, { step: "home" }), origin);
    case "shares-recipient":
      return context.canCreateShareOffer ? renderShareRecipient(session, context) : renderShares(services, Object.assign(session, { step: "shares" }), context);
    case "shares-confirm":
      return context.canCreateShareOffer ? renderShareConfirm(services, session, context) : renderHome(services, Object.assign(session, { step: "home" }), origin);
    default:
      session.step = "home";
      return renderHome(services, session, origin);
  }
}

function openSession(guildId: string, userId: string, companyId: string | null, step: ManageStep): ManageSession {
  return saveSession({
    id: newToken(),
    nonce: "1",
    guildId,
    userId,
    companyId,
    step,
    recipientUserId: null,
    recipientName: null,
    wage: null,
    shares: null,
    price: null,
    offerId: null,
    draftId: null,
    expiresAt: Date.now() + SESSION_TTL_MS,
  });
}

function bump(session: ManageSession): ManageSession {
  session.nonce = nextNonce(session.nonce);
  return saveSession(session);
}

export function openManageSession(services: Services, input: { guildId: string; userId: string; corporation?: string | null }): ManageSession {
  const corporation = input.corporation?.trim() ?? "";
  if (corporation) {
    const context = services.manage.context(input.guildId, input.userId, corporation);
    return openSession(input.guildId, input.userId, context.companyId, "home");
  }
  const relevant = services.manage.listRelevant(input.guildId, input.userId);
  if (relevant.length === 0) return openSession(input.guildId, input.userId, null, "empty");
  if (relevant.length === 1) return openSession(input.guildId, input.userId, relevant[0]!.companyId, "home");
  return openSession(input.guildId, input.userId, null, "pick");
}

function wageModal(session: ManageSession): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(customId(session, "hire:wage"))
    .setTitle("Daily wage")
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder().setCustomId("wage").setLabel("Daily wage").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(16),
      ),
    );
}

function shareTermsModal(session: ManageSession): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(customId(session, "shares:terms"))
    .setTitle("Offer shares")
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder().setCustomId("shares").setLabel("Shares").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(16),
      ),
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId("price")
          .setLabel("Total price")
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(16)
          .setPlaceholder("Total for the whole offer. 0 is a gift."),
      ),
    );
}

function introModal(session: ManageSession, intro: string): ModalBuilder {
  const input = new TextInputBuilder()
    .setCustomId("intro")
    .setLabel("Introduction")
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(false)
    .setMaxLength(300);
  if (intro) input.setValue(intro.slice(0, 300));
  return new ModalBuilder()
    .setCustomId(customId(session, "profile:intro:save"))
    .setTitle("Edit introduction")
    .addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
}

function logoModal(session: ManageSession): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(customId(session, "profile:logo:save"))
    .setTitle("Corporation logo")
    .addLabelComponents({
      type: 18,
      label: "Logo",
      description: "PNG, JPEG, WebP, GIF, TIFF, or HEIC.",
      component: {
        type: 19,
        custom_id: "logo",
        min_values: 1,
        max_values: 1,
        required: true,
      },
    } as never);
}

function createModal(session: ManageSession): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(customId(session, "create:save"))
    .setTitle("Create corporation")
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder().setCustomId("name").setLabel("Corporation name").setStyle(TextInputStyle.Short).setRequired(true).setMinLength(2).setMaxLength(40),
      ),
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder().setCustomId("intro").setLabel("Introduction").setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(300),
      ),
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder().setCustomId("deposit").setLabel("Opening deposit").setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(16),
      ),
    );
}

export function parseWholeInput(raw: string, options: { allowZero: boolean; label: string }): number {
  const next = raw.trim();
  if (!next) throw new AppError("INVALID", `Enter a whole ${options.label}.`, 422);
  if (!/^\d+$/.test(next)) throw new AppError("INVALID", `${options.label} must be a whole number.`, 422);
  const value = Number(next);
  if (!Number.isSafeInteger(value)) throw new AppError("INVALID", `${options.label} must be a whole number.`, 422);
  if (!options.allowZero && value < 1) throw new AppError("INVALID", `${options.label} must be a positive whole number.`, 422);
  return value;
}

function personFromUser(user: { id: string; username: string; globalName?: string | null; bot?: boolean }): Person {
  return { userId: user.id, username: user.username, globalName: user.globalName ?? null, isBot: user.bot === true };
}

async function replyError(interaction: Interaction, error: unknown): Promise<void> {
  const message = error instanceof Error ? error.message : "That corporation action failed.";
  if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) {
    await interaction.reply({ content: message, ephemeral: true });
    return;
  }
  if (interaction.isRepliable()) await interaction.followUp({ content: message, ephemeral: true });
}

async function updateManage(
  interaction: ButtonInteraction | StringSelectMenuInteraction | UserSelectMenuInteraction | ModalSubmitInteraction,
  services: Services,
  session: ManageSession,
  origin: string,
): Promise<void> {
  bump(session);
  const view = renderManage(services, session, origin);
  const payload = { content: view.content, embeds: view.embeds, components: view.components };
  if (interaction.isModalSubmit() && interaction.isFromMessage()) {
    await interaction.update(payload);
    return;
  }
  if (interaction.isModalSubmit()) {
    await interaction.reply({ content: view.content ?? undefined, embeds: view.embeds, components: view.components, ephemeral: true });
    return;
  }
  await interaction.update(payload);
}

export async function replyToManageCommand(
  interaction: ChatInputCommandInteraction,
  services: Services,
  origin: string,
): Promise<void> {
  if (!interaction.guildId) {
    await interaction.reply({ content: "Open this in a server.", ephemeral: true });
    return;
  }
  try {
    const session = openManageSession(services, {
      guildId: interaction.guildId,
      userId: interaction.user.id,
      corporation: interaction.options.getString("corporation"),
    });
    const view = renderManage(services, session, origin);
    await interaction.reply({ content: view.content ?? undefined, embeds: view.embeds, components: view.components, ephemeral: true });
  } catch (error) {
    await replyError(interaction, error);
  }
}

function requireCompany(session: ManageSession, services: Services): ManageContext {
  if (!session.companyId) throw new AppError("INVALID", "Choose a corporation.", 422);
  return services.manage.context(session.guildId, session.userId, session.companyId);
}

export async function handleManageInteraction(
  interaction: Interaction,
  services: Services,
  origin: string,
  lookupMember: (guildId: string, userId: string) => Promise<MemberLookup>,
  onPublicationQueued?: () => void,
  onNotificationQueued?: () => void,
): Promise<boolean> {
  const custom = "customId" in interaction && typeof interaction.customId === "string" ? interaction.customId : "";
  const parsed = parseManageCustomId(custom);
  if (!parsed) return false;
  if (!interaction.guildId) {
    if (interaction.isRepliable()) await interaction.reply({ content: "Open this in a server.", ephemeral: true });
    return true;
  }
  try {
    const session = loadSession(parsed.sessionId, interaction.guildId, interaction.user.id, parsed.nonce);
    if (interaction.isButton()) {
      await handleManageButton(interaction, services, session, parsed.action, origin, lookupMember, onPublicationQueued, onNotificationQueued);
      return true;
    }
    if (interaction.isStringSelectMenu()) {
      await handleManageSelect(interaction, services, session, parsed.action, origin, onNotificationQueued);
      return true;
    }
    if (interaction.isUserSelectMenu()) {
      await handleManageUser(interaction, services, session, parsed.action, origin);
      return true;
    }
    if (interaction.isModalSubmit()) {
      await handleManageModal(interaction, services, session, parsed.action, origin, onPublicationQueued);
      return true;
    }
  } catch (error) {
    await replyError(interaction, error);
  }
  return true;
}

async function handleManageButton(
  interaction: ButtonInteraction,
  services: Services,
  session: ManageSession,
  action: string,
  origin: string,
  lookupMember: (guildId: string, userId: string) => Promise<MemberLookup>,
  onPublicationQueued?: () => void,
  onNotificationQueued?: () => void,
): Promise<void> {
  if (action === "back") {
    session.step = session.companyId ? "home" : services.manage.listRelevant(session.guildId, session.userId).length > 1 ? "pick" : "empty";
    session.recipientUserId = null;
    session.recipientName = null;
    session.wage = null;
    session.shares = null;
    session.price = null;
    session.offerId = null;
    await updateManage(interaction, services, session, origin);
    return;
  }
  if (action === "create") {
    await interaction.showModal(createModal(session));
    return;
  }
  const context = session.companyId ? requireCompany(session, services) : null;
  if (action === "leave") {
    if (!context?.canLeave) throw new AppError("FORBIDDEN", "You cannot leave that corporation.", 403);
    session.step = "leave";
    await updateManage(interaction, services, session, origin);
    return;
  }
  if (action === "leave:ok") {
    if (!context?.canLeave) throw new AppError("FORBIDDEN", "You cannot leave that corporation.", 403);
    services.companies.leave({
      guildId: session.guildId,
      person: personFromUser(interaction.user),
      company: context.companyId,
      idempotencyKey: `mg:${session.id}:${session.nonce}:leave`,
    });
    const remaining = services.manage.listRelevant(session.guildId, session.userId);
    const stillHere = remaining.find((item) => item.companyId === context.companyId);
    session.companyId = stillHere?.companyId ?? remaining[0]?.companyId ?? null;
    session.step = remaining.length === 0 ? "empty" : remaining.length === 1 || stillHere ? "home" : "pick";
    if (!stillHere && remaining.length > 1) session.step = "pick";
    if (stillHere) session.step = "home";
    await updateManage(interaction, services, session, origin);
    return;
  }
  if (action === "hire") {
    if (!context?.canOfferEmployment) throw new AppError("FORBIDDEN", "Only the chief executive can change this corporation.", 403);
    session.step = "hire";
    await updateManage(interaction, services, session, origin);
    return;
  }
  if (action === "hire:pending") {
    if (!context?.canOfferEmployment) throw new AppError("FORBIDDEN", "Only the chief executive can change this corporation.", 403);
    session.step = "hire-pending";
    await updateManage(interaction, services, session, origin);
    return;
  }
  if (action === "hire:ok") {
    if (!context?.canOfferEmployment) throw new AppError("FORBIDDEN", "Only the chief executive can change this corporation.", 403);
    if (!session.recipientUserId || session.wage === null) throw new AppError("INVALID", "Choose a recipient and daily wage.", 422);
    const checked = await requireEligibleMembers(lookupMember, session.guildId, [
      { userId: interaction.user.id, role: "actor" },
      { userId: session.recipientUserId, role: "recipient" },
    ]);
    const lookup = checked.get(session.recipientUserId) ?? { status: "unknown" as const };
    services.jobOffers.send({
      guildId: session.guildId,
      actor: personFromUser(interaction.user),
      company: context.companyId,
      recipient: {
        userId: session.recipientUserId,
        username: lookup.username?.trim() || "Member",
        globalName: lookup.globalName ?? null,
        isBot: lookup.isBot === true,
      },
      wage: session.wage,
      idempotencyKey: `mg:${session.id}:${session.nonce}:hire`,
    });
    onNotificationQueued?.();
    session.step = "home";
    session.recipientUserId = null;
    session.recipientName = null;
    session.wage = null;
    await updateManage(interaction, services, session, origin);
    return;
  }
  if (action === "profile") {
    if (!context?.canEditProfile) throw new AppError("FORBIDDEN", "Only the chief executive can change this corporation.", 403);
    session.step = "profile";
    await updateManage(interaction, services, session, origin);
    return;
  }
  if (action === "profile:intro") {
    if (!context?.canEditProfile) throw new AppError("FORBIDDEN", "Only the chief executive can change this corporation.", 403);
    await interaction.showModal(introModal(session, context.intro));
    return;
  }
  if (action === "profile:logo") {
    if (!context?.canEditProfile) throw new AppError("FORBIDDEN", "Only the chief executive can change this corporation.", 403);
    await interaction.showModal(logoModal(session));
    return;
  }
  if (action === "profile:remove") {
    if (!context?.canEditProfile) throw new AppError("FORBIDDEN", "Only the chief executive can change this corporation.", 403);
    if (!context.hasLogo) throw new AppError("INVALID", "That corporation has no logo.", 422);
    session.step = "profile-remove";
    await updateManage(interaction, services, session, origin);
    return;
  }
  if (action === "profile:remove:ok") {
    if (!context?.canEditProfile) throw new AppError("FORBIDDEN", "Only the chief executive can change this corporation.", 403);
    await services.companies.updateProfile({
      guildId: session.guildId,
      actorUserId: session.userId,
      company: context.companyId,
      removeLogo: true,
    });
    onPublicationQueued?.();
    session.step = "profile";
    await updateManage(interaction, services, session, origin);
    return;
  }
  if (action === "shares") {
    if (!context || !servicesCanOfferShares(context)) throw new AppError("FORBIDDEN", "You cannot offer shares in that corporation.", 403);
    session.step = "shares";
    await updateManage(interaction, services, session, origin);
    return;
  }
  if (action === "shares:new") {
    if (!context?.canCreateShareOffer) throw new AppError("FORBIDDEN", "You cannot offer shares in that corporation.", 403);
    session.step = "shares-recipient";
    await updateManage(interaction, services, session, origin);
    return;
  }
  if (action === "shares:ok") {
    if (!context?.canCreateShareOffer) throw new AppError("CONFLICT", "You do not hold that many shares.", 409);
    if (!session.recipientUserId || session.shares === null || session.price === null) {
      throw new AppError("INVALID", "Complete the share offer before confirming.", 422);
    }
    await requireEligibleMembers(lookupMember, session.guildId, [{ userId: session.userId, role: "actor" }]);
    let lookup;
    try {
      lookup = await lookupMember(session.guildId, session.recipientUserId);
    } catch {
      lookup = { status: "unknown" as const };
    }
    services.governance.createShareOffer({
      guildId: session.guildId,
      sellerUserId: session.userId,
      companyId: context.companyId,
      recipient: createAttestation({
        guildId: session.guildId,
        subjectUserId: session.recipientUserId,
        purpose: "share_recipient",
        lookup,
        lookedUpAt: services.clock(),
      }),
      shares: session.shares,
      price: session.price,
      requestId: `mg:${session.id}:${session.nonce}:shares`,
    });
    onNotificationQueued?.();
    session.step = "shares";
    session.recipientUserId = null;
    session.recipientName = null;
    session.shares = null;
    session.price = null;
    await updateManage(interaction, services, session, origin);
    return;
  }
  throw new AppError("INVALID", "That management action is not available.", 422);
}

async function handleManageSelect(
  interaction: StringSelectMenuInteraction,
  services: Services,
  session: ManageSession,
  action: string,
  origin: string,
  onNotificationQueued?: () => void,
): Promise<void> {
  const value = interaction.values[0];
  if (!value) throw new AppError("INVALID", "Choose an option.", 422);
  if (action === "pick" || action === "switch") {
    const context = services.manage.context(session.guildId, session.userId, value);
    session.companyId = context.companyId;
    session.step = "home";
    await updateManage(interaction, services, session, origin);
    return;
  }
  if (action === "hire:rescind") {
    const context = requireCompany(session, services);
    if (!context.canOfferEmployment) throw new AppError("FORBIDDEN", "Only the chief executive can change this corporation.", 403);
    services.jobOffers.rescind({ guildId: session.guildId, actorUserId: session.userId, companyId: context.companyId, offerId: value });
    onNotificationQueued?.();
    session.step = "hire-pending";
    await updateManage(interaction, services, session, origin);
    return;
  }
  if (action === "shares:rescind") {
    const context = requireCompany(session, services);
    services.governance.rescindShareOffer({
      guildId: session.guildId,
      sellerUserId: session.userId,
      companyId: context.companyId,
      offerId: value,
    });
    onNotificationQueued?.();
    session.step = "shares";
    await updateManage(interaction, services, session, origin);
    return;
  }
  throw new AppError("INVALID", "That management action is not available.", 422);
}

async function handleManageUser(
  interaction: UserSelectMenuInteraction,
  services: Services,
  session: ManageSession,
  action: string,
  _origin: string,
): Promise<void> {
  const user = interaction.users.first();
  if (!user) throw new AppError("INVALID", "Choose a member.", 422);
  if (user.bot) throw new AppError("INVALID", "Bots cannot take that offer.", 422);
  const context = requireCompany(session, services);
  session.recipientUserId = user.id;
  session.recipientName = user.globalName || user.username;
  if (action === "hire:user") {
    if (!context.canOfferEmployment) throw new AppError("FORBIDDEN", "Only the chief executive can change this corporation.", 403);
    session.step = "hire-wage";
    saveSession(session);
    await interaction.showModal(wageModal(session));
    return;
  }
  if (action === "shares:user") {
    if (!context.canCreateShareOffer) throw new AppError("FORBIDDEN", "You cannot offer shares in that corporation.", 403);
    if (user.id === session.userId) throw new AppError("INVALID", "You cannot offer shares to yourself.", 422);
    session.step = "shares-terms";
    saveSession(session);
    await interaction.showModal(shareTermsModal(session));
    return;
  }
  throw new AppError("INVALID", "That management action is not available.", 422);
}

async function handleManageModal(
  interaction: ModalSubmitInteraction,
  services: Services,
  session: ManageSession,
  action: string,
  origin: string,
  onPublicationQueued?: () => void,
): Promise<void> {
  if (action === "hire:wage") {
    const context = requireCompany(session, services);
    if (!context.canOfferEmployment) throw new AppError("FORBIDDEN", "Only the chief executive can change this corporation.", 403);
    const wage = parseWholeInput(interaction.fields.getTextInputValue("wage"), { allowZero: true, label: "daily wage" });
    if (wage > MAX_MONEY) throw new AppError("INVALID", "A wage must be a whole amount.", 422);
    session.wage = wage;
    session.step = "hire-confirm";
    await updateManage(interaction, services, session, origin);
    return;
  }
  if (action === "shares:terms") {
    const context = requireCompany(session, services);
    if (!context.canCreateShareOffer) throw new AppError("FORBIDDEN", "You cannot offer shares in that corporation.", 403);
    const shares = parseWholeInput(interaction.fields.getTextInputValue("shares"), { allowZero: false, label: "share count" });
    const price = parseWholeInput(interaction.fields.getTextInputValue("price"), { allowZero: true, label: "total price" });
    if (shares > context.personalShares) throw new AppError("CONFLICT", "You do not hold that many shares.", 409);
    session.shares = shares;
    session.price = price;
    session.step = "shares-confirm";
    await updateManage(interaction, services, session, origin);
    return;
  }
  if (action === "profile:intro:save") {
    const context = requireCompany(session, services);
    if (!context.canEditProfile) throw new AppError("FORBIDDEN", "Only the chief executive can change this corporation.", 403);
    await services.companies.updateProfile({
      guildId: session.guildId,
      actorUserId: session.userId,
      company: context.companyId,
      intro: interaction.fields.getTextInputValue("intro"),
    });
    onPublicationQueued?.();
    session.step = "profile";
    await updateManage(interaction, services, session, origin);
    return;
  }
  if (action === "profile:logo:save") {
    const context = requireCompany(session, services);
    if (!context.canEditProfile) throw new AppError("FORBIDDEN", "Only the chief executive can change this corporation.", 403);
    const files = interaction.fields.getUploadedFiles("logo", true);
    const attachment = files.first() as Attachment | undefined;
    if (!attachment) throw new AppError("INVALID", "Upload a logo.", 422);
    await services.companies.updateProfile({
      guildId: session.guildId,
      actorUserId: session.userId,
      company: context.companyId,
      logo: await readDiscordAttachment(attachment),
    });
    onPublicationQueued?.();
    session.step = "profile";
    await updateManage(interaction, services, session, origin);
    return;
  }
  if (action === "create:save") {
    const name = interaction.fields.getTextInputValue("name");
    const intro = interaction.fields.getTextInputValue("intro");
    const depositRaw = interaction.fields.getTextInputValue("deposit").trim();
    const deposit = depositRaw ? parseWholeInput(depositRaw, { allowZero: true, label: "opening deposit" }) : undefined;
    const draft = await services.companies.openDraft({
      guildId: session.guildId,
      founder: personFromUser(interaction.user),
      name,
      intro,
      deposit,
    });
    session.draftId = draft.draftId;
    session.step = "create-preview";
    bump(session);
    const payload = { content: renderFoundingPreview(draft.preview), embeds: [], components: [confirmRow(draft.draftId, draft.preview.quoteHash)] };
    if (interaction.isFromMessage()) await interaction.update(payload);
    else await interaction.reply({ ...payload, ephemeral: true });
    return;
  }
  throw new AppError("INVALID", "That management action is not available.", 422);
}

export function manageReplyPayload(services: Services, session: ManageSession, origin: string): ManageView {
  return renderManage(services, session, origin);
}
