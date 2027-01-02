import { expect, test, type Page } from "@playwright/test";

const GUILD = "100000000000000001";
const LONG = "Alexandria-Constantinople-North-Harbour-Master";

function item(partial: Record<string, unknown>) {
  return {
    id: "v0123456789abcdef01234567",
    number: 1048,
    state: "submitted",
    outcome: "delivered",
    ownerName: "oMoxxie",
    ownerUserId: "200000000000000002",
    ownerUsername: "omoxxie",
    ownerAvatar: "c1b2c3d4e5f6789012345678abcdef01",
    ownerGuildAvatar: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    vesselName: "Oconomowoc",
    fromPort: "North Harbour",
    toPort: "FJ Warner Docks",
    startedAt: "2026-12-28T12:00:00.000Z",
    endedAt: "2026-12-28T16:00:00.000Z",
    submittedAt: "2026-12-28T16:05:00.000Z",
    closedAt: null,
    lines: [{ type: "coal", loaded: 150262, delivered: 150262, lost: 0 }],
    estimate: 605,
    payout: 605,
    queue: "review",
    overdue: false,
    evidenceReceived: false,
    openRequestStatus: null,
    issueCount: 0,
    issueLabel: null,
    ...partial,
  };
}

const pending = item({});
const flagged = item({
  id: "v0123456789abcdef01234571",
  number: 1041,
  queue: "flagged",
  issueCount: 2,
  issueLabel: "2 issues · Component mods during transport",
  ownerName: LONG,
  vesselName: `${LONG} Express`,
  fromPort: `${LONG} Docks`,
});
const waiting = item({
  id: "v0123456789abcdef01234581",
  number: 1060,
  queue: "waiting",
  openRequestStatus: "open",
  issueLabel: "Waiting for player",
});
const replied = item({
  id: "v0123456789abcdef01234582",
  number: 1061,
  queue: "review",
  evidenceReceived: true,
  openRequestStatus: "answered",
  issueLabel: "Evidence received",
});
const live = item({
  id: "v0123456789abcdef01234568",
  number: 1049,
  state: "active",
  outcome: null,
  queue: "live",
  submittedAt: null,
  endedAt: null,
  payout: null,
  estimate: null,
});
const paused = item({
  id: "v0123456789abcdef01234569",
  number: 1050,
  state: "paused",
  outcome: null,
  queue: "live",
  submittedAt: null,
  endedAt: null,
  payout: null,
  estimate: null,
});
const abandoned = item({
  id: "v0123456789abcdef01234574",
  number: 1052,
  queue: "flagged",
  outcome: "abandoned",
  issueCount: 1,
  issueLabel: "Vessel abandoned",
  payout: null,
  estimate: null,
});
const paid = item({
  id: "v0123456789abcdef01234572",
  number: 1046,
  state: "paid",
  queue: "none",
  closedAt: "2026-12-28T16:20:00.000Z",
});
const reversed = item({
  id: "v0123456789abcdef01234583",
  number: 1040,
  state: "reversed",
  queue: "none",
  closedAt: "2026-12-28T18:00:00.000Z",
  payout: 605,
});

async function mockQueue(page: Page, options: { empty?: boolean } = {}) {
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    if (path === "/api/me") return json({ user: { id: "200000000000000003", username: "rae", globalName: "Rae", avatar: null } });
    if (path === "/api/config") return json({ inviteUrl: null, origin: "http://127.0.0.1:5173", privacyContact: "privacy@corpbot.app" });
    if (path === "/api/guilds") {
      return json({ guilds: [{ id: GUILD, name: "My Ship Server", icon: null, canManage: false, canEditSettings: false, botInstalled: true, status: "active", cargoVisible: true }] });
    }
    if (path === `/api/guilds/${GUILD}/notifications/summary`) return json({ unreadCount: 0 });
    if (path === `/api/guilds/${GUILD}/cargo/me`) {
      return json({
        capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: true },
        unavailable: false,
        cargoVisible: true,
        moduleEnabled: true,
        accessOn: true,
        reviewCount: options.empty ? 0 : 2,
        flaggedCount: options.empty ? 0 : 2,
        waitingCount: options.empty ? 0 : 1,
        liveCount: options.empty ? 0 : 2,
        historyCount: options.empty ? 0 : 2,
        consent: { accepted: true, noticeVersion: "2026-12-30", readingAvailable: false },
        dashboard: { earnings: 0, paidRuns: 0, distanceMetres: 0, awaitingReview: 0, currencySymbol: "$MH", moneyUnit: "custom" },
      });
    }
    if (path === `/api/guilds/${GUILD}/cargo/runs`) {
      const scope = url.searchParams.get("scope");
      const counts = { review: options.empty ? 0 : 2, flagged: options.empty ? 0 : 2, waiting: options.empty ? 0 : 1, live: options.empty ? 0 : 2, history: options.empty ? 0 : 2 };
      if (options.empty) return json({ runs: [], total: 0, counts });
      if (scope === "review") return json({ runs: [pending, replied], total: 2, counts });
      if (scope === "flagged") return json({ runs: [flagged, abandoned], total: 2, counts });
      if (scope === "waiting") return json({ runs: [waiting], total: 1, counts });
      if (scope === "live") return json({ runs: [live, paused], total: 2, counts });
      if (scope === "history") return json({ runs: [paid, reversed], total: 2, counts });
      return json({ runs: [], total: 0, counts });
    }
    if (path === `/api/guilds/${GUILD}/cargo/runs/${pending.id}`) {
      return json({
        view: "reviewer",
        run: {
          ...pending,
          departure: "yes",
          version: 4,
          editVersion: 3,
          photosRemoved: false,
          evidence: [],
          messages: [],
          openRequest: null,
          ownerUserId: "200000000000000002",
          findings: [],
          attendanceSummary: "Complete",
          quoteHash: "quote-1",
          breakdown: null,
        },
      });
    }
    return json({});
  });
}

for (const width of [1440, 390]) {
  test.describe(`reviewer queue ${width}px`, () => {
    test.use({ viewport: { width, height: width === 390 ? 844 : 900 } });

    test("shows five categories, mixed statuses, long names and no queue payment", async ({ page }) => {
      await mockQueue(page);
      await page.goto(`/app/${GUILD}/cargo`);
      await expect(page.getByRole("tab", { name: /Review · 4/ })).toHaveAttribute("aria-selected", "true");
      await expect(page.getByRole("button", { name: "Approve & pay" })).toHaveCount(0);
      await expect(page.getByText("Ready to pay")).toBeVisible();
      await expect(page.getByText("Evidence received").first()).toBeVisible();
      await expect(page.getByText("605 $MH").first()).toBeVisible();
      await expect(page.getByText("150,262 pieces of coal").first()).toBeVisible();
      await expect(page.getByText(LONG).first()).toBeVisible();
      await expect(page.getByText("2 issues")).toBeVisible();
      await expect(page.getByText("Component mods during transport")).toBeVisible();
      await expect(page.getByText("2 issues · Component mods during transport")).toHaveCount(0);
      await expect(page.getByText("Vessel abandoned")).toBeVisible();

      await page.getByRole("tab", { name: /Awaiting evidence · 1/ }).click();
      await expect(page.getByText("Waiting for player").first()).toBeVisible();

      await page.getByRole("tab", { name: /Underway · 2/ }).click();
      await expect(page.getByRole("link", { name: /#1049/ }).getByText("Underway")).toBeVisible();
      await expect(page.getByText("Paused")).toBeVisible();

      await page.getByRole("tab", { name: /History · 2/ }).click();
      await expect(page.locator(".cargo-queue-status", { hasText: "Paid" })).toBeVisible();
      await expect(page.locator(".cargo-queue-status", { hasText: "Reversed" })).toBeVisible();
      await expect(page.getByText("+605 $MH").first()).toBeVisible();

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
      expect(overflow).toBe(false);

      await page.getByRole("tab", { name: /Review · 4/ }).click();
      await expect(page.getByRole("link", { name: /#1048/ }).getByText("oMoxxie")).toBeVisible();
      await page.getByRole("link", { name: /#1048/ }).click();
      await expect(page.getByRole("link", { name: "Cargo runs" })).toBeVisible();
      await page.getByRole("main").getByRole("link", { name: "Cargo runs" }).click();
      await expect(page.getByRole("tab", { name: /Review · 4/ })).toHaveAttribute("aria-selected", "true");
    });

    test("keeps Review voyages reachable when the flagged queue fails", async ({ page }) => {
      await mockQueue(page);
      await page.route(`**/api/guilds/${GUILD}/cargo/runs?**`, async (route) => {
        const url = new URL(route.request().url());
        if (url.searchParams.get("scope") === "flagged") {
          await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { message: "Flagged voyages could not be loaded." } }) });
          return;
        }
        await route.fallback();
      });
      await page.goto(`/app/${GUILD}/cargo?scope=review`);
      await expect(page.getByRole("link", { name: /#1048/ })).toBeVisible();
      await expect(page.getByText("Ready to pay")).toBeVisible();
      await expect(page.getByText("Flagged voyages could not be loaded.")).toBeVisible();
    });

    test("shows empty queues and keeps player navigation available", async ({ page }) => {
      await mockQueue(page, { empty: true });
      await page.goto(`/app/${GUILD}/cargo?scope=review`);
      await expect(page.getByText("No voyages waiting for review.")).toBeVisible();
      await expect(page.getByRole("tab", { name: /Review · 0/ })).toBeVisible();
      await page.getByRole("tab", { name: /Awaiting evidence · 0/ }).click();
      await expect(page.getByText("No voyages waiting for evidence.")).toBeVisible();
      await page.getByRole("tab", { name: /Underway · 0/ }).click();
      await expect(page.getByText("No voyages underway.")).toBeVisible();
      await page.getByRole("tab", { name: /History · 0/ }).click();
      await expect(page.getByText("No completed voyages.")).toBeVisible();
      await page.getByRole("tab", { name: "My runs" }).click();
      await expect(page.getByRole("heading", { name: "Cargo runs" })).toBeVisible();
    });
  });
}
