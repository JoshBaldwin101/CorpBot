import { companyIdSchema, snowflakeSchema, type NotificationView } from "@corpbot/shared";

export function bellActionLabel(notification: Pick<NotificationView, "interactive">): "Review" | null {
  return notification.interactive ? "Review" : null;
}

export function unreadBadge(count: number): string | null {
  if (!Number.isFinite(count) || count <= 0) return null;
  return count > 99 ? "99+" : String(Math.floor(count));
}

export function relativeTime(iso: string, now = Date.now()): string {
  const delta = now - Date.parse(iso);
  if (Number.isNaN(delta) || delta < 60_000) return "just now";
  const minutes = Math.round(delta / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(delta / 3_600_000);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(delta / 86_400_000);
  if (days < 7) return `${days}d ago`;
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(iso));
}

export function viaLabel(via: "discord" | "web" | "system"): string | null {
  if (via === "discord") return "in Discord";
  if (via === "system") return "automatically";
  return null;
}

export function outcomeLine(
  outcome: { resolution: string; label: string; via: "discord" | "web" | "system"; resolvedAt: string },
  now = Date.now(),
): string {
  if (outcome.resolution === "rescinded") return `Withdrawn by the corporation · ${relativeTime(outcome.resolvedAt, now)}`;
  const via = viaLabel(outcome.via);
  const when = relativeTime(outcome.resolvedAt, now);
  return via ? `${outcome.label} ${via} · ${when}` : `${outcome.label} · ${when}`;
}

export function notificationHref(guildId: string, id: string): string {
  return `/app/${guildId}/notifications/${id}`;
}

export function corporationHref(guildId: string, companyId: string | null | undefined): string | null {
  if (!companyIdSchema.safeParse(companyId).success || !snowflakeSchema.safeParse(guildId).success) return null;
  return `/app/${guildId}/corporations/${companyId}`;
}

export function notifyNotificationsChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event("corpbot-notifications"));
}

export function notificationIconTone(icon: string): "gain" | "loss" | "muted" | undefined {
  if (icon === "check") return "gain";
  if (icon === "x" || icon === "undo") return "loss";
  if (icon === "clock") return "muted";
  return undefined;
}

export function receivedAmountDisplay(
  view: Pick<NotificationView, "kind">,
  detail: Pick<NotificationView["details"][number], "label" | "value" | "display">,
): string {
  if (view.kind !== "share_offer_outcome" || detail.label !== "Amount received") return detail.display;
  const amount = Number(detail.value);
  if (!Number.isSafeInteger(amount) || amount <= 0) return detail.display;
  return detail.display.startsWith("+") ? detail.display : `+${detail.display}`;
}

export function isReceivedAmount(
  view: Pick<NotificationView, "kind">,
  detail: Pick<NotificationView["details"][number], "label" | "value">,
): boolean {
  if (view.kind !== "share_offer_outcome" || detail.label !== "Amount received") return false;
  const amount = Number(detail.value);
  return Number.isSafeInteger(amount) && amount > 0;
}
