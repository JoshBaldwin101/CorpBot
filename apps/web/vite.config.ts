import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@corpbot/shared": fileURLToPath(new URL("../../packages/shared/src/index.ts", import.meta.url)),
    },
  },
  server: {
    port: 5173,
    proxy: process.env.CORPBOT_E2E_API
      ? {
          "/api": { target: process.env.CORPBOT_E2E_API, changeOrigin: true },
          "/__test": { target: process.env.CORPBOT_E2E_API, changeOrigin: true },
        }
      : undefined,
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
