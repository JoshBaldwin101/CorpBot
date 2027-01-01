import { closeSync, existsSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";

const lockPath = process.argv[2];
const templatePath = process.argv[3];
const holdMs = Number(process.argv[4] ?? "1200");
if (!lockPath || !templatePath || !Number.isInteger(holdMs) || holdMs <= 0) process.exit(2);

const dir = join(lockPath, "..");
mkdirSync(dir, { recursive: true });
const fd = openSync(lockPath, "wx");
writeSync(fd, `${process.pid}\n`);

const buildDir = join(dir, `build-${process.pid}-slow`);
const staging = `${templatePath}.${process.pid}.${Date.now()}.tmp`;
mkdirSync(buildDir, { recursive: true });
writeFileSync(join(buildDir, "marker"), "building");
writeFileSync(staging, "staging");
process.stdout.write("ready\n");

Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, holdMs);

const lockOwner = existsSync(lockPath) ? Number(readFileSync(lockPath, "utf8").trim()) : Number.NaN;
const intact = existsSync(join(buildDir, "marker")) && existsSync(staging) && lockOwner === process.pid;
closeSync(fd);
if (lockOwner === process.pid) {
  try {
    unlinkSync(lockPath);
  } catch {
    // The parent may already have inspected the held lock.
  }
}
process.exit(intact ? 0 : 3);
