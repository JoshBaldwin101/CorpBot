export function cargoRequestId(): string {
  return crypto.randomUUID();
}

export function parseCargoNumber(value: string): number | null | undefined {
  const trimmed = value.trim().replaceAll(",", "");
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return undefined;
  return parsed;
}
