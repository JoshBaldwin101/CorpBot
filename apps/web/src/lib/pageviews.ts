import { matchPath } from "react-router";

export const GOATCOUNTER_SCRIPT = "https://gc.zgo.at/count.js";
export const GOATCOUNTER_ENDPOINT = "https://joshbaldwin101.goatcounter.com/count";
export const GOATCOUNTER_SETTINGS = '{"no_onload":true}';

export type PageReport = {
  path: string;
  title: string;
};

export type Pageview = PageReport & {
  referrer: string;
};

const reports: readonly { pattern: string; path: string; title: string }[] = [
  { pattern: "/", path: "/", title: "CorpBot" },
  { pattern: "/app/add-server", path: "/app/add-server", title: "Add Server" },
  { pattern: "/app/:guildId/corporations/:companyId", path: "/app/corporation", title: "Corporation" },
  { pattern: "/app/:guildId/corporations", path: "/app/corporations", title: "Corporations" },
  { pattern: "/app/:guildId/settings", path: "/app/settings", title: "Settings" },
  { pattern: "/app/:guildId", path: "/app/overview", title: "Overview" },
];

export function goatCounterEnabled(prod: boolean, hostname: string): boolean {
  return prod && hostname === "corpbot.app";
}

/** Maps an exact app route to a fixed GoatCounter path. Unknown and redirect-only routes return null. */
export function reportForPathname(pathname: string): PageReport | null {
  for (const report of reports) {
    if (matchPath({ path: report.pattern, end: true }, pathname)) {
      return { path: report.path, title: report.title };
    }
  }
  return null;
}

/** External http(s) origin for the first pageview. Same-origin, non-http, and missing sources are blank. */
export function acquisitionReferrer(referrer: string, pageOrigin: string): string {
  try {
    const url = new URL(referrer);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    if (url.origin === pageOrigin) return "";
    return url.origin;
  } catch {
    return "";
  }
}

export type PageviewTrackerOptions = {
  enabled: () => boolean;
  loadScript: () => Promise<void>;
  count: (view: Pageview) => void;
  referrer: () => string;
  origin: () => string;
};

export function createPageviewTracker(options: PageviewTrackerOptions): { observe(pathname: string): void } {
  let lastPathname: string | null = null;
  let pending: Pageview[] = [];
  let loading: Promise<void> | null = null;
  let ready = false;
  let failed = false;
  let tracked = false;

  const deliver = (view: Pageview): void => {
    try {
      options.count(view);
    } catch {
      // Counting must not interrupt the page.
    }
  };

  const enqueue = (view: Pageview): void => {
    if (failed) return;
    if (ready) {
      deliver(view);
      return;
    }
    pending.push(view);
    if (loading) return;
    let started: Promise<void>;
    try {
      started = Promise.resolve(options.loadScript());
    } catch (error) {
      started = Promise.reject(error);
    }
    loading = started.then(
      () => {
        ready = true;
        const queued = pending;
        pending = [];
        for (const item of queued) deliver(item);
      },
      () => {
        failed = true;
        pending = [];
      },
    );
  };

  return {
    observe(pathname: string): void {
      if (pathname === lastPathname) return;
      lastPathname = pathname;
      if (!options.enabled() || failed) return;
      const report = reportForPathname(pathname);
      if (!report) return;
      const referrer = tracked ? "" : acquisitionReferrer(options.referrer(), options.origin());
      tracked = true;
      enqueue({ path: report.path, title: report.title, referrer });
    },
  };
}

type GoatCounterScript = {
  async: boolean;
  src: string;
  setAttribute(name: string, value: string): void;
  addEventListener(type: "load" | "error", listener: () => void): void;
};

type GoatCounterDocument = {
  createElement(tag: "script"): GoatCounterScript;
  head: { appendChild(node: GoatCounterScript): void };
};

export function createGoatCounterLoader(doc?: GoatCounterDocument): () => Promise<void> {
  let loading: Promise<void> | null = null;
  return () => {
    if (loading) return loading;
    const target = doc ?? (document as unknown as GoatCounterDocument);
    loading = new Promise<void>((resolve, reject) => {
      const script = target.createElement("script");
      script.async = true;
      script.setAttribute("data-goatcounter", GOATCOUNTER_ENDPOINT);
      script.setAttribute("data-goatcounter-settings", GOATCOUNTER_SETTINGS);
      script.addEventListener("load", () => resolve());
      script.addEventListener("error", () => reject(new Error("GoatCounter script failed to load")));
      script.src = GOATCOUNTER_SCRIPT;
      target.head.appendChild(script);
    });
    return loading;
  };
}

type GoatCounterApi = {
  count?: (vars: Pageview) => void;
};

declare global {
  interface Window {
    goatcounter?: GoatCounterApi;
  }
}

export function sendGoatCounterPageview(view: Pageview): void {
  try {
    window.goatcounter?.count?.({
      path: view.path,
      title: view.title,
      referrer: view.referrer,
    });
  } catch {
    // Counting must not interrupt the page.
  }
}
