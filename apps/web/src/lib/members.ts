import { displayPerson, parseMemberQuery } from "./governance.js";

export type MemberHit = {
  userId: string;
  username: string | null;
  globalName: string | null;
  avatar?: string | null;
};

export function memberHitDisplayName(hit: Pick<MemberHit, "username" | "globalName">): string {
  return displayPerson(hit.globalName?.trim() || hit.username);
}

export function memberHitUsername(hit: Pick<MemberHit, "username">): string | null {
  const username = hit.username?.trim() ?? "";
  return username || null;
}

export function memberSearchQuery(raw: string): { userId: string | null; query: string | null } {
  const parsed = parseMemberQuery(raw);
  return { userId: parsed.userId, query: parsed.userId ?? parsed.search };
}
