import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { selectStartVessel } from "./start-cargo";
import { uploadCategorizedPhotos } from "./upload-photos";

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
  await uploadCategorizedPhotos(
    page,
    CATEGORIES.map(([, label]) => ({ file: PHOTO, label })),
  );
}

async function submitCleanVoyage(page: Page) {
  await login(page, "player");
  await expect(page.getByRole("heading", { name: "Cargo runs" })).toBeVisible();
  await page.getByRole("button", { name: "Start run" }).click();
  await selectStartVessel(page, "Kestrel");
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
  await page.getByRole("button", { name: "More reviewer actions" }).click();
  await page.getByRole("menuitem", { name: "Request evidence" }).click();
  await page.getByLabel(/Message to player/).fill("Please confirm the arrival photo.");
  await page.getByRole("button", { name: "Send request" }).click();
  await expect(page.getByRole("button", { name: "View request" })).toBeVisible();

  await login(page, "player", voyageUrl);
  await page.getByLabel("Reply").fill("Arrival photo is already attached.");
  await page.getByRole("button", { name: "Send reply" }).click();

  await login(page, "reviewer", voyageUrl);
  await page.getByRole("button", { name: "Review evidence" }).click();
  await page.getByLabel("Still needed").fill("Please add a clearer arrival photo.");
  await page.getByRole("button", { name: "Ask again" }).click();
  await page.getByRole("button", { name: "View request" }).click();
  await expect(page.getByText("Please add a clearer arrival photo.", { exact: true }).first()).toBeVisible();
  await page.keyboard.press("Escape");

  await login(page, "player", voyageUrl);
  await page.getByLabel("Reply").fill("Added a clearer arrival photo.");
  await page.getByRole("button", { name: "Send reply" }).click();

  await login(page, "reviewer", voyageUrl);
  await page.getByRole("button", { name: "Review evidence" }).click();
  await page.getByRole("button", { name: "Resolve request" }).click();
  await page.getByRole("button", { name: "More reviewer actions" }).click();
  await page.getByRole("menuitem", { name: "Review history" }).click();
  await expect(page.getByText("Voyage submitted")).toBeVisible();
  await page.keyboard.press("Escape");
  const approve = page.getByRole("button", { name: "Approve & pay" });
  await expect(approve).toBeDisabled();
  await page.waitForTimeout(600);
  await expect(approve).toBeEnabled();
  await approve.click();
  await expect(page.getByRole("dialog", { name: "Confirm payment" })).toBeVisible();
  await page.getByRole("button", { name: /Pay / }).click();
  await expect(page.getByText("Paid", { exact: true }).first()).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "More reviewer actions" }).click();
  await expect(page.getByRole("menuitem", { name: "Reverse payment" })).toHaveCount(0);
  await page.keyboard.press("Escape");

  await login(page, "admin", voyageUrl);
  await page.getByRole("button", { name: "More reviewer actions" }).click();
  await expect(page.getByRole("menuitem", { name: "Reverse payment" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Review history" }).click();
  await expect(page.getByText("Payment approved")).toBeVisible();
  await page.keyboard.press("Escape");

  await login(page, "owner", voyageUrl);
  await page.getByRole("button", { name: "More reviewer actions" }).click();
  await expect(page.getByRole("menuitem", { name: "Reverse payment" })).toBeVisible();
  await page.keyboard.press("Escape");

  await login(page, "playerB", voyageUrl);
  await expect(page.getByRole("menuitem", { name: "Reverse payment" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Approve & pay" })).toHaveCount(0);
});
