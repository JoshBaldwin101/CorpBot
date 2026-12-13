# CorpBot signed-in Overview
## Product and implementation specification for Cursor

**Deliverable** — A working replacement for the signed-in Overview and its server picker, integrated with the existing CorpBot application. The approved desktop composition is the visual target. This document also describes how it should behave for a real player whose server has wages and founder shares but no public prices yet.

**Design reference** — [Approved CorpBot Portfolio Overview image](https://chatgpt.com/library?file_id=libfile_b8a819400ac88191994b8d718de9afbe&account_id=personal). Give Cursor the PNG alongside this document if its environment cannot open the reference. All layout decisions needed to proceed are described below. The names and numbers in the picture are illustrative.

### 1. Instructions to the planning agent

Read this document, the repository's applicable instructions and CorpBot master SPEC.md before proposing edits. Start in Plan Mode. Produce a dependency-ordered plan grounded in the checked-out branch. Identify exact routes, components, contracts, queries and relevant existing checks. Use the current source to establish what ships today. The master spec describes intended capabilities and is not evidence that any particular endpoint exists.

This brief governs the new Overview's content, dollar presentation, compact installed-server picker and visual hierarchy. The master spec governs the economy, permissions, service boundaries and existing application flows. Use **Corporations** in this interface and retain the existing company domain model. Display fictional dollars with **$**. Older examples saying CR or credits are superseded for this screen. Inspect persisted currency settings before implementing formatting. Where legacy units represent whole fictional dollars, format 25 as $25.00. Flag any actually incompatible denomination rather than silently converting it, changing guild settings or rewriting ledger records.

The first implementation should ship against today's data. Include future valuation and election integration points as deferred dependencies in the plan. An approved screen containing a price chart does not authorize building a stock exchange. Preserve routes and functionality already used by the bot, public homepage, corporation membership and admin settings. Implementation, deployment and service changes are outside the planning pass.

### 2. The player's first ten seconds

Josh opens CorpBot after playing in Discord. His account in The Boardroom is already selected. He sees how much he has and whether that amount has changed. Beneath the graph he can tell how much he can spend. A compact list shows which corporations he owns shares in and which he runs. Selecting a name takes him directly to that corporation. On an ordinary day there is nothing else competing for his attention.

The left column answers a personal money question. The right column answers a personal ownership question. Information about the rest of the server belongs on the relevant destination. Do not introduce a server feed, market listings, job offers, discovery tiles, promotional banners, global ticker, readiness badges or a wall of navigation cards to fill space. The reference's empty area below the holdings list is intentional.

### 3. Page anatomy and reading order

| Location | Contents | Interaction |
| --- | --- | --- |
| Header left | Existing CorpBot wordmark, Overview, Corporations | Use existing routes and current-page treatment. |
| Header right | Current server, user avatar/name | Open compact server menu or existing account controls. Keep authorized settings reachable. |
| Main, upper left | Metric label, dollar value, signed change and period | Summary and chart always describe the same metric, period and server. |
| Main, center left | One price or balance history line, time-range controls | Change range in place. Inspect a point for time and value. |
| Main, below graph | Available cash, amount aligned right | A simple row. Add interactivity only when a real destination or detail exists. |
| Main, lower left | Change breakdown with aligned signed amounts | Explain the selected period using actual causes. |
| Right column | Your corporations | Each row opens the corporation detail view. |

Routine transactions belong in the change breakdown or existing history. Personal notifications use the header bell and the Notifications page, which supersede the earlier rule against a permanent notification panel. A future urgent event can still appear inline next to its corporation when that event has its own destination.

### 4. Visual implementation contract

Build the signed-in page with real selectable text and a data-driven chart. Reuse the public homepage's actual wordmark, font assets, theme variables, focus styles and control shapes. Do not recreate the homepage hero animation inside the account view. The image establishes composition and type hierarchy. The shipped homepage establishes brand tokens. The master spec lists black #000000, white #FFFFFF, positive #A8F07A, coral #FF8665 and divider #292C2E. Inspect actual theme values and reuse the current equivalents, especially the homepage lime if it differs from that older palette.

For desktop, begin with a centered shell around 1440 CSS px maximum content width, fluid side gutters around 5–6vw, and a slim horizontal header. Give roughly seven tenths of usable column width to the chart and three tenths to holdings, with a generous gap. Align the top of “Your corporations” with the metric label. Keep the cash row and breakdown exactly as wide as the plot column. These are starting proportions for matching the reference, not fixed dimensions for every device.

Use a modest metric label, one prominent numeric headline (roughly 36–44 CSS px at desktop), 14–16 px body text, and quieter secondary metadata. Prefer tabular numerals. Text weight, alignment, white space and hairline rules do most of the organization. Use the accent for the active navigation item, selected chart range and positive change. Use a signed number and period label so color is never the only signal. Draw one fine chart stroke without a fill, heavy glow, thick axes or persistent callouts. A faint grid and a subtle opening-value baseline are sufficient.

Start the plot around 230–290 px high at wide desktop sizes. Keep desktop holdings rows compact, with the name and role on the first line, whole share count on the second and ownership percentage aligned to the right. The CEO tag is small and descriptive. Allow long server and corporation names to truncate visually with the full name available to assistive technology and at the destination.

### 5. Money and valuation rules

The headline is server-specific and belongs to the signed-in player. Never add another guild, corporation treasury, employer reserve, another shareholder's balance or the face value of an asking-price listing to the player's cash.

| Data available | Headline | History and breakdown |
| --- | --- | --- |
| Authoritative wallet only, or no supported valuation model | Cash balance | Plot the wallet history that can be verified. Attribute movements as cash movements. |
| Confirmed cash but insufficient historical coverage | Cash balance and current amount | Show the amount immediately. Use a quiet history availability message where needed. |
| Future supported prices and time-aligned holding history | Portfolio value | Sum cash and directly owned priced positions. Explain any unpriced ownership separately. |
| Unknown wallet due to an error | Balance unavailable | Keep the error local and offer retry. Unknown is distinct from $0.00. |

For the cash-only release, the headline already tells the player what can be spent when wallet funds are unrestricted. Suppress the duplicate Available cash row in that case. Bring it back for a portfolio total or if the domain distinguishes spendable cash from total wallet funds. Show private founder ownership in the right-hand list from the first release. Never value a private stake by multiplying ownership percentage by treasury cash.

**Future valuation prerequisite.** Use a canonical server-side pricing policy only after the market feature defines price source, currency, stale price treatment and reliable holdings at each time. A current quote cannot reconstruct last month's history. With a mix of priced and unpriced shares, explicitly label the total “Cash & priced holdings” or provide equally visible scope. If the basis changes during a range, limit the comparable series to known coverage or fall back to cash history with its own label. Keep the chart, headline and attribution on one consistent basis.

**Worked fixture for the approved design.** Starting portfolio $18,060.00, ending portfolio $18,400.00, available cash $2,100.00. Wages contribute +$100.00 and holdings +$240.00. The change is +$340.00, or +1.88% relative to opening value. Buying $500 of stock with cash changes the allocation, with zero immediate change to portfolio value at the same execution price before any fees. In a cash-only chart that purchase is a $500 cash outflow. Fixtures belong in development or tests only.

### 6. History, ranges and attribution

Use the existing ledger or another authoritative history source. Prefer an existing guild history convention. Otherwise adopt a documented UTC calendar day for 1D and label the boundary in the chart details. Keep server aggregation, displayed period and tooltip times consistent. Suggested ranges from the mockup are 1D, 1W, 1M, 1Y and ALL. Define the latter windows in the plan (for example trailing seven days, calendar month back, calendar year back, and available lifetime). Use “Today’s change” for today and a matching period label when switching ranges.

1. Pick a consistent as-of instant. Obtain the opening wallet amount immediately before the window, the signed movements inside it and the closing balance for that same cut. Include each posted movement once. Apply the ledger's deterministic ordering for equal timestamps.
2. Carry the opening amount forward between events. A wage-only account produces a step on payday and a flat line between payments. A flat period with a known opening amount is valid history. Missing opening data is a distinct state. Do not add visual noise, interpolate fake trades or assume zero at the beginning of retained history.
3. Absolute change equals closing minus opening. Percentage change equals absolute change divided by opening times 100 when opening is positive. For a zero opening amount, show only the dollar change. For an unavailable opening, omit both deltas. Round only for display.
4. Group personal ledger movements by their existing semantics. Examples include wages earned, payments received, payments sent and deposits to a corporation. Only show categories present. Put supported but uncategorized movements under “Other activity” with their real signed total. Never manufacture a balancing entry to disguise a missing transaction.
5. The components should sum to the headline change on the same basis. If reliable attribution is unavailable, omit the breakdown and keep confirmed totals. Treat inconsistent reads as a data defect. A chart computed before a new wage and a balance read after it should never produce a visible contradictory total.
6. Bound the response size with the project's existing history patterns. Where buckets are needed, calculate exact totals before sampling and retain the opening and closing values. Use event timestamps and step rendering for cash. Keep existing integer amount semantics through aggregation. Formatting to two decimals is a display decision.

Selecting a range updates the plot, delta, selected control and breakdown together. Retain the current wallet and corporation list during a range load. Cancel or discard older requests if a newer range or guild is selected. Hover, keyboard inspection and touch should expose the timestamp and dollar value where points exist. Always provide a plain-text period summary, even without interacting with the chart.

### 7. What qualifies for “Your corporations”

List corporations in the active guild where the viewer owns shares directly or is the current CEO. Include a CEO who owns no shares. Merge ownership and CEO role into one row per corporation. Ordinary employment is still accessible in the existing Corporations destination. Do not imply share ownership from membership. Do not attribute shares owned by a corporation to its CEO personally.

Read the numerator from the viewer's current whole shares and the denominator from issued shares in that same corporation. Compute the displayed percentage from those values. A founder with 100 of 100 issued shares sees “100 shares”, “100%” and “CEO”. If issued shares are unknown or invalid, omit the percentage while retaining valid share and role information. A real zero stake can show “0 shares”. Sample holdings in the mockup imply 200 shares issued in each sample corporation and are not a proposed change to the 100-share incorporation rule.

Sort CEO roles first, then other stakes by ownership percentage descending, then name with a stable identity tie-break. This puts operational responsibility first and is a proposed display default. Where the list is long, show the first few rows with a “View all” link to a destination that actually exposes the remaining rows. Reuse existing authorized detail routes. If the app has only a directory with selection state, make the link open that corporation there. For a player with no holdings or role, use one quiet line, “You don’t own shares in a corporation yet,” and a Corporations link when enabled. If the guild disables corporations, respect the existing rules for visibility of previously owned stakes.

### 8. Server selection and install flow

For most users the current server is context they set once. Always keep it in a single header control. The menu lists installed servers the signed-in member can access. Put “+ Add server” at the bottom when an install flow is available. Open a separate selection step showing only uninstalled guilds the viewer is authorized to manage under the existing installation policy. Reuse the project's eligibility logic and Discord consent flow. Do not elevate install privileges just because a user can view a wallet.

| Situation | Expected behavior |
| --- | --- |
| One eligible installed server | Select automatically, render Overview directly and show its name in the header. |
| Several installed servers | Prefer an authorized deep-linked server, then the last accessible choice, then a deterministic default. Preserve existing URL conventions. |
| Zero installed, manageable server available | Explain that the player needs an installed server. Offer Add server. Hide account financials. |
| Zero installed, no manageable server | Explain that a server admin can install CorpBot. Avoid an unusable install button. |
| Returned from Discord consent | Refresh membership and installation status. Select the new server only after installation is confirmed. Allow a manual refresh if confirmation is delayed. |
| Previous choice removed or access revoked | Clear inaccessible context, refresh the installed list and apply normal selection rules. Never display the prior guild's balance under another name. |

Regular members can view their own Overview. The install filter is separate from access to already-installed guilds. Preserve guild-scoped admin settings and account/sign-out controls through existing navigation. When a server changes, reset its financial data immediately and scope query caches by session identity, guild and requested range. Closing a menu should return keyboard focus to its trigger.

### 9. Data path and implementation boundaries

Production reads follow React → same-origin Netlify BFF → existing authenticated Pi API → guild-scoped domain/SQLite state. Keep the Pi authoritative. The master spec proposes GET /api/guilds/:guildId/overview. Inspect whether it exists, its actual response and all consumers. Extend it compatibly or reuse existing reads. Prefer one coherent overview read where that avoids multiple Pi round trips. A second range/history read is reasonable if the current summary is shared or historical data is materially heavier.

| Information the UI needs | Authority or derivation |
| --- | --- |
| Active guild and player identity | Authenticated server membership and session. A browser-supplied user ID cannot select another wallet. |
| Metric basis, currency unit, as-of instant | Existing domain convention plus explicit basis for the returned summary. |
| Cash and optional priced holdings | Personal wallet and supported direct positions within the guild. |
| Time series, opening, closing, period and coverage | Ledger or canonical valuation history. Distinguish known zero, partial history and error. |
| Attributed movement totals | Signed posted transactions or trusted portfolio return attribution for that period. |
| Corporation IDs, display names, role, shares and issued counts | Guild-scoped company, CEO and ownership records read without per-row remote calls. |
| Accessible servers and install eligibility | Existing authenticated guild-selection and installation logic. |

These are semantic requirements, not mandated JSON property names. Use shared browser-safe contracts and existing money, ID and timestamp representations. Keep Discord snowflakes as strings. Filter by guild and viewer at the service boundary. Never expose privileged credentials, unrelated shareholder records or raw server-wide ledgers to render a personal overview. Reuse existing session expiration and membership denial paths. Clear private data on sign-out.

Before proposing migrations, prove which required values cannot be obtained from existing records. For the cash release, prefer deriving history on demand from indexed ledger reads. Do not schedule valuation snapshots, introduce a background price simulator, migrate all guilds to cents, add high-frequency polling or create a charting service for this redesign. Use existing refresh/invalidation patterns and refresh on return to the page when stale. A successful Discord wage should appear with the next normal refresh without restarting services.

### 10. Small screens, accessibility and failure behavior

Collapse the columns when both can no longer fit at legible sizes. At phone width use one column in this order: account value and period change, chart and ranges, available cash if distinct, corporations, period breakdown. Keep the server control compact and retain the full name in the menu. Move secondary navigation into the existing responsive menu when necessary. Maintain readable dollar amounts at 390 px and verify 320 px without horizontal page scrolling.

Use a navigation landmark, a main heading, buttons for ranges with a programmatic selected state and links for destinations. Provide visible keyboard focus, meaningful names for avatar/menu controls and signed text for gains and losses. Keep touch targets comfortably spaced even when the underline is thin. Honor reduced-motion settings. Avoid animating numbers through invented values.

During initial fetch use a restrained in-place loading state. A new wallet with a confirmed zero shows $0.00. A new player with one wage sees the real amount and available history. Historical failures can show “History unavailable” and a scoped Retry while the balance remains visible. Holdings failures can show “Couldn’t load your corporations” independently. A failed list is never an empty list. Network failures must not create a player, reset balances or replace stored amounts with zeros. A stale response after sign-out or a guild switch must be ignored.

### 11. Delivery sequence

| Milestone | Implement or inspect | Exit condition |
| --- | --- | --- |
| 1. Trace the existing flow | Locate the signed-in route, header, theme source, route guards, guild picker, wallet reads, company detail destination, ledger event types and running checks. Compare contracts with master SPEC.md. | Cursor names actual files, identifies current gaps and states which headline is truthful on this branch. |
| 2. Establish the personal summary | Reuse existing reads for wallet and direct ownership/CEO roles. Add the smallest necessary scoped query or contract extension. Define open/close/coverage rules and fixture cases. | A real player in a selected guild can be represented without invented prices or cross-guild data. |
| 3. Build the page and picker | Apply the visual hierarchy, wire account and corporation destinations, filter installed servers and reuse eligible installation flow. | One-server login lands directly on a usable, branded Overview. All visible primary controls have real behavior. |
| 4. Connect the history and period breakdown | Integrate real series and deltas, loading/error states and range selection. Reconcile totals and handle sparse histories. | A posted wage visibly changes the correct player's history and summary on refresh. |
| 5. Verify the release | Compare desktop and mobile rendering with the visual target. Run bounded existing checks and targeted regression checks below. | Report what was actually verified, any data-limited presentation and any remaining blocker. |
| Later. Add valued positions | Integrate canonical price/history support when trading ships. Switch label and attribution only when data is sufficient. | The same layout can display the full mockup's portfolio view against authoritative values. |

### 12. Acceptance cases for the implementation agent

| Case | Expected observable result |
| --- | --- |
| First login, one installed guild | Lands directly on that guild. No server-directory landing page. |
| Same user has $100 in guild A and $900 in guild B | Switching A → B shows only $900 and B's corporations. A late response from A cannot overwrite B. |
| Wallet opens at $25 and receives $10 wages and $5 from a player | Ends at $40.00. Change +$15.00 (+60%). Breakdown separates wages and received payment. |
| Opening balance zero, first wage $25 | Current amount and +$25.00 displayed without infinite or misleading percentage. |
| Wallet unchanged for selected period | Flat history and $0.00 change when coverage is known. No fabricated movement. |
| Founder owns 100/100 shares and treasury has $500 | CEO and 100% ownership appear once. Treasury cash is excluded from personal balance. |
| CEO with zero shares, shareholder without membership, member without shares | First two qualify independently. Membership alone does not imply a personal stake. |
| User requests a guild they cannot access | Server rejects the read, client clears protected data and offers an accessible selection. |
| Failed history fetch with valid current wallet | Real wallet remains visible. Recovering history refreshes the affected section. |
| Desktop and phone, long names or very large balances | Key amounts remain readable, rows align, ranges work and page fits the viewport. |
| Public market implemented later | At constant price a cash-for-shares trade preserves total value. A price change affects only eligible directly owned holdings. |

Use existing fixtures or a small local seed for visual comparison. Run relevant repository checks and one low-cost end-to-end smoke through the normal entry points where available. For that smoke, record the starting wallet, perform an allowed wage action in the test guild, refresh, and reconcile the exact change. Do not claim live verification from fixture output. No new paid service or extensive benchmark is needed.

### 13. What Josh should receive from Cursor Plan Mode

Return a concise ordered implementation plan with actual file paths, reuse points, contract changes, data assumptions and a verification step for each milestone. State which parts of the approved image will ship immediately and which depend on market data. Identify the first necessary human action only if there is a real external dependency. Keep the initial delivery centered on one outcome: a player signs in, sees reliable personal finances and ownership in the right server, and can open the corporation they care about.
