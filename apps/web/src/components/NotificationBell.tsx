import type { NotificationSummary } from "@corpbot/shared";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Bell, Briefcase, Check, Clock, Info, Undo2, X } from "lucide-react";
import { useEffect } from "react";
import { Link, useNavigate } from "react-router";
import { useGet } from "../lib/api";
import { bellActionLabel, notificationHref, notificationIconTone, relativeTime, unreadBadge } from "../lib/notifications";

export function NotificationBell({ guildId }: { guildId: string }) {
  const navigate = useNavigate();
  const summary = useGet<NotificationSummary>(`/api/guilds/${guildId}/notifications/summary`, 30_000);
  useEffect(() => {
    const refresh = () => summary.reload();
    window.addEventListener("corpbot-notifications", refresh);
    return () => window.removeEventListener("corpbot-notifications", refresh);
  }, [summary.reload]);
  const unread = summary.data?.unreadCount ?? 0;
  const badge = unreadBadge(unread);
  const items = summary.data?.notifications ?? [];

  return (
    // The panel only covers its own box. Leave the rest of the page hoverable and clickable.
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger className="trigger bell-trigger" aria-label={badge ? `Notifications, ${badge} unread` : "Notifications"}>
        <Bell size={20} aria-hidden="true" />
        {badge ? <span className="bell-count">{badge}</span> : null}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="menu bell-menu" align="end" sideOffset={8}>
          <div className="bell-head">
            <strong>Notifications</strong>
            <span>{unread === 1 ? "1 unread" : `${unread} unread`}</span>
          </div>
          {items.length === 0 ? <p className="bell-empty">No notifications.</p> : null}
          {items.map((item) => {
            const href = notificationHref(guildId, item.id);
            const action = bellActionLabel(item);
            return (
              <DropdownMenu.Item key={item.id} className="bell-item" onSelect={() => navigate(href)}>
                <span className="bell-icon" data-tone={notificationIconTone(item.icon)} aria-hidden="true">
                  <NotificationGlyph name={item.icon} />
                  {item.readAt ? null : <span className="bell-dot" />}
                </span>
                <span className="bell-copy">
                  <span className="bell-title">{item.title}</span>
                  <span className="bell-summary">{item.summary}</span>
                  <span className="bell-time">{relativeTime(item.createdAt)}</span>
                </span>
                {action ? (
                  <button
                    type="button"
                    className="pill review"
                    data-read={item.readAt ? "true" : undefined}
                    onClick={(event) => {
                      event.stopPropagation();
                      navigate(href);
                    }}
                  >
                    {action}
                  </button>
                ) : null}
              </DropdownMenu.Item>
            );
          })}
          <DropdownMenu.Item asChild>
            <Link className="bell-all" to={`/app/${guildId}/notifications`}>
              View all notifications
            </Link>
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function NotificationGlyph({ name }: { name: string }) {
  if (name === "briefcase") return <Briefcase size={18} />;
  if (name === "info") return <Info size={18} />;
  if (name === "check") return <Check size={18} />;
  if (name === "x") return <X size={18} />;
  if (name === "clock") return <Clock size={18} />;
  if (name === "undo") return <Undo2 size={18} />;
  return <Bell size={18} />;
}
