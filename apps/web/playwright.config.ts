import { defineConfig } from "@playwright/test";

const api = "http://127.0.0.1:8788";

export default defineConfig({
  testDir: "./e2e",
  timeout: 90_000,
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: "http://127.0.0.1:5174",
    screenshot: "off",
    trace: "off",
  },
  webServer: [
    {
      command: "pnpm --filter @corpbot/pi exec tsx test/e2e-backend.ts",
      url: `${api}/__test/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      cwd: "../..",
      env: {
        CORPBOT_E2E_PORT: "8788",
        CORPBOT_E2E_ORIGIN: "http://127.0.0.1:5174",
        OPENAI_API_KEY: "",
      },
    },
    {
      command: "pnpm exec vite --host 127.0.0.1 --port 5174",
      url: "http://127.0.0.1:5174",
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        CORPBOT_E2E_API: api,
      },
    },
  ],
});
