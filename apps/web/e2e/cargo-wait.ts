import { expect, type Page } from "@playwright/test";

export function countGetRequests(page: Page, pathname: string): { count: number } {
  const state = { count: 0 };
  page.on("requestfinished", (request) => {
    if (request.method() !== "GET") return;
    if (new URL(request.url()).pathname === pathname) state.count += 1;
  });
  return state;
}

export async function waitForAdditionalGets(
  page: Page,
  state: { count: number },
  baseline: number,
  additional: number,
): Promise<void> {
  await expect.poll(() => state.count, { timeout: 10_000 }).toBeGreaterThanOrEqual(baseline + additional);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => resolve());
        });
      }),
  );
}
