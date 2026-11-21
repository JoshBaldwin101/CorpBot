import { describe, expect, it, vi } from "vitest";
import {
  GOATCOUNTER_ENDPOINT,
  GOATCOUNTER_SCRIPT,
  GOATCOUNTER_SETTINGS,
  acquisitionReferrer,
  createGoatCounterLoader,
  createPageviewTracker,
  goatCounterEnabled,
  reportForPathname,
  sendGoatCounterPageview,
  type Pageview,
} from "./pageviews.js";

const guild = "100000000000000001";
const otherGuild = "100000000000000002";
const company = "8f3c2a10-6b1d-4e77-9a20-1c5d0e7b4a66";
const otherCompany = "2b91e4d0-11aa-4c33-8d55-9e0f1a2b3c4d";

describe("goatCounterEnabled", () => {
  it("counts only the production site", () => {
    expect(goatCounterEnabled(true, "corpbot.app")).toBe(true);
    expect(goatCounterEnabled(false, "corpbot.app")).toBe(false);
    expect(goatCounterEnabled(true, "localhost")).toBe(false);
    expect(goatCounterEnabled(true, "127.0.0.1")).toBe(false);
    expect(goatCounterEnabled(true, "deploy-preview-12--corpbot.netlify.app")).toBe(false);
    expect(goatCounterEnabled(true, "corpbot.netlify.app")).toBe(false);
    expect(goatCounterEnabled(true, "corpbot.app.evil.com")).toBe(false);
  });
});

describe("reportForPathname", () => {
  it("maps the supported screens to fixed paths and titles", () => {
    expect(reportForPathname("/")).toEqual({ path: "/", title: "CorpBot" });
    expect(reportForPathname("/app/add-server")).toEqual({ path: "/app/add-server", title: "Add Server" });
    expect(reportForPathname(`/app/${guild}`)).toEqual({ path: "/app/overview", title: "Overview" });
    expect(reportForPathname(`/app/${guild}/corporations`)).toEqual({ path: "/app/corporations", title: "Corporations" });
    expect(reportForPathname(`/app/${guild}/corporations/${company}`)).toEqual({
      path: "/app/corporation",
      title: "Corporation",
    });
    expect(reportForPathname(`/app/${guild}/settings`)).toEqual({ path: "/app/settings", title: "Settings" });
  });

  it("does not let add-server fall through as a server overview", () => {
    expect(reportForPathname("/app/add-server")?.path).toBe("/app/add-server");
  });

  it("skips redirects, dev routes, endpoints, and unknown children", () => {
    expect(reportForPathname("/app")).toBeNull();
    expect(reportForPathname(`/app/${guild}/companies`)).toBeNull();
    expect(reportForPathname(`/app/${guild}/companies/${company}`)).toBeNull();
    expect(reportForPathname("/dev/overview")).toBeNull();
    expect(reportForPathname("/api/auth/discord/start")).toBeNull();
    expect(reportForPathname("/api/config")).toBeNull();
    expect(reportForPathname("/missing")).toBeNull();
    expect(reportForPathname(`/app/${guild}/corporations/${company}/edit`)).toBeNull();
    expect(reportForPathname(`/app/${guild}/settings/extra`)).toBeNull();
    expect(reportForPathname("/app/add-server/extra")).toBeNull();
  });

  it("keeps server and corporation ids out of the report", () => {
    const report = reportForPathname(`/app/${guild}/corporations/${company}`);
    expect(JSON.stringify(report)).not.toContain(guild);
    expect(JSON.stringify(report)).not.toContain(company);
  });
});

describe("acquisitionReferrer", () => {
  const origin = "https://corpbot.app";

  it("keeps only an external http(s) origin", () => {
    expect(acquisitionReferrer("https://news.ycombinator.com/item?id=1", origin)).toBe("https://news.ycombinator.com");
    expect(acquisitionReferrer("http://example.com/path?q=1#top", origin)).toBe("http://example.com");
    expect(acquisitionReferrer("https://example.com:8443/a", origin)).toBe("https://example.com:8443");
    expect(acquisitionReferrer("https://user:pass@example.com/secret", origin)).toBe("https://example.com");
  });

  it("drops missing, same-origin, and non-http sources", () => {
    expect(acquisitionReferrer("", origin)).toBe("");
    expect(acquisitionReferrer("not a url", origin)).toBe("");
    expect(acquisitionReferrer("ftp://files.example.com/a", origin)).toBe("");
    expect(acquisitionReferrer("javascript:alert(1)", origin)).toBe("");
    expect(acquisitionReferrer("https://corpbot.app/app/123?next=1", origin)).toBe("");
    expect(acquisitionReferrer("https://corpbot.app", origin)).toBe("");
  });
});

function tracker(overrides: Partial<Parameters<typeof createPageviewTracker>[0]> = {}) {
  const counts: Pageview[] = [];
  let resolveLoad: (() => void) | null = null;
  let rejectLoad: ((reason: unknown) => void) | null = null;
  const loadScript = vi.fn(
    () =>
      new Promise<void>((resolve, reject) => {
        resolveLoad = resolve;
        rejectLoad = reject;
      }),
  );
  const observe = createPageviewTracker({
    enabled: () => true,
    loadScript,
    count: (view) => counts.push(view),
    referrer: () => "https://news.ycombinator.com/item?id=1",
    origin: () => "https://corpbot.app",
    ...overrides,
  }).observe;
  return {
    counts,
    loadScript,
    observe,
    resolve() {
      if (!resolveLoad) throw new Error("script load has not started");
      resolveLoad();
    },
    reject(reason: unknown) {
      if (!rejectLoad) throw new Error("script load has not started");
      rejectLoad(reason);
    },
  };
}

describe("createPageviewTracker", () => {
  it("counts the initial route once and ignores the same pathname", async () => {
    const pageviews = tracker();
    pageviews.observe("/");
    pageviews.observe("/");
    expect(pageviews.loadScript).toHaveBeenCalledTimes(1);
    expect(pageviews.counts).toEqual([]);
    pageviews.resolve();
    await Promise.resolve();
    expect(pageviews.counts).toEqual([
      { path: "/", title: "CorpBot", referrer: "https://news.ycombinator.com" },
    ]);
  });

  it("groups server and corporation changes under fixed paths, including back navigation", async () => {
    const pageviews = tracker();
    pageviews.observe("/");
    pageviews.observe("/app");
    pageviews.observe(`/app/${guild}/companies/${company}`);
    pageviews.observe(`/app/${guild}/corporations`);
    pageviews.observe(`/app/${guild}/corporations/${company}`);
    pageviews.observe(`/app/${guild}/corporations/${otherCompany}`);
    pageviews.observe(`/app/${otherGuild}`);
    pageviews.observe(`/app/${otherGuild}/settings`);
    pageviews.observe(`/app/${otherGuild}/settings`);
    pageviews.observe("/dev/overview");
    pageviews.observe(`/app/${otherGuild}/settings`);
    pageviews.observe("/app/add-server");
    pageviews.resolve();
    await Promise.resolve();
    expect(pageviews.counts.map((view) => view.path)).toEqual([
      "/",
      "/app/corporations",
      "/app/corporation",
      "/app/corporation",
      "/app/overview",
      "/app/settings",
      "/app/settings",
      "/app/add-server",
    ]);
    expect(pageviews.counts[0]?.referrer).toBe("https://news.ycombinator.com");
    expect(pageviews.counts.slice(1).every((view) => view.referrer === "")).toBe(true);
    expect(JSON.stringify(pageviews.counts)).not.toContain(guild);
    expect(JSON.stringify(pageviews.counts)).not.toContain(company);
    expect(JSON.stringify(pageviews.counts)).not.toContain("?");
    expect(JSON.stringify(pageviews.counts)).not.toContain("#");
  });

  it("holds the referrer for the first counted route when the landing route is skipped", async () => {
    const pageviews = tracker();
    pageviews.observe("/app");
    pageviews.observe(`/app/${guild}`);
    pageviews.resolve();
    await Promise.resolve();
    expect(pageviews.counts).toEqual([
      { path: "/app/overview", title: "Overview", referrer: "https://news.ycombinator.com" },
    ]);
  });

  it("sends a blank referrer when the source is same-origin", async () => {
    const pageviews = tracker({ referrer: () => "https://corpbot.app/somewhere?utm_source=keep-out" });
    pageviews.observe("/");
    pageviews.resolve();
    await Promise.resolve();
    expect(pageviews.counts).toEqual([{ path: "/", title: "CorpBot", referrer: "" }]);
  });

  it("delivers queued navigations once, in order, after a slow script", async () => {
    const pageviews = tracker();
    pageviews.observe("/");
    pageviews.observe(`/app/${guild}`);
    pageviews.observe(`/app/${guild}/settings`);
    expect(pageviews.counts).toEqual([]);
    expect(pageviews.loadScript).toHaveBeenCalledTimes(1);
    pageviews.resolve();
    await Promise.resolve();
    expect(pageviews.counts.map((view) => view.title)).toEqual(["CorpBot", "Overview", "Settings"]);
    pageviews.observe(`/app/${guild}/corporations`);
    expect(pageviews.counts.at(-1)?.title).toBe("Corporations");
    expect(pageviews.loadScript).toHaveBeenCalledTimes(1);
  });

  it("drops pending and later views when the script fails", async () => {
    const pageviews = tracker();
    pageviews.observe("/");
    pageviews.observe(`/app/${guild}`);
    pageviews.reject(new Error("blocked"));
    await Promise.resolve();
    pageviews.observe(`/app/${guild}/settings`);
    expect(pageviews.counts).toEqual([]);
    expect(pageviews.loadScript).toHaveBeenCalledTimes(1);
  });

  it("does not load the script when analytics is disabled", () => {
    const pageviews = tracker({ enabled: () => false });
    pageviews.observe("/");
    pageviews.observe(`/app/${guild}/settings`);
    expect(pageviews.counts).toEqual([]);
    expect(pageviews.loadScript).not.toHaveBeenCalled();
  });

  it("keeps counting if one delivery throws", async () => {
    const delivered: string[] = [];
    const pageviews = tracker({
      count(view) {
        delivered.push(view.path);
        if (view.path === "/") throw new Error("blocked callback");
      },
    });
    pageviews.observe("/");
    pageviews.observe(`/app/${guild}`);
    pageviews.resolve();
    await Promise.resolve();
    expect(delivered).toEqual(["/", "/app/overview"]);
  });
});

describe("createGoatCounterLoader", () => {
  type Listener = () => void;
  type FakeScript = {
    async: boolean;
    src: string;
    attrs: Record<string, string>;
    listeners: Record<string, Listener[]>;
    setAttribute(name: string, value: string): void;
    addEventListener(type: "load" | "error", listener: Listener): void;
    dispatch(type: "load" | "error"): void;
  };

  function fakeDocument() {
    const events: string[] = [];
    const scripts: FakeScript[] = [];
    return {
      events,
      scripts,
      createElement(): FakeScript {
        const script: FakeScript = {
          async: false,
          src: "",
          attrs: {},
          listeners: {},
          setAttribute(name, value) {
            events.push(`set:${name}`);
            this.attrs[name] = value;
          },
          addEventListener(type, listener) {
            (this.listeners[type] ??= []).push(listener);
          },
          dispatch(type) {
            for (const listener of this.listeners[type] ?? []) listener();
          },
        };
        let src = "";
        Object.defineProperty(script, "src", {
          get: () => src,
          set(value: string) {
            events.push("src");
            src = value;
          },
        });
        scripts.push(script);
        return script;
      },
      head: {
        appendChild(_script: FakeScript) {
          events.push("append");
        },
      },
    };
  }

  it("inserts one async script with the count endpoint and no onload count", async () => {
    const doc = fakeDocument();
    const load = createGoatCounterLoader(doc);
    const first = load();
    const second = load();
    expect(second).toBe(first);
    expect(doc.scripts).toHaveLength(1);
    const script = doc.scripts[0];
    if (!script) throw new Error("missing script");
    expect(script.async).toBe(true);
    expect(script.src).toBe(GOATCOUNTER_SCRIPT);
    expect(script.attrs["data-goatcounter"]).toBe(GOATCOUNTER_ENDPOINT);
    expect(script.attrs["data-goatcounter-settings"]).toBe(GOATCOUNTER_SETTINGS);
    expect(doc.events.indexOf("set:data-goatcounter")).toBeLessThan(doc.events.indexOf("append"));
    expect(doc.events.indexOf("set:data-goatcounter-settings")).toBeLessThan(doc.events.indexOf("append"));
    script.dispatch("load");
    await expect(first).resolves.toBeUndefined();
  });

  it("rejects when the script fails", async () => {
    const doc = fakeDocument();
    const load = createGoatCounterLoader(doc);
    const pending = load();
    doc.scripts[0]?.dispatch("error");
    await expect(pending).rejects.toThrow(/failed to load/);
  });
});

describe("sendGoatCounterPageview", () => {
  it("passes the fixed path, title, and referrer", () => {
    const counts: Pageview[] = [];
    vi.stubGlobal("window", {
      goatcounter: {
        count: (view: Pageview) => counts.push(view),
      },
    });
    sendGoatCounterPageview({ path: "/app/overview", title: "Overview", referrer: "" });
    expect(counts).toEqual([{ path: "/app/overview", title: "Overview", referrer: "" }]);
    vi.unstubAllGlobals();
  });

  it("ignores a missing or throwing counter", () => {
    vi.stubGlobal("window", {});
    expect(() => sendGoatCounterPageview({ path: "/", title: "CorpBot", referrer: "" })).not.toThrow();
    vi.stubGlobal("window", {
      goatcounter: {
        count: () => {
          throw new Error("blocked");
        },
      },
    });
    expect(() => sendGoatCounterPageview({ path: "/", title: "CorpBot", referrer: "" })).not.toThrow();
    vi.unstubAllGlobals();
  });
});
