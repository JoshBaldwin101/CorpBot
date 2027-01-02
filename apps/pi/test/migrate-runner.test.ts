import { fork, spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { readFloor } from "../src/db/compat.js";
import { openDatabase } from "../src/db/connection.js";
import { digestTable, snapshotTables, triggersReferenceExistingTables } from "../src/db/digest.js";
import { FatalMigrationError, applyMigrationSql, defaultMigrationsDir, migrate, migrationFiles } from "../src/db/migrate.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fresh() {
  const dir = mkdtempSync(join(tmpdir(), "corpbot-migrate-"));
  dirs.push(dir);
  const sqlite = openDatabase(join(dir, "corpbot.sqlite"));
  return { dir, sqlite, dbPath: join(dir, "corpbot.sqlite") };
}

function migrationsThrough(last: string): string {
  const dir = mkdtempSync(join(tmpdir(), "corpbot-sql-"));
  dirs.push(dir);
  for (const file of migrationFiles(defaultMigrationsDir())) {
    copyFileSync(join(defaultMigrationsDir(), file), join(dir, file));
    if (file === last) break;
  }
  return dir;
}

describe("migration runner", () => {
  it("times content verification and reports a clean holdings audit", () => {
    const { sqlite, dbPath } = fresh();
    migrate(sqlite, defaultMigrationsDir());
    sqlite.close();
    const root = dirname(dirname(fileURLToPath(import.meta.url)));
    const bench = spawnSync(process.execPath, ["--import", "tsx", "src/cli/verify-bench.ts", dbPath], { cwd: root, encoding: "utf8" });
    expect(bench.status, bench.stderr).toBe(0);
    const report = JSON.parse(bench.stdout) as { matched: boolean; tables: number; elapsedMs: number };
    expect(report.matched).toBe(true);
    expect(report.tables).toBeGreaterThan(0);
    expect(report.elapsedMs).toBeGreaterThanOrEqual(0);
    const audit = spawnSync(process.execPath, ["--import", "tsx", "src/cli/audit-holdings.ts"], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, DATABASE_PATH: dbPath },
    });
    expect(audit.status, audit.stderr).toBe(0);
    expect(audit.stdout).toContain("Holdings match issued shares.");
  });

  it("preserves populated rows across the companies rebuild and later migrations", () => {
    const { sqlite, dbPath } = fresh();
    migrate(sqlite, migrationsThrough("0012_app_meta.sql"));
    seed(sqlite);
    const before = snapshotTables(sqlite);
    const memberColumns = (sqlite.prepare("PRAGMA table_info(universe_members)").all() as { name: string }[]).map((column) => column.name);
    const userColumns = (sqlite.prepare("PRAGMA table_info(discord_users)").all() as { name: string }[]).map((column) => column.name);
    sqlite.close();
    const again = openDatabase(dbPath);
    const ran = migrate(again, defaultMigrationsDir(), { backupDir: join(dirs[0] ?? "", "backups") });
    expect(ran).toEqual(["0013_companies_nullable_ceo.sql", "0014_share_offers.sql", "0015_succession.sql", "0016_cargo.sql", "0017_cargo_discord.sql", "0018_cargo_vessel_facts.sql", "0019_cargo_reading_reuse.sql", "0020_cargo_calculator_decode.sql", "0021_cargo_ruleset_immutable.sql", "0022_cargo_calculator_verification.sql", "0023_guild_member_avatar.sql", "0024_identity_freshness.sql", "0025_guild_member_directory.sql", "0026_cargo_delivery.sql"]);
    const after = snapshotTables(again);
    for (const [name, snap] of before) {
      if (name === "universe_members") {
        expect(digestTable(again, name, memberColumns), name).toEqual(snap);
        expect((again.prepare("PRAGMA table_info(universe_members)").all() as { name: string }[]).some((column) => column.name === "guild_avatar")).toBe(true);
        expect((again.prepare("PRAGMA table_info(universe_members)").all() as { name: string }[]).some((column) => column.name === "identity_refreshed_at")).toBe(true);
        continue;
      }
      if (name === "discord_users") {
        expect(digestTable(again, name, userColumns), name).toEqual(snap);
        expect((again.prepare("PRAGMA table_info(discord_users)").all() as { name: string }[]).some((column) => column.name === "profile_refreshed_at")).toBe(true);
        continue;
      }
      expect(after.get(name), name).toEqual(snap);
    }
    const info = again.prepare("PRAGMA table_info(companies)").all() as { name: string; notnull: number }[];
    expect(info.find((column) => column.name === "ceo_user_id")?.notnull).toBe(0);
    expect(Number(again.pragma("foreign_keys", { simple: true }))).toBe(1);
    expect(readFloor(again)).toBe(1);
    expect(again.prepare("SELECT issued FROM company_share_classes WHERE id = 'sseed'").get()).toEqual({ issued: 100 });
    expect(again.prepare("SELECT shares FROM share_holdings WHERE id = 'hseed'").get()).toEqual({ shares: 100 });
    expect(again.prepare("SELECT ceo_user_id AS ceo FROM companies WHERE id = 'cseed'").get()).toEqual({ ceo: "200000000000000001" });
    expect(again.prepare("SELECT balance FROM accounts WHERE id = 'wa'").get()).toEqual({ balance: 500 });
    expect(again.prepare("SELECT status FROM companies WHERE id = 'cdissolved'").get()).toEqual({ status: "dissolved" });
    expect(again.prepare("SELECT issued FROM company_share_classes WHERE id = 'sother'").get()).toEqual({ issued: 250 });
    expect(again.prepare("SELECT thread_id FROM corporation_publications WHERE company_id = 'cseed'").get()).toEqual({ thread_id: "100000000000000077" });
    expect(again.prepare("SELECT wage, status FROM job_offers WHERE id = 'jobseed'").get()).toEqual({ wage: 12, status: "pending" });
    expect(triggersReferenceExistingTables(again)).toBeNull();
    again.prepare("INSERT INTO share_offers (guild_id, id, company_id, seller_user_id, recipient_user_id, shares, price, status, created_at, expires_at) VALUES ('100000000000000001', 'offer1', 'cseed', '200000000000000001', '200000000000000002', 1, 0, 'pending', 't', 't')").run();
    again.close();
  });

  it("still verifies the old columns when a migration only appends one", () => {
    const { sqlite } = fresh();
    migrate(sqlite, defaultMigrationsDir());
    seed(sqlite);
    applyMigrationSql(sqlite, "add-column.sql", "ALTER TABLE guilds ADD COLUMN extra TEXT");
    expect(sqlite.prepare("SELECT extra FROM guilds WHERE guild_id = '100000000000000001'").get()).toEqual({ extra: null });
    expect(() => applyMigrationSql(sqlite, "rewrite-column.sql", "ALTER TABLE guilds ADD COLUMN note TEXT; UPDATE guilds SET name = name || 'x'")).toThrow(/changed guilds/);
    expect((sqlite.prepare("SELECT COUNT(*) AS count FROM guilds WHERE name LIKE '%x'").get() as { count: number }).count).toBe(0);
    sqlite.close();
  });

  it("rejects a count-preserving modification and a child-row deletion", () => {
    const { sqlite } = fresh();
    migrate(sqlite, defaultMigrationsDir());
    seed(sqlite);
    expect(() => applyMigrationSql(sqlite, "tamper.sql", "UPDATE companies SET name = name || 'x'")).toThrow(FatalMigrationError);
    expect((sqlite.prepare("SELECT COUNT(*) AS count FROM companies WHERE name LIKE '%x'").get() as { count: number }).count).toBe(0);
    expect(() => applyMigrationSql(sqlite, "drop-child.sql", "DELETE FROM share_holdings")).toThrow(/changed share_holdings/);
    expect((sqlite.prepare("SELECT COUNT(*) AS count FROM share_holdings").get() as { count: number }).count).toBeGreaterThan(0);
    expect(Number(sqlite.pragma("foreign_keys", { simple: true }))).toBe(1);
    sqlite.close();
  });

  it("aborts before migrating when the backup fails", () => {
    const { dir, sqlite } = fresh();
    migrate(sqlite, defaultMigrationsDir());
    const extra = mkdtempSync(join(tmpdir(), "corpbot-sql-"));
    dirs.push(extra);
    writeFileSync(join(extra, "0099_extra.sql"), "CREATE TABLE extra_probe (id INTEGER PRIMARY KEY);");
    expect(() =>
      migrate(sqlite, extra, {
        backupDir: join(dir, "backups"),
        backup: () => {
          throw new Error("disk full");
        },
      }),
    ).toThrow(/backup failed/);
    expect(sqlite.prepare("SELECT 1 AS ok FROM schema_migrations WHERE id = '0099_extra.sql'").get()).toBeUndefined();
    sqlite.close();
  });

  it("writes a backup journal before pending migrations", () => {
    const { dir, sqlite } = fresh();
    const backupDir = join(dir, "backups");
    migrate(sqlite, defaultMigrationsDir(), { backupDir });
    const database = readdirSync(backupDir).find((file) => file.endsWith(".sqlite"));
    expect(database).toBeTruthy();
    expect(readFileSync(join(backupDir, `${database}.journal.json`), "utf8")).toContain("backup");
    sqlite.close();
  });

  it("keeps every migration prefix operational", () => {
    const files = migrationFiles(defaultMigrationsDir());
    for (const file of files) {
      const { sqlite } = fresh();
      migrate(sqlite, migrationsThrough(file));
      expect(triggersReferenceExistingTables(sqlite), file).toBeNull();
      sqlite.close();
    }
  });
});

describe("migration kill", () => {
  it("leaves the database intact and foreign keys on after a kill mid-migration", async () => {
    const { dir, sqlite, dbPath } = fresh();
    migrate(sqlite, defaultMigrationsDir());
    seed(sqlite);
    const name = (sqlite.prepare("SELECT name FROM companies LIMIT 1").get() as { name: string }).name;
    sqlite.close();
    const marker = join(dir, "started");
    const worker = fileURLToPath(new URL("./migrate-kill-worker.ts", import.meta.url));
    const child = fork(worker, [dbPath, marker], { execArgv: ["--import", "tsx"] });
    const code = await new Promise<number | null>((resolve) => child.once("exit", resolve));
    expect(code).not.toBe(0);
    expect(readFileSync(marker, "utf8")).toBe("started");
    const reopened = openDatabase(dbPath);
    expect((reopened.prepare("SELECT name FROM companies LIMIT 1").get() as { name: string }).name).toBe(name);
    expect(Number(reopened.pragma("foreign_keys", { simple: true }))).toBe(1);
    reopened.close();
  });
});

function seed(sqlite: ReturnType<typeof openDatabase>): void {
  const now = new Date().toISOString();
  sqlite.prepare("INSERT INTO discord_users (user_id, username, global_name, updated_at) VALUES ('200000000000000001', 'ada', 'Ada', ?)").run(now);
  sqlite.prepare("INSERT INTO discord_users (user_id, username, global_name, updated_at) VALUES ('200000000000000002', 'bea', 'Bea', ?)").run(now);
  sqlite.prepare("INSERT INTO guilds (guild_id, status, installed_at, name) VALUES ('100000000000000001', 'active', ?, 'Alpha')").run(now);
  sqlite
    .prepare(
      `INSERT INTO guild_settings (
        guild_id, work_enabled, work_min, work_max, work_cooldown_seconds, transfers_enabled, companies_enabled,
        currency_name, currency_symbol, updated_at
      ) VALUES ('100000000000000001', 1, 1, 1, 0, 1, 1, 'Credits', 'CR', ?)`,
    )
    .run(now);
  sqlite.prepare("INSERT INTO universe_members (guild_id, user_id, created_at) VALUES ('100000000000000001', '200000000000000001', ?)").run(now);
  sqlite.prepare("INSERT INTO universe_members (guild_id, user_id, created_at) VALUES ('100000000000000001', '200000000000000002', ?)").run(now);
  sqlite
    .prepare(
      `INSERT INTO companies (guild_id, id, name, normalized_name, founder_user_id, ceo_user_id, status, listing_status, created_at)
       VALUES ('100000000000000001', 'cseed', 'Seed Co', 'seed co', '200000000000000001', '200000000000000001', 'active', 'private', ?)`,
    )
    .run(now);
  sqlite
    .prepare("INSERT INTO company_share_classes (guild_id, id, company_id, class_name, issued, authorized_max) VALUES ('100000000000000001', 'sseed', 'cseed', 'common', 100, NULL)")
    .run();
  sqlite
    .prepare(
      `INSERT INTO share_holdings (
        guild_id, id, company_id, share_class_id, holder_type, holder_user_id, holder_company_id, shares
      ) VALUES ('100000000000000001', 'hseed', 'cseed', 'sseed', 'user', '200000000000000001', NULL, 100)`,
    )
    .run();
  sqlite.prepare("INSERT INTO guilds (guild_id, status, installed_at, name) VALUES ('100000000000000002', 'active', ?, 'Beta')").run(now);
  sqlite
    .prepare(
      `INSERT INTO guild_settings (
        guild_id, work_enabled, work_min, work_max, work_cooldown_seconds, transfers_enabled, companies_enabled,
        currency_name, currency_symbol, updated_at
      ) VALUES ('100000000000000002', 1, 1, 1, 0, 1, 1, 'Credits', 'CR', ?)`,
    )
    .run(now);
  sqlite.prepare("INSERT INTO universe_members (guild_id, user_id, created_at) VALUES ('100000000000000002', '200000000000000002', ?)").run(now);
  sqlite
    .prepare(
      `INSERT INTO companies (guild_id, id, name, normalized_name, founder_user_id, ceo_user_id, status, listing_status, created_at)
       VALUES ('100000000000000001', 'cdissolved', 'Old Co', 'old co', '200000000000000001', '200000000000000001', 'dissolved', 'private', ?)`,
    )
    .run(now);
  sqlite
    .prepare(
      `INSERT INTO companies (guild_id, id, name, normalized_name, founder_user_id, ceo_user_id, status, listing_status, created_at)
       VALUES ('100000000000000001', 'cother', 'Other Co', 'other co', '200000000000000002', '200000000000000002', 'active', 'private', ?)`,
    )
    .run(now);
  sqlite.prepare("INSERT INTO company_share_classes (guild_id, id, company_id, class_name, issued, authorized_max) VALUES ('100000000000000001', 'sother', 'cother', 'common', 250, NULL)").run();
  sqlite
    .prepare(
      `INSERT INTO share_holdings (
        guild_id, id, company_id, share_class_id, holder_type, holder_user_id, holder_company_id, shares
      ) VALUES ('100000000000000001', 'hother', 'cother', 'sother', 'user', '200000000000000002', NULL, 250)`,
    )
    .run();
  sqlite
    .prepare(
      `INSERT INTO company_memberships (guild_id, id, company_id, user_id, status, joined_at, left_at, wage)
       VALUES ('100000000000000001', 'mseed', 'cseed', '200000000000000002', 'active', ?, NULL, 40)`,
    )
    .run(now);
  sqlite.prepare("INSERT INTO accounts (guild_id, id, kind, owner_user_id, owner_company_id, balance) VALUES ('100000000000000001', 'wa', 'user_wallet', '200000000000000001', NULL, 500)").run();
  sqlite.prepare("INSERT INTO accounts (guild_id, id, kind, owner_user_id, owner_company_id, balance) VALUES ('100000000000000001', 'sys_issue', 'system_issuance', NULL, NULL, -500)").run();
  sqlite.prepare("INSERT INTO accounts (guild_id, id, kind, owner_user_id, owner_company_id, balance) VALUES ('100000000000000001', 'treasury', 'company_treasury', NULL, 'cseed', 1000)").run();
  sqlite
    .prepare(
      `INSERT INTO ledger_transactions (
        guild_id, id, idempotency_key, payload_hash, actor_user_id, operation_type, created_at, context_json, result_json
      ) VALUES ('100000000000000001', 'tseed', 'seed-work', 'hash', '200000000000000001', 'work', ?, '{}', '{}')`,
    )
    .run(now);
  sqlite.prepare("INSERT INTO ledger_entries (guild_id, id, transaction_id, account_id, delta) VALUES ('100000000000000001', 'eseed1', 'tseed', 'wa', 500)").run();
  sqlite.prepare("INSERT INTO ledger_entries (guild_id, id, transaction_id, account_id, delta) VALUES ('100000000000000001', 'eseed2', 'tseed', 'sys_issue', -500)").run();
  sqlite
    .prepare(
      `INSERT INTO payment_intents (
        guild_id, id, issuer_user_id, amount, source_account_id, source_kind, source_name,
        destination_account_id, destination_kind, destination_company_id, destination_name, currency_name, currency_symbol,
        state, expires_at, interaction_key, payload_hash, created_at
      ) VALUES (
        '100000000000000001', 'pseed', '200000000000000001', 25, 'wa', 'wallet', 'Ada',
        'treasury', 'treasury', 'cseed', 'Seed Co', 'Credits', 'CR', 'open', ?, 'pay-seed', 'hash', ?
      )`,
    )
    .run(now, now);
  sqlite.prepare("INSERT INTO work_employers (guild_id, user_id, company_id) VALUES ('100000000000000001', '200000000000000001', 'cseed')").run();
  sqlite.prepare("INSERT INTO payroll_cursors (guild_id, last_period) VALUES ('100000000000000001', '2026-01-01')").run();
  sqlite.prepare("INSERT INTO payroll_runs (guild_id, company_id, period, total_owed, total_paid, created_at) VALUES ('100000000000000001', 'cseed', '2026-01-01', 40, 40, ?)").run(now);
  sqlite.prepare("INSERT INTO payroll_lines (guild_id, company_id, period, user_id, wage, paid) VALUES ('100000000000000001', 'cseed', '2026-01-01', '200000000000000002', 40, 40)").run();
  sqlite
    .prepare(
      `INSERT INTO notifications (
        guild_id, id, recipient_user_id, kind, interactive, title, summary, icon, payload_json, dedupe_key, created_at
      ) VALUES ('100000000000000001', 'nseed', '200000000000000002', 'job_offer', 1, 'Job offer', 'A job', 'info', '{}', 'jobseed', ?)`,
    )
    .run(now);
  sqlite
    .prepare(
      `INSERT INTO job_offers (
        guild_id, id, company_id, offered_by_user_id, recipient_user_id, wage, status, created_at, expires_at, notification_id
      ) VALUES ('100000000000000001', 'jobseed', 'cseed', '200000000000000001', '200000000000000002', 12, 'pending', ?, ?, 'nseed')`,
    )
    .run(now, now);
  sqlite.prepare("INSERT INTO corporation_profiles (guild_id, company_id, intro, revision, updated_at) VALUES ('100000000000000001', 'cseed', 'Hello', 3, ?)").run(now);
  sqlite
    .prepare(
      `INSERT INTO corporation_logos (guild_id, id, company_id, bytes, content_type, width, height, sha256, size, created_at)
       VALUES ('100000000000000001', 'logo1', 'cseed', ?, 'image/png', 1, 1, 'abc', 4, ?)`,
    )
    .run(Buffer.from("logo"), now);
  sqlite
    .prepare(
      `INSERT INTO corporation_publications (
        guild_id, company_id, state, thread_id, published_revision, attempts, updated_at
      ) VALUES ('100000000000000001', 'cseed', 'published', '100000000000000077', 3, 0, ?)`,
    )
    .run(now);
}
