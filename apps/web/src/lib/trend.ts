export type Accent = "gain" | "loss";

/** Neutral and unknown changes stay green. Only a drop uses the loss accent. */
export function accentForChange(change: number | null): Accent {
  return change !== null && change < 0 ? "loss" : "gain";
}

/**
 * Accent shown for the overview selection. A chartable period uses its change.
 * While a new range for the same server is still loading, keep the previous accent
 * so the selection does not flash green. A failed or missing history, and a different
 * server, fall back to green.
 */
export function resolveOverviewAccent(
  guildId: string,
  change: number | null,
  chartable: boolean,
  loading: boolean,
  held: { guildId: string; accent: Accent },
): Accent {
  if (chartable) return accentForChange(change);
  if (loading && held.guildId === guildId) return held.accent;
  return "gain";
}
