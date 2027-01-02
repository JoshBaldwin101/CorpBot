import type { NotificationFilter, NotificationList, NotificationView } from "@corpbot/shared";
import { NOTIFICATION_FILTERS } from "@corpbot/shared";
import { Bell, Briefcase, Check, Clock, Info, Undo2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import { MemberIdentity, memberIdentityFrom } from "../components/MemberIdentity";
import { StateMessage } from "../components/ui";
import { ApiError, apiGet, apiSend } from "../lib/api";
import { isGuildId, isNotificationId } from "../lib/app-route";
import { corporationHref, isReceivedAmount, notificationHref, notificationIconTone, notifyNotificationsChanged, outcomeLine, receivedAmountDisplay, relativeTime } from "../lib/notifications";
import { usePageFault } from "./shell";

const FILTER_LABEL: Record<NotificationFilter, string> = {
  all: "All",
  unread: "Unread",
  informational: "Informational",
  interactive: "Interactive",
};

export function NotificationsPage() {
  const { guildId = "", notificationId } = useParams();
  const wide = useMinWidth(860);
  const [filter, setFilter] = useState<NotificationFilter>("all");
  const [items, setItems] = useState<NotificationView[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [unread, setUnread] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<NotificationView | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [acting, setActing] = useState(false);
  const sentinel = useRef<HTMLDivElement | null>(null);
  const request = useRef(0);

  const load = useCallback(
    async (nextFilter: NotificationFilter, nextCursor: string | null, append: boolean) => {
      if (!isGuildId(guildId)) {
        setLoading(false);
        setError(null);
        return;
      }
      const generation = request.current + 1;
      request.current = generation;
      if (append) setLoadingMore(true);
      else setLoading(true);
      try {
        const params = new URLSearchParams({ filter: nextFilter, limit: "20" });
        if (nextCursor) params.set("cursor", nextCursor);
        const page = await apiGet<NotificationList>(`/api/guilds/${guildId}/notifications?${params.toString()}`);
        if (request.current !== generation) return;
        setItems((current) => (append ? [...current, ...page.notifications] : page.notifications));
        setCursor(page.nextCursor);
        setUnread(page.unreadCount);
        setError(null);
      } catch (caught) {
        if (request.current !== generation) return;
        setError(caught instanceof Error ? caught.message : "The ledger is unreachable.");
      } finally {
        if (request.current === generation) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [guildId],
  );

  useEffect(() => {
    setItems([]);
    setCursor(null);
    setDetail(null);
    void load(filter, null, false);
  }, [filter, guildId, load]);

  useEffect(() => {
    const node = sentinel.current;
    if (!node || !cursor) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting) && !loadingMore && !loading) void load(filter, cursor, true);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [cursor, filter, load, loading, loadingMore]);

  useEffect(() => {
    if (!notificationId) {
      setDetail(null);
      return;
    }
    if (!isGuildId(guildId) || !isNotificationId(notificationId)) {
      setDetail(null);
      setDetailError(null);
      return;
    }
    let cancel = false;
    const known = items.find((item) => item.id === notificationId) ?? null;
    setDetail(known);
    setDetailError(null);
    apiGet<NotificationView>(`/api/guilds/${guildId}/notifications/${notificationId}`)
      .then(async (view) => {
        if (cancel) return;
        setDetail(view);
        if (!view.readAt) {
          const read = await apiSend<NotificationView>(`/api/guilds/${guildId}/notifications/${notificationId}/read`, "POST", {});
          if (cancel) return;
          setDetail(read);
          setItems((current) => current.map((item) => (item.id === read.id ? read : item)));
          setUnread((count) => Math.max(0, count - 1));
          notifyNotificationsChanged();
        }
      })
      .catch((caught: unknown) => {
        if (cancel) return;
        setDetailError(caught instanceof Error ? caught.message : "That notification is not available.");
      });
    return () => {
      cancel = true;
    };
  }, [guildId, notificationId, items.length]);

  async function respond(action: "accept" | "decline") {
    if (!notificationId || acting) return;
    setActing(true);
    try {
      const view = await apiSend<NotificationView>(`/api/guilds/${guildId}/notifications/${notificationId}/respond`, "POST", { action });
      setDetail(view);
      setItems((current) => current.map((item) => (item.id === view.id ? view : item)));
      notifyNotificationsChanged();
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) {
        const view = await apiGet<NotificationView>(`/api/guilds/${guildId}/notifications/${notificationId}`).catch(() => null);
        if (view) {
          setDetail(view);
          setItems((current) => current.map((item) => (item.id === view.id ? view : item)));
        }
      } else {
        setDetailError(caught instanceof Error ? caught.message : "That response was not saved.");
      }
    } finally {
      setActing(false);
    }
  }

  const selected = detail?.id === notificationId ? detail : (items.find((item) => item.id === notificationId) ?? detail);
  const retryList = useCallback(() => {
    void load(filter, null, false);
  }, [filter, load]);
  usePageFault(Boolean(error), retryList);

  return (
    <section className="notifications-page" data-pane={notificationId ? "detail" : "list"}>
      <div className="notification-column">
        <header className="notification-intro">
          <h1>Notifications</h1>
          <p>Updates, job offers, and account activity.</p>
        </header>
        <div className="notification-filters" role="tablist" aria-label="Notification filters">
          {NOTIFICATION_FILTERS.map((value) => (
            <button key={value} type="button" role="tab" aria-selected={filter === value} data-active={filter === value} onClick={() => setFilter(value)}>
              {FILTER_LABEL[value]}
              {value === "unread" ? ` (${unread})` : ""}
            </button>
          ))}
        </div>
        <div className="notification-list">
          {loading && items.length === 0 ? <p className="notification-empty">Loading notifications.</p> : null}
          {!loading && !error && items.length === 0 ? <p className="notification-empty">No notifications.</p> : null}
          {items.map((item) => (
            <Link
              key={item.id}
              to={notificationHref(guildId, item.id)}
              className="notification-row"
              data-selected={item.id === notificationId}
              aria-current={item.id === notificationId ? "true" : undefined}
            >
              <span className="bell-icon" data-tone={notificationIconTone(item.icon)} aria-hidden="true">
                <Glyph name={item.icon} />
                {item.readAt ? null : <span className="bell-dot" />}
              </span>
              <span className="bell-copy">
                <span className="bell-title">{item.title}</span>
                <span className="bell-summary">{item.summary}</span>
              </span>
              <time dateTime={item.createdAt}>{relativeTime(item.createdAt)}</time>
            </Link>
          ))}
          {cursor ? (
            <div ref={sentinel} className="notification-more">
              <button type="button" className="pill ghost" disabled={loadingMore} onClick={() => void load(filter, cursor, true)}>
                {loadingMore ? "Loading…" : "Load more"}
              </button>
            </div>
          ) : null}
        </div>
      </div>
      <div className="notification-detail">
        {notificationId && !wide ? (
          <Link className="notification-back" to={`/app/${guildId}/notifications`}>
            Back
          </Link>
        ) : null}
        {detailError && !selected ? <StateMessage title="That notification is not available.">{detailError}</StateMessage> : null}
        {selected ? <Detail guildId={guildId} view={selected} acting={acting} onRespond={(action) => void respond(action)} /> : null}
        {!selected && !detailError && wide ? <p className="notification-empty">Select a notification.</p> : null}
      </div>
    </section>
  );
}

function Detail({
  guildId,
  view,
  acting,
  onRespond,
}: {
  guildId: string;
  view: NotificationView;
  acting: boolean;
  onRespond: (action: "accept" | "decline") => void;
}) {
  const status = view.outcome?.label ?? (view.interactive ? "Pending" : null);
  const withdrawn = view.outcome?.resolution === "rescinded";
  return (
    <article>
      <header className="detail-head">
        <span className="bell-icon large" data-tone={notificationIconTone(view.icon)} aria-hidden="true">
          <Glyph name={view.icon} />
        </span>
        <div>
          <h2>{view.title}</h2>
          <p>
            {view.source ? `From ${view.source}` : view.summary}
            {" · "}
            <time dateTime={view.createdAt}>{relativeTime(view.createdAt)}</time>
          </p>
        </div>
        {status ? <span className={`status-pill${view.outcome ? " resolved" : ""}${withdrawn ? " withdrawn" : ""}`}>{status}</span> : null}
      </header>
      {view.body ? <p className="detail-body">{view.body}</p> : null}
      {view.details.length > 0 ? (
        <dl className="detail-table">
          {view.details.map((detail) => (
            <div key={detail.label}>
              <dt>{detail.label}</dt>
              <dd className={isReceivedAmount(view, detail) ? "gain" : undefined}>
                <DetailValue guildId={guildId} view={view} detail={detail} />
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {view.outcome ? (
        <p className="detail-outcome">
          {outcomeLine(view.outcome)}
        </p>
      ) : (
        <div className="detail-actions">
          {view.actions.map((action) => (
            <button
              key={action.id}
              type="button"
              className={`pill ${action.style === "decline" ? "decline" : "accept"}`}
              disabled={acting}
              onClick={() => onRespond(action.id === "decline" ? "decline" : "accept")}
            >
              {action.style === "decline" ? <X size={16} aria-hidden="true" /> : <Check size={16} aria-hidden="true" />}
              {action.label}
            </button>
          ))}
        </div>
      )}
    </article>
  );
}

function DetailValue({ guildId, view, detail }: { guildId: string; view: NotificationView; detail: NotificationView["details"][number] }) {
  const href = detail.voyageId ? `/app/${guildId}/cargo/${detail.voyageId}` : corporationHref(guildId, detail.companyId);
  const display = receivedAmountDisplay(view, detail);
  if (detail.type === "user") {
    return (
      <MemberIdentity
        guildId={guildId}
        person={memberIdentityFrom({
          userId: detail.value,
          name: display,
          username: detail.username,
          avatar: detail.avatar,
          guildAvatar: detail.guildAvatar,
        })}
      />
    );
  }
  if (!href) return display;
  return (
    <Link className="detail-link" to={href}>
      {display}
    </Link>
  );
}

function Glyph({ name }: { name: string }) {
  if (name === "briefcase") return <Briefcase size={18} />;
  if (name === "info") return <Info size={18} />;
  if (name === "check") return <Check size={18} />;
  if (name === "x") return <X size={18} />;
  if (name === "clock") return <Clock size={18} />;
  if (name === "undo") return <Undo2 size={18} />;
  return <Bell size={18} />;
}

function useMinWidth(width: number): boolean {
  const [matches, setMatches] = useState(() => typeof window !== "undefined" && window.matchMedia(`(min-width: ${width}px)`).matches);
  useEffect(() => {
    const media = window.matchMedia(`(min-width: ${width}px)`);
    const apply = () => setMatches(media.matches);
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [width]);
  return matches;
}
