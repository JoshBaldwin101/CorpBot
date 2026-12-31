export function confirmedConsent(server: { accepted: boolean } | null | undefined, _optimistic: boolean, error?: unknown): boolean {
  if (error) return Boolean(server?.accepted);
  return Boolean(server?.accepted);
}
