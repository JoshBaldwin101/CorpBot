export function displayPerson(name: string | null | undefined, fallback = "Member"): string {
  const trimmed = name?.trim() ?? "";
  return trimmed || fallback;
}

export function parseMemberQuery(raw: string): { userId: string | null; search: string | null } {
  const trimmed = raw.trim();
  const mention = /^<@!?(\d{17,20})>$/.exec(trimmed);
  if (mention?.[1]) return { userId: mention[1], search: null };
  if (/^\d{17,20}$/.test(trimmed)) return { userId: trimmed, search: null };
  const search = trimmed.startsWith("@") ? trimmed.slice(1).trim() : trimmed;
  if (search.length >= 2) return { userId: null, search };
  return { userId: null, search: null };
}

export function votePercent(weight: number, outstanding: number): number {
  if (!Number.isSafeInteger(weight) || !Number.isSafeInteger(outstanding) || outstanding <= 0 || weight <= 0) return 0;
  return Math.min(100, Math.round((weight / outstanding) * 100));
}

export function uncommittedShares(holding: number, committed: number): number {
  if (!Number.isSafeInteger(holding) || !Number.isSafeInteger(committed)) return 0;
  return Math.max(0, holding - committed);
}

export function staleGovernanceResponse(status: number | undefined): boolean {
  return status === 409;
}
