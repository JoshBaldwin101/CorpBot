import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { cargoReviewerRunSchema } from "@corpbot/shared";

const GUILD = "100000000000000001";
const RUN = "v0123456789abcdef01234590";
const RUN_LOSS = "v0123456789abcdef01234591";
const EVIDENCE = "ev0123456789abcdef01234567";
const SHOTS = join(process.cwd(), "e2e", "screenshots");
const REF = join(process.cwd(), "..", "..", "CorpBot-Cargo-Handoff-v2", "reference");
const FALLBACK = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const MONITOR = existsSync(join(REF, "monitor.webp")) ? readFileSync(join(REF, "monitor.webp")) : FALLBACK;

function reviewerRun(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    number: 1201,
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
    evidence: [
      { id: "ev0123456789abcdef01234561", category: "before_loading", resized: false, removed: false, reviewerOnly: false, createdAt: "2026-12-28T12:10:00.000Z", readingStatus: "none" },
      { id: EVIDENCE, category: "distance_calculator", resized: true, removed: false, reviewerOnly: false, createdAt: "2026-12-28T16:00:00.000Z", readingStatus: "done" },
    ],
    messages: [],
    openRequest: null,
    queue: "review",
    calculatorEvidenceId: EVIDENCE,
    ownerUserId: "200000000000000002",
    ownerName: "oMoxxie",
    findings: [],
    attendanceSummary: "Complete",
    attendanceVerified: true,
    attendanceVerificationRequired: false,
    quoteHash: "quote-1",
    payout: 605,
    breakdown: { distanceBps: "500", amount: "605" },
    distanceBonusRemoved: false,
    readings: [{ field: "travelledKm", value: "37.4", source: "ai", actorUserId: null, createdAt: "2026-12-28T16:00:00.000Z", evidenceId: EVIDENCE }],
    events: [{ actorUserId: "200000000000000002", action: "submit", details: {}, createdAt: "2026-12-28T16:05:00.000Z" }],
    notes: [{ id: "n1", body: "Internal only" }],
    ...extra,
  };
}

async function mock(page: Page, run: Record<string, unknown>) {
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path.includes("/evidence/")) {
      await route.fulfill({ status: 200, contentType: "image/webp", body: MONITOR });
      return;
    }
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
        reviewCount: 1,
        flaggedCount: 0,
        consent: { accepted: true, noticeVersion: "2026-12-30", readingAvailable: false },
        dashboard: { earnings: 0, paidRuns: 0, distanceMetres: 0, awaitingReview: 1, currencySymbol: "$MH", moneyUnit: "custom" },
      });
    }
    if (path === `/api/guilds/${GUILD}/cargo/runs/${run.id}`) return json({ view: "reviewer", run });
    if (path.endsWith("/attendance")) {
      return json({
        summary: {
          row: { text: "Complete" },
          totals: { activeMs: 180000, voicePresentMs: 180000, voiceAbsentMs: 0, voiceUnknownMs: 0, streamPresentMs: 180000, streamAbsentMs: 0, streamUnknownMs: 0, voiceObserved: true, streamObserved: true },
          verificationRequired: false,
        },
        intervals: [{ id: "in1", kind: "voice", status: "present", channel_name: "The Lounge", started_at: "2026-12-28T12:00:00.000Z", ended_at: "2026-12-28T16:00:00.000Z" }],
      });
    }
    return json({});
  });
}

for (const width of [1440, 390]) {
  test.describe(`cargo reviewer tools ${width}px`, () => {
    test("opens dedicated correction, request, history and attendance interfaces", async ({ page }) => {
      const run = reviewerRun(RUN);
      cargoReviewerRunSchema.parse(run);
      await mock(page, run);
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.goto(`/app/${GUILD}/cargo/${RUN}`);
      await expect(page.getByText("Correct a reading")).toHaveCount(0);
      await expect(page.getByText("Ask for evidence")).toHaveCount(0);
      await page.getByRole("button", { name: "37.4 km" }).click();
      await expect(page.getByRole("dialog", { name: "Correct a reading" })).toBeVisible();
      await expect(page.getByText("Current source · Image scan")).toBeVisible();
      await expect(page.getByText("Associated photograph")).toBeVisible();
      await page.getByRole("button", { name: "Cancel" }).click();

      await page.getByRole("button", { name: "More reviewer actions" }).click();
      await page.getByRole("menuitem", { name: "Request evidence" }).click();
      await expect(page.getByRole("dialog", { name: "Request evidence" })).toBeVisible();
      await expect(page.getByText("Message to player")).toBeVisible();
      await expect(page.getByText("Payment stays on hold while you wait.")).toBeVisible();
      await page.getByRole("button", { name: "Cancel" }).click();

      await page.getByRole("button", { name: "More reviewer actions" }).click();
      await page.getByRole("menuitem", { name: "Review history" }).click();
      await expect(page.getByText("Voyage submitted")).toBeVisible();
      await expect(page.getByRole("dialog", { name: "Review history" }).getByText("Image scan", { exact: true })).toBeVisible();
      await expect(page.getByText("submit", { exact: true })).toHaveCount(0);
      await page.keyboard.press("Escape");

      await page.getByRole("button", { name: "Verified" }).click();
      await expect(page.getByRole("dialog", { name: "Attendance" })).toBeVisible();
      await expect(page.getByRole("dialog", { name: "Attendance" }).getByText("Voice present")).toBeVisible();
      await expect(page.getByRole("dialog", { name: "Attendance" }).getByText("Missing observation is not treated as confirmed absence.")).toBeVisible();
      mkdirSync(SHOTS, { recursive: true });
      await page.screenshot({ path: join(SHOTS, `reviewer-tools-${width}.png`), fullPage: true });
    });

    test("hides ordinary delivery measurements on a full-loss voyage", async ({ page }) => {
      const run = reviewerRun(RUN_LOSS, {
        outcome: "abandoned",
        queue: "flagged",
        payout: null,
        estimate: null,
        breakdown: null,
        playerStatement: "Took on water and left the ship.",
        evidence: [],
        calculatorEvidenceId: null,
      });
      cargoReviewerRunSchema.parse(run);
      await mock(page, run);
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.goto(`/app/${GUILD}/cargo/${RUN_LOSS}`);
      await expect(page.getByText("Vessel abandoned").first()).toBeVisible();
      await expect(page.getByText("Coal delivered")).toHaveCount(0);
      await expect(page.getByText("Max speed")).toHaveCount(0);
      await expect(page.getByText("Not reached")).toBeVisible();
      await page.getByRole("button", { name: "More reviewer actions" }).click();
      await expect(page.getByRole("menuitem", { name: "Correct a reading" })).toHaveCount(0);
    });
  });
}
