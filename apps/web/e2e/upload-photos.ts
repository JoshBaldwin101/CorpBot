import { expect, type Page } from "@playwright/test";

export async function uploadCategorizedPhotos(page: Page, photos: Array<{ file: string; label: string }>) {
  await page.getByRole("button", { name: "Add photos" }).click();
  await expect(page.getByRole("heading", { name: "Add voyage photos" })).toBeVisible();
  await page.locator('.cargo-batch input[type="file"]').first().setInputFiles(photos.map((photo) => photo.file));
  const selects = page.locator(".cargo-batch-card select");
  await expect(selects).toHaveCount(photos.length);
  for (const [index, photo] of photos.entries()) {
    await expect(selects.nth(index)).toHaveValue("");
    await selects.nth(index).selectOption({ label: photo.label });
  }
  await page.getByRole("button", { name: `Save ${photos.length} photo${photos.length === 1 ? "" : "s"}` }).click();
  await expect(page.getByRole("heading", { name: "Voyage photos" })).toBeVisible({ timeout: 20_000 });
}
