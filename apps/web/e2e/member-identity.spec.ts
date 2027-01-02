import { expect, test } from "@playwright/test";

test.describe("dashboard member identity", () => {
  test.use({ permissions: ["clipboard-read", "clipboard-write"] });

  test("opens a profile popover, copies the user ID, and dismisses with Escape", async ({ page }) => {
    await page.goto("/dev/corporation");
    await page.getByRole("button", { name: "Identity for Josh" }).first().click();
    const popover = page.locator(".member-identity-popover");
    await expect(popover).toBeVisible();
    await expect(popover.getByText("Josh", { exact: true })).toBeVisible();
    await expect(popover.getByText("@josh")).toBeVisible();
    await expect(popover.getByText("200000000000000001")).toBeVisible();
    await popover.getByRole("button", { name: "Copy user ID" }).click();
    await expect(popover.getByText("Copied")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(popover).toHaveCount(0);
  });

  test("keeps the identity popover usable on a narrow viewport", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/dev/corporation");
    await page.getByRole("button", { name: "Identity for Harbor Ensign" }).click();
    const nickname = page.locator(".member-identity-popover");
    await expect(nickname.getByText("Harbor Ensign")).toBeVisible();
    await expect(nickname.getByText("@ensign")).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Identity for Josh" }).first().click();
    const popover = page.locator(".member-identity-popover");
    await expect(popover).toBeVisible();
    const box = await popover.boundingBox();
    expect(box?.width ?? 0).toBeLessThanOrEqual(390);
  });

  test("closes a profile popover without dismissing payroll or losing an unsaved wage", async ({ page }) => {
    await page.goto("/dev/corporation");
    await page.getByRole("button", { name: "Manage" }).click();
    await page.getByRole("menuitem", { name: "Payroll" }).click();
    await expect(page.getByRole("dialog", { name: "Payroll" })).toBeVisible();
    await page.getByRole("button", { name: "Edit wage for Josh" }).click();
    const wage = page.getByLabel("Wage for Josh");
    await wage.fill("19");
    await page.getByRole("dialog", { name: "Payroll" }).getByRole("button", { name: "Identity for Josh" }).click();
    const popover = page.locator(".member-identity-popover");
    await expect(popover).toBeVisible();
    await expect(popover.getByText("200000000000000001")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(popover).toHaveCount(0);
    await expect(page.getByRole("dialog", { name: "Payroll" })).toBeVisible();
    await expect(wage).toHaveValue("19");
  });
});
