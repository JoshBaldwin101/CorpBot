import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { mockLocalAvatars } from "./avatar-fixtures";
import { qaShot, waitForSettledAvatars } from "./qa-shot";

const GUILD = "100000000000000001";
const RUN = "v0123456789abcdef01234567";
const EVIDENCE = "ev0123456789abcdef01234567";
const REF = join(process.cwd(), "..", "..", "CorpBot-Cargo-Handoff-v2", "reference");
const FALLBACK = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const MONITOR = existsSync(join(REF, "monitor.webp")) ? readFileSync(join(REF, "monitor.webp")) : FALLBACK;

const fullEvidence = [
  { id: "ev0123456789abcdef01234561", category: "before_loading", resized: false, removed: false, reviewerOnly: false, createdAt: "2026-12-28T12:10:00.000Z", readingStatus: "none" },
  { id: "ev0123456789abcdef01234562", category: "during_loading", resized: false, removed: false, reviewerOnly: false, createdAt: "2026-12-28T12:20:00.000Z", readingStatus: "none" },
  { id: "ev0123456789abcdef01234563", category: "departure", resized: false, removed: false, reviewerOnly: false, createdAt: "2026-12-28T12:40:00.000Z", readingStatus: "none" },
  { id: "ev0123456789abcdef01234564", category: "during_voyage", resized: false, removed: false, reviewerOnly: false, createdAt: "2026-12-28T14:00:00.000Z", readingStatus: "none" },
  { id: "ev0123456789abcdef01234565", category: "arrival", resized: false, removed: false, reviewerOnly: false, createdAt: "2026-12-28T15:50:00.000Z", readingStatus: "none" },
  { id: "ev0123456789abcdef01234568", category: "cargo_amount", resized: false, removed: false, reviewerOnly: false, createdAt: "2026-12-28T16:01:00.000Z", readingStatus: "done" },
  { id: EVIDENCE, category: "distance_calculator", resized: true, removed: false, reviewerOnly: false, createdAt: "2026-12-28T16:00:00.000Z", readingStatus: "done" },
];

async function mockCargo(page: Page) {
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path.includes("/evidence/")) {
      await route.fulfill({ status: 200, contentType: "image/webp", body: MONITOR });
      return;
    }
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    if (path === "/api/me") {
      return json({
        user: {
          id: "200000000000000003",
          username: "rae",
          globalName: "Rae",
          avatar: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
        },
      });
    }
    if (path === "/api/config") return json({ inviteUrl: null, origin: "http://127.0.0.1:5175", privacyContact: null });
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
        reviewCount: 1,
        flaggedCount: 0,
        waitingCount: 0,
        liveCount: 0,
        historyCount: 0,
        consent: { accepted: true, noticeVersion: "2026-12-30", readingAvailable: false },
        dashboard: { earnings: 0, paidRuns: 0, distanceMetres: 0, awaitingReview: 0, currencySymbol: "$MH", moneyUnit: "custom" },
      });
    }
    if (path === `/api/guilds/${GUILD}/cargo/runs`) {
      return json({
        runs: [
          {
            id: RUN,
            number: 1048,
            state: "submitted",
            outcome: "delivered",
            ownerName: "oMoxxie",
            ownerUserId: "200000000000000004",
            ownerUsername: "omoxxie",
            ownerAvatar: "c1b2c3d4e5f6789012345678abcdef01",
            ownerGuildAvatar: "abababababababababababababababab",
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
          },
        ],
        total: 1,
        counts: { review: 1, flagged: 0, waiting: 0, live: 0, history: 0 },
      });
    }
    if (path === `/api/guilds/${GUILD}/cargo/runs/${RUN}`) {
      return json({
        view: "reviewer",
        run: {
          id: RUN,
          number: 1048,
          state: "submitted",
          outcome: "delivered",
          departure: "yes",
          version: 4,
          editVersion: 3,
          vesselName: "Oconomowoc",
          propulsion: "steam",
          fromPort: "North Harbour",
          toPort: "FJ Warner Docks",
          startedAt: "2026-12-28T12:00:00.000Z",
          endedAt: "2026-12-28T16:00:00.000Z",
          submittedAt: "2026-12-28T16:05:00.000Z",
          closedAt: null,
          lines: [{ type: "coal", loaded: 150262, delivered: 150262, lost: 0 }],
          travelledMetres: 37400,
          directMetres: 22500,
          maxSpeedHundredths: 1410,
          estimate: 605,
          photosRemoved: false,
          evidence: fullEvidence,
          messages: [],
          openRequest: null,
          queue: "review",
          calculatorEvidenceId: EVIDENCE,
          calculatorStatus: "ready",
          ownerUserId: "200000000000000004",
          ownerName: "oMoxxie",
          ownerUsername: "omoxxie",
          ownerAvatar: "c1b2c3d4e5f6789012345678abcdef01",
          ownerGuildAvatar: "abababababababababababababababab",
          findings: [],
          attendanceSummary: "Complete",
          attendanceVerified: true,
          attendanceVerificationRequired: false,
          quoteHash: "quote-1",
          payout: 605,
          breakdown: {
            baseMillionths: "525917000",
            distanceBps: "500",
            speedBps: "500",
            propulsionBps: "500",
            bonusBps: "1500",
            amount: "605",
          },
        },
      });
    }
    if (path.endsWith("/attendance")) {
      return json({
        summary: { row: { text: "Complete" }, totals: { activeMs: 1, voiceAbsentMs: 0, voiceUnknownMs: 0, streamAbsentMs: 0, streamUnknownMs: 0 } },
        intervals: [],
      });
    }
    return json({});
  });
}

for (const width of [1440, 390]) {
  test.describe(`identity QA ${width}px`, () => {
    test.use({ viewport: { width, height: width === 390 ? 844 : 900 } });

    test("captures identity popovers, corporation members, cargo queue and voyage", async ({ page }) => {
      await mockLocalAvatars(page);
      await page.goto("/dev/corporation");
      await expect(page.getByRole("button", { name: "Identity for Josh" }).first()).toBeVisible();
      await expect(page.getByRole("button", { name: "Identity for Harbor Ensign" })).toBeVisible();
      await waitForSettledAvatars(page);
      await qaShot(page, "identity-corporation-members", width);

      await page.getByRole("button", { name: "Identity for Harbor Ensign" }).click();
      const profile = page.locator(".member-identity-popover");
      await expect(profile).toBeVisible();
      await expect(profile.getByText("Harbor Ensign")).toBeVisible();
      await expect(profile.getByText("@ensign")).toBeVisible();
      await waitForSettledAvatars(page);
      await qaShot(page, "identity-profile-popover", width);
      await page.keyboard.press("Escape");

      await page.getByRole("button", { name: "Identity for Josh" }).first().click();
      const josh = page.locator(".member-identity-popover");
      await expect(josh.getByText("@josh")).toBeVisible();
      await page.keyboard.press("Escape");

      await page.getByRole("button", { name: "Manage" }).click();
      await page.getByRole("menuitem", { name: "Payroll" }).click();
      await page.getByRole("dialog", { name: "Payroll" }).getByRole("button", { name: "Identity for Josh" }).click();
      const modalProfile = page.locator(".member-identity-popover");
      await expect(modalProfile).toBeVisible();
      await expect(modalProfile.getByText("@josh")).toBeVisible();
      await waitForSettledAvatars(page);
      await qaShot(page, "identity-modal-popover", width);
      await page.keyboard.press("Escape");
      await page.getByRole("dialog", { name: "Payroll" }).getByRole("button", { name: "Close" }).click();

      await mockCargo(page);
      await page.goto(`/app/${GUILD}/cargo`);
      await expect(page.getByRole("link", { name: /#1048/ })).toBeVisible();
      await expect(page.getByText("Ready to pay")).toBeVisible();
      await waitForSettledAvatars(page);
      await qaShot(page, "identity-cargo-queue", width);
      await page.getByRole("link", { name: /#1048/ }).click();
      await expect(page.getByRole("button", { name: "Identity for oMoxxie" })).toBeVisible();
      await expect(page.getByText("Ready to pay")).toBeVisible();
      await expect(page.getByText("No calculator screenshot is attached.")).toHaveCount(0);
      await waitForSettledAvatars(page);
      await qaShot(page, "identity-cargo-voyage", width);
    });
  });
}
