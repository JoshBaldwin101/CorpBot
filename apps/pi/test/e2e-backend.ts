import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createCargoAppHarness, jpeg } from "./cargo-app-harness.js";

const port = Number(process.env.CORPBOT_E2E_PORT ?? "8788");
const origin = process.env.CORPBOT_E2E_ORIGIN ?? "http://127.0.0.1:5174";
const photoDir = join(process.cwd(), "..", "web", "e2e");
mkdirSync(photoDir, { recursive: true });
writeFileSync(join(photoDir, "generated-evidence.jpg"), await jpeg({ r: 48, g: 92, b: 140 }));

const harness = await createCargoAppHarness();
const http = await harness.listenHttp(port, origin);
console.log(`cargo e2e backend ${http.url}`);

async function shutdown() {
  await http.close();
  await harness.close();
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
