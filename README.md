<div align="center">

<a href="https://corpbot.app/" target="_blank" rel="noopener noreferrer"><img src="https://img.shields.io/badge/demo-live-00C7B7?logo=netlify&logoColor=white" alt="Live App" /></a>
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![Vite](https://img.shields.io/badge/Vite-7-646CFF?logo=vite&logoColor=white)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?logo=tailwindcss&logoColor=white)
![Discord.js](https://img.shields.io/badge/Discord.js-14-5865F2?logo=discord&logoColor=white)
![Fastify](https://img.shields.io/badge/Fastify-5-000000?logo=fastify&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-003B57?logo=sqlite&logoColor=white)
<a href="LICENSE" target="_blank" rel="noopener noreferrer"><img src="https://img.shields.io/badge/license-proprietary-b45309" alt="License" /></a>

# CorpBot

**Your server, incorporated.**

A multiplayer economic simulation built for Discord. Earn money, establish corporations, employ other players, and build a thriving economy within your community.

**<a href="https://corpbot.app/" target="_blank" rel="noopener noreferrer">Explore the live application</a>**

</div>

<div align="center">
  <a href="https://corpbot.app/" target="_blank" rel="noopener noreferrer">
    <img src="docs/screenshots/overview.webp" alt="CorpBot financial overview dashboard" width="100%" />
  </a>
  <sub>Personal financial overview, balance history, and corporate ownership.</sub>
</div>

## About

CorpBot brings corporate management and economic gameplay to Discord through an integrated bot and web platform.

Players can build businesses from the ground up, manage their finances, compete for employees, and participate in a shared economy driven by their community.

Each Discord server operates its own independent economy, with isolated financial records, corporations, and configurable economic rules.

The currency is fictional. The underlying financial systems are real software.

## Features

### Economy

- Earn money through Discord slash commands.
- Transfer funds between players and corporations.
- Maintain personal balances and corporate treasuries.
- Configure server-specific economic parameters.

### Corporations

- Found and manage corporations.
- Establish corporate ownership through shares.
- Manage corporate finances and employees.
- Customize corporations with uploaded logos.
- Discover corporations through a dedicated registry.

### Employment & Payroll

- Work independently or for a corporation.
- Maintain employment across multiple corporations.
- Set individual employee wages.
- Automatically distribute scheduled payroll from corporate treasuries.
- Proportionally distribute wages when a corporation has insufficient funds.

### Web Platform

- Authentication through Discord OAuth.
- Personal and corporate financial dashboards.
- Historical balance visualization.
- Corporate management interfaces.
- Server-specific administrative settings.
- Custom animated, market-inspired landing page.

## Technology Stack

| Layer | Technologies |
| --- | --- |
| Frontend | React 19, React Router 7, Vite 7 |
| Styling & UI | Tailwind CSS 4, Radix UI, Lucide |
| Backend | Node.js 24, Fastify 5 |
| Discord Integration | Discord.js 14 |
| Database | SQLite, better-sqlite3, Drizzle ORM |
| Validation | Zod |
| Image Processing | Sharp, heic-decode |
| Testing & Linting | Vitest 3, ESLint 9 |
| Language | TypeScript 5.9 |
| Package Management | pnpm 10, pnpm workspaces |
| Hosting | Netlify, Raspberry Pi |
| Networking | Cloudflare Tunnel, Cloudflare Access |
| Deployment | GitHub Actions, systemd |
| Analytics | GoatCounter |

## Architecture

CorpBot is built as a TypeScript monorepo, sharing application contracts between the Discord bot, backend API, and web application.

```mermaid
flowchart TD
    A[Discord] --> B[Discord Bot]
    C[Web Browser] --> D[Netlify]
    D --> E[Netlify Functions]
    E --> F[Cloudflare Access + Tunnel]
    F --> G[Fastify API]

    subgraph Raspberry Pi
        B
        G
        H[(SQLite)]
        B --> H
        G --> H
    end
```

### Infrastructure

The Discord bot and backend API run on a self-hosted ARM64 Raspberry Pi, while the web application is independently deployed through Netlify.

Netlify Functions serve as a same-origin backend-for-frontend, connecting the public web application to the privately hosted API through Cloudflare Access and Tunnel.

The backend API listens exclusively on localhost and is not directly exposed to the public internet.

### Engineering

- **Multi-tenant architecture:** Financial records, corporations, and settings are isolated between Discord servers.
- **Shared application contracts:** Zod schemas provide consistent validation across the frontend and backend.
- **Centralized financial persistence:** Economic state is maintained by the backend rather than distributed across clients.
- **Infrastructure isolation:** The public web application and privately hosted backend are separated by an authenticated networking layer.
- **Automated deployment:** GitHub Actions and a self-hosted ARM64 runner support production deployment.
- **Persistent services:** Production processes are managed through systemd.

## Repository Structure

```text
CorpBot/
├── apps/
│   ├── pi/          # Discord bot and backend API
│   └── web/         # React application and Netlify Functions
├── packages/
│   └── shared/      # Shared schemas and application contracts
└── deploy/          # Production deployment scripts
```

## Discord Commands

| Command | Description |
| --- | --- |
| `/work` | Earn money through employment or self-employment |
| `/balance` | View your personal balance |
| `/pay` | Transfer funds between players or corporations |
| `/corporation` | Interact with and manage corporations |
| `/setup` | Configure server-specific settings |

`!work` and `!w` remain prefix aliases for work. `!bal` remains a prefix alias for balance.

Enable Message Content Intent for prefix commands and Server Members Intent so CorpBot can keep a guild discovery directory. Apps under Discord's 10,000-user privileged-intent review threshold can toggle those intents in the Developer Portal. Turn Server Members Intent on before deploying a release that requests it.

## Development

### Requirements

- Node.js 24
- pnpm 10

### Installation

```bash
pnpm install --frozen-lockfile
```

Environment configuration is documented in `.env.example`.

### Validation

```bash
pnpm test
pnpm typecheck
pnpm lint
pnpm build
```

Production credentials and environment secrets are maintained outside of the repository.

## Project Status

CorpBot is live and under active development.

The web platform is publicly accessible at <a href="https://corpbot.app/" target="_blank" rel="noopener noreferrer">corpbot.app</a>. Discord bot access is currently limited to a testing community while the platform continues to evolve.

## License

Copyright © 2026 Josh Baldwin. All rights reserved.

CorpBot is proprietary software. Its source code is publicly available for inspection, discussion, and evaluation.

See <a href="LICENSE" target="_blank" rel="noopener noreferrer">LICENSE</a> for the full terms.

---

<div align="center">

**CorpBot · A Corp Inc. project**

<a href="https://corpbot.app/" target="_blank" rel="noopener noreferrer">corpbot.app</a>

</div>