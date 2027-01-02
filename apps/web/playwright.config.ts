import { defineConfig, type PlaywrightTestConfig } from "@playwright/test";
import { ensureEvidenceFixture } from "./e2e/evidence-fixture";

const liveApi = "http://127.0.0.1:8788";
const liveOrigin = "http://127.0.0.1:5174";
const mockedOrigin = "http://127.0.0.1:5175";

const MOCKED_SPECS = [
  "**/cargo-dashboard.spec.ts",
  "**/cargo-reviewer.spec.ts",
  "**/cargo-reviewer-decisions.spec.ts",
  "**/cargo-reviewer-tools.spec.ts",
  "**/cargo-reviewer-queue.spec.ts",
  "**/cargo-reviewer-ux.spec.ts",
  "**/member-search.spec.ts",
  "**/member-identity.spec.ts",
  "**/member-identity-qa.spec.ts",
  "**/modal-dismiss.spec.ts",
  "**/dashboard-installation.spec.ts",
];

const LIVE_SPECS = ["**/cargo-live.spec.ts", "**/cargo-roles.spec.ts"];

function mockedWorkerCount(): number {
  const override = Number(process.env.CORPBOT_E2E_WORKERS);
  if (Number.isInteger(override) && override > 0) return override;
  return process.env.CI ? 2 : 4;
}

function playwrightArgs(argv = process.argv): string[] {
  const testIndex = argv.findIndex((arg) => arg === "test");
  return testIndex >= 0 ? argv.slice(testIndex + 1) : [];
}

function selectedSuites(args = playwrightArgs()): { mocked: boolean; live: boolean } {
  const projects: string[] = [];
  const filters: string[] = [];
  const valueFlags = new Set([
    "--project",
    "-p",
    "--grep",
    "-g",
    "--grep-invert",
    "--reporter",
    "--timeout",
    "--retries",
    "--workers",
    "-j",
    "--max-failures",
    "--shard",
    "--output",
    "--config",
    "-c",
    "--global-timeout",
    "--repeat-each",
    "--tsconfig",
  ]);

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg.startsWith("--project=")) {
      projects.push(arg.slice("--project=".length));
      continue;
    }
    if (arg === "--project" || arg === "-p") {
      projects.push(args[index + 1] ?? "");
      index += 1;
      continue;
    }
    if (valueFlags.has(arg)) {
      index += 1;
      continue;
    }
    if (arg.startsWith("-")) continue;
    filters.push(arg);
  }

  if (projects.length > 0) {
    return { mocked: projects.includes("mocked"), live: projects.includes("live") };
  }
  if (filters.length === 0) return { mocked: true, live: true };

  let mocked = false;
  let live = false;
  for (const filter of filters) {
    const normalized = filter.replaceAll("\\", "/");
    const liveFilter = /cargo-live|cargo-roles/.test(normalized);
    const mockedFilter = /cargo-dashboard|cargo-reviewer|member-search|member-identity|modal-dismiss|dashboard-installation/.test(normalized);
    if (liveFilter) live = true;
    else if (mockedFilter) mocked = true;
    else {
      mocked = true;
      live = true;
    }
  }
  return { mocked, live };
}

ensureEvidenceFixture();

const suites = selectedSuites();
const mockedWorkers = mockedWorkerCount();
const projects: NonNullable<PlaywrightTestConfig["projects"]> = [];

if (suites.mocked) {
  projects.push({
    name: "mocked",
    testMatch: MOCKED_SPECS,
    fullyParallel: true,
    workers: mockedWorkers,
    use: { baseURL: mockedOrigin },
    webServer: {
      command: "pnpm exec vite --host 127.0.0.1 --port 5175",
      url: mockedOrigin,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  });
}

if (suites.live) {
  projects.push({
    name: "live",
    testMatch: LIVE_SPECS,
    fullyParallel: false,
    workers: 1,
    use: { baseURL: liveOrigin },
    webServer: [
      {
        command: "pnpm --filter @corpbot/pi exec tsx test/e2e-backend.ts",
        url: `${liveApi}/__test/health`,
        reuseExistingServer: false,
        timeout: 60_000,
        cwd: "../..",
        env: {
          CORPBOT_E2E_PORT: "8788",
          CORPBOT_E2E_ORIGIN: liveOrigin,
          OPENAI_API_KEY: "",
        },
      },
      {
        command: "pnpm exec vite --host 127.0.0.1 --port 5174",
        url: liveOrigin,
        reuseExistingServer: false,
        timeout: 60_000,
        env: {
          CORPBOT_E2E_API: liveApi,
        },
      },
    ],
  });
}

export default defineConfig({
  testDir: "./e2e",
  timeout: 90_000,
  fullyParallel: false,
  workers: suites.mocked ? mockedWorkers : 1,
  reporter: [["list"]],
  use: {
    screenshot: "off",
    trace: "off",
  },
  projects,
});
