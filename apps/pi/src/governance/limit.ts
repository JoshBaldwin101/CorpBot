import { AppError } from "../errors.js";

export function createRateLimit(limit = 30, windowMs = 60_000) {
  const hits = new Map<string, number[]>();
  return {
    hit(key: string, now = Date.now()) {
      const recent = (hits.get(key) ?? []).filter((at) => now - at < windowMs);
      if (recent.length >= limit) throw new AppError("RATE_LIMITED", "Too many lookups. Try again shortly.", 429);
      recent.push(now);
      hits.set(key, recent);
    },
  };
}
