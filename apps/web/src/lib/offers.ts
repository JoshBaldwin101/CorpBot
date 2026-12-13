const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

export function formatTimeRemaining(expiresAt: string, now = Date.now()): string {
  const delta = Date.parse(expiresAt) - now;
  if (!Number.isFinite(delta) || delta <= 0) return "Expired";
  if (delta < MINUTE) return "Under a minute left";
  if (delta < HOUR) return `${Math.floor(delta / MINUTE)}m left`;
  if (delta < DAY) {
    const hours = Math.floor(delta / HOUR);
    const minutes = Math.floor((delta % HOUR) / MINUTE);
    return minutes > 0 ? `${hours}h ${minutes}m left` : `${hours}h left`;
  }
  const days = Math.floor(delta / DAY);
  const hours = Math.floor((delta % DAY) / HOUR);
  return hours > 0 ? `${days}d ${hours}h left` : `${days}d left`;
}
