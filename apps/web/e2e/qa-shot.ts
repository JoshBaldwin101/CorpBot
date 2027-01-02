import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";

const SHOTS = join(process.cwd(), "e2e", "screenshots");

export function qaScreenshotsEnabled(): boolean {
  return process.env.CORPBOT_E2E_SCREENSHOTS === "1";
}

export async function qaShot(page: Page, name: string, width: number, options: { setViewport?: boolean } = {}): Promise<void> {
  if (!qaScreenshotsEnabled()) return;
  mkdirSync(SHOTS, { recursive: true });
  if (options.setViewport) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  }
  await page.screenshot({ path: join(SHOTS, `${name}-${width}.png`), fullPage: width !== 390 });
}
