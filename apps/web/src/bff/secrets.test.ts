import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const banned = [
  "PI_INTERNAL_API_TOKEN",
  "DISCORD_CLIENT_SECRET",
  "DISCORD_BOT_TOKEN",
  "CF_ACCESS_CLIENT_SECRET",
  "SESSION_SIGNING_SECRET",
  "better-sqlite3",
];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return path.endsWith(".ts") || path.endsWith(".tsx") || path.endsWith(".css") ? [path] : [];
  });
}

describe("browser bundle source", () => {
  it("does not mention server credentials or the database driver", () => {
    const src = join(import.meta.dirname, "..");
    const roots = ["components", "routes", "lib"].map((dir) => join(src, dir));
    const singles = ["App.tsx", "main.tsx", "styles.css"].map((file) => join(src, file));
    const text = [...roots.flatMap((dir) => files(dir)), ...singles].map((file) => readFileSync(file, "utf8")).join("\n");
    for (const needle of banned) expect(text).not.toContain(needle);
  });
});
