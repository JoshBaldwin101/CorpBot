import { expect, test, type Page } from "@playwright/test";

const INSTALLED = "100000000000000001";
const OTHER = "100000000000000002";
const UNINSTALLED = "100000000000000003";
const INVITE = "https://discord.com/oauth2/authorize?client_id=100000000000000099";

type Guild = {
  id: string;
  name: string;
  icon: null;
  canManage: boolean;
  canEditSettings: boolean;
  botInstalled: boolean;
  status: string;
  cargoVisible: boolean;
};

function guild(id: string, name: string, installed: boolean): Guild {
  return {
    id,
    name,
    icon: null,
    canManage: true,
    canEditSettings: installed,
    botInstalled: installed,
    status: installed ? "active" : "not_installed",
    cargoVisible: false,
  };
}

async function mockDashboard(page: Page, guilds: Guild[]) {
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    if (path === "/api/me") return json({ user: { id: "200000000000000001", username: "josh", globalName: "Josh", avatar: null } });
    if (path === "/api/config") return json({ inviteUrl: INVITE, origin: "http://127.0.0.1:5175", privacyContact: null });
    if (path === "/api/guilds") return json({ guilds });
    const overview = path.match(/^\/api\/guilds\/([0-9]+)\/overview$/);
    if (overview) {
      const current = guilds.find((item) => item.id === overview[1]);
      return json({
        guildId: overview[1],
        guildName: current?.name ?? "Server",
        status: current?.status ?? "not_installed",
        botInstalled: Boolean(current?.botInstalled),
        canManage: true,
        canEditSettings: Boolean(current?.canEditSettings),
        balance: current?.botInstalled ? 1200 : null,
        currencyName: "Credits",
        currencySymbol: "$MH",
        transactions: [],
        basis: "cash",
        asOf: "2026-12-30T00:00:00.000Z",
        moneyUnit: "custom",
        features: { companiesEnabled: true },
        corporations: { status: "ok", items: [], total: 0 },
        availableCash: current?.botInstalled ? 1200 : null,
      });
    }
    if (path.endsWith("/overview/history")) {
      return json({
        guildId: path.split("/")[3],
        range: url.searchParams.get("range") ?? "1M",
        period: { start: null, end: "2026-12-30T00:00:00.000Z", label: "1M", detail: "No history" },
        basis: "cash",
        asOf: "2026-12-30T00:00:00.000Z",
        moneyUnit: "custom",
        currencySymbol: "$MH",
        opening: null,
        closing: null,
        change: null,
        changePercent: null,
        coverage: "none",
        points: [],
        breakdown: [],
      });
    }
    if (path.endsWith("/notifications/summary")) return json({ unreadCount: 0, notifications: [] });
    if (path.endsWith("/corporations")) return json({ companies: [], moneyUnit: "custom", currencySymbol: "$MH" });
    return json({});
  });
}

test.describe("dashboard installation restriction", () => {
  test("keeps the public landing Add to Discord button disabled", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("link", { name: "Join the Discord" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Sign in with Discord" })).toBeVisible();
    const add = page.getByRole("button", { name: "Add to Discord" });
    await expect(add).toBeDisabled();
    await expect(page.locator("#add-discord-soon")).toHaveText("Coming soon! Join the Discord test server to try it out now.");
  });

  test("shows a disabled Add server option and an empty state without installation instructions", async ({ page }) => {
    await mockDashboard(page, [guild(UNINSTALLED, "Alpha", false)]);
    await page.goto("/app");
    await expect(page.getByRole("heading", { name: "No servers available." })).toBeVisible();
    await expect(page.getByText("This account doesn't have a CorpBot server to open.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Add server" })).toHaveCount(0);
    await expect(page.getByText(/install CorpBot/i)).toHaveCount(0);

    await page.getByRole("button", { name: /Current server/ }).click();
    const addServer = page.getByRole("menuitem", { name: "Add server" });
    await expect(addServer).toBeVisible();
    await expect(addServer).toBeDisabled();
    await addServer.click({ force: true });
    await expect(page).toHaveURL(/\/app$/);
    await expect(page.getByRole("heading", { name: "Add server" })).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("tooltip")).toHaveCount(0);
  });

  test("returns direct add-server visits to the Dashboard landing route", async ({ page }) => {
    await mockDashboard(page, [guild(UNINSTALLED, "Alpha", false)]);
    await page.goto("/app/add-server");
    await expect(page).toHaveURL(/\/app$/);
    await expect(page.getByRole("heading", { name: "Add server" })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "No servers available." })).toBeVisible();
  });

  test("keeps installed server switching and hides installation actions", async ({ page }) => {
    await mockDashboard(page, [guild(INSTALLED, "Harbor", true), guild(OTHER, "Quay", true), guild(UNINSTALLED, "Alpha", false)]);
    await page.goto("/app");
    await expect(page).toHaveURL(new RegExp(`/app/${INSTALLED}$`));
    await expect(page.getByText("Cash balance")).toBeVisible();

    await page.getByRole("button", { name: /Current server/ }).click();
    const addServer = page.getByRole("menuitem", { name: "Add server" });
    await expect(addServer).toBeDisabled();
    await addServer.click({ force: true });
    await expect(page).toHaveURL(new RegExp(`/app/${INSTALLED}$`));
    await expect(page.getByRole("heading", { name: "Add server" })).toHaveCount(0);

    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: /Current server/ }).click();
    await page.getByRole("menuitem", { name: "Quay", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/app/${OTHER}$`));
    await expect(page.getByRole("button", { name: /Current server, Quay/ })).toBeVisible();

    await page.goto("/app/add-server");
    await expect(page).not.toHaveURL(/add-server/);
    await expect(page.getByRole("heading", { name: "Add server" })).toHaveCount(0);

    await page.goto(`/app/${UNINSTALLED}`);
    await expect(page.getByRole("heading", { name: "Alpha is unavailable." })).toBeVisible();
    await expect(page.getByRole("link", { name: "Add to Discord" })).toHaveCount(0);
    await expect(page.getByText("Install it, then refresh this page.")).toHaveCount(0);
  });
});
