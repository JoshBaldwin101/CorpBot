export const CARGO_FOLLOWED_RULES_STATEMENT = "This voyage followed the cargo rules";

export function genuineCargoPlayerStatement(statement: string | null | undefined): string | null {
  const trimmed = statement?.trim() ?? "";
  if (!trimmed) return null;
  const normalized = trimmed.replace(/\.+$/, "");
  if (normalized === CARGO_FOLLOWED_RULES_STATEMENT) return null;
  return trimmed;
}
