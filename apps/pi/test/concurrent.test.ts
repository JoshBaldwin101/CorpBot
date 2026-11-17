import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { GUILD_A, USER_A, USER_B, person, primeWork, tempApp, walletBalance } from "./helpers.js";

describe("concurrent spending", () => {
  it("cannot drive a wallet negative", async () => {
    const app = tempApp();
    try {
      primeWork(app.services, GUILD_A, 10, 0);
      app.services.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: "seed" });
      const results = await Promise.all([
        spend(app.dbPath, "race-1"),
        spend(app.dbPath, "race-2"),
      ]);
      expect(results.filter((result) => result.ok)).toHaveLength(1);
      expect(results.filter((result) => !result.ok).every((result) => result.code === "INSUFFICIENT_FUNDS")).toBe(true);
      expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(0);
      expect(walletBalance(app.sqlite, GUILD_A, USER_B)).toBe(10);
      expect(app.services.economy.reconcile(GUILD_A).balanceSum).toBe(0);
    } finally {
      app.close();
    }
  });
});

function spend(dbPath: string, idempotencyKey: string): Promise<{ ok: boolean; code?: string }> {
  return new Promise((resolve, reject) => {
    let message: { ok: boolean; code?: string } | undefined;
    const child = fork(fileURLToPath(new URL("./spend-worker.ts", import.meta.url)), [], {
      execArgv: ["--import", "tsx"],
      stdio: ["inherit", "inherit", "inherit", "ipc"],
    });
    child.on("message", (value: { ok: boolean; code?: string }) => {
      message = value;
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (!message) reject(new Error(`worker exited ${code} without a result`));
      else resolve(message);
    });
    child.send({
      dbPath,
      guildId: GUILD_A,
      from: person(USER_A, "ada"),
      to: person(USER_B, "bea"),
      amount: 10,
      idempotencyKey,
    });
  });
}
