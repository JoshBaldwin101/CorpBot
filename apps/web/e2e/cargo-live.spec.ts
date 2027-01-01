import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { selectStartVessel, waitForStartForm } from "./start-cargo";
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

async function login(page: Page, as: "player" | "reviewer" | "admin") {
  await page.goto(`/__test/login?as=${as}&next=/app/${GUILD}/cargo`);
  await expect(page.getByRole("heading", { name: "Cargo runs" })).toBeVisible();
}

async function uploadRequired(page: Page) {
  await uploadCategorizedPhotos(
    page,
    CATEGORIES.map(([, label]) => ({ file: PHOTO, label })),
  );
}

for (const width of [1440, 390]) {
  test.describe(`live cargo ${width}px`, () => {
    test.use({ viewport: { width, height: width === 390 ? 844 : 900 } });

    test("starts, finishes and submits a clean coal voyage through the real backend", async ({ page }) => {
      await login(page, "player");
      await page.getByRole("button", { name: "Start run" }).click();
      await expect(page.getByRole("heading", { name: "Start cargo run" })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("heading", { name: "Start cargo run" })).toHaveCount(0);
      await page.getByRole("button", { name: "Start run" }).click();
      await selectStartVessel(page, "Kestrel");
      await page.getByLabel("Departure").selectOption({ label: "Oconomowoc" });
      await page.getByLabel("Destination").selectOption({ label: "Milwaukee" });
      await expect(page.getByRole("button", { name: "Coal" })).toHaveAttribute("aria-pressed", "true");
      await page.getByRole("button", { name: "Start & announce" }).click();
      await expect(page.getByText("Confirm the voyage settings.")).toBeVisible();
      await page.getByLabel("Seed 8066, component mods off, multiplayer hosted by me.").check();
      await page.getByRole("button", { name: "Start & announce" }).click();
      await expect(page.getByRole("button", { name: "Finish run" })).toBeVisible();
      await page.getByRole("button", { name: "Pause" }).click();
      await expect(page.getByRole("button", { name: "Resume" })).toBeVisible();
      await page.getByRole("button", { name: "Resume" }).click();
      await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
      await page.getByRole("button", { name: "Finish run" }).click();
      await expect(page.getByRole("button", { name: "Submit" })).toBeVisible();
      await uploadRequired(page);
      await page.getByLabel("Coal delivered").fill("150262");
      await page.getByLabel("Travelled km").fill("37.4");
      await page.getByLabel("Maximum speed kn").fill("14.1");
      await page.getByRole("button", { name: "Submit" }).click();
      await expect(page.getByText("Awaiting review")).toBeVisible();

      await login(page, "reviewer");
      await page.goto(`/app/${GUILD}/cargo?scope=review`);
      await expect(page.getByRole("button", { name: "Approve & pay" })).toHaveCount(0);
      await page.getByRole("link", { name: /Bea/ }).click();
      const approve = page.getByRole("button", { name: "Approve & pay" });
      await expect(approve).toBeVisible();
      await expect(approve).toBeEnabled();
      await approve.click();
      await expect(page.getByRole("dialog", { name: "Confirm payment" })).toBeVisible();
      await page.getByRole("button", { name: /Pay / }).dblclick();
      await expect(page.getByText("Paid", { exact: true }).first()).toBeVisible({ timeout: 15_000 });
      await page.getByRole("main").getByRole("link", { name: "Cargo runs" }).click();
      await expect(page.getByText("No voyages waiting for review.")).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole("tab", { name: "Pending review · 0" })).toBeVisible();
      await page.getByRole("tab", { name: /History/ }).click();
      await expect(page.getByText("+605 CR").first()).toBeVisible();
    });

    test("keeps Submit usable after one of two uploads fails", async ({ page }) => {
      await login(page, "player");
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
      let uploads = 0;
      await page.route("**/cargo/runs/**/evidence?**", async (route) => {
        uploads += 1;
        if (uploads === 1) {
          await route.fulfill({ status: 422, contentType: "application/json", body: JSON.stringify({ error: { message: "That photo could not be added." } }) });
          return;
        }
        await route.continue();
      });
      await page.getByRole("button", { name: "Add photos" }).click();
      await page.locator('.cargo-batch input[type="file"]').first().setInputFiles([PHOTO, PHOTO]);
      const selects = page.locator(".cargo-batch-card select");
      await selects.nth(0).selectOption({ label: "Arrival" });
      await selects.nth(1).selectOption({ label: "Arrival" });
      await page.getByRole("button", { name: "Save 2 photos" }).click();
      await expect(page.getByText("That photo could not be added.")).toBeVisible({ timeout: 15_000 });
      await page.getByRole("button", { name: "Cancel" }).click();
      await expect(page.getByRole("button", { name: "Submit" })).toBeEnabled({ timeout: 15_000 });
      await page.unroute("**/cargo/runs/**/evidence?**");
      await uploadRequired(page);
      await page.getByLabel("Coal delivered").fill("150262");
      await page.getByLabel("Travelled km").fill("37.4");
      await page.getByLabel("Maximum speed kn").fill("14.1");
      await page.getByRole("button", { name: "Submit" }).click();
      await expect(page.getByText("Awaiting review")).toBeVisible();
      await login(page, "reviewer");
      await page.goto(`/app/${GUILD}/cargo?scope=review`);
      await expect(page.getByRole("button", { name: "Approve & pay" })).toHaveCount(0);
      await page.getByRole("link", { name: /Bea/ }).click();
      const approve = page.getByRole("button", { name: "Approve & pay" });
      await expect(approve).toBeVisible();
      await expect(approve).toBeEnabled();
      await approve.click();
      await page.getByRole("button", { name: /Pay / }).click();
      await expect(page.getByText("Paid", { exact: true }).first()).toBeVisible({ timeout: 15_000 });
      await page.getByRole("main").getByRole("link", { name: "Cargo runs" }).click();
      await expect(page.getByText("No voyages waiting for review.")).toBeVisible({ timeout: 15_000 });
    });

    test("supports keyboard navigation, mobile sections, loading and error recovery", async ({ page }) => {
      await page.goto(`/__test/login?as=player&next=/app/${GUILD}`);
      await expect(page.getByRole("heading").first()).toBeVisible();
      if (width === 390) {
        await expect(page.getByRole("navigation", { name: "Sections" })).toBeVisible();
        await page.getByRole("link", { name: "Cargo" }).click();
      } else {
        await page.getByRole("link", { name: "Cargo runs" }).click();
      }
      await expect(page.getByRole("heading", { name: "Cargo runs" })).toBeVisible();
      await page.getByRole("button", { name: "Start run" }).focus();
      await page.keyboard.press("Enter");
      await waitForStartForm(page);
      await page.keyboard.press("Escape");
      await expect(page.getByRole("button", { name: "Start run" })).toBeFocused();
      await page.goto(`/app/${GUILD}/cargo`);
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await expect(page.getByRole("button", { name: "Start run" })).toBeVisible();
      await page.route("**/api/guilds/**/cargo/me**", async (route) => {
        await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "UNAVAILABLE", message: "Try again." } }) });
      });
      await page.reload();
      await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
      await page.unroute("**/api/guilds/**/cargo/me**");
      await page.getByRole("button", { name: "Try again" }).click();
      await expect(page.getByRole("heading", { name: "Cargo runs" })).toBeVisible();
    });
  });
}

test("hides cargo navigation when the module is off and keeps the rest of the Dashboard", async ({ page }) => {
  const other = "100000000000000002";
  await page.goto(`/__test/module?enabled=0&guild=${other}`);
  await page.goto(`/__test/login?as=playerB&next=/app/${other}`);
  await expect(page.getByRole("link", { name: "Overview" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Corporations" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Notifications" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Cargo runs" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Cargo" })).toHaveCount(0);
  await page.goto(`/app/${other}/cargo`);
  await expect(page.getByText("Cargo runs are off in this server.")).toBeVisible();
  await page.goto(`/app/${other}/settings`);
  await expect(page.getByText("The server owner or an Administrator has to change settings.")).toBeVisible();
  await page.goto(`/__test/module?enabled=1&guild=${other}`);
});

test("keeps vessel input when saved vessels arrive after the Start Run dialog opens", async ({ page }) => {
  await login(page, "player");
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/guilds/**/cargo/vessels", async (route) => {
    if (route.request().method() !== "GET") {
      await route.continue();
      return;
    }
    await held;
    await route.continue();
  });
  await page.getByRole("button", { name: "Start run" }).click();
  await expect(page.getByRole("heading", { name: "Start cargo run" })).toBeVisible();
  await expect(page.locator(".cargo-start form")).toHaveAttribute("data-ready", "false");
  await expect(page.getByText("Loading vessels.")).toBeVisible();
  await expect(page.getByLabel("Ship name")).toHaveCount(0);
  await expect(page.getByLabel("Vessel")).toHaveCount(0);
  await page.getByLabel("Departure").selectOption({ label: "Oconomowoc" });
  release();
  await waitForStartForm(page);
  const vessel = page.getByLabel("Vessel");
  if (await vessel.isVisible()) {
    await vessel.selectOption({ label: "New vessel" });
  }
  await page.getByLabel("Ship name").fill("Nightjar");
  await expect(page.getByLabel("Ship name")).toHaveValue("Nightjar");
  if (await vessel.isVisible()) {
    const labels = await vessel.locator("option").allTextContents();
    const saved = labels.find((label) => label !== "New vessel");
    if (saved) {
      await vessel.selectOption({ label: saved });
      await expect(vessel.locator("option:checked")).toHaveText(saved);
      await vessel.selectOption({ label: "New vessel" });
      await page.getByLabel("Ship name").fill("Nightjar");
    }
  }
  await expect(page.getByLabel("Ship name")).toHaveValue("Nightjar");
  await expect(page.getByLabel("Departure").locator("option:checked")).toHaveText("Oconomowoc");
  await page.keyboard.press("Escape");
});
