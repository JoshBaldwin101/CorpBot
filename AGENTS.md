# Agent validation

Use the smallest check that covers the change. Keep the existing suites; change when they run, not what they cover.

`SPEC.md` still requires focused tests while coding, the full suite at major integration points, and typecheck/lint/test/build before a milestone is complete. Re-run focused failures after a fix. Do not treat mocks as live Discord, Netlify, Cloudflare, or Pi proof.

## Principles

- During active development, run the focused tests for the files you are changing.
- After an intermediate batch, run the relevant package tests and typecheck.
- When user-facing interactions or browser-integrated behavior change, run the relevant Playwright specs.
- Do not repeat the full Pi suite or the full Playwright suite after unrelated intermediate changes.
- After fixing a failing test, re-run the affected tests first.
- Financial, permission, governance, and database-integrity changes need the matching comprehensive checks at the milestone, not after every edit.
- Before declaring a feature branch ready for merge, run comprehensive validation.
- Do not repeat a successful comprehensive check when the relevant code has not changed.

## Commands

Install from a clean checkout with `pnpm install --frozen-lockfile`.

Focused Pi file, including a re-run after a fix:

```text
pnpm --filter @corpbot/pi exec vitest run test/pay.test.ts
```

Focused web unit file:

```text
pnpm --filter @corpbot/web test -- src/lib/cargo-decision.test.ts
```

Focused Playwright spec:

```text
pnpm --filter @corpbot/web test:e2e -- e2e/cargo-dashboard.spec.ts
```

Playwright splits mocked specs from live-backend specs. `pnpm --filter @corpbot/web test:e2e` still runs the full suite. Mocked specs use 4 workers locally and 2 in CI; live specs stay on 1 worker. A mocked-only run does not start the Pi harness. Playwright screenshots stay off unless `CORPBOT_E2E_SCREENSHOTS=1` is set for visual QA.

Package checks after an intermediate batch:

```text
pnpm --filter @corpbot/shared test
pnpm --filter @corpbot/shared build
pnpm --filter @corpbot/pi exec vitest run
pnpm --filter @corpbot/pi typecheck
pnpm --filter @corpbot/web test
pnpm --filter @corpbot/web typecheck
```

`@corpbot/pi` and `@corpbot/web` typecheck against `@corpbot/shared` build output. Build shared first when `packages/shared/dist` is missing. Pi and web Vitest resolve shared from source.

Comprehensive validation before merge:

```text
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm --filter @corpbot/web test:e2e
```

## What to run

| Change | During development | Intermediate batch | Milestone / merge |
|---|---|---|---|
| Docs or comments only | None, unless a documented command changed | None | Comprehensive validation before merge |
| Shared contracts | Shared tests for the touched module | Shared tests, shared build, then Pi and web typecheck | Comprehensive validation |
| Small UI, copy, or layout | Matching web unit tests | Web tests and web typecheck; matching Playwright spec if the interaction changed | Comprehensive validation |
| Browser journey, dialog, focus, or reviewer flow | Matching web unit tests and the matching Playwright spec | Same, plus web typecheck | Comprehensive validation |
| Pi domain, API, or Discord adapter | Matching Pi test file | Pi package tests and Pi typecheck | Comprehensive validation |
| Migration or database integrity | `migrate-runner` and the touched Pi tests | Full Pi tests and Pi typecheck | Comprehensive validation |
| Money, permissions, or governance | Matching Pi tests, including race and invariant files when those paths change | Full Pi tests and Pi typecheck; web BFF allowlist tests if routes changed | Comprehensive validation |

Playwright starts a local Pi harness. Run it for browser-integrated behavior, not after a backend-only batch that did not change the site.

GitHub Actions still runs the full CI workflow on pull requests and on `master`. Local tiering does not replace that gate.
