import { describe, expect, it } from "vitest";
import { runBoundedUploads } from "./cargo-upload";

describe("cargo dashboard uploads", () => {
  it("runs at most two uploads at once and keeps each request id across retries", async () => {
    let active = 0;
    let peak = 0;
    const seen: string[] = [];
    const pending: number[] = [];
    await runBoundedUploads(
      ["a", "b", "c"],
      2,
      async (item, requestId) => {
        seen.push(`${item}:${requestId}`);
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 20));
        active -= 1;
      },
      (count) => pending.push(count),
    );
    expect(peak).toBe(2);
    expect(seen).toHaveLength(3);
    expect(new Set(seen.map((item) => item.split(":")[1])).size).toBe(3);
    expect(pending.at(-1)).toBe(0);
    expect(Math.max(...pending)).toBeGreaterThan(0);
  });

  it("keeps overlapping batches within two uploads and reports every pending file", async () => {
    let active = 0;
    let peak = 0;
    const pending: number[] = [];
    const onPending = (count: number) => pending.push(count);
    const work = async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 25));
      active -= 1;
    };
    await Promise.all([
      runBoundedUploads(["a", "b"], 2, work, onPending),
      runBoundedUploads(["c", "d"], 2, work, onPending),
    ]);
    expect(peak).toBe(2);
    expect(Math.max(...pending)).toBe(4);
    expect(pending.at(-1)).toBe(0);
  });

  it("attempts every file when one upload fails and still returns pending to zero", async () => {
    const pending: number[] = [];
    const attempted: string[] = [];
    await expect(
      runBoundedUploads(
        ["ok", "fail"],
        2,
        async (item) => {
          attempted.push(item);
          await new Promise((resolve) => setTimeout(resolve, 15));
          if (item === "fail") throw new Error("That photo could not be added.");
        },
        (count) => pending.push(count),
      ),
    ).rejects.toThrow(/could not be added/);
    expect(attempted.sort()).toEqual(["fail", "ok"]);
    expect(pending.at(-1)).toBe(0);
  });

  it("gives each file one request id for the caller to reuse", async () => {
    const ids: string[] = [];
    await runBoundedUploads(
      ["photo"],
      2,
      async (_item, requestId) => {
        ids.push(requestId);
      },
      () => undefined,
    );
    expect(ids).toHaveLength(1);
    expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/i);
  });
});
