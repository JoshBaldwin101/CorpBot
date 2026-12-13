import { formatMoney, moneyUnitFor } from "@corpbot/shared";
import type { FoundingPreview } from "../domains/companies.js";
import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from "discord.js";

export function renderFoundingPreview(preview: FoundingPreview): string {
  const unit = moneyUnitFor(preview.currencyName, preview.currencySymbol);
  const money = (amount: number) => formatMoney(amount, unit, preview.currencySymbol);
  const lines = [
    preview.name,
    "",
    `Filing fee: ${money(preview.fee)}`,
    `Treasury deposit: ${money(preview.deposit)}`,
    `Total: ${money(preview.total)}`,
  ];
  if (preview.shortfall > 0) lines.push(`You are short ${money(preview.shortfall)}.`);
  else lines.push(`Balance after this: ${money(preview.balanceAfter)}.`);
  lines.push("", `You become chief executive and own all ${preview.foundingShares.toLocaleString("en-US")} initial common shares.`, "Confirm incorporates. Cancel spends nothing.");
  return lines.join("\n");
}

export function confirmRow(draftId: string, quoteHash: string): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`corp:ok:${draftId}:${quoteHash}`).setLabel("Confirm").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`corp:no:${draftId}`).setLabel("Cancel").setStyle(ButtonStyle.Secondary),
  );
}

export function payConfirmRow(intentId: string): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`pay:ok:${intentId}`).setLabel("Confirm").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`pay:no:${intentId}`).setLabel("Cancel").setStyle(ButtonStyle.Secondary),
  );
}

export function parsePayIntentId(customId: string): { action: "confirm" | "cancel"; intentId: string } | null {
  const match = customId.match(/^pay:(ok|no):([A-Za-z0-9]+)$/);
  if (!match?.[1] || !match?.[2]) return null;
  return { action: match[1] === "ok" ? "confirm" : "cancel", intentId: match[2] };
}

export function parseNotificationAction(customId: string): { action: "accept" | "decline"; guildId: string; notificationId: string } | null {
  const match = customId.match(/^ntf:(accept|decline):([0-9]{17,20}):(n[0-9a-f]{24})$/);
  if (!match?.[1] || !match[2] || !match[3]) return null;
  return { action: match[1] === "accept" ? "accept" : "decline", guildId: match[2], notificationId: match[3] };
}

export function parseConfirmId(customId: string): { action: "confirm" | "cancel"; draftId: string; quoteHash: string } | null {
  const cancel = customId.match(/^corp:no:([A-Za-z0-9]+)$/);
  if (cancel?.[1]) return { action: "cancel", draftId: cancel[1], quoteHash: "" };
  const confirm = customId.match(/^corp:ok:([A-Za-z0-9]+):([a-f0-9]{64})$/);
  if (confirm?.[1] && confirm?.[2]) return { action: "confirm", draftId: confirm[1], quoteHash: confirm[2] };
  return null;
}
