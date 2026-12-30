import { snowflakeSchema, type NotificationView } from "@corpbot/shared";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  type APIEmbed,
} from "discord.js";

export type OutboundDm = {
  embeds: APIEmbed[];
  components: ReturnType<ActionRowBuilder<ButtonBuilder>["toJSON"]>[];
};

export function notificationPageUrl(origin: string, guildId: string, notificationId: string): string {
  const base = origin.replace(/\/$/, "");
  return `${base}/app/${guildId}/notifications/${notificationId}`;
}

const SHARE_OFFER_GREEN = 0xa8f07a;
const SHARE_OFFER_ORANGE_RED = 0xff8665;
const SHARE_OFFER_MUTED = 0xa6acaf;

export function renderNotificationDm(view: NotificationView, input: { origin: string; guildName: string }): OutboundDm {
  if (view.kind === "share_offer_outcome") return renderShareOfferOutcomeDm(view, input);
  const description = view.outcome ? `${view.outcome.label}. ${view.body ?? ""}`.trim() : (view.body ?? view.summary);
  const embed = new EmbedBuilder()
    .setTitle(view.title)
    .setColor(view.outcome || !view.interactive ? 0xa6acaf : 0xa8f07a)
    .setFooter({ text: `${input.guildName} · ref ${view.id}` });
  if (description) embed.setDescription(description);
  for (const detail of view.details) {
    if (omitResolvedShareOfferExpiry(view, detail.label)) continue;
    embed.addFields({ name: detail.label, value: fieldValue(detail), inline: false });
  }
  const row = new ActionRowBuilder<ButtonBuilder>();
  if (!view.outcome) {
    for (const action of view.actions) {
      row.addComponents(
        new ButtonBuilder()
          .setCustomId(`ntf:${action.id}:${view.guildId}:${view.id}`)
          .setLabel(action.label)
          .setStyle(action.style === "decline" ? ButtonStyle.Danger : ButtonStyle.Success),
      );
    }
  }
  row.addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel("View on website").setURL(notificationPageUrl(input.origin, view.guildId, view.id)));
  return { embeds: [embed.toJSON()], components: [row.toJSON()] };
}

function renderShareOfferOutcomeDm(view: NotificationView, input: { origin: string; guildName: string }): OutboundDm {
  const accepted = view.title === "Share offer accepted";
  const declined = view.title === "Share offer declined";
  const shares = view.details.find((detail) => detail.label === "Shares");
  const price = view.details.find((detail) => detail.label === "Amount received" || detail.label === "Total price" || detail.label === "Price");
  const embed = new EmbedBuilder()
    .setTitle(view.title)
    .setColor(accepted ? SHARE_OFFER_GREEN : declined ? SHARE_OFFER_ORANGE_RED : view.title === "Share offer rescinded" ? SHARE_OFFER_ORANGE_RED : SHARE_OFFER_MUTED)
    .setFooter({ text: input.guildName });
  const description = shareOfferOutcomeDescription(view);
  if (description) embed.setDescription(description);
  if (shares) embed.addFields({ name: accepted ? "Shares sold" : "Shares offered", value: shares.display, inline: true });
  if (price) embed.addFields({ name: accepted ? "Total received" : "Total price", value: price.display, inline: true });
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel("View on website").setURL(notificationPageUrl(input.origin, view.guildId, view.id)),
  );
  return { embeds: [embed.toJSON()], components: [row.toJSON()] };
}

function shareOfferOutcomeDescription(view: NotificationView): string {
  const recipient = view.details.find((detail) => detail.label === "Recipient")?.display;
  const seller = view.details.find((detail) => detail.label === "From")?.display;
  const company = view.details.find((detail) => detail.label === "Corporation")?.display ?? view.source;
  const gift = view.details.some((detail) => (detail.label === "Amount received" || detail.label === "Total price" || detail.label === "Price") && detail.display === "Gift");
  if (view.title === "Share offer accepted" && recipient && company) {
    return gift ? `${recipient} accepted your gift of shares in ${company}.` : `${recipient} accepted your share offer for ${company}.`;
  }
  if (view.title === "Share offer declined" && recipient && company) {
    return gift ? `${recipient} declined your gift of shares in ${company}.` : `${recipient} declined your share offer for ${company}.`;
  }
  if (view.title === "Share offer expired" && recipient && company) {
    return gift ? `Your gift of shares in ${company} to ${recipient} expired.` : `Your share offer to ${recipient} for ${company} expired.`;
  }
  if (view.title === "Share offer rescinded" && seller && company) {
    return gift ? `${seller} rescinded the gift of shares in ${company}.` : `${seller} rescinded the share offer for ${company}.`;
  }
  return (view.body ?? view.summary).trim();
}

export function refersToNotification(body: { embeds?: APIEmbed[]; components?: OutboundDm["components"] }, notificationId: string): boolean {
  if (body.embeds?.some((embed) => embed.footer?.text?.includes(`ref ${notificationId}`))) return true;
  return containsId(body.components ?? [], notificationId);
}

function omitResolvedShareOfferExpiry(view: NotificationView, label: string): boolean {
  return view.kind === "share_offer" && Boolean(view.outcome) && label === "Expires";
}

function fieldValue(detail: NotificationView["details"][number]): string {
  if (detail.type === "datetime") {
    const unix = Math.floor(Date.parse(detail.value) / 1000);
    if (!Number.isNaN(unix)) return `<t:${unix}:F> (<t:${unix}:R>)`;
  }
  if (detail.type === "user" && snowflakeSchema.safeParse(detail.value).success) return `<@${detail.value}>`;
  if (detail.channelId && snowflakeSchema.safeParse(detail.channelId).success) return `${detail.display}\n<#${detail.channelId}>`;
  return detail.display;
}

function containsId(value: unknown, notificationId: string): boolean {
  if (typeof value === "string") return value.includes(notificationId);
  if (Array.isArray(value)) return value.some((item) => containsId(item, notificationId));
  if (value && typeof value === "object") return Object.values(value).some((item) => containsId(item, notificationId));
  return false;
}
