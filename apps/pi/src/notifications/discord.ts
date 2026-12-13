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

export function renderNotificationDm(view: NotificationView, input: { origin: string; guildName: string }): OutboundDm {
  const description = view.outcome ? `${view.outcome.label}. ${view.body ?? ""}`.trim() : (view.body ?? view.summary);
  const embed = new EmbedBuilder()
    .setTitle(view.title)
    .setColor(view.outcome || !view.interactive ? 0xa6acaf : 0xa8f07a)
    .setFooter({ text: `${input.guildName} · ref ${view.id}` });
  if (description) embed.setDescription(description);
  for (const detail of view.details) {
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

export function refersToNotification(body: { embeds?: APIEmbed[]; components?: OutboundDm["components"] }, notificationId: string): boolean {
  if (body.embeds?.some((embed) => embed.footer?.text?.includes(`ref ${notificationId}`))) return true;
  return containsId(body.components ?? [], notificationId);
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
