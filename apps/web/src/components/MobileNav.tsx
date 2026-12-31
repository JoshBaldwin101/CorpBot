import type { NotificationSummary } from "@corpbot/shared";
import { Bell, Building2, Ship } from "lucide-react";
import { useEffect } from "react";
import { NavLink } from "react-router";
import { useGet } from "../lib/api";

export function MobileNav({
  guildId,
  pollUnread,
  unreadCount,
  previewActive,
  cargoVisible = false,
}: {
  guildId: string;
  pollUnread: boolean;
  unreadCount?: number;
  previewActive?: "overview" | "corporations" | "cargo" | "notifications";
  cargoVisible?: boolean;
}) {
  const summary = useGet<NotificationSummary>(
    unreadCount === undefined && pollUnread ? `/api/guilds/${guildId}/notifications/summary` : null,
    30_000,
  );
  useEffect(() => {
    if (unreadCount !== undefined || !pollUnread) return;
    const refresh = () => summary.reload();
    window.addEventListener("corpbot-notifications", refresh);
    return () => window.removeEventListener("corpbot-notifications", refresh);
  }, [pollUnread, summary.reload, unreadCount]);
  const unread = unreadCount ?? summary.data?.unreadCount ?? 0;
  const notificationsLabel = unread > 0 ? `Notifications, ${unread} unread` : "Notifications";

  return (
    <nav className="tabs" aria-label="Sections">
      <NavLink
        to={`/app/${guildId}`}
        end
        className={({ isActive }) => ((previewActive ? previewActive === "overview" : isActive) ? "active" : "")}
      >
        <OverviewIcon />
        <span>Overview</span>
      </NavLink>
      <NavLink
        to={`/app/${guildId}/corporations`}
        className={({ isActive }) => ((previewActive ? previewActive === "corporations" : isActive) ? "active" : "")}
      >
        <Building2 className="tab-glyph" size={26} strokeWidth={1.9} aria-hidden="true" />
        <span>Corporations</span>
      </NavLink>
      {cargoVisible ? (
        <NavLink
          to={`/app/${guildId}/cargo`}
          className={({ isActive }) => ((previewActive ? previewActive === "cargo" : isActive) ? "active" : "")}
        >
          <Ship className="tab-glyph" size={26} strokeWidth={1.9} aria-hidden="true" />
          <span>Cargo</span>
        </NavLink>
      ) : null}
      <NavLink
        to={`/app/${guildId}/notifications`}
        aria-label={notificationsLabel}
        className={({ isActive }) => ((previewActive ? previewActive === "notifications" : isActive) ? "active" : "")}
      >
        <span className="tab-icon">
          <Bell className="tab-glyph" size={26} strokeWidth={1.9} aria-hidden="true" />
          {unread > 0 ? <span className="tab-unread" aria-hidden="true" /> : null}
        </span>
        <span>Notifications</span>
      </NavLink>
    </nav>
  );
}

function OverviewIcon() {
  return (
    <svg className="tab-glyph" viewBox="0 0 24 24" width="26" height="26" aria-hidden="true">
      <path
        d="M3.2 16.2 8.4 9.6 12.6 13.6 20.8 5.8"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
