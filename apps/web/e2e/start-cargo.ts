import { expect, type Page } from "@playwright/test";

export async function waitForStartForm(page: Page) {
  await expect(page.getByRole("heading", { name: "Start cargo run" })).toBeVisible();
  await expect(page.locator(".cargo-start form")).toHaveAttribute("data-ready", "true");
}

export async function selectStartVessel(page: Page, name: string) {
  await waitForStartForm(page);
  const vessel = page.getByLabel("Vessel");
  if (await vessel.isVisible()) {
    const labels = await vessel.locator("option").allTextContents();
    const match = labels.find((label) => label === name || label.startsWith(`${name} ·`));
    if (match) {
      await vessel.selectOption({ label: match });
      await expect(vessel.locator("option:checked")).toHaveText(match);
      return;
    }
    await vessel.selectOption({ label: "New vessel" });
  }
  const shipName = page.getByLabel("Ship name");
  await expect(shipName).toBeVisible();
  await shipName.fill(name);
  await expect(shipName).toHaveValue(name);
}
