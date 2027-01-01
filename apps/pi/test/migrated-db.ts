import { createHash } from "node:crypto";
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { defaultMigrationsDir, migrate, migrationFiles } from "../src/db/migrate.js";
import { openDatabase } from "../src/db/connection.js";

const DEFAULT_LOCK_WAIT_MS = 30_000;
const LOCK_POLL_MS = 25;
const EMPTY_LOCK_GRACE_MS = 1_000;
const COPY_ATTEMPTS = 8;

type CachedTemplate = { fingerprint: string; path: string; size: number; mtimeMs: number };

let cachedTemplate: CachedTemplate | null = null;

export function migrationFingerprint(migrationsDir = defaultMigrationsDir()): string {
  const hash = createHash("sha256");
  hash.update(readFileSync(fileURLToPath(new URL("../src/db/migrate.ts", import.meta.url))));
  hash.update("\0");
  hash.update(readFileSync(fileURLToPath(new URL("../src/db/digest.ts", import.meta.url))));
  hash.update("\0");
  for (const file of migrationFiles(migrationsDir)) {
    hash.update(file);
    hash.update("\0");
    hash.update(readFileSync(join(migrationsDir, file)));
    hash.update("\0");
  }
  return hash.digest("hex");
}

export function migratedTemplateDir(): string {
  return join(tmpdir(), "corpbot-migrated-template");
}

export function migratedTemplatePath(migrationsDir = defaultMigrationsDir()): string {
  return join(migratedTemplateDir(), `${migrationFingerprint(migrationsDir)}.sqlite`);
}

export function migratedTemplateLockPath(migrationsDir = defaultMigrationsDir()): string {
  return join(migratedTemplateDir(), `${migrationFingerprint(migrationsDir)}.lock`);
}

export function ensureMigratedTemplate(migrationsDir = defaultMigrationsDir()): string {
  const fingerprint = migrationFingerprint(migrationsDir);
  if (cachedTemplate?.fingerprint === fingerprint && cachedTemplateStillPresent(cachedTemplate)) {
    return cachedTemplate.path;
  }
  const destination = join(migratedTemplateDir(), `${fingerprint}.sqlite`);
  if (isPublishedTemplate(destination, migrationsDir)) {
    rememberTemplate(fingerprint, destination);
    return destination;
  }
  mkdirSync(migratedTemplateDir(), { recursive: true });
  withTemplateLock(fingerprint, () => {
    if (isPublishedTemplate(destination, migrationsDir)) return;
    publishMigratedTemplate(destination, migrationsDir, fingerprint);
  });
  if (!isPublishedTemplate(destination, migrationsDir)) {
    throw new Error("Migrated test template was not published.");
  }
  rememberTemplate(fingerprint, destination);
  return destination;
}

export function installMigratedDatabase(dbPath: string, migrationsDir = defaultMigrationsDir()): void {
  let lastError: unknown;
  for (let attempt = 0; attempt < COPY_ATTEMPTS; attempt += 1) {
    try {
      const template = ensureMigratedTemplate(migrationsDir);
      assertCheckpointed(template);
      copyFileSync(template, dbPath);
      return;
    } catch (error) {
      lastError = error;
      cachedTemplate = null;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOCK_POLL_MS);
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Could not copy the migrated test template.");
}

function publishMigratedTemplate(destination: string, migrationsDir: string, fingerprint: string): void {
  cleanupAbandonedArtifacts();
  const workDir = mkdtempSync(join(migratedTemplateDir(), `build-${process.pid}-`));
  const workPath = join(workDir, "template.sqlite");
  const staging = `${destination}.${process.pid}.${Date.now()}.tmp`;
  try {
    const sqlite = openDatabase(workPath);
    try {
      migrate(sqlite, migrationsDir);
      sqlite.pragma("wal_checkpoint(TRUNCATE)");
    } finally {
      sqlite.close();
    }
    assertCheckpointed(workPath);
    copyFileSync(workPath, staging);
    assertCheckpointed(staging);
    if (!isPublishedTemplate(staging, migrationsDir)) {
      throw new Error("Migrated test template failed validation before publish.");
    }
    replacePublishedTemplate(staging, destination);
    removeSidecars(destination);
    removeStaleTemplates(fingerprint);
  } finally {
    if (existsSync(staging)) rmSync(staging, { force: true });
    rmSync(workDir, { recursive: true, force: true });
  }
}

function cleanupAbandonedArtifacts(): void {
  const dir = migratedTemplateDir();
  if (!existsSync(dir)) return;
  for (const file of readdirSync(dir)) {
    if (!file.startsWith("build-") && !file.endsWith(".tmp") && !file.endsWith(".old")) continue;
    const ownerPid = artifactOwnerPid(file);
    if (ownerPid !== null && ownerPid !== process.pid && processAlive(ownerPid)) continue;
    rmSync(join(dir, file), { recursive: true, force: true });
  }
}

function replacePublishedTemplate(staging: string, destination: string): void {
  let lastError: unknown;
  for (let attempt = 0; attempt < COPY_ATTEMPTS; attempt += 1) {
    try {
      if (existsSync(destination)) unlinkSync(destination);
      renameSync(staging, destination);
      return;
    } catch (error) {
      lastError = error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOCK_POLL_MS);
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Could not publish the migrated test template.");
}

function isPublishedTemplate(path: string, migrationsDir: string): boolean {
  try {
    if (!existsSync(path) || statSync(path).size <= 0) return false;
    assertCheckpointed(path);
    return templateMatchesMigrations(path, migrationsDir);
  } catch {
    return false;
  }
}

function templateMatchesMigrations(path: string, migrationsDir: string): boolean {
  const inspectDir = mkdtempSync(join(tmpdir(), "corpbot-template-inspect-"));
  const inspectPath = join(inspectDir, "inspect.sqlite");
  try {
    copyFileSync(path, inspectPath);
    const sqlite = new Database(inspectPath, { readonly: true, fileMustExist: true });
    try {
      const applied = (sqlite.prepare("SELECT id FROM schema_migrations ORDER BY id").all() as { id: string }[]).map((row) => row.id);
      const expected = migrationFiles(migrationsDir);
      return applied.length === expected.length && applied.every((id, index) => id === expected[index]);
    } finally {
      sqlite.close();
    }
  } finally {
    rmSync(inspectDir, { recursive: true, force: true });
  }
}

function cachedTemplateStillPresent(cached: CachedTemplate): boolean {
  try {
    const stat = statSync(cached.path);
    if (stat.size !== cached.size || stat.mtimeMs !== cached.mtimeMs) return false;
    assertCheckpointed(cached.path);
    return true;
  } catch {
    return false;
  }
}

function rememberTemplate(fingerprint: string, path: string): void {
  const stat = statSync(path);
  cachedTemplate = { fingerprint, path, size: stat.size, mtimeMs: stat.mtimeMs };
}

function assertCheckpointed(path: string): void {
  const wal = `${path}-wal`;
  if (existsSync(wal) && statSync(wal).size > 0) {
    throw new Error(`Refusing to copy ${path} while a WAL file is still active.`);
  }
}

function removeSidecars(path: string): void {
  for (const sidecar of [`${path}-wal`, `${path}-shm`]) {
    if (existsSync(sidecar)) rmSync(sidecar, { force: true });
  }
}

function removeStaleTemplates(fingerprint: string): void {
  const dir = migratedTemplateDir();
  if (!existsSync(dir)) return;
  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".sqlite") || file === `${fingerprint}.sqlite`) continue;
    const path = join(dir, file);
    rmSync(path, { force: true });
    removeSidecars(path);
  }
}

function withTemplateLock(fingerprint: string, fn: () => void): void {
  const lockPath = join(migratedTemplateDir(), `${fingerprint}.lock`);
  const waitMs = lockWaitMs();
  const started = Date.now();
  while (true) {
    const fd = tryAcquireLock(lockPath);
    if (fd !== null) {
      try {
        writeSync(fd, `${process.pid}\n`);
        fn();
        return;
      } finally {
        closeSync(fd);
        releaseOwnedLock(lockPath);
      }
    }
    stealStaleLock(lockPath);
    if (Date.now() - started > waitMs) {
      throw new Error("Timed out waiting for the migrated test template lock.");
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOCK_POLL_MS);
  }
}

function tryAcquireLock(lockPath: string): number | null {
  try {
    return openSync(lockPath, "wx");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return null;
    throw error;
  }
}

function stealStaleLock(lockPath: string): void {
  if (!existsSync(lockPath)) return;
  let ageMs = 0;
  try {
    ageMs = Date.now() - statSync(lockPath).mtimeMs;
  } catch {
    return;
  }
  let pid = Number.NaN;
  try {
    const raw = readFileSync(lockPath, "utf8").trim();
    pid = raw === "" ? Number.NaN : Number(raw);
  } catch {
    if (ageMs >= EMPTY_LOCK_GRACE_MS) tryUnlink(lockPath);
    return;
  }
  if (Number.isInteger(pid) && pid > 0) {
    if (processAlive(pid)) return;
    tryUnlink(lockPath);
    return;
  }
  if (ageMs >= EMPTY_LOCK_GRACE_MS) tryUnlink(lockPath);
}

function releaseOwnedLock(lockPath: string): void {
  try {
    const raw = readFileSync(lockPath, "utf8").trim();
    if (Number(raw) !== process.pid) return;
    unlinkSync(lockPath);
  } catch {
    // The lock is already gone, or another process now owns the path.
  }
}

function artifactOwnerPid(file: string): number | null {
  const build = /^build-(\d+)-/.exec(file);
  if (build?.[1]) return Number(build[1]);
  const staged = /\.(\d+)\.\d+\.tmp$/.exec(file);
  if (staged?.[1]) return Number(staged[1]);
  return null;
}

function tryUnlink(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // The owner finished, or Windows still has the live lock file open.
  }
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function lockWaitMs(): number {
  const override = Number(process.env.CORPBOT_TEMPLATE_LOCK_WAIT_MS);
  return Number.isInteger(override) && override > 0 ? override : DEFAULT_LOCK_WAIT_MS;
}
