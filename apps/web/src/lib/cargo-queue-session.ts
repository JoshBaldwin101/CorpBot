import type { ReviewerQueueScope } from "@corpbot/shared";

const SCOPE_KEY = "corpbot.cargo.reviewer.scope";
const SCROLL_KEY = "corpbot.cargo.reviewer.scroll";
const HISTORY_KEY = "corpbot.cargo.reviewer.history";

export type ReviewerHistoryFilters = {
  query: string;
  status: string;
  month: string;
  offset: number;
};

export function rememberReviewerScope(guildId: string, scope: ReviewerQueueScope): void {
  try {
    sessionStorage.setItem(`${SCOPE_KEY}.${guildId}`, scope);
  } catch {
    /* ignore quota */
  }
}

export function recalledReviewerScope(guildId: string): ReviewerQueueScope | null {
  try {
    const value = sessionStorage.getItem(`${SCOPE_KEY}.${guildId}`);
    if (value === "flagged") return "review";
    if (value === "review" || value === "live" || value === "waiting" || value === "history") return value;
    return null;
  } catch {
    return null;
  }
}

export function rememberReviewerScroll(guildId: string, scope: string, top: number): void {
  try {
    sessionStorage.setItem(`${SCROLL_KEY}.${guildId}.${scope}`, String(Math.max(0, Math.round(top))));
  } catch {
    /* ignore quota */
  }
}

export function recalledReviewerScroll(guildId: string, scope: string): number {
  try {
    const value = Number(sessionStorage.getItem(`${SCROLL_KEY}.${guildId}.${scope}`) ?? "0");
    return Number.isFinite(value) ? value : 0;
  } catch {
    return 0;
  }
}

export function rememberHistoryFilters(guildId: string, filters: ReviewerHistoryFilters): void {
  try {
    sessionStorage.setItem(`${HISTORY_KEY}.${guildId}`, JSON.stringify(filters));
  } catch {
    /* ignore quota */
  }
}

export function recalledHistoryFilters(guildId: string): ReviewerHistoryFilters {
  try {
    const raw = sessionStorage.getItem(`${HISTORY_KEY}.${guildId}`);
    if (!raw) return { query: "", status: "", month: "", offset: 0 };
    const parsed = JSON.parse(raw) as Partial<ReviewerHistoryFilters>;
    return {
      query: typeof parsed.query === "string" ? parsed.query : "",
      status: typeof parsed.status === "string" ? parsed.status : "",
      month: typeof parsed.month === "string" ? parsed.month : "",
      offset: typeof parsed.offset === "number" && parsed.offset >= 0 ? parsed.offset : 0,
    };
  } catch {
    return { query: "", status: "", month: "", offset: 0 };
  }
}

export function reviewerCargoHomePath(guildId: string, scope?: string | null): string {
  const recalled = scope && scope !== "mine" ? scope : recalledReviewerScope(guildId) ?? "review";
  const next = recalled === "flagged" ? "review" : recalled;
  return `/app/${guildId}/cargo?scope=${encodeURIComponent(next)}`;
}
