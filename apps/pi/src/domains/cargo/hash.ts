import { createHash } from "node:crypto";
import { jsonSafe } from "@corpbot/shared";

export function cargoHash(value: unknown): string {
  return createHash("sha256").update(stable(jsonSafe(value))).digest("hex");
}

function stable(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((item) => stable(item)).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`).join(",")}}`;
}

export function ackKey(action: string, runId: string, actorId: string, requestId: string): string {
  return `cargo:${action}:${runId}:${actorId}:${requestId}`;
}
