# CorpBot by Corp Inc. — Master Product & Implementation Specification

**Status:** Authoritative implementation brief, v1.0  
**Prepared:** 2026-11-16  
**Audience:** Cursor planning and coding agents, and the human project owner  
**Only required input file:** `SPEC.md`  
**Target:** A real, usable v0 spanning Discord, Raspberry Pi 5, SQLite, Cloudflare, and Netlify  
**Local workstation:** Windows, for development only; never production hosting

> **READ THIS FIRST — THE CONTRACT**
>
> This file is both the product specification **and** the instructions for the coding agent. There is no second prompt document and no hidden prerequisite plan. Read the whole document before planning.
>
> **The previous “Phase 0 = scaffolding only” interpretation is obsolete.** The first version must be a genuinely integrated application operating on its intended services after the human performs necessary account setup. It cannot be declared complete merely because it builds locally, renders placeholders, or has a `/ping` command.
>
> **The human is a necessary deployment operator, not an automation failure.** Discord Developer Portal, Netlify project creation, Cloudflare account/domain/policy configuration, secret entry, browser confirmations, physical Pi troubleshooting, and other interactive external actions must be assigned to the human as small, precise homework items. Never assume the agent has completed them or burn tokens trying to simulate them.
>
> **Cursor Plan Mode:** First produce a concrete, dependency-ordered implementation plan from this file and identify the **first human action needed**. Do not write code until the human approves the plan. Once approved, execute the plan in small increments. Keep this file as the controlling contract.

---

## 1. Vision, terminology and product decisions

### 1.1 Product identity

- **Bot/product:** **CorpBot** (capital C and B; not CorporateBot or Corpobot).
- **Publisher:** **Corp Inc.** Staff casually pronounce this “Corp ink.” The joke is the deadpan, oblivious tautology: a corporation apparently named “Corp Incorporated.” Never explain the joke to users inside the product.
- **Voice:** Dry, polished, faintly bureaucratic corporate professionalism, with occasional understated absurdity. Actual financial records and error messages must remain clear and serious.
- **Category:** A Discord-based, fictional economy and corporate simulation. All balances and shares are play money/assets, with no cashout or real-money financial services.
- **Primary social structure:** **Corporations.** Say corporation in commands, the website, and errors. Stored records keep the existing `company` identifiers so current data, receipts, and links stay valid. New corporations issue 1,000 common shares. Corporations incorporated earlier keep the share count they were issued.

### 1.2 One server = one Universe — absolute rule

**Every Discord guild is its own economic Universe.** A single installed CorpBot application serves many guilds, but *nothing financial crosses guild boundaries*. The same Discord user may have an entirely different wallet, jobs, employment roster, companies, settings, share holdings, and transaction history in each guild.

- Discord user ID is global identity **only**, never a global wallet or balance.
- Universe ID is the Discord guild ID, stored as a **string** (Discord snowflakes must not be converted to JavaScript numbers).
- Wallet uniqueness is `(guild_id, discord_user_id)`.
- Every domain operation, account, ledger entry, company, company membership, share holding, and future market object must be scoped to a guild.
- All authorization checks and database foreign keys that cross domain entities must enforce that scope. Guild A identifiers must not be usable to access or modify Guild B.
- Users may choose a Universe in the authenticated web dashboard, but the chosen guild never overrides server-side authorization.
- There is **no cross-guild exchange, consolidation, transfer, marketplace, or shared currency**, including between two guilds that share the same members.

### 1.3 Fundamental interactions

- People can use `/work` independently of company membership.
- `!work` and `!w` prefix commands and the `/work` slash command are important. Bot permissions should be **sufficient**, not minimized for the sake of minimal permissions. Enable needed privileged intents in the Developer Portal when the human creates the application.
- Work gives a **random integer** in the admin-configured inclusive range `[minimum, maximum]`; cooldown is configurable per guild, and `0` disables it.
- People can check their balance and send virtual currency to other users within their Universe.
- Guild admins configure the economy in the **website**, using **Sign in with Discord**. Bot commands can link to configuration but should not become a second full configuration interface.
- People can found and join companies; membership is **many-to-many**. One user may work for multiple companies simultaneously.
- Companies have their **own treasury**, separate from users' wallets. They can receive deposited funds and make authorized payments. Later, companies can schedule compensation from a separately funded payroll/investment reserve.
- At incorporation, the founder is the initial CEO and owns **100 out of 100 whole issued common shares = 100%**. CEO authority, company membership, and shareholder ownership are **separate concepts**.
- **Whole shares only**, forever. Ownership percentages are computed from integer shares and displayed with decimals; the database never stores fractional share units or percentage ownership as authoritative state.
- Eventually, users **and other companies** can own company shares inside the same Universe. Corporate-to-corporate holdings are an intended feature, not a schema afterthought.
- Eventually, companies can IPO and sell shares in a seller-priced, Steam Community Market-like listing system. No complex exchange matching engine is needed initially.
- Shareholder governance, hostile takeovers and asynchronous CEO challenges are planned. Real-time voting dependent on everyone being online is undesirable. The largest shareholder having decisive influence is the initial governance direction, but precise election rules remain undecided. Changing shares must not silently replace the CEO.
- Taxes/governments are optional speculative future features. No mandatory taxation in v0.

### 1.4 What is NOT an excuse to postpone v0

A polished UI shell, a simulated dashboard, a locally working API, or a bot responding only to `/ping` **is not the desired first release**. These are milestones *on the way* to v0. v0 requires the full route from a Discord member and web browser to real Pi-owned state, with human-assisted deployment.

---

## 2. Hard operating constraints and responsibility split

### 2.1 Runtime topology — production

```text
    Discord members                         Web visitors
          │                                      │
          ▼                                      ▼
   Discord Gateway                        Netlify-hosted
          │                             React application
          │                                      │
          │                               same-origin /api/*
          │                                      │
          │                            Netlify Functions (BFF)
          │                           OAuth, sessions, API gateway
          │                                      │
          │                       HTTPS + Cloudflare Access service auth
          │                                      │
          │                             Cloudflare Tunnel
          │                                      │
          ▼                                      ▼
  discord.js bot on Pi 5 ───────► Pi Fastify API / domain services
                                             │
                                        SQLite WAL
                                             │
                                   Pi-local persistent disk
```

**Pi = source of truth.** The Pi is the *only* writer/authority for money, settings, company data, user sessions, shares, and transaction records. Netlify has no independent application database. The bot and Pi API invoke the **same business services**, not duplicate implementations.

**Netlify = browser frontend plus server-side backend-for-frontend (BFF).** Browser code talks to same-origin `/api/*` on Netlify. It never receives the Pi's internal API token or Cloudflare service credentials and never contacts the Pi API directly.

**Cloudflare = secured path to the Pi.** Run `cloudflared` on the Pi. A single selected API hostname tunnels to a Fastify listener on **`127.0.0.1`**. A Cloudflare Access application must require a **Service Auth** policy with a dedicated service token. Netlify Functions hold the Access service credentials and use an independent Pi internal bearer credential. Do not expose the Pi's SSH, database, other bots, OS metrics, LAN, or general ports via Cloudflare. No router port forwarding.

**Windows = development workstation only.** It's fine to run local dev servers or tests temporarily for engineering, but the finished bot, API, database, and tunnel must run on the Pi; web hosting and Functions run on Netlify. Do not install a background Windows service, rely on a permanently running developer PC, or make Windows the persistent source of truth.

### 2.2 The agent CAN do

- Read/write the repository, install dependencies, write and execute code, run local lint/typechecks/builds/tests and bounded smoke checks.
- Use a terminal/CLI, including SSH to the Pi from the Windows workstation. The target is the single line in `deploy/pi-host.local`, which is gitignored. `LOCAL_OPS.md` is the operator runbook and is also gitignored. Attempt direct SSH once before assuming credentials or privilege levels.
- Once authorized and access works, inspect Pi OS/architecture/Node/storage/service configuration; transfer code; build; configure the app/service with the human's permission; run Pi-local API tests; read application logs; install/configure dependencies **without touching unrelated applications**.
- Generate precise commands and settings for the human to use in Discord, Netlify, Cloudflare, GitHub and Pi secrets storage.
- After the human completes setup, verify each integration with a simple, bounded actual test if credentials/connectivity permit.

### 2.3 The agent MUST delegate to the human

| Human-owned task | Agent's responsibility |
|---|---|
| Create/configure Discord application and bot in the Discord Developer Portal | Give an exact portal checklist, required scopes/intents/redirects and identify the **non-secret IDs** needed in config |
| Invite bot into Discord guild(s) and grant needed permissions | Generate the invite URL/formula; ask human to click/approve and confirm that installation succeeded |
| Approve privileged intents, if prompted by Discord | Explain the Message Content setting, needed capabilities, and any platform-imposed review; use slash commands while blocked |
| Create/connect Netlify project and Git repository in account dashboards | Supply repository, package-dir, build, publish, Functions and runtime settings; wait for site URL and status |
| Configure Cloudflare account, domain, DNS, Tunnel published hostname, Access application, Service Auth policy/token | Give small exact dashboard instructions, define expected API hostname and service target; verify from CLI **after** human confirms setup |
| Enter secrets into appropriate local Pi environment files / Netlify runtime env settings | Provide variable names and secure destinations, never request that secrets be pasted into chat or committed to Git |
| Approve OS-level configuration / sudo actions on Pi when needed | Show intended change, avoid touching other bot/services, request approval when required |
| Inspect browser login/consent dialogs and sign in as a real Discord account | Provide a short manual test scenario and interpret the result the human reports |
| Supply a domain if none exists | Explain that Cloudflare's published application route typically requires a Cloudflare-managed domain; do not pretend one is already available |

**Blocking behavior:** Ask for **one focused human homework bundle at the point it is actually needed**. State exactly what screen/action is required and what *non-secret* confirmation to return. Continue independent coding work where useful; otherwise **pause with a specific blocker**. Do not replace missing user actions with elaborate mocks and declare the integration successful.

**Secrets rule:** Bot token, Discord client secret, OAuth session secrets, Cloudflare service token, Pi bearer token, and tunnel credentials are confidential. Never print or echo them. Human may input them directly in secure UI, Pi env file, or masked terminal prompt. No secrets in `.env.example`, source control, logs, screenshots, chat transcript, public JS, or Netlify build output. Don't request a user's password.

### 2.4 Tests and retries must be proportional

The human specifically does **not** want agentic loops that spend excessive time/tokens trying to test inaccessible services.

- Run fast relevant unit/integration tests during coding; run the full suite at major integration points and before declaring a milestone complete.
- A single real manual/CLI smoke test per newly connected external service is enough to establish initial connectivity; add focused tests when genuine failures appear.
- **At most two targeted attempts to diagnose the same external/auth/deployment blocker** before explaining the blocker and requesting human input. Never endlessly rotate possible URLs, config values, credentials, or dashboard assumptions.
- Do not require a full browser automation system, screenshot regression platform, ARM Docker emulation, load test, multi-hour benchmark, or an elaborate simulated cloud deployment. Optional tools are fine when already available and quick; they are **not gates**.
- Avoid heavy dependencies, huge generated fixtures, repeated fresh installs, or long-running validation for negligible risk. If an individual test or setup step is unexpectedly expensive (roughly several minutes), stop, report why, and ask before continuing.
- Never claim “verified Netlify”, “Discord login works”, “Cloudflare protected”, or “deployed on Pi” based on mocks, code inspection, local tests, or documentation alone.
- On failure, capture the decisive error, scope of impact, exact next action, and stop. Do not conceal incomplete deployment behind a green build.

---

## 3. Version zero — exact scope and definition of done

### 3.1 v0 is a **real cross-service vertical slice**, not a scaffold

**Must actually work once the human provides the external setup:**

1. One pnpm/TypeScript monorepo produces a **Pi application** (Discord Gateway bot plus localhost API), a **Netlify application** (React UI plus Functions), and a browser-safe shared contracts package.
2. **Actual Pi 5 runtime:** CorpBot API and Discord Gateway client start under a `systemd` service, recover from restart, store persistent SQLite on the Pi, and do not depend on Windows.
3. **Actual Discord installation:** the human creates the application and installs it into a test server; the bot connects and handles `/work`, `/balance`, `/pay`, `/company` basics and their scoped records. `!work`/`!w` are enabled when the human has configured Message Content access. A small `!status` diagnostic is available when Message Content is on, and it cannot be the only live command.
4. **Actual SQLite:** WAL enabled, foreign keys, migrations, atomic and idempotent virtual-money operations, durable transactions across restarts, guild isolation, and local database backups.
5. **Actual Netlify deployment:** real public UI and live server-side Functions, not solely a static landing page or local preview.
6. **Actual Cloudflare path:** Netlify Functions communicate with the Pi API through Cloudflare Tunnel + Access using server-side credentials. The public-facing API origin rejects requests lacking authorized Cloudflare Access credentials.
7. **Actual Discord OAuth:** the human signs into the deployed site with Discord, receives a secure browser session, can select a guild with CorpBot installed, and sees their own guild-scoped data. Guild admins can edit and save work settings.
8. **Actually shared state:** after an admin changes min/max payout or cooldown in Netlify, `/work` on Discord reflects the new settings without restarting the bot. A user earning money on Discord sees the correct balance on the website, and paying another user updates the ledger.
9. **Basic actual companies:** a member can found a company, view it, join/leave other companies, and make at least one authorized treasury deposit/payment. Founder has 100/100 whole founder shares and initial CEO role stored separately.
10. **Basic responsive visual identity:** the deployed website looks decisively Robinhood-inspired, with the exact palette in §8 and working pages rather than generic placeholder admin UI.

### 3.2 Minimum v0 commands / user experience

| Discord command | Alternative | Required v0 behavior |
|---|---|---|
| `/work` | `!work`, `!w` | Mint a random integer in configured inclusive payout range; enforce per-guild/user cooldown; share service implementation across interfaces |
| `/balance` | `/bal`, `!balance`, `!bal` | Show the caller's wallet in this guild. Prefix `!balance` and `!bal` may take one optional `@user` and then show that member's balance |
| `/pay` | — | Pay a member or a corporation in this server. `amount` is required. Choose one recipient, `user` or `corporation`. Omit `from`, or choose -- My Account --, to pay from your wallet, or set `from` to a treasury you currently control as chief executive. Every payment confirms in private, then posts a public receipt. Optional memo |
| `/corporation create` | — | Incorporate, with a confirm step. Founder becomes chief executive, receives 1,000 common shares, and can pay a filing fee and opening deposit |
| `/corporation info` | — | Show the profile, chief executive, members, treasury, and founder holdings |
| `/corporation join` | — | Join a corporation, allowing concurrent membership in others |
| `/corporation leave` | — | Leave one corporation without affecting others; the chief executive cannot leave |
| `/corporation members` | — | List members with pagination |
| `/setup` | `!setup` | Link to real web configuration; no second admin-settings command system |
| `/cargo start` | — | Optional per-server cargo voyage. Registered per guild, not globally. |
| `/cargo finish` | — | Open the private cargo voyage panel. |
| `!status` | — | Small live diagnostic helpful for setup. No slash counterpart |
| `!help` | — | Tell the member to type `/` to see the available commands. No slash counterpart. Also works in direct messages |

**Prefix expectations:** The `!` parser is limited to explicit supported commands, ignores bots, and uses the same authorization/transaction service. Supported prefix commands are `!work`, `!w`, `!balance`, `!bal` (optional single `@user`), `!setup`, `!status`, and `!help`. Commands that need required arguments stay slash-only. `!help` has no slash counterpart. Slash `/bal` is retired; `/balance` is the registered balance command. Do not request a slash command name that conflicts with Discord's rules.

**Guild settings (live, admin editable on web):** `work_enabled`, `work_min`, `work_max`, `work_cooldown_seconds`, `transfers_enabled`, `companies_enabled`, `currency_name`, `currency_symbol` (and possibly a short per-guild display label). Reasonable seed defaults: **Credits**, **CR**, min **10**, max **25**, cooldown **3600 seconds**. These are defaults only. Validate bounds, inclusive ranges, zero cooldown, and updates. Do not implement twenty speculative configuration forms with no functional use.

**Onboarding must support both directions:**

- **Web first:** visit site → Discord sign-in → choose manageable server → invite bot if not installed → refresh after human install → configure.
- **Discord first:** human invites bot → guild marked `pending_setup` with safe defaults → admin visits website → signs in → selects guild → configures.

Guild reinstallation must **not** reset existing accounts, balances, ownership, or settings. Removal should disable active bot operations but not erase historical financial records automatically.

**Company policy v0:** Open/free company founding and open joining by default, subject to a guild-level company enable switch. A member may work for zero or many companies. Basic CEO treasury pay authorization is sufficient for v0; officers, compensation contracts, job shifts, approvals, dividends, mergers, and company fees can wait. No hidden initial money gift to the treasury.

### 3.3 Two-tier acceptance: code-ready vs live-verified

**Code-ready** (agent can prove unassisted): monorepo installs/builds, local contracts, DB tests, API authorization tests, bounded functional simulations, UI builds, Discord handlers mocked, required config/env names documented, deployment artifacts are present.

**Live-verified** (requires human-managed accounts, real Pi/URLs/secrets, and a real browser/Discord): Pi service active; bot online in guild; live commands; Netlify UI live; Cloudflare Access path live; OAuth login; persisted settings affect bot; balance change appears on website; Pi service restarts without data loss. The agent must distinguish these two states in its final handoff. It may not mark v0 complete until both are achieved, or clearly say **“v0 blocked pending human actions”** with the remaining checklist.

**Two-guild isolation:** Test with two real guilds if the human can readily add the bot to two guilds; otherwise DB/service-level two-guild automated tests are mandatory, and real two-guild validation remains a short optional human confirmation. Do not require the human to create a second Discord server just to make testing possible.

---

## 4. Milestones and human handoff sequence

The following are **execution stages toward the same v0**, not a license to stop after Stage 1. If the human has not yet performed a required external action, complete the independent code and provide the homework. Subsequent stages resume when the human returns.

| Stage | Agent-owned work | Human action when relevant | Proof / exit condition |
|---|---|---|---|
| **A. Repo / contracts** | Monorepo, dependencies, contracts, schema and migrations, root scripts, tests | None | Install, typecheck, tests, build work locally |
| **B. Pi + Discord** | Bot/API, money and companies, session persistence, systemd/unit/deploy instructions; SSH inspect/deploy with approval | **Create Discord app**, enable necessary intents, supply app ID via non-secret config; put bot token securely on Pi; invite to test guild | Bot online on Pi; `/work` writes Pi SQLite; restart persists balance |
| **C. Netlify frontend & BFF** | Real React dashboard, API/auth handlers, Netlify config | **Create/link Netlify project** and communicate deployed URL; populate server-side env vars | Site and Functions load publicly; browser only calls same-origin API |
| **D. Cloudflare private connection** | Pi localhost API; `cloudflared` installation/service on Pi if authorized; BFF service-client wiring | **Configure domain, tunnel, Access app/service token** in Cloudflare dashboard; enter secrets securely into Netlify and Pi | BFF-to-Pi test works; direct unauthenticated API request is blocked |
| **E. OAuth / administration / finish** | OAuth callback, session store, guild picker, permission checks, work settings, balance/company data UI, polish | **Register exact Discord callback URL**, manually complete Discord sign-in and settings workflow | End-to-end browser → Netlify → Access → Pi → DB → Discord behavior verified |
| **F. Release handoff** | Concise status report, backup/restore guidance, service restart diagnostics, small operational docs | Confirm final live user flow; choose backup destination | No silent blockers; explicitly distinguish verified from pending |

**Stages can overlap sensibly.** For example, code BFF and OAuth before the human finishes domain setup, using local test doubles to validate contracts, but do not claim cloud integration works yet. Never make an unconfigured external account the subject of repeated automated retries.

### 4.1 Human homework: Discord application

When reached, give the human this targeted checklist (with any UI labels checked against the portal at the time):

1. Go to **https://discord.com/developers/applications**, create a new application named **CorpBot** and create/configure its bot.
2. Record the **Application (Client) ID** — this is non-secret. Keep **Bot Token** and **Client Secret** secret.
3. Enable **Message Content Intent** for `!work` / `!w` and **Server Members Intent** (`GUILD_MEMBERS`) for guild member discovery. These are app-level privileged intents, different from server permission bits. Apps under Discord's current privileged-intent review threshold (10,000 unique users who can see the app) can toggle them in the Developer Portal. Above that threshold, Discord review is required; treat a missing approval as a real external blocker. Slash commands can still operate if Message Content is unavailable. If Server Members Intent is unavailable, discovery falls back to Discord username/nickname search.
4. Configure guild install with `bot` and `applications.commands` scopes, granting the needed guild permissions. **Broad permissions are acceptable** for this project; don't deliberately degrade features to save permission bits.
5. Human installs CorpBot in their test Discord server. If OAuth callback URI is not known yet, leave that step until the Netlify URL exists. Later add the exact `https://<netlify-site>/api/auth/discord/callback` URI or whichever final callback path the implementation uses; URI must match precisely.
6. Human places the token/secret in the designated secure locations; they do not paste them into an agent message.

**Confirmation to request:** “The Discord application exists; here is the Application ID; it is installed in my test guild; intents enabled [yes/no].” A guild ID is optional if a bot-side guild list can discover it. No access token in the reply.

### 4.2 Human homework: Netlify project

When code/build is ready, give a small UI checklist:

1. Connect the Git repository through the **Netlify dashboard**, selecting the site under **`apps/web`**. If no remote exists, ask the human whether to create/connect one; do not assume an existing GitHub remote.
2. **Base directory:** repo root (leave unset). **Package directory:** `apps/web`. Use repo-root-relative `netlify.toml` paths and the configured workspace build command/publish directory. Ensure Netlify Functions are deployed from `apps/web/netlify/functions`.
3. Use a Node runtime compatible with Netlify Functions; the default implementation target is Node **24** (see §5). Do not force a runtime that Netlify cannot actually execute.
4. Share the deployed **site URL** (not credentials). Enter configured **Function-runtime** secrets through Netlify's UI, with appropriate scopes: `PI_API_BASE_URL`, `PI_INTERNAL_API_TOKEN`, `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET`, Discord OAuth client credentials, session-signing keys as chosen, and exact public origin. Avoid placing runtime secrets solely in `netlify.toml` or public `VITE_*` variables.
5. If settings differ from current Netlify UI, ask the human to locate the matching named field; the agent should not invent dashboard steps or claim click-through completion.

**Confirmation:** Netlify site URL and whether first build passed. If it fails, ask for the relevant error excerpt, not a secret-filled full environment dump.

### 4.3 Human homework: Cloudflare Tunnel + Access

1. Confirm the human has a **domain managed by Cloudflare** suitable for an API hostname. If not, stop and ask about acquiring/adding a domain instead of manufacturing a fake public hostname.
2. In Cloudflare dashboard, create a named **Tunnel** for CorpBot and a published application route for a dedicated host (e.g. `api.<their-domain>`), targeting **`http://127.0.0.1:8787`** on the Pi. The agent may install/configure `cloudflared` on the Pi when the human provides the tunnel's installation credential securely.
3. Create a Cloudflare **Access application** protecting that hostname with a **Service Auth** policy; create a dedicated **service token** for Netlify Functions, and make that token the explicitly allowed service identity. Ensure there is no permissive Allow/Bypass policy on the API hostname. Use strict service-token authentication when supported.
4. Human enters service client ID/secret into **Netlify Functions' environment**, not browser vars. The Pi has its own independent `PI_INTERNAL_API_TOKEN`; the Netlify BFF uses it inside the tunnel as a second credential.
5. The agent then performs a short test: BFF call to a known allowlisted Pi endpoint succeeds; an unauthorized request to the public API hostname is rejected without exposing Pi details.

**Confirmation:** Cloudflare hostname, tunnel status (connected/not connected), Access app/policy status. Never request service token secrets in chat.

### 4.4 Human homework: Pi approval and secrets

The supported SSH entrypoint from Windows is the single line in `deploy/pi-host.local` (gitignored). `LOCAL_OPS.md` records the same command. The human has a batch file that uses it; the agent can use the command directly. Do not write the hostname into `README.md` or any other tracked file. First inspect OS/arch, Node availability, disk location, existing CorpBot installation (if any), and service conflicts; **do not assume root/sudo, SSD, static IP, or an unused port**. Suggest port `8787` unless occupied; adapt only after checking and documenting the change.

- Recommend installing CorpBot under `/opt/corpbot` (or a similarly clear separate app directory), environment under `/etc/corpbot/corpbot.env` with restrictive permissions, and SQLite data outside the code checkout under `/var/lib/corpbot/`. Pick an ownership model with the human; a dedicated low-privilege service account is ideal if straightforward.
- **Do not disrupt the existing Discord AI bot, face-landmarker, Python environments, other systemd units, or existing data.** Never run broad kill commands, change system Node globally in a way that breaks existing services, or alter unrelated network settings. If dependencies conflict, isolate CorpBot.
- Generate a `systemd` unit that restarts after crash and boots with the machine; add a bounded stop timeout, disk path permissions, sensible logs and basic resource limits. CPU contention may slow commands; correctness matters more than latency.
- For installs or service changes requiring `sudo`, explain them and ask for the user's approval/access rather than guessing a password.
- The human sets credentials on Pi securely. The agent should generate the right variables and blank placeholders but cannot see/print actual secrets.
- Store database on Pi local storage, ideally an SSD but not a prerequisite if unavailable. The system must use correct backup practices even with WAL.

---

## 5. Engineering architecture and concrete stack

### 5.1 Single monorepo

Use **pnpm workspaces**, strict TypeScript, ESM-compatible builds, a committed lockfile, and a Node version verified across **Windows dev / Pi ARM64 / Netlify Functions**. Prefer **Node 24 LTS**, which is supported by Netlify Functions and typically practical on Pi OS; only change this after checking actual compatibility rather than chasing the newest release. Do not pin exotic versions merely because they are newest. Keep dependency versions reasonably compatible and reproducible.

```text
corpbot/
├── SPEC.md                  # THIS sole agent input / controlling contract
├── README.md                # public page: product, live site, layout. No hostnames.
├── LOCAL_OPS.md             # gitignored operator runbook. Never commit.
├── package.json
├── pnpm-workspace.yaml
├── pnpm-lock.yaml
├── tsconfig.base.json
├── .gitignore
├── .env.example             # names/placeholders, never actual secrets
├── apps/
│   ├── pi/                  # one deployable Node app on Raspberry Pi
│   │   ├── package.json
│   │   ├── src/
│   │   │   ├── main.ts
│   │   │   ├── config/
│   │   │   ├── api/          # Fastify, internal routes/auth
│   │   │   ├── bot/          # discord.js, command adapters, registration
│   │   │   ├── db/           # connection, WAL, migrations, backups
│   │   │   ├── domains/
│   │   │   │   ├── economy/
│   │   │   │   ├── companies/
│   │   │   │   └── universes/
│   │   │   ├── auth/         # durable sessions, Discord permission lookup
│   │   │   └── jobs/         # reserved for M2 only
│   │   └── migrations/
│   └── web/                 # one Netlify project (SPA + BFF)
│       ├── package.json
│       ├── netlify.toml
│       ├── netlify/functions/
│       ├── src/
│       │   ├── routes/
│       │   ├── components/
│       │   ├── layouts/
│       │   ├── styles/
│       │   ├── auth/
│       │   └── lib/
│       └── public/
└── packages/
    └── shared/              # browser-safe contracts/types/Zod schemas
        ├── package.json
        └── src/
```

The agent may add normal generated configuration/scripts/tests/docs, but must **not require a second user-supplied planning document**. Package boundaries are architectural, not rigid about every filename. Keep the root README compact. The bot and Pi API can share one Node process and one deployment for v0, with separate modules and a single DB owner; split processes only if a real need arises.

### 5.2 Preferred libraries

| Concern | Starting choice | Rationale / constraint |
|---|---|---|
| Pi bot | `discord.js` | Standard Gateway/interactions and prefix event adapter |
| Pi HTTP | `Fastify` | Lean, typed routes, easy `inject` tests |
| Database | SQLite + `better-sqlite3` + `Drizzle ORM`/migrations | Well-understood atomic local transactions; verify Linux ARM64 binary support once on Pi |
| Contracts | `Zod` | Shared validation types without browser importing server implementations |
| Frontend | `React`, `Vite`, `TypeScript` | Netlify-friendly SPA |
| Styling | `Tailwind CSS v4`, `shadcn/ui`/Radix primitives, `lucide-react` | Exact custom dark visual language; use components as primitives, not a default admin theme |
| Font | Self-hosted Geist Variable or Inter | Good typographic hierarchy and tabular figures |
| Routing | React Router (compatible version) | `/`, auth, Universe, wallet, companies, settings |
| Tests | `Vitest` + optional limited UI smoke testing | Focus on logic and security boundaries; no mandatory screenshot system |
| Logging/process | Fastify/Pino + `systemd` | Observability, crash recovery, boot lifecycle |

Motion for React and TradingView Lightweight Charts are **future optional additions**. Use actual recorded money/time-series data for financial history; do not fabricate portfolio performance as user data. Chart components should fit the future design, but early v0 can use a real recent-activity feed and an empty chart state. If a chart is actually necessary, choose a lightweight renderer and ensure its licensing/attribution.

### 5.3 Pi API ↔ Netlify BFF contracts

- Browser fetches only relative, same-origin `/api/*` endpoints.
- Netlify Functions are **not** a generic open proxy. Route/method allowlists limit what forwards to Pi.
- Netlify BFF adds `CF-Access-Client-Id` and `CF-Access-Client-Secret` to outbound HTTPS requests, plus `Authorization: Bearer <PI_INTERNAL_API_TOKEN>` to Pi endpoints.
- Pi API binds to `127.0.0.1` and authenticates every protected `/v1/*` internal route with the independent bearer token using constant-time comparison; limit log visibility and disable permissive CORS.
- Netlify's public routes enforce session, input, guild and CSRF/origin rules where applicable; **Pi independently enforces the final authorization**, never trusts browser identity/role flags supplied by the caller.
- Basic health endpoint(s) on the Pi may be localhost-accessible without a bearer token, but never reveal secrets, version-controlled env, or private paths. BFF public health/status should expose only minimal safe information.
- Short, explicit request timeouts and request size bounds. Pi unavailable → clear UI error and 503; no browser fallback that silently writes elsewhere.
- If Cloudflare Access rejects a request, do not retry blindly with different headers. Check policy and service-token configuration with the human.
- Use safe HTTP status mappings: 401 unauthenticated, 403 unauthorized, 404 not found/not accessible, 409 conflict/cooldown/duplicate mismatch, 422 invalid inputs, 503 upstream unavailable.

### 5.4 Discord OAuth and session design — v0 fully functional

- **Discord OAuth2 Authorization Code + PKCE + `state`**, scopes `identify` and `guilds` for profile/guild picker. No implicit grant.
- Flow begins and finishes in Netlify Functions; register the exact callback URL in the human-created Discord application. Handle `state` matching, nonce expiry, PKCE verifier, same-origin redirects, callback failures, secure OAuth token exchange.
- Exchange the authorization code server-side; query Discord's user identity. Create a cryptographically random opaque session token and store **only a hash** on the Pi with Discord user ID, issued/expires times, revocation and minimal identity cache. Browser receives only `HttpOnly; Secure; SameSite=Lax` cookie (and CSRF protection for mutations). Do not store Discord access tokens in localStorage or expose secrets in the client bundle.
- Prefer avoiding long-term OAuth token persistence when possible. If guild list is fetched during login only, establish a safe refresh/revalidation strategy for guild permissions; do not confuse an old guild list with live authorization.
- User session `/api/me`, logout/revocation and expiry must actually work. Server-side permission checks apply to each request.
- Guild administrator = owner or currently has Discord `Manage Guild` / `Administrator` permission **and** CorpBot is installed in that guild. For sensitive settings updates, revalidate effective permission with trusted Discord server-side data (prefer bot-side current guild member/permission lookup; include required intent if applicable). If Discord cannot confirm, fail closed. Do not trust an admin bit from browser input or from stale session metadata.
- Company treasury authorization is separate: CEO or later explicit officer permissions. Being a guild admin does not automatically create virtual funds.
- No fake signed-in person, imaginary wallet, hardcoded credentials, production “dev user”, or bypass that treats everyone as admin.

### 5.5 Database integrity and recovery

- **One local SQLite DB file on the Pi.** WAL mode. On each new connection, enforce/verify `PRAGMA journal_mode=WAL`, `foreign_keys=ON`, `busy_timeout` around **5000ms**, and `synchronous=FULL` for durability. Document consequences of WAL and checkpoints. Network filesystems are not supported storage for this DB.
- Use **transactionally correct** money: whole, finite safe integers, bounded to an explicit max (e.g. `Number.MAX_SAFE_INTEGER` or smaller), always validated before writes. No floating point stored monetary amounts, no negative personal/treasury balances.
- **Double-entry, append-only ledger:** every economic event posts signed deltas across scoped accounts that sum to zero. System mint and future sink accounts explicitly account for newly created/destroyed play currency. Cached balances must reconcile to ledger entries.
- **Atomic and idempotent:** request keys unique within guild (Discord interaction IDs or trusted unique command/request IDs). Reusing a key with the same payload returns the original outcome; different payload is a conflict. Execute whole transfer, work award + cooldown, company founding, deposit and payout under one appropriate write transaction (`BEGIN IMMEDIATE` or equivalent). Partial write must roll back.
- SQLite is one-writer-at-a-time; keep work short, no Discord HTTP calls or network waits while holding DB write transactions. Temporary contention must fail gracefully after bounded timeout, never duplicate currency.
- Schema migrations are versioned/committed. Back up before risky upgrades and use a consistent SQLite online backup API (not just copying the `.sqlite` file while WAL is active). Restore instructions and backup rotation must be documented. Local backups are useful; off-Pi backup storage needs the human to select/provide a target and cannot be assumed.
- Persist actual DB under `/var/lib/corpbot/` or equivalent on Pi, not under tracked source and never on Netlify or Windows. If a Pi SSD is present, prefer it, otherwise proceed on available local storage and note reliability tradeoff.
- Use UTC timestamps; clearly specify event time, cooldown eligibility and next work time.
- System restarts and Discord reconnects must preserve balances, cooldowns, memberships, settings and idempotency receipts.

### 5.6 Minimum schema and constraints

The agent may refine names, but every invariant below must survive. Define actual keys, FK constraints, unique indexes and status semantics in code. **A single database covering multiple guilds** is preferred over a file per guild.

| Entity | Key invariant / purpose |
|---|---|
| `discord_users` | Global non-economic identity cache keyed by user snowflake; no global balance |
| `guilds` | Discord guild ID PK; setup state, installed/removed dates, status; reconnect idempotent |
| `guild_settings` | Per-guild work bounds/cooldown, display currency, features; validated, audit changes |
| `universe_members` | Composite `(guild_id,user_id)` member anchor for same-guild FKs |
| `accounts` | `(guild_id, id)` scoped identity; kinds `user_wallet`, `company_treasury`, `company_payroll_reserve` (reserved), `system_issuance`, `system_sink`; typed owners (user/company/system) |
| `ledger_transactions` | Guild-scoped idempotency key/hash, actor, operation type, timestamp, context; immutable |
| `ledger_entries` | Scope-consistent account/transaction IDs and nonzero integer signed delta; immutable; reconcile sum zero |
| `work_cooldowns` | `(guild_id,user_id)` and next-eligible time; updated with award |
| `companies` | Guild ID, unique normalized name per guild, founder, CEO, status, private/public reserved listing status; company is sole organization type |
| `company_memberships` | Guild + company + user; many-to-many, join/leave history and only one active relationship per pair |
| `company_share_classes` | Initially one `common` class, 100 issued whole shares, optional authorized max reserved |
| `share_holdings` | Guild + company/share class + holder typed `user`/`company`; integer count; same-guild corporate holder supported structurally; founder initially 100 |
| `audit_events` | Who/what/when for settings/company/permission-sensitive changes; redact secrets |
| `web_sessions` | Hash of opaque session token, user, expiration/revocation; live in v0 |
| `operation_receipts` | Optional generic idempotency receipts for non-ledger company creation/membership; never duplicate on retries |

**Important relational details:** Prefer composite foreign keys `(guild_id, entity_id)` to avoid cross-guild joins. Use typed owner/holder columns and constraints if that makes FK enforcement more reliable than an unconstrained polymorphic ID. Nonnegative balance checks for ordinary accounts; allow controlled negative balance only for system issuance/sink accounts where double-entry bookkeeping requires it. All share holdings nonnegative integers; no company directly owns its own shares. Founder/CEO IDs reference real members in that Universe. Company name uniqueness is per-guild, normalized consistently. Founder 100 issued shares must sum to exactly 100. Later company-on-company holdings must not require fictitious Discord accounts.

**Governance caveat:** In v0 share holdings are recorded and viewable, not transferable; the founder retains all shares, so postponed governance rules don't create an unresolved control dispute. If later transfers are introduced, majority ownership authority and CEO succession need an explicit proposal and human decision, not an automatic invented rule.

---

## 6. Business rules and API surface

### 6.1 Wallets and `/work`

- On first valid economic interaction, ensure `(guild_id, user_id)` membership and wallet exist once. Guild joining or reinstall must not create duplicate assets.
- Work uses validated admin-selected inclusive integers. A successful award is one ledger event with system issuance balancing entry; it atomically sets the next work timestamp if cooldown > 0.
- The command's response reports actual award and updated balance (optionally next eligibility). A blocked attempt reports remaining cooldown. It must not mint again because of a Discord retry, duplicate delivery, or concurrency.
- `0` cooldown = no wait. A user in Guild A can work while on cooldown in Guild B; no shared state.
- Transfers are strictly same-guild, positive integer, sufficient funds, destination distinct from source (unless explicitly allowed as harmless no-op; default reject), and atomic. Report a receipt or safe error. Disallow bot/system account misuse.

### 6.2 Companies

- Any member may found a corporation while guild settings permit it. Validate reasonable name length, normalization, reserved names and per-guild uniqueness. The stored record is still a company. A new corporation starts with a treasury of the founder's opening deposit (zero when they deposit nothing), the founder as chief executive and first active member, and the founder's **1,000 common shares**. Corporations incorporated before this change keep their existing issued shares. A configured filing fee is paid to the sink. No money is created.
- Members can join multiple open companies. Leave/rejoin retains history and doesn't duplicate active membership. Prevent leaving when doing so would orphan CEO control; offer a later leadership transfer workflow rather than silently appointing someone.
- Direct payments use `/pay`. Every route confirms in private, then posts a public receipt. Wallet-to-wallet stays `transfer`, wallet-to-treasury stays `company_deposit`, and treasury-to-wallet stays `company_pay`. Treasury-to-treasury posts `treasury_transfer` and does not change personal cash breakdowns. Record the actor, both account ids, and an optional memo. `transfersEnabled` applies to every route and is checked again when a payment is confirmed. The opening deposit on `/corporation create` stays part of incorporation.
- A guild admin can toggle company creation availability, but this must not erase existing companies or company funds.
- Future company payroll reserve is independently funded and will be used for scheduled payments; it is **not** an interest-bearing investment account unless a separately designed simulation explicitly adds that behavior.

### 6.3 API design (suggested semantics; preserve contracts over exact names)

Browser-exposed Netlify Function routes, all same-origin:

```text
GET  /api/health                        minimal gateway/upstream state
GET  /api/auth/discord/start            initiate Discord login
GET  /api/auth/discord/callback         OAuth callback (human-registered URI)
POST /api/auth/logout                   revoke session
GET  /api/me                            signed-in identity
GET  /api/guilds                        current user's available Universes
GET  /api/guilds/:guildId/overview      real wallet & basic summary
GET  /api/guilds/:guildId/settings      authorized configuration
PATCH /api/guilds/:guildId/settings     admin-only, validated & audited
GET  /api/guilds/:guildId/companies     real companies/memberships
GET  /api/guilds/:guildId/companies/:id real company details
GET  /api/guilds/:guildId/transactions  scoped wallet history, paginated
```

Pi-only internal equivalents live under `/v1/` (plus small localhost health/readiness). For any eventual web money mutation or company action, reuse the same domain functions as Discord. v0 does not require a browser-based `/work` button; Discord remains the earning entry point. A web company-list and real settings save are required.

Use Zod validation at boundaries, standard JSON error shape with safe codes, and strict route/method allowlists in BFF. CSRF and origin controls on mutating browser requests. Expose only data the current verified user is authorized to view.

### 6.4 Economy and company read models

- Wallet screen: actual balance, current Universe, currency, small recent activity list, clear empty state, no made-up account performance.
- Companies screen: actual companies in the Universe, membership/CEO indicators, incorporated company detail with treasury and founder ownership. Creation/join can be Discord-first in v0 as long as web renders the real persisted results.
- Settings: authenticated/admin-only, real form for work settings that saves to Pi-owned DB and immediately changes subsequent `/work` responses. Validate min <= max and cooldown bounds client + server.
- Universe selector: real installed/accessible guild list. Make currently selected guild conspicuous and avoid cross-guild data leaking through stale fetches or shared component state.

---

## 7. Security, operational correctness and permissions

### 7.1 Trust boundaries and secrets

- Public browser is untrusted; its code must contain no credentials and may only call the Netlify BFF.
- BFF is a constrained HTTPS caller; Cloudflare Access requires a service identity and Pi requires an additional bearer token.
- Pi is the authoritative permission/ledger enforcement layer; it verifies session and current guild/company authority before sensitive operations.
- SSH remains restricted to normal Pi access; never expose SSH through the tunnel as part of this project.
- Use `HttpOnly`, `Secure`, `SameSite` cookies, CSRF/origin checks, OAuth state+PKCE and exact redirects. No broad wildcard CORS, wildcard BFF path proxy, open mutation routes, or debug routes that grant admin access.
- Separate `.env.example` **names** by destination: Pi-only secrets, Netlify Function-only secrets, public frontend env. Keep real `.env`, Pi secrets, `.sqlite`, WAL sidecars, backups and generated secrets out of Git.
- Consider token rotation and user logouts. If API/cloud link fails, fail closed; no silent local fallback with a second persistent database.

### 7.2 Guild installation and admin permissions

- Bot can ask for the server permissions it needs; do not build around minimizing invite permissions. Confirm Discord's current install and privileged intent requirements; human can grant these.
- Determine current guild admin authorization using trusted Discord data: owner, `Administrator`, `Manage Guild`. Do not confuse a Discord OAuth login with authorization to alter every installed guild. Recheck critical operations; revoke access when role changes or a guild is removed.
- Company CEO authorization does not equal guild administrator authorization; one does not automatically imply the other.
- Guild commands and money movement stay in the server. Direct messages deliver personal notifications (job offers and their outcomes) plus a link to the same notification on the website. A DM must not create a wallet by itself; failed DM delivery leaves the notification available on the website. The ledger remains authoritative if a Discord message cannot be updated.
- When bot loses access to a guild, preserve state securely and handle `guildDelete`/rejoin without deletion.

### 7.3 Pi lifecycle and recovery

- Start order: validated config, open and verify SQLite, migrate safely, load domain services, start HTTP listener, start bot Gateway; expose readiness reflecting actual state.
- On SIGTERM, stop accepting requests, disconnect Gateway, finish/rollback pending transactions, close DB cleanly; restart from systemd if unexpectedly terminated.
- Use resource budgeting appropriate to a Pi 5 also doing AI-related work. Prefer correct transactions and bounded queues over aggressively optimized speed.
- Protect against full disk, inaccessible DB, missing env and Discord outage with clear application errors and readable sanitized logs.
- Add a realistic on-Pi backup operation and simple restore procedure. Do not require a remote backup service until the human chooses it.

---

## 8. Frontend: strong Robinhood inspiration **starting with v0**

The owner strongly prefers Robinhood's visual design and wants CorpBot to feel much closer to that **specific premium consumer finance aesthetic** than to a typical Discord admin panel. Recreate the **design language** of black canvas, enormous white financial typography, vivid gain/loss accents, restrained hairline dividers, generous spacing, confident pill buttons, simple dense-yet-readable price/activity rows, and mobile-first financial navigation. Retain original CorpBot brand identity, artwork, layouts and copy rather than reproducing proprietary assets or logos.

### 8.1 Mandatory palette

| Use | Exact value | Rule |
|---|---|---|
| Main background | **`#000000`** | True black, default on landing and authenticated app |
| Primary text | **`#FFFFFF`** | White main text and important numerals |
| Positive/action/gain | **`#A8F07A`** | CorpBot equivalent of Robinhood positive green; primary accent and positive deltas |
| Negative/warning/down | **`#FF8665`** | CorpBot equivalent of Robinhood orange/coral loss/caution; do not substitute harsh pure red |
| Surface | `#101112` | Only where cards/menus/panels require separation |
| Elevated surface | `#1B1D1F` | Dialogs/popovers, restrained |
| Divider/border | `#292C2E` | Hairlines over thick default outlines |
| Secondary text | `#A6ACAF` | Quiet metadata and less important labels |

Define tokens once in CSS/Tailwind and reuse consistently. Favor white-on-black and typography over boxes and heavy shadows. Use strong contrast for controls and keyboard focus, and icons/text alongside color for change direction.

### 8.2 Design direction and concrete v0 pages

**Marketing landing (`/`):** Black edge-to-edge editorial layout, oversized headline (“Your server, incorporated.” is an appropriate example), dry Corp Inc. copy, functioning **Sign in with Discord** and **Add to Discord** entry points when configured, mobile-responsive nav, no fake user account balances. Show genuine product positioning and how to enter. Avoid explaining “Corp ink.”

**Authenticated app shell (`/app`, `/app/:guildId/...`):** Top navigation, prominent Universe selector, simple profile menu, clear active route, mobile bottom navigation, gorgeous typography, consistent spacing and tablet layout. No cartoonish gradients, dashboard template clutter, excessive cards or generic Discord blurple everywhere.

**Overview:** Oversized actual balance in white, currency/unit, positive green for actual positive changes only, coral for actual negative changes only, real recent transactions; empty states if no data. A chart frame can be present with an honest empty state until a real time series exists.

**Companies:** Company list and detail surfaces with corporate treasury, membership information and founder share holdings. Make them visually aligned with eventual Robinhood stock detail screens, but display only existing real data.

**Settings:** Real admin-controlled work min/max/cooldown, feature toggles and currency label. Present forms like a polished consumer finance app, not an enterprise SaaS settings matrix. Clear loading, validation, saved/error states.

**Authentication/install:** Discord sign-in, loading, unauthorized/no manageable servers, bot-not-installed, pending setup and unavailable Pi states are all coherent and branded. Show meaningful next actions.

**Design quality bar:** A user seeing the first deployed web version should immediately recognize the visual direction and believe it can evolve into a Robinhood-style market app without a frontend rewrite. The design must be established during the initial implementation, not postponed to IPO/market features.

**Discord identity:** Users never need to see, copy, or manually enter raw Discord user IDs, and they are never instructed to interact with Discord IDs. Identifiers stay internal for authorization, persistence, and identity resolution. The Dashboard shows display names and `@username`.

### 8.3 Components and future continuity

Implement a small consistent set: wordmark/monogram; pill button; navigation; Universe picker; monetary value with tabular digits; Delta indicator; financial list row; section header; chart placeholder/empty state; modal/dialog; form input; skeleton/loading; contextual error; mobile tabs. `shadcn/ui` primitives are building blocks; restyle them rather than accepting default aesthetics.

Later add interactive actual-data balance charts, company stock detail, price changes, time-range selectors, order listings, holdings and portfolio charts using the same tokens. Evaluate Lightweight Charts then and retain required attribution where applicable. Do not buy, scrape, or embed proprietary Robinhood design assets.

**Visual verification:** A human-friendly check at desktop ~1440px and mobile ~390px is sufficient. Agent may use a local preview or screenshot **if readily available**. Otherwise ask the human to open the URL and report obvious layout issues. Do not require complex Playwright infrastructure or iterate on visual perfection before the real data path works.

---

## 9. Future roadmap — design for it, do not implement it now

### M1.5 / M2: payroll and corporate finance

- Scheduled employee pay from treasury or a separately funded **payroll reserve** (“investment account” in the owner's early terminology). Deposit/release flows; employees can work for multiple companies; company-specific agreements and schedules.
- Persisted job scheduler with idempotent runs, no duplicates after reboot, insufficient-funds handling, failure audit and ability to pause pay agreements.
- Corporate role delegation, officers/HR, permissions, company financial reporting and optional employee compensation rules.

### Later: public stock market and corporate control

- Whole-number shares, user or company holders, configurable share distribution with explicit supply conservation, private-to-public IPO, sell listings at chosen prices, atomic purchase and share escrow, cancel/expire listings, transaction fees and equity issuance/dilution policy.
- Company ownership of *other* companies is supported as a holder type in the initial schema. Do not implement cycles, treasury stock or cross-holdings semantics without later design.
- CEO is an operational office, separate from shareholder ownership. Hostile takeovers and shareholder votes may come later; prefer async, share-weighted voting rather than synchronous all-member turnout. Majority shareholder control and challenge details require the human to approve final governance rules.
- Dividends, stock charts, market history and portfolio returns only after actual listing/trade data is available.
- Taxes, government spending, economic sinks, fiscal policy and fees are **optional future** additions, never mandatory default taxation for v0.

**Future feature discipline:** Define schema semantics now that prevent a forced rearchitecture. Do **not** implement payroll scheduler, order books, IPO operations, voting engine, taxes, or a trading UI in v0. Do **not** create inert giant forms for nonexistent features.

---

## 10. Tests, manual proofs and realistic exit criteria

### 10.1 High-value automated tests (run locally / on Pi where practical)

These are **code-level tests**, not proof of cloud setup:

1. Two guild IDs with the same user have distinct wallet balances, cooldowns, company rosters and settings; cross-guild foreign references fail.
2. Work payout is integer within inclusive admin range. Zero cooldown permits repeated valid work; positive cooldown blocks appropriate repeats.
3. Duplicate Discord interaction/work command with same operation key awards exactly once; distinct payload with same key conflicts.
4. Failed payment and simulated exception roll back entire posting; no partial credit creation or loss. Simulated concurrent overspend cannot yield a negative user wallet.
5. All normal ledger postings balance; system issuance is explicit; reconcile against stored balances.
6. Founder company gets CEO, treasury, membership and 100/100 integer shares in one atomic operation, with no duplicated founding on retry.
7. A user can simultaneously join two companies; cross-guild company joins are rejected; treasury payout rejects non-CEO and insufficient funds.
8. Reinstall/`ensureUniverse` preserves existing balances and changed settings.
9. OAuth callback rejects mismatched/expired `state`; session expiry/revocation and untrusted request failures deny access. Guild non-admin and wrong-guild settings updates fail.
10. BFF route allowlist rejects arbitrary upstream paths; public browser bundle contains no tokens/DB driver/secrets. Build works without production secrets (functions must fail safely when unavailable).
11. Database opens in WAL with foreign keys; migration and backup path tested against a **temporary file database**, not real financial records.
12. Bot command registry/alias adapters call the same service; source-level construction and mocked interactions confirm proper guild scoping.

Run typecheck/lint/test/build. Re-run focused failures after fixes; avoid repeatedly running all checks during every edit. If a test setup depends on unavailable external credentials, mark it **manual pending** rather than creating a fake success.

### 10.2 Minimal actual live proof (human + agent)

After the human configures necessary accounts, verify this exact short journey:

1. **Pi:** SSH using `deploy/pi-host.local`, confirm the CorpBot service is active and SQLite/WAL database file exists on the Pi; verify service restarts without deleting data.
2. **Discord:** Human sees bot online in their guild; runs `/work`, receives a real payout, then `/balance`. If Message Content intent enabled, run `!w` once and confirm it uses the same wallet.
3. **Netlify:** Human opens actual deployed URL; Sign in with Discord works; actual server is selectable and balance matches Discord.
4. **Cloudflare:** Netlify BFF calls Pi through Access/Tunnel; one unauthenticated direct request to API hostname is blocked. No Pi hostname, credentials or token are visible in browser network requests.
5. **Configuration:** Human changes work minimum/maximum and cooldown on web; saves; runs `/work` after cooldown rules permit and observes new settings applied on Discord without bot restart.
6. **Company:** Human runs a company create and join scenario, then a `/pay` into a treasury and a confirmed treasury payment (may use a second test account for the recipient if available); the website shows actual company/treasury data. Do not invent a second account to satisfy a test.
7. **Isolation:** Automated two-guild tests are enough unless human has a convenient second server; if available, run one simple second-guild wallet check.

If blocked by unavailable accounts, domain, real user, bot verification, tunnel or human permissions, **report the exact blocked step**; do not spin up a local impersonation and call live verification complete.

### 10.3 Delivery artifact and status report

At each major handoff, concise status should use three categories:

- **Implemented and verified (code/local/Pi):** commands, exact environment, and actual result.
- **Human homework pending:** specific account/dashboard/credential step and what to report back; no secret sharing.
- **Next shortest step:** exactly one practical next action, not an enormous checklist of unowned tasks.

`README.md` is the public page: what CorpBot is, the live site, the repository layout, and local check commands. It must not contain hostnames, account names, deploy steps, or secret names beyond what `.env.example` already lists. Operator steps belong in gitignored `LOCAL_OPS.md`. **SPEC.md remains the only required input specification**. Provide small `env.example` files and a systemd unit template if useful. The agent need not produce multiple explanatory documents merely for formality.

---

## 11. Operating instructions specifically for Cursor agents

### 11.1 Planning mode — first response

Read all of `SPEC.md`. Treat it as the only project brief and supersede any earlier scaffold-only plan. Produce a plan that:

1. Clearly commits to **full v0 cross-service integration**, with v0 definition of done from §3.
2. Orders work to reach a real vertical slice quickly rather than exhaustively scaffolding far-future features.
3. Separates **agent CLI/IDE work** from **human account/dashboard work**. Identify the first homework item (likely creating the Discord application) with a short actionable checklist.
4. Includes the Windows→SSH→Pi route, Netlify user-created site, Cloudflare user-created tunnel/Access policy and human-configured Discord OAuth callback; no assumption these already exist.
5. Chooses a narrow, viable set of dependencies and tests; states how it will stop on unavailable credentials or external systems.
6. Keeps company/share compatibility in the data model and working v0 company basics without building the future stock market.
7. Includes frontend visual requirements as part of v0, not later polish.
8. Marks external/live checks as dependent on user setup and never defines their absence as a coding failure.

**Stop after producing the plan for human approval.** Do not write code or start deploying while Cursor is in Plan Mode.

### 11.2 Execution mode — after approval

- Verify actual repository contents and tools; don't assume they are identical to an earlier agent's environment.
- Start with functional code and DB invariants, not speculative abstractions. Integrate Discord and HTTP against one economy/domain service.
- Use ordinary CLI inspection over SSH, with the target in `deploy/pi-host.local`; request human assistance if auth/network/sudo prevents access after one or two targeted checks.
- Do not overwrite the human's Discord app, GitHub, Cloudflare or Netlify configuration; do not create external paid resources on their behalf.
- Do not require a second planning file, hidden instructions, previous chat context, or earlier Cursor plan. Everything necessary is in this document; unresolved third-party details can be resolved with official documentation or the human.
- If file/tool versions differ from recommended ones, choose compatible supported versions, document material tradeoffs **briefly**, and keep moving. Avoid dependency version hunting unrelated to actual failures.
- Use subagents for bounded areas if beneficial; protect shared config/schema ownership and avoid duplicate edits or lengthy subagent research.
- Verify a single integration at a time, with straightforward error reporting and human handoff. Skip repeated unproductive network probing, multi-runtime build experiments, synthetic performance benchmarking and mandatory exhaustive visual automation.
- Do not rewrite or enlarge the spec's scope unilaterally. If an essential product rule is undecided, choose a reversible documented default only when safe; otherwise present a focused human decision.
- If blocked on human actions, provide clear homework and stop the blocked branch. You may continue independent code branches without treating their mock success as production proof.
- Never claim final v0 success until the real Pi + Discord + Netlify + Cloudflare + OAuth + DB route has been verified together with the human. Never pretend Windows is production hosting.

### 11.3 Commands/config the agent should provide when implemented

Root scripts should at least make these straightforward (names may be modestly adjusted):

```text
pnpm install --frozen-lockfile
pnpm dev                # TEMPORARY local development only
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm db:migrate          # explicit safe DB migration path
pnpm bot:register        # global production registration; REGISTER_SCOPE=guild only for a deliberate test
```

For Pi production, supply the real service start/restart/log commands consistent with the installed unit, for example `systemctl status corpbot`, `sudo systemctl restart corpbot`, and `journalctl -u corpbot -n 50 --no-pager`. These are examples only; verify the service actually has that name. Never use restart operations to mask startup errors.

### 11.4 Explicit non-goals for agentic behavior

**Do not:**

- Tell the human the agent has created a Discord app, Netlify site or Cloudflare zone it cannot actually access.
- Ask the human to paste secrets into chat to let the agent continue.
- Run broad searches on the human's Pi, interfere with another Discord bot, or install resource-intensive services that serve no present feature.
- Turn the Windows workstation into a staging/production host.
- Turn v0 into a backend-only Phase 0 or a static “coming soon” React site.
- Treat a successful unit test as proof of live OAuth, Access security, DNS, Netlify deployment, or Discord installation.
- Build the IPO exchange, governance voting, taxation, payroll scheduler or fabricated price chart before the v0 path works.
- Require elaborate CI/CD, a public GitHub repo, ARM emulation or automated browser acceptance when a simpler human-assisted check is sufficient.
- Spend long cycles on unavailable external services. Ask the human for a specific next step promptly.

---

## Cargo runs

Cargo runs are an optional per-server module. CorpBot remains the only economy. Approve & pay credits the player's existing wallet exactly once through the ledger. `/cargo` is registered per guild and is not part of the global command list. Photos and attendance details live outside the main database backups and are deleted on the retention schedule. Screenshot reading uses OpenAI only when `OPENAI_API_KEY` is set; typed entry always works. Users never see provider configuration, usage or billing. The developer access switch `cargo:access` defaults to off.

Cargo notification and public-forum work is tracked in `docs/CARGO-NOTIFICATION-CHECKLIST.md`. That checklist is the persistent source of truth for the eight implementation batches. `docs/CARGO-REMEDIATION-CHECKLIST.md` remains the historical Revision 3 remediation record. Read both before changing cargo notifications, announcements, or the submission forum. Distinguish existing behavior from planned behavior. Do not treat mocks as live Discord proof.

### Cargo notification and public forum policy

The SMH cargo submission forum is a public voyage log and social space. CorpBot preserves that experience while automating submission formatting, publication, payment distribution, and status updates. The reviewer is the only human required for review decisions. Payment integrity, gameplay rules, and authorization stay unchanged. Retrying a notification must never repeat payment.

**Existing behavior, still in force until a later batch replaces it.** Start creates one announcement embed when an announcement channel is configured. The embed shows the player's avatar and display name, full route, vessel and propulsion, current status, and voyage number. After Batch 3, that same message is edited through pause, resume, finish, submission, loss, cancellation, payment, denial, and reversal. The button is Manage run while the voyage can still be managed, then View run. Pause and resume do not post a channel reply. Immediate never-left cancel closes the announcement and still creates no forum thread. Delivery submit, loss report, and after-departure cancel request enqueue a forum post whose title is the truncated starter body and whose text says the voyage was submitted. Later paid, denied, loss-recorded, and cancelled outcomes reply in the stored thread when one exists. Reverse still does not update the forum. Player Dashboard and DM notices exist for overdue, evidence request, clarify, withdraw, paid, denied, reversed, loss recorded, and closed. Reviewers are not notified. Public posts currently omit photos. After Batch 2, delivery uses real forum tag requirements, live permission checks, event-key idempotency, missing-message and missing-thread recovery, atomic overdue notices, and administrator-visible failed jobs. Live Discord announcement and forum delivery remain unverified.

**Approved planned behavior.** Implement it in the checklist batches. Do not ship disclosures or privacy claims for behavior that is not yet enabled.

- Keep one announcement conversation per voyage. Edit the original message through start, pause, resume, finish, submission, loss, cancellation, payment, denial, and reversal. Immediate cancellations close the announcement. Avoid extra channel replies.
- Cargo run affiliation and configurable company treasury contributions are a separate workstream scheduled between Batches 3 and 4. A future announcement may show the affiliated company beneath the vessel information. Detailed policy and implementation wait for a dedicated planning pass.
- Create one public forum thread per reviewable voyage on delivery submission, loss report, or cancellation request, and reuse that thread for the rest of the lifecycle. Title: `#N · Vessel · From → To`. Starter post: embed with player avatar and display name; vessel, propulsion, company when applicable, cargo type and quantity, distance, maximum speed, and current outcome. Edit the original post as the voyage progresses. Post concise automatic payment receipts and later outcome updates in the same thread. Leave the thread open for community discussion. Do not ping the reviewer role in the public forum. Do not put a View voyage button on public forum posts. Keep private Dashboard links in authorized notifications. Add a Dashboard Open Discord thread action when a thread id is stored. Reconcile threads with a stable internal voyage identifier, not a public Dashboard URL.
- After photograph publication is enabled, attach ordinary voyage photographs in chronological order only when the player has a current public-photograph acknowledgement. That acknowledgement is persistent per player, per guild, and versioned against material publication-policy changes. It is separate from image-scan consent. Do not require it for every voyage. Loss reporting and cancellation remain possible without it. If it is absent, still create the thread and embed, and do not publish photographs. Never publish historical photographs retroactively.
- Public posts omit compliance checklists, attendance breakdowns, witness identities, declarations, suspected violations, reviewer notes, evidence requests, and detailed denial reasons. Do not publish reviewer-only attachments or photographs supplied only because a reviewer asked for more evidence. Preserve declare-exceptions. Never fabricate compliance for an unverifiable condition.
- Reviewer alerts are Dashboard-only for delivery submissions, loss reports, cancellation requests, requested evidence received, and overdue voyages. Do not send mass reviewer DMs. Resolve current reviewers from a cargo roster, not a per-submission guild scan. The discovery directory does not retain roles. Re-check live reviewer authorization before alerting and before showing restricted voyage data. Former reviewers must not receive new alerts or gain restricted access from a leftover notification.
- Reviewer notification delivery must not create a wallet, balance, employment, or other economic participation. `notifications` currently requires a `universe_members` row. `ensurePersonUnlocked` also creates a zero-balance wallet and must not be used as the reviewer-alert membership path.
- Keep player Dashboard and DM notices for evidence requests, overdue voyages, payment, denial, reversal, and resolved losses or cancellations. Include actual payment amounts in payment receipts. Do not send routine start, pause, resume, or submission DMs. After absence warnings are enabled, warn the player once after 60 seconds of confirmed voice or stream absence, combine simultaneous voice and stream absence where practical, ignore unknown coverage, and silently rearm after recovery. Do not send a recovery notification.
- Photograph deletion from Discord must be durable and retryable, including while cargo access is off. Delayed publication jobs must not republish deleted photographs.
- F18 privacy wording remains pending user approval. Do not change the public privacy page until that approval and until photograph publication is enabled. Live Discord QA remains unverified and unauthorized until explicitly approved.

## 12. Official references (verify current details when implementing)

- Discord Developer Portal: https://discord.com/developers/applications
- Discord application commands: https://docs.discord.com/developers/docs/interactions/slash-commands
- Discord OAuth2 / authorization code and PKCE: https://docs.discord.com/developers/topics/oauth2
- Discord Gateway privileged intents: https://docs.discord.com/developers/events/gateway
- Netlify monorepo setup: https://docs.netlify.com/build/configure-builds/monorepos/
- Netlify Functions runtime: https://docs.netlify.com/build/functions/configuration/
- Netlify Functions env vars: https://docs.netlify.com/build/functions/environment-variables/
- Cloudflare Tunnel setup: https://developers.cloudflare.com/tunnel/get-started/
- Cloudflare Access service tokens: https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/
- SQLite WAL: https://www.sqlite.org/wal.html
- SQLite backup APIs: https://www.sqlite.org/backup.html
- Node.js release guidance: https://nodejs.org/en/about/previous-releases

---

## Final rule

**The first version of CorpBot is intended to be an actual running service, not an isolated codebase.** The agent builds the code, configures what it can safely reach through IDE/CLI/SSH, and requests specific human setup tasks for everything requiring account access or judgment. The human and agent together verify the deployed Discord → Pi → SQLite and browser → Netlify → Cloudflare → Pi → SQLite flows. Future corporate markets expand this foundation without compromising Universe isolation or financial correctness.
