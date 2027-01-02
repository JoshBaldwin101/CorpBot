import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ME_FALLBACK_MS,
  ME_PATH,
  dashboardVisible,
  inflightGets,
  loadGet,
  readGet,
  refreshesIdentity,
  meRefreshIsFresh,
  requestMeRefresh,
  resetGetCache,
  subscribeGet,
  subscribeMeRefresh,
} from "./get-cache.js";

afterEach(() => {
  resetGetCache();
  vi.unstubAllGlobals();
});

describe("shared GET cache", () => {
  it("deduplicates concurrent loads of the same path", async () => {
    let calls = 0;
    const fetcher = async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return { user: { username: "josh" } };
    };
    const stopA = subscribeGet(ME_PATH, () => undefined);
    const stopB = subscribeGet(ME_PATH, () => undefined);
    await Promise.all([loadGet(ME_PATH, fetcher), loadGet(ME_PATH, fetcher)]);
    expect(calls).toBe(1);
    expect(inflightGets()).toBe(0);
    expect(readGet(ME_PATH).data).toEqual({ user: { username: "josh" } });
    stopA();
    stopB();
  });

  it("lets a later mounted subscriber reuse warm /api/me data", async () => {
    let calls = 0;
    const fetcher = async () => {
      calls += 1;
      return { user: { username: "josh" } };
    };
    const stopShell = subscribeGet(ME_PATH, () => undefined);
    await loadGet(ME_PATH, fetcher);
    const stopDialog = subscribeGet(ME_PATH, () => undefined);
    await loadGet(ME_PATH, fetcher);
    expect(calls).toBe(1);
    expect(readGet(ME_PATH).data).toEqual({ user: { username: "josh" } });
    stopDialog();
    stopShell();
  });

  it("keeps a 401 visible to every subscriber so session expiry still redirects", async () => {
    const error = Object.assign(new Error("Sign in required."), { status: 401 });
    const stopA = subscribeGet(ME_PATH, () => undefined);
    const stopB = subscribeGet(ME_PATH, () => undefined);
    await loadGet(ME_PATH, async () => {
      throw error;
    });
    expect(readGet(ME_PATH).status).toBe(401);
    expect(readGet(ME_PATH).error).toBe("Sign in required.");
    stopA();
    stopB();
  });

  it("refreshes /api/me from existing Dashboard reloads only while visible", async () => {
    expect(ME_FALLBACK_MS).toBe(300_000);
    let reloads = 0;
    const stop = subscribeMeRefresh(() => {
      reloads += 1;
    });
    requestMeRefresh();
    await Promise.resolve();
    expect(reloads).toBe(1);
    vi.stubGlobal("document", { visibilityState: "hidden" });
    expect(dashboardVisible()).toBe(false);
    requestMeRefresh();
    await Promise.resolve();
    expect(reloads).toBe(1);
    stop();
  });

  it("limits automatic /api/me refreshes to one shared five-minute window", async () => {
    let at = 1_000;
    resetGetCache(() => at);
    const stopLoad = subscribeGet(ME_PATH, () => undefined);
    await loadGet(ME_PATH, async () => ({ user: { username: "josh" } }));
    expect(meRefreshIsFresh()).toBe(true);
    let reloads = 0;
    const stop = subscribeMeRefresh(() => {
      reloads += 1;
    });
    requestMeRefresh();
    await Promise.resolve();
    expect(reloads).toBe(0);
    at += ME_FALLBACK_MS - 1;
    requestMeRefresh();
    await Promise.resolve();
    expect(reloads).toBe(0);
    at += 1;
    requestMeRefresh();
    await Promise.resolve();
    expect(reloads).toBe(1);
    stop();
    stopLoad();
  });

  it("still revalidates /api/me immediately for session expiry", async () => {
    const at = 1_000;
    resetGetCache(() => at);
    const stopLoad = subscribeGet(ME_PATH, () => undefined);
    await loadGet(ME_PATH, async () => ({ user: { username: "josh" } }));
    let reloads = 0;
    const stop = subscribeMeRefresh(() => {
      reloads += 1;
    });
    requestMeRefresh("session");
    await Promise.resolve();
    expect(reloads).toBe(1);
    stop();
    stopLoad();
  });

  it("treats company and governance reads as identity refreshes", () => {
    expect(refreshesIdentity("/api/guilds/100000000000000001/corporations/c0123456789abcdef01234567")).toBe(true);
    expect(refreshesIdentity("/api/guilds/100000000000000001/corporations/c0123456789abcdef01234567/governance")).toBe(true);
    expect(refreshesIdentity("/api/guilds/100000000000000001/notifications/summary")).toBe(false);
    expect(refreshesIdentity("/api/guilds/100000000000000001/overview")).toBe(false);
  });
});
