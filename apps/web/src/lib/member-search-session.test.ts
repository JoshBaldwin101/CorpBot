import { describe, expect, it, vi } from "vitest";
import { createMemberSearchSession } from "./member-search-session.js";

const ensign = { userId: "200000000000000002", username: "ensign", globalName: "Ensign", avatar: null };
const riley = { userId: "200000000000000003", username: "riley", globalName: "Riley", avatar: null };

describe("member search session", () => {
  it("debounces searches and ignores stale responses", async () => {
    vi.useFakeTimers();
    const resolvers: Array<(members: typeof ensign[]) => void> = [];
    const search = vi.fn(
      () =>
        new Promise<(typeof ensign)[]>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    const outcomes: string[] = [];
    const session = createMemberSearchSession({ search, delayMs: 300 });
    session.search("en", (outcome) => outcomes.push(outcome.kind));
    session.search("ens", (outcome) => outcomes.push(outcome.kind === "ready" ? outcome.members[0]?.userId ?? "ready" : outcome.kind));
    expect(search).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(299);
    expect(search).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(search).toHaveBeenCalledTimes(1);
    expect(search).toHaveBeenCalledWith("ens");
    session.search("ri", (outcome) => outcomes.push(outcome.kind === "ready" ? outcome.members[0]?.userId ?? "ready" : outcome.kind));
    await vi.advanceTimersByTimeAsync(300);
    expect(search).toHaveBeenCalledTimes(2);
    resolvers[1]?.([riley]);
    await Promise.resolve();
    resolvers[0]?.([ensign]);
    await Promise.resolve();
    expect(outcomes.at(-1)).toBe(riley.userId);
    expect(outcomes).not.toContain(ensign.userId);
    vi.useRealTimers();
  });

  it("reports empty results separately from lookup failures", async () => {
    vi.useFakeTimers();
    const outcomes: string[] = [];
    const empty = createMemberSearchSession({
      search: async () => [],
      delayMs: 300,
    });
    empty.search("zz", (outcome) => outcomes.push(outcome.kind));
    await vi.advanceTimersByTimeAsync(300);
    await Promise.resolve();
    const failed = createMemberSearchSession({
      search: async () => {
        throw new Error("Discord could not search members. Try again.");
      },
      delayMs: 300,
    });
    failed.search("zz", (outcome) => outcomes.push(outcome.kind === "error" ? outcome.message : outcome.kind));
    await vi.advanceTimersByTimeAsync(300);
    await Promise.resolve();
    expect(outcomes).toContain("empty");
    expect(outcomes).toContain("Discord could not search members. Try again.");
    vi.useRealTimers();
  });
});
