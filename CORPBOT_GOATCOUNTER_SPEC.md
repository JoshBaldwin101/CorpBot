# CorpBot GoatCounter integration

Add production website pageviews to the existing GoatCounter dashboard. Track the landing page and the major screens in the React app so the dashboard answers which parts of CorpBot people visit.

- Dashboard: https://joshbaldwin101.goatcounter.com
- Count endpoint: `https://joshbaldwin101.goatcounter.com/count`
- Script: `https://gc.zgo.at/count.js`

## Where to integrate

The current `master` branch uses React Router's `BrowserRouter` inside `StrictMode` in `apps/web/src/main.tsx`. Routes are declared in `apps/web/src/App.tsx`. Mount one pageview observer inside the router, alongside `App`, so it covers both the landing page and client-side app navigation. Keep the integration entirely in `apps/web`. No API, Discord bot, slash command, database, or package dependency is needed.

Enable analytics only when `import.meta.env.PROD` is true and `window.location.hostname === "corpbot.app"`. Apply the guard before loading the script. This excludes localhost, Vite preview, Netlify deploy previews, and the default Netlify hostname without requiring a new environment variable. The count endpoint is public configuration and requires no API key.

## What to count

Map recognized React Router pathnames to the following fixed report paths. Use exact route matching so unknown child routes cannot fall through as valid pageviews.

| Current website route | GoatCounter report path | Title |
| --- | --- | --- |
| `/` | `/` | CorpBot |
| `/app/add-server` | `/app/add-server` | Add Server |
| `/app/:guildId` | `/app/overview` | Overview |
| `/app/:guildId/corporations` | `/app/corporations` | Corporations |
| `/app/:guildId/corporations/:companyId` | `/app/corporation` | Corporation |
| `/app/:guildId/settings` | `/app/settings` | Settings |

- Skip the `/app` index and the legacy `/companies` routes, which can redirect to destinations tracked above. Skip dev routes, API and OAuth endpoints, and unmatched URLs. If legal pages have landed by implementation time, add their actual static routes and fixed titles to the same allowlist.
- Count a supported initial route and each subsequent supported pathname transition, including Back and Forward. A server switch or a move between two corporation detail pages counts as navigation, with both visits grouped under the same report path. Consecutive renders of the same pathname, query or hash changes, and StrictMode effect replays should send no extra request. Deduplicate using the last observed pathname in memory, including transitions through skipped routes. A full reload starts a new document and may send a fresh pageview.
- These are route visits. A protected route visit does not imply successful authentication or a successful data load.
- Pass a fixed `path` and `title` to `goatcounter.count()`. Exclude raw route IDs, account information, corporation or server names, query strings, and fragments. For acquisition referrers, pass only the external HTTP(S) origin for the first tracked pageview and an empty string otherwise. Use an empty string when the source is unavailable or same-origin. Keep campaign parameters and custom events out of this release.

## Loading and deployment

1. Load the hosted script asynchronously once per document from the guarded web integration. Set `data-goatcounter` to the count endpoint and `data-goatcounter-settings` to `{"no_onload":true}` before inserting the script. All pageviews come from the route observer. Avoid adding a second snippet to `apps/web/index.html`.
2. Use a shared script-load result so StrictMode cannot insert duplicate scripts. Retain eligible pageviews in memory until the script loads, then deliver them once in order. On load failure, clear pending views and allow the site to continue normally. Analytics must never block rendering, auth, or navigation. Keep GoatCounter's default session behavior.
3. `apps/web/netlify.toml` currently configures the SPA rewrite and `Referrer-Policy: same-origin`, with no CSP declared in that file. Preserve those settings. Check the deployed response for a CSP only if requests are blocked. If an existing policy requires an adjustment, permit the script origin and the counting endpoint's image origin in the applicable directives.
4. If the privacy page exists and describes analytics, make its wording match this deployment. Explain that CorpBot uses GoatCounter for aggregate website usage and sends general page labels without server or corporation IDs.

## Acceptance checks

- Run `pnpm --filter @corpbot/web test` and `pnpm --filter @corpbot/web build`.
- On production, open `https://corpbot.app/` with browser DevTools Network open and an ad blocker disabled for the smoke test. Verify one `count.js` load and one `/count` request for `/`. Confirm the dashboard shows the pageview using the matching time range.
- While signed in, navigate between Overview, Corporations, a corporation detail, and Settings. Confirm exactly one request per supported pathname transition, including Back and Forward. Inspect the request payload for fixed paths and titles and the absence of IDs and URL parameters. Check the legacy redirect lands on the canonical report path.
- Verify query/hash changes produce zero additional requests, a slow script still records the initial view once, and a blocked script leaves login and navigation working.
- Verify localhost and a Netlify deploy preview make zero requests to either GoatCounter host. Use production only for the live dashboard smoke test.

## References

- [GoatCounter SPA integration](https://www.goatcounter.com/help/spa)
- [GoatCounter JavaScript API](https://www.goatcounter.com/help/js)
- [CorpBot routes](https://github.com/JoshBaldwin101/CorpBot/blob/master/apps/web/src/App.tsx)
- [CorpBot Netlify configuration](https://github.com/JoshBaldwin101/CorpBot/blob/master/apps/web/netlify.toml)
