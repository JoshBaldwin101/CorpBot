import { closeSync, openSync, unlinkSync, utimesSync, writeSync } from "node:fs";

const lockPath = process.argv[2];
if (!lockPath) process.exit(2);
const heldLockPath = lockPath;

const fd = openSync(heldLockPath, "wx");
writeSync(fd, `${process.pid}\n`);
const timer = setInterval(() => {
  const now = new Date();
  utimesSync(heldLockPath, now, now);
}, 50);

function shutdown(): void {
  clearInterval(timer);
  closeSync(fd);
  try {
    unlinkSync(heldLockPath);
  } catch {
    // The waiter may already have observed the timeout.
  }
  process.exit(0);
}

process.stdout.write("ready\n");
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
