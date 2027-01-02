import { displayPerson, parseMemberQuery } from "./governance.js";

export const MEMBER_SEARCH_DEBOUNCE_MS = 300;

export type MemberHit = {
  userId: string;
  username: string | null;
  globalName: string | null;
  nickname?: string | null;
  displayName?: string | null;
  avatar?: string | null;
  guildAvatar?: string | null;
};

export type MemberSearchStatus = "idle" | "loading" | "ready" | "empty" | "error";

export function memberHitDisplayName(hit: Pick<MemberHit, "username" | "globalName" | "displayName">): string {
  return displayPerson(hit.displayName?.trim() || hit.globalName?.trim() || hit.username);
}

export function memberHitUsername(hit: Pick<MemberHit, "username">): string | null {
  const username = hit.username?.trim() ?? "";
  return username || null;
}

export function memberSearchQuery(raw: string): { userId: string | null; query: string | null } {
  const parsed = parseMemberQuery(raw);
  return { userId: parsed.userId, query: parsed.userId ?? parsed.search };
}

export function memberSearchMessage(status: MemberSearchStatus, error?: string | null, notice?: string | null): string | null {
  if (status === "loading") return "Searching…";
  if (status === "empty") return notice?.trim() || "No matching members.";
  if (status === "error") return error?.trim() || "Discord could not search members. Try again.";
  return null;
}
