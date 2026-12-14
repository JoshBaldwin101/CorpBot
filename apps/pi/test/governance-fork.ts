import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";

export function forkJob(job: Record<string, unknown>): Promise<{ ok: boolean; message?: string }> {
  return new Promise((resolve, reject) => {
    let message: { ok: boolean; message?: string } | undefined;
    const child = fork(fileURLToPath(new URL("./governance-race-worker.ts", import.meta.url)), [], {
      execArgv: ["--import", "tsx"],
      stdio: ["inherit", "inherit", "inherit", "ipc"],
    });
    child.on("message", (value: { ok: boolean; message?: string }) => {
      message = value;
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (!message) reject(new Error(`worker exited ${code} without a result`));
      else resolve(message);
    });
    child.send(job);
  });
}