import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { requiredPhotoCategories, type CargoType } from "@corpbot/shared";
import { openDatabase, type SqliteDatabase } from "../src/db/connection.js";
import { defaultMigrationsDir, migrate } from "../src/db/migrate.js";
import { createServices, type Services } from "../src/domains/services.js";
import { walletId } from "../src/domains/universe.js";

export const GUILD_A = "100000000000000001";
export const GUILD_B = "100000000000000002";
export const USER_A = "200000000000000001";
export const USER_B = "200000000000000002";

export function person(userId: string, username: string, isBot = false) {
  return { userId, username, globalName: username, isBot };
}

export function eligibleLookup(overrides: Record<string, { status: "member" | "absent" | "unknown"; isBot?: boolean; pending?: boolean }> = {}) {
  return async (_guildId: string, userId: string) => {
    const override = overrides[userId];
    if (override) return { username: userId, globalName: userId, isBot: false, pending: false, ...override };
    return { status: "member" as const, isBot: false, pending: false, username: userId, globalName: userId };
  };
}


export function tempApp(options: Parameters<typeof createServices>[1] = {}) {
  const dir = mkdtempSync(join(tmpdir(), "corpbot-"));
  const dbPath = join(dir, "corpbot.sqlite");
  const sqlite = openDatabase(dbPath);
  migrate(sqlite, defaultMigrationsDir());
  const blockedFetch: typeof fetch = async () => {
    throw new Error("Tests must not call external APIs.");
  };
  const services = createServices(sqlite, { ...options, cargo: { fetchImpl: blockedFetch, ...options.cargo } });
  return {
    dir,
    dbPath,
    sqlite,
    services,
    close() {
      services.cargo.close();
      sqlite.close();
      for (let attempt = 0; attempt < 8; attempt += 1) {
        try {
          rmSync(dir, { recursive: true, force: true });
          return;
        } catch (error) {
          if (attempt === 7) throw error;
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
        }
      }
    },
  };
}

export function primeWork(services: Services, guildId: string, award: number, cooldown = 0) {
  services.universe.ensureUniverse(guildId, `Server ${guildId}`);
  services.universe.updateSettings(guildId, USER_A, {
    workEnabled: true,
    workMin: award,
    workMax: award,
    workCooldownSeconds: cooldown,
    transfersEnabled: true,
    companiesEnabled: true,
    currencyName: "Credits",
    currencySymbol: "CR",
  });
}

export function plantEvidenceFile(dir: string, name: string): string {
  const path = join(dir, name);
  writeFileSync(path, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
  return path;
}

export function plantRequiredPhotos(
  sqlite: SqliteDatabase,
  dir: string,
  guildId: string,
  runId: string,
  ownerUserId: string,
  skip: string[] = [],
): void {
  const lines = sqlite.prepare("SELECT cargo_type FROM cargo_lines WHERE guild_id = ? AND run_id = ?").all(guildId, runId) as { cargo_type: CargoType }[];
  const custom = sqlite.prepare("SELECT custom_car FROM cargo_runs WHERE guild_id = ? AND id = ?").get(guildId, runId) as { custom_car: number };
  const existing = new Set(
    (sqlite.prepare("SELECT category FROM cargo_evidence WHERE guild_id = ? AND run_id = ? AND removed = 0 AND reviewer_only = 0").all(guildId, runId) as { category: string }[]).map(
      (row) => row.category,
    ),
  );
  const insert = sqlite.prepare(
    `INSERT INTO cargo_evidence (
      guild_id, id, run_id, path, thumb_path, source_hash, byte_size, width, height, category, uploader_user_id,
      finding_id, evidence_request_id, reviewer_only, resized, removed, reading_status, reading_attempts, purge_at, created_at
    ) VALUES (?, ?, ?, ?, 'y', ?, 10, 10, 10, ?, ?, NULL, NULL, 0, 0, 0, 'none', 0, NULL, ?)`,
  );
  for (const category of requiredPhotoCategories(
    lines.map((line) => line.cargo_type),
    custom.custom_car === 1,
  )) {
    if (existing.has(category) || skip.includes(category)) continue;
    const id = `ev${createHash("sha256").update(`${runId}:${category}`).digest("hex").slice(0, 24)}`;
    insert.run(guildId, id, runId, plantEvidenceFile(dir, `${id}.png`), `hash-${id}`, category, ownerUserId, new Date().toISOString());
  }
}

export function walletBalance(sqlite: SqliteDatabase, guildId: string, userId: string): number {
  const row = sqlite.prepare("SELECT balance FROM accounts WHERE guild_id = ? AND id = ?").get(guildId, walletId(userId)) as
    | { balance: number }
    | undefined;
  return row?.balance ?? 0;
}
