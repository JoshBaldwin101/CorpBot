import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { backupDatabase } from "../src/db/backup.js";
import { openDatabase } from "../src/db/connection.js";
import { defaultMigrationsDir, migrate } from "../src/db/migrate.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("sqlite", () => {
  it("opens in WAL with foreign keys and applies migrations once", () => {
    const dir = mkdtempSync(join(tmpdir(), "corpbot-db-"));
    dirs.push(dir);
    const sqlite = openDatabase(join(dir, "corpbot.sqlite"));
    expect(sqlite.pragma("journal_mode", { simple: true })).toBe("wal");
    expect(Number(sqlite.pragma("foreign_keys", { simple: true }))).toBe(1);
    expect(Number(sqlite.pragma("synchronous", { simple: true }))).toBe(2);
    const first = migrate(sqlite, defaultMigrationsDir());
    const second = migrate(sqlite, defaultMigrationsDir());
    expect(first).toEqual([
      "0001_init.sql",
      "0002_session_avatar.sql",
      "0003_corporation_incorporation.sql",
      "0004_corporation_cap.sql",
      "0005_payment_intents.sql",
      "0006_discord_user_avatar.sql",
      "0007_member_name.sql",
      "0008_member_cap.sql",
      "0009_corporate_revenue.sql",
      "0010_payroll.sql",
      "0011_notifications.sql",
      "0012_app_meta.sql",
      "0013_companies_nullable_ceo.sql",
      "0014_share_offers.sql",
      "0015_succession.sql",
      "0016_cargo.sql",
      "0017_cargo_discord.sql",
      "0018_cargo_vessel_facts.sql",
      "0019_cargo_reading_reuse.sql",
      "0020_cargo_calculator_decode.sql",
      "0021_cargo_ruleset_immutable.sql",
      "0022_cargo_calculator_verification.sql",
      "0023_guild_member_avatar.sql",
      "0024_identity_freshness.sql",
      "0025_guild_member_directory.sql",
      "0026_cargo_delivery.sql",
    ]);
    expect(second).toEqual([]);
    sqlite
      .prepare(
        `INSERT INTO guilds (guild_id, status, installed_at, name) VALUES ('100000000000000010', 'pending_setup', ?, 'Cap')`,
      )
      .run(new Date().toISOString());
    sqlite
      .prepare(
        `INSERT INTO guild_settings (
          guild_id, work_enabled, work_min, work_max, work_cooldown_seconds, transfers_enabled, companies_enabled,
          currency_name, currency_symbol, updated_at
        ) VALUES ('100000000000000010', 1, 1, 1, 0, 1, 1, 'Credits', 'CR', ?)`,
      )
      .run(new Date().toISOString());
    expect(
      (sqlite.prepare("SELECT corporation_cap AS cap FROM guild_settings WHERE guild_id = '100000000000000010'").get() as { cap: number }).cap,
    ).toBe(100);
    expect(
      (sqlite.prepare("SELECT member_cap AS cap FROM guild_settings WHERE guild_id = '100000000000000010'").get() as { cap: number }).cap,
    ).toBe(100);
    expect(
      (
        sqlite
          .prepare("SELECT corporate_revenue_rate_bps AS rate FROM guild_settings WHERE guild_id = '100000000000000010'")
          .get() as { rate: number }
      ).rate,
    ).toBe(0);
    expect(
      (sqlite.prepare("SELECT pay_cycle AS cycle FROM guild_settings WHERE guild_id = '100000000000000010'").get() as { cycle: string }).cycle,
    ).toBe("daily");
    sqlite.prepare("INSERT INTO guilds (guild_id, status, installed_at, name) VALUES ('100000000000000009', 'pending_setup', ?, 'Backup')").run(new Date().toISOString());
    const backupDir = join(dir, "backups");
    return backupDatabase(sqlite, backupDir, 7).then(async (firstBackup) => {
      for (let index = 0; index < 7; index += 1) await backupDatabase(sqlite, backupDir, 7);
      const files = readdirSync(backupDir).filter((file) => file.endsWith(".sqlite"));
      expect(files).toHaveLength(7);
      expect(files).not.toContain(firstBackup.split(/[/\\]/).pop());
      sqlite.close();
      const restored = openDatabase(join(backupDir, files[files.length - 1] ?? ""));
      const row = restored.prepare("SELECT name FROM guilds WHERE guild_id = '100000000000000009'").get() as { name: string };
      expect(row.name).toBe("Backup");
      restored.close();
    });
  });
});
