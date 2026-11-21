import { useEffect } from "react";
import { useLocation } from "react-router";
import {
  createGoatCounterLoader,
  createPageviewTracker,
  goatCounterEnabled,
  sendGoatCounterPageview,
} from "./lib/pageviews";

// One tracker per document. StrictMode replays the effect, and this keeps the script and the last pathname singular.
const tracker = createPageviewTracker({
  enabled: () => goatCounterEnabled(import.meta.env.PROD, window.location.hostname),
  loadScript: createGoatCounterLoader(),
  count: sendGoatCounterPageview,
  referrer: () => document.referrer,
  origin: () => window.location.origin,
});

export function Pageviews() {
  const { pathname } = useLocation();
  useEffect(() => {
    tracker.observe(pathname);
  }, [pathname]);
  return null;
}
