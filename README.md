# CorpBot

CorpBot is a Discord economy for one server at a time. Play balances, corporations, and settings live on a Raspberry Pi. The website on Netlify never holds the ledger.

## Layout

- `apps/pi` — Discord bot and Fastify API. This is the only writer. SQLite is on the Pi.
- `apps/web` — React site and Netlify Functions. The browser only calls same-origin `/api/*`.
- `packages/shared` — Zod contracts shared by the Pi and the site.
- `deploy` — systemd unit and Pi install script.

```text
Discord  ->  bot on the Pi  ->  SQLite
Browser  ->  corpbot.app    ->  Netlify Functions
                              ->  Cloudflare Access + Tunnel
                              ->  http://127.0.0.1:8787 on the Pi
```

A Discord server is a universe. Wallets, corporations, and settings do not cross servers.

The landing-page chart is drawn by `apps/web/src/components/MarketBackdrop.tsx`. The angle, speed, and the shape of the runs live in `DEFAULT_MARKET_CONFIG` in `apps/web/src/lib/market.ts`. `trendAngleDeg` is the long-run uptrend (default 30). The green line is independent straight runs around that trend: rallies, selloffs, and flat stretches. Pass a partial config into `<MarketBackdrop config={...} />`. Set `showTrendLine` while tuning.

## Local commands

Node 24 and pnpm 10.

```text
pnpm install --frozen-lockfile
pnpm dev
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm db:migrate
pnpm db:backup
pnpm bot:register
```

`pnpm bot:register` registers global slash commands, checks their options and subcommands, and removes this application's guild commands that duplicate a global name and type. Commands that belong to another application stay registered. Guild registration and the cleanup command are under Discord below.

`pnpm dev` is only for this workstation. Copy `.env.example` to `.env` and fill the Pi section. Do not commit `.env`.

The site expects Discord's redirect `http://localhost:8888/api/auth/discord/callback` when you run `netlify dev` from `apps/web` (port 8888). Production redirects are `https://corpbot.app/api/auth/discord/callback` and the `*.netlify.app` host once that URL exists.

## Pi

SSH: `ssh josh@joshpi5.local`. The service runs as `josh`.

| Path | Use |
|---|---|
| `/opt/corpbot` | code |
| `/etc/corpbot/corpbot.env` | secrets, mode 0600 |
| `/var/lib/corpbot/corpbot.sqlite` | database |
| `/var/lib/corpbot/backups` | SQLite online backups |

From this PC:

```powershell
powershell -File deploy/pi-deploy.ps1
```

That builds under `/home/josh/corpbot` and does not touch other services. Installing the system unit needs the Pi password, typed on the Pi, not in chat:

```text
sudo sh /home/josh/corpbot/deploy/root-setup.sh
```

Then edit `/etc/corpbot/corpbot.env` and run `sudo systemctl enable --now corpbot.service`.

On the Pi:

```text
systemctl status corpbot
sudo systemctl restart corpbot
journalctl -u corpbot -n 50 --no-pager
```

The API listens on `127.0.0.1:8787` only. Do not port-forward it.

### Automatic Pi deployment

GitHub Actions tests and builds the Pi app on pull requests and pushes to `master`.
A passing push to `master` deploys to the Pi. Netlify handles the web app separately.

One-time setup:

1. In this private repository, open **Settings → Actions → Runners → New self-hosted runner**.
   Select Linux ARM64. Follow GitHub's download and registration instructions on the Pi as
   `josh` and give the runner the additional label `corpbot-pi`. Install and start the runner's
   service with `sudo ./svc.sh install josh` and `sudo ./svc.sh start` from its directory.
2. From the CorpBot checkout on Windows, copy the setup script with
   `scp deploy/pi-cd-setup.sh josh@joshpi5.local:/tmp/corpbot-pi-cd-setup.sh`.
   On the Pi, run `sudo sh /tmp/corpbot-pi-cd-setup.sh`.
3. Open **Actions → CorpBot Pi CI and deployment → Run workflow** on `master`.
   Check for a successful deployment and run `/status` in Discord.

The deployment builds each release on the Pi, checks that sharp can encode and read a PNG,
restarts only `corpbot.service`, and checks local readiness. If that check fails, it switches
back to the previous code and restarts it. After the check passes, it runs `pnpm bot:register`
from that release. The registrar reads `/etc/corpbot/corpbot.env` (mode 0600, owned by the deploy
user) and does not print it. `REGISTER_SCOPE` is global for that run. Leave `REGISTER_GUILD_ID`
unset in the env file; a value there stops registration. The command publishes the global slash
commands, confirms `/pay` options and `/corporation` subcommands, and deletes only this
application's guild commands that repeat a global name and type. A registration failure fails
the deployment and leaves the healthy release in service. Running the workflow again for a
revision that is already deployed repeats the readiness check and the registration.
SQLite and the environment file stay at their existing paths. Code rollback does not undo
SQLite migrations, so schema changes still need to support rollback.
Keep runner access limited to trusted workflows in this private repository.

### Backup and restore

WAL mode is on, so do not copy the `.sqlite` file while the service is running.

```text
sudo systemctl stop corpbot
sudo -u josh env DATABASE_PATH=/var/lib/corpbot/corpbot.sqlite /opt/corpbot/node/bin/node /opt/corpbot/apps/pi/dist/cli/backup.js
sudo systemctl start corpbot
```

Backups land in `/var/lib/corpbot/backups`. Seven are kept. To restore, stop the service, move the live `corpbot.sqlite`, `corpbot.sqlite-wal`, and `corpbot.sqlite-shm` aside, copy one backup to `/var/lib/corpbot/corpbot.sqlite`, and start the service.

There is no off-Pi backup until you pick a destination.

## Netlify

Package directory: `apps/web`. Base directory: unset. Node 24.

Function environment, not `VITE_` variables:

- `PI_API_BASE_URL` = `https://api.corpbot.app`
- `PI_INTERNAL_API_TOKEN`
- `CF_ACCESS_CLIENT_ID`
- `CF_ACCESS_CLIENT_SECRET`
- `DISCORD_CLIENT_ID`
- `DISCORD_CLIENT_SECRET`
- `SESSION_SIGNING_SECRET`
- `PUBLIC_ORIGIN` = `https://corpbot.app`
- `PUBLIC_ORIGIN_ALIASES` = the `https://<site>.netlify.app` origin

Attach `corpbot.app` as the custom domain. Add that site's callback URL in the Discord application if it is not already there.

## Cloudflare

`api.corpbot.app` should be a published application on the `corpbot` tunnel, service `http://127.0.0.1:8787`.

The Access application for that hostname should have one policy: action **Service Auth**, include the Netlify service token. No Allow or Bypass policy.

`cloudflared` runs on the Pi. Its install token stays out of git and out of chat.

## Discord

Slash commands: `/work`, `/w`, `/balance`, `/bal`, `/pay`, `/corporation`, `/setup`, `/status`.

`/pay` sends money to one member or one corporation. Leave `from` empty, or choose -- My Account --, to pay from your wallet. A chief executive can set `from` to a treasury they control, then confirm that payment in private. `/corporation deposit` and `/corporation pay` are retired. Paying into a new corporation still happens through the opening deposit on `/corporation create`.

`/corporation create` can take a logo. CorpBot reads the uploaded bytes, including iPhone HEIC and other common photo formats, and stores a PNG, JPEG, or WebP copy. Stored logos stay within 2 MB and 2048 pixels on the long side, and at least 64 pixels on each side. A larger photo is scaled and compressed automatically. Uploads over 25 MB or 64 megapixels are refused. A missing logo does not block founding. New corporations issue 1,000 common shares. Older corporations keep the shares they were issued.

`/work` and `/w` are separate commands, as are `/balance` and `/bal`.

Prefix, only when the Message Content intent is on: `!work`, `!w`, `!balance`, `!bal` (optional `@user`), `!setup`, `!status`, and `!help`. `!help` also works in direct messages and tells people to type `/`.

Production registration is global. A successful Pi deployment runs it after the service is ready.
Run it directly only when you need to publish commands without a new release:

```text
pnpm bot:register
```

Leave `REGISTER_GUILD_ID` unset. Registration stops when that variable is set. Global registration
also checks every server the bot is in and deletes this application's guild commands that use
the same name and type, so a stale guild copy cannot hide the global command.

A guild test shows commands immediately, and Discord lists them again next to the global commands. Set both variables, then run the same command. PowerShell:

```text
$env:REGISTER_SCOPE = "guild"
$env:REGISTER_GUILD_ID = "<server id>"
pnpm bot:register
```

On the Pi:

```text
REGISTER_SCOPE=guild REGISTER_GUILD_ID=<server id> pnpm bot:register
```

When that server should use the global commands again, compare the two lists by name and type and delete only the guild commands that match. Global commands stay, including the aliases. Global registration already does this for every server the bot has joined. The command below targets one server and does not publish a new global list.

```text
$env:REGISTER_SCOPE = "clear-guild"
$env:REGISTER_GUILD_ID = "<server id>"
pnpm bot:register
```

```text
REGISTER_SCOPE=clear-guild REGISTER_GUILD_ID=<server id> pnpm bot:register
```

Guild commands with a different name or type stay registered. When the lists share no name and type, the script deletes nothing and prints any other application installed on that server. Remove that other integration in Discord.

Invite scopes: `bot` and `applications.commands`.

## Still needing a person

Code and local tests are not the live service. These still need the dashboards:

1. Tunnel route: hostname `api`, domain `corpbot.app`, service `http://127.0.0.1:8787`.
2. Access service token named `corpbot-netlify-bff`, and a self-hosted Access app for `api.corpbot.app` whose only policy is Service Auth for that token.
3. Secrets in `/etc/corpbot/corpbot.env` and in Netlify's function environment. Do not paste them here.
4. Invite the bot into the test server after it is running.
5. Create the Netlify site from `https://github.com/JoshBaldwin101/CorpBot.git` and send back the site URL.
