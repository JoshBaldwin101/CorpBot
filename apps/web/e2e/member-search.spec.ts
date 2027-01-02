import { expect, test, type Page } from "@playwright/test";

const GUILD = "100000000000000001";
const COMPANY = "c0123456789abcdef01234567";

async function mockJobOfferSearch(page: Page, mode: "hit" | "empty" | "error" | "pending") {
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === `/api/guilds/${GUILD}/corporations/${COMPANY}/people-search`) {
      if (mode === "error") {
        return route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ error: { message: "Discord could not search members. Try again." } }),
        });
      }
      const query = url.searchParams.get("q") ?? "";
      const pending = query.toLowerCase().startsWith("pen");
      const members =
        mode === "hit" && query.toLowerCase().startsWith("new")
          ? [{ userId: "200000000000000021", username: "newbie", globalName: "New Bee", displayName: "New Bee", avatar: null }]
          : [];
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ members, notice: pending ? "They still need to accept this server's rules." : null }),
      });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({}) });
  });
}

async function openJobOffers(page: Page) {
  await page.goto("/dev/corporation");
  await page.getByRole("button", { name: "Manage" }).click();
  await page.getByRole("menuitem", { name: "Job offers" }).click();
  await expect(page.getByRole("heading", { name: "Job offers" })).toBeVisible();
}

test.describe("dashboard member search", () => {
  test("finds a newly joined member after debounce", async ({ page }) => {
    await mockJobOfferSearch(page, "hit");
    await openJobOffers(page);
    await expect(page.getByPlaceholder("Search by name or username")).toBeVisible();
    await page.getByLabel("Recipient").fill("new");
    await expect(page.getByText("Searching…")).toBeVisible();
    await expect(page.getByRole("option", { name: /New Bee/ })).toBeVisible();
    await page.getByRole("option", { name: /New Bee/ }).click();
    await expect(page.getByText("New Bee")).toBeVisible();
  });

  test("shows an empty state when nobody matches", async ({ page }) => {
    await mockJobOfferSearch(page, "empty");
    await openJobOffers(page);
    await page.getByLabel("Recipient").fill("zz");
    await expect(page.getByText("No matching members.")).toBeVisible();
  });

  test("explains that a pending member still needs to accept the server rules", async ({ page }) => {
    await mockJobOfferSearch(page, "pending");
    await openJobOffers(page);
    await page.getByLabel("Recipient").fill("pen");
    await expect(page.getByText("They still need to accept this server's rules.")).toBeVisible();
  });

  test("shows an error state when Discord lookup fails", async ({ page }) => {
    await mockJobOfferSearch(page, "error");
    await openJobOffers(page);
    await page.getByLabel("Recipient").fill("zz");
    await expect(page.getByText("Discord could not search members. Try again.")).toBeVisible();
  });
});
