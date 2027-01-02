import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";

const SHOTS = join(process.cwd(), "e2e", "screenshots");

export function qaScreenshotsEnabled(): boolean {
  return process.env.CORPBOT_E2E_SCREENSHOTS === "1";
}

export async function waitForSettledAvatars(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const avatars = [...document.querySelectorAll(".avatar")];
    return avatars.every((avatar) => {
      const state = avatar.getAttribute("data-avatar-state");
      if (state === "image" || state === "initials") return true;
      const image = avatar.querySelector("img");
      if (image instanceof HTMLImageElement) return image.complete && image.naturalWidth > 0;
      return (avatar.textContent ?? "").trim().length > 0;
    });
  });
}

export async function qaShot(page: Page, name: string, width: number, options: { setViewport?: boolean } = {}): Promise<void> {
  if (!qaScreenshotsEnabled()) return;
  mkdirSync(SHOTS, { recursive: true });
  if (options.setViewport) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  }
  await waitForSettledAvatars(page);
  await page.screenshot({ path: join(SHOTS, `${name}-${width}.png`), fullPage: width !== 390 });
}
