import { expect, test, type Page } from "@playwright/test";

const GUILD = "100000000000000001";

async function mockCargoHome(page: Page) {
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    if (path === "/api/me") return json({ user: { id: "200000000000000001", username: "josh", globalName: "Josh", avatar: null } });
    if (path === "/api/config") return json({ inviteUrl: null, origin: "http://127.0.0.1:5174", privacyContact: null });
    if (path === "/api/guilds") {
      return json({
        guilds: [{ id: GUILD, name: "My Ship Server", icon: null, canManage: true, canEditSettings: true, botInstalled: true, status: "active", cargoVisible: true }],
      });
    }
    if (path === `/api/guilds/${GUILD}/notifications/summary`) return json({ unreadCount: 0, notifications: [] });
    if (path === `/api/guilds/${GUILD}/cargo/me`) {
      return json({
        capabilities: { owner: true, administrator: true, manageGuild: true, reviewer: false },
        unavailable: false,
        cargoVisible: true,
        moduleEnabled: true,
        accessOn: true,
        reviewCount: 0,
        flaggedCount: 0,
        consent: { accepted: true, noticeVersion: "2026-12-30", readingAvailable: false },
        dashboard: { earnings: 0, paidRuns: 0, distanceMetres: 0, awaitingReview: 0, currencySymbol: "$MH", moneyUnit: "custom" },
      });
    }
    if (path === `/api/guilds/${GUILD}/cargo/runs`) return json({ runs: [] });
    if (path === `/api/guilds/${GUILD}/cargo/vessels`) return json({ vessels: [] });
    if (path === `/api/guilds/${GUILD}/cargo/ports`) {
      return json({
        ports: [
          { id: "pt0123456789abcdef01234567", name: "North Harbour", abbreviation: "NH", active: true, revision: 1 },
          { id: "pt0123456789abcdef01234568", name: "FJ Warner Docks", abbreviation: "FJ", active: true, revision: 1 },
        ],
      });
    }
    if (path.startsWith(`/api/guilds/${GUILD}/cargo/members`)) return json({ members: [] });
    if (path === `/api/guilds/${GUILD}/cargo/ready`) return json({ voiceChannel: "The Lounge", streaming: true });
    return json({});
  });
}

async function openStartModal(page: Page) {
  await mockCargoHome(page);
  await page.goto(`/app/${GUILD}/cargo`);
  await page.getByRole("button", { name: "Start run" }).click();
  await expect(page.getByRole("heading", { name: "Start cargo run" })).toBeVisible();
}

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
}

test.describe("modal pointer dismissal", () => {
  test("keeps the modal open when a drag starts inside and ends on the backdrop", async ({ page }) => {
    await openStartModal(page);
    const heading = page.getByRole("heading", { name: "Start cargo run" });
    const box = await heading.boundingBox();
    if (!box) throw new Error("missing heading");
    await drag(page, { x: box.x + 8, y: box.y + 8 }, { x: 8, y: 8 });
    await expect(heading).toBeVisible();
  });

  test("keeps the modal open when a press starts on the backdrop and ends inside", async ({ page }) => {
    await openStartModal(page);
    const heading = page.getByRole("heading", { name: "Start cargo run" });
    const box = await heading.boundingBox();
    if (!box) throw new Error("missing heading");
    await drag(page, { x: 8, y: 8 }, { x: box.x + 8, y: box.y + 8 });
    await expect(heading).toBeVisible();
  });

  test("dismisses the modal after a complete click on the backdrop", async ({ page }) => {
    await openStartModal(page);
    await page.mouse.click(8, 8);
    await expect(page.getByRole("heading", { name: "Start cargo run" })).toHaveCount(0);
  });

  test("does not dismiss the parent when a nested confirmation is used", async ({ page }) => {
    await page.goto("/dev/corporation");
    await page.getByRole("button", { name: "Manage" }).click();
    await page.getByRole("menuitem", { name: "Job offers" }).click();
    await expect(page.getByRole("heading", { name: "Job offers" })).toBeVisible();
    await page.getByRole("button", { name: "Actions for Riley" }).click();
    await page.getByRole("menuitem", { name: "Rescind offer" }).click();
    await expect(page.getByRole("heading", { name: "Rescind offer to Riley?" })).toBeVisible();
    const title = page.getByRole("heading", { name: "Rescind offer to Riley?" });
    const box = await title.boundingBox();
    if (!box) throw new Error("missing nested dialog");
    await drag(page, { x: box.x + 8, y: box.y + 8 }, { x: 8, y: 8 });
    await expect(page.getByRole("heading", { name: "Rescind offer to Riley?" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Job offers" })).toBeVisible();
  });

  test("keeps payroll open after selecting a wage and releasing outside", async ({ page }) => {
    await page.goto("/dev/corporation");
    await page.getByRole("button", { name: "Manage" }).click();
    await page.getByRole("menuitem", { name: "Payroll" }).click();
    await expect(page.getByRole("heading", { name: "Payroll" })).toBeVisible();
    await page.getByRole("button", { name: "Edit wage for Josh" }).click();
    const wage = page.getByLabel("Wage for Josh");
    const box = await wage.boundingBox();
    if (!box) throw new Error("missing wage input");
    await drag(page, { x: box.x + 4, y: box.y + 8 }, { x: 8, y: 8 });
    await expect(page.getByRole("heading", { name: "Payroll" })).toBeVisible();
    await expect(wage).toBeVisible();
  });

  test("blocks payroll backdrop dismissal while editing or confirming a wage", async ({ page }) => {
    await page.goto("/dev/corporation");
    await page.getByRole("button", { name: "Manage" }).click();
    await page.getByRole("menuitem", { name: "Payroll" }).click();
    await expect(page.getByRole("heading", { name: "Payroll" })).toBeVisible();
    await page.mouse.click(8, 8);
    await expect(page.getByRole("heading", { name: "Payroll" })).toHaveCount(0);

    await page.getByRole("button", { name: "Manage" }).click();
    await page.getByRole("menuitem", { name: "Payroll" }).click();
    await page.getByRole("button", { name: "Edit wage for Josh" }).click();
    await page.mouse.click(8, 8);
    await expect(page.getByRole("heading", { name: "Payroll" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("heading", { name: "Payroll" })).toHaveCount(0);

    await page.getByRole("button", { name: "Manage" }).click();
    await page.getByRole("menuitem", { name: "Payroll" }).click();
    await page.getByRole("button", { name: "Edit wage for Josh" }).click();
    await page.getByLabel("Wage for Josh").fill("15");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("heading", { name: "Confirm wage change" })).toBeVisible();
    await page.mouse.click(8, 8);
    await expect(page.getByRole("heading", { name: "Confirm wage change" })).toBeVisible();
    await page.locator(".wage-confirm-actions").getByRole("button", { name: "Back" }).click();
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.mouse.click(8, 8);
    await expect(page.getByRole("heading", { name: "Payroll" })).toHaveCount(0);
  });

  test("blocks profile backdrop dismissal only while there are unsaved changes", async ({ page }) => {
    await page.goto("/dev/corporation");
    await page.getByRole("button", { name: "Manage" }).click();
    await page.getByRole("menuitem", { name: "Edit profile" }).click();
    await expect(page.getByRole("heading", { name: "Edit company profile" })).toBeVisible();
    await page.mouse.click(8, 8);
    await expect(page.getByRole("heading", { name: "Edit company profile" })).toHaveCount(0);

    await page.getByRole("button", { name: "Manage" }).click();
    await page.getByRole("menuitem", { name: "Edit profile" }).click();
    await page.getByLabel("Introduction").fill("Changed slogan");
    await page.mouse.click(8, 8);
    await expect(page.getByRole("heading", { name: "Edit company profile" })).toBeVisible();
    await page.getByLabel("Introduction").fill("Waddup");
    await page.mouse.click(8, 8);
    await expect(page.getByRole("heading", { name: "Edit company profile" })).toHaveCount(0);

    await page.getByRole("button", { name: "Manage" }).click();
    await page.getByRole("menuitem", { name: "Edit profile" }).click();
    await page.getByLabel("Introduction").fill("Changed slogan");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("heading", { name: "Edit company profile" })).toHaveCount(0);

    await page.getByRole("button", { name: "Manage" }).click();
    await page.getByRole("menuitem", { name: "Edit profile" }).click();
    await page.getByLabel("Introduction").fill("Changed slogan");
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("heading", { name: "Edit company profile" })).toHaveCount(0);
  });
});
