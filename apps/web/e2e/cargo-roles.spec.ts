import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

const GUILD = "100000000000000001";
const PHOTO = join(process.cwd(), "e2e", "generated-evidence.jpg");
const CATEGORIES = [
  ["before_loading", "Before loading"],
  ["during_loading", "During loading"],
  ["departure", "Departure"],
  ["during_voyage", "During voyage"],
  ["arrival", "Arrival"],
  ["cargo_amount", "Cargo amount"],
  ["distance_calculator", "Distance calculator"],
] as const;

async function login(page: Page, as: "player" | "reviewer" | "admin" | "owner" | "playerB", next = `/app/${GUILD}/cargo`) {
  await page.goto(`/__test/login?as=${as}&next=${next}`);
}

async function uploadRequired(page: Page) {
  for (const [index, [, label]] of CATEGORIES.entries()) {
    await page.getByLabel("Photo type").selectOption({ label });
    const input = page.locator('input[type="file"]');
    if (index > 0) await input.setInputFiles([]);
    await input.setInputFiles(PHOTO);
    await expect(page.getByRole("button", { name: label.toLowerCase() })).toBeVisible({ timeout: 15_000 });
  }
}

async function submitCleanVoyage(page: Page) {
  await login(page, "player");
  await expect(page.getByRole("heading", { name: "Cargo runs" })).toBeVisible();
  await page.getByRole("button", { name: "Start run" }).click();
  if (await page.getByLabel("Ship name").count()) await page.getByLabel("Ship name").fill("Kestrel");
  await page.getByLabel("Departure").selectOption({ label: "Oconomowoc" });
  await page.getByLabel("Destination").selectOption({ label: "Milwaukee" });
  await page.getByRole("button", { name: "Start & announce" }).click();
  await page.getByLabel("Seed 8066, component mods off, multiplayer hosted by me.").check();
  await page.getByRole("button", { name: "Start & announce" }).click();
  await expect(page.getByRole("button", { name: "Finish run" })).toBeVisible();
  await page.getByRole("button", { name: "Finish run" }).click();
  await expect(page.getByRole("button", { name: "Submit" })).toBeVisible();
  await uploadRequired(page);
  await page.getByLabel("Coal delivered").fill("150262");
  await page.getByLabel("Travelled km").fill("37.4");
  await page.getByLabel("Maximum speed kn").fill("14.1");
  await page.getByRole("button", { name: "Submit" }).click();
  await expect(page.getByText("Awaiting review")).toBeVisible();
  return page.url();
}

test("reviewer clarification, admin reversal and unauthorized access use the real backend", async ({ page }) => {
  const voyageUrl = await submitCleanVoyage(page);

  await login(page, "reviewer", voyageUrl);
  await expect(page.getByRole("button", { name: "Approve & pay" })).toBeVisible();
  await page.locator("summary", { hasText: "Ask for evidence" }).click();
  await page.getByLabel("Question").fill("Please confirm the arrival photo.");
  await page.getByRole("button", { name: "Request evidence" }).click();
  await expect(page.getByRole("button", { name: "Resolve request" })).toBeVisible();

  await login(page, "player", voyageUrl);
  await page.getByLabel("Reply").fill("Arrival photo is already attached.");
  await page.getByRole("button", { name: "Send reply" }).click();

  await login(page, "reviewer", voyageUrl);
  await page.locator("summary", { hasText: "Ask for evidence" }).click();
  await page.getByLabel("Still needed").fill("Please add a clearer arrival photo.");
  await page.getByRole("button", { name: "Ask again" }).click();
  await page.locator("summary", { hasText: "Request conversation" }).click();
  await expect(page.getByText("Please add a clearer arrival photo.", { exact: true })).toBeVisible();

  await login(page, "player", voyageUrl);
  await page.getByLabel("Reply").fill("Added a clearer arrival photo.");
  await page.getByRole("button", { name: "Send reply" }).click();

  await login(page, "reviewer", voyageUrl);
  await page.locator("summary", { hasText: "Ask for evidence" }).click();
  await page.getByRole("button", { name: "Resolve request" }).click();
  await page.locator("summary", { hasText: "History" }).click();
  await expect(page.getByText("submit")).toBeVisible();
  const approve = page.getByRole("button", { name: "Approve & pay" });
  await expect(approve).toBeDisabled();
  await page.waitForTimeout(600);
  await expect(approve).toBeEnabled();
  await approve.click();
  await expect(page.getByText("Paid", { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: "Reverse payment" })).toHaveCount(0);

  await login(page, "admin", voyageUrl);
  await expect(page.getByRole("button", { name: "Reverse payment" })).toBeVisible();
  await page.locator("summary", { hasText: "History" }).click();
  await expect(page.getByText("approve")).toBeVisible();

  await login(page, "owner", voyageUrl);
  await expect(page.getByRole("button", { name: "Reverse payment" })).toBeVisible();

  await login(page, "playerB", voyageUrl);
  await expect(page.getByRole("button", { name: "Reverse payment" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Approve & pay" })).toHaveCount(0);
});
