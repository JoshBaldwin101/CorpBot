export function parseWholeSetting(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) ? value : null;
}

export function parsePercentSetting(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  const percent = Number(trimmed);
  if (!Number.isFinite(percent) || percent < 0) return null;
  return Math.round(percent * 100);
}
