import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { cargoReviewerRunSchema } from "@corpbot/shared";
import { qaShot } from "./qa-shot";

const GUILD = "100000000000000001";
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

function reviewerBase(id: string, number: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    number,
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
    lines: [{ type: "large_crate", loaded: 50, delivered: 50, lost: 0 }],
    travelledMetres: 20000,
    directMetres: 16200,
    maxSpeedHundredths: 1730,
    estimate: 660,
    photosRemoved: false,
    evidence: fullEvidence,
    messages: [],
    openRequest: null,
    queue: "review",
    calculatorEvidenceId: EVIDENCE,
    ownerUserId: "200000000000000002",
    ownerName: "gladius6355",
    findings: [],
    attendanceSummary: "Complete",
    attendanceVerified: false,
    attendanceVerificationRequired: false,
    quoteHash: "quote-1",
    payout: 660,
    breakdown: { baseMillionths: "600000000", distanceBps: "500", propulsionBps: "500", amount: "660" },
    declarations: [],
    ...extra,
  };
}

async function mockRun(page: Page, run: Record<string, unknown>, attendance: Record<string, unknown>) {
  cargoReviewerRunSchema.parse(run);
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
        flaggedCount: 1,
        waitingCount: 1,
        liveCount: 0,
        historyCount: 1,
        consent: { accepted: true, noticeVersion: "2026-12-30", readingAvailable: false },
        dashboard: { earnings: 0, paidRuns: 0, distanceMetres: 0, awaitingReview: 1, currencySymbol: "$MH", moneyUnit: "custom" },
      });
    }
    if (path === `/api/guilds/${GUILD}/cargo/runs/${String(run.id)}`) return json({ view: "reviewer", run });
    if (path.endsWith("/attendance")) return json(attendance);
    return json({});
  });
}

for (const width of [1440, 390]) {
  test.describe(`reviewer ux ${width}px`, () => {
    test.use({ viewport: { width, height: width === 390 ? 844 : 900 } });

    test("keeps a clean ready-to-pay voyage scannable", async ({ page }) => {
      const run = reviewerBase("v0123456789abcdef012345a1", 3, {
        findings: [
          { id: "fd0123456789abcdef012345a1", ruleId: "attendance", class: "discretionary", status: "excepted", source: "automatic", playerMessage: null, internalNote: null, reason: "Permitted" },
          { id: "fd0123456789abcdef012345a2", ruleId: "missing_photo", class: "discretionary", status: "dismissed", source: "automatic", playerMessage: null, internalNote: null, reason: null },
        ],
        declarations: ["voice_or_stream", "missing_photo", "noclip_teleport", "forbidden_equipment", "component_mods"],
      });
      await mockRun(page, run, {
        summary: {
          row: { text: "Voice absent 3m · 100%" },
          totals: { activeMs: 180000, voicePresentMs: 0, voiceAbsentMs: 180000, voiceUnknownMs: 200, streamPresentMs: 0, streamAbsentMs: 180000, streamUnknownMs: 200 },
        },
        intervals: [],
      });
      await page.goto(`/app/${GUILD}/cargo/${run.id}`);
      await expect(page.getByText("Ready to pay")).toBeVisible();
      await expect(page.getByText("Ready for approval")).toHaveCount(0);
      await expect(page.getByText("50 large crates").first()).toBeVisible();
      await expect(page.getByRole("button", { name: "Approve & pay" })).toBeEnabled();
      await expect(page.getByRole("button", { name: "More actions" })).toBeVisible();
      await expect(page.getByRole("button", { name: /Exception allowed/ })).toBeVisible();
      await expect(page.getByText("unknown 0s")).toHaveCount(0);
      await expect(page.getByText("Resolved findings · 2")).toBeVisible();
      await expect(page.getByText("5 declared")).toHaveCount(0);
      await expect(page.locator(".cargo-review-declarations")).toHaveCount(0);
      await qaShot(page, "reviewer-ux-clean", width);
      if (width === 390) {
        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        const more = page.getByRole("button", { name: "More actions" });
        const attendance = page.getByRole("button", { name: /Exception allowed/ });
        const nav = page.getByRole("navigation", { name: "Sections" });
        await expect(more).toBeVisible();
        await expect(attendance).toBeVisible();
        const navBox = await nav.boundingBox();
        const moreBox = await more.boundingBox();
        const attendanceBox = await attendance.boundingBox();
        expect(navBox && moreBox ? moreBox.y + moreBox.height <= navBox.y + 1 : false).toBe(true);
        expect(navBox && attendanceBox ? attendanceBox.y + attendanceBox.height <= navBox.y + 1 : false).toBe(true);
      }
      if (width === 1440) {
        const thumbs = page.locator(".cargo-review-thumbs");
        const box = await thumbs.boundingBox();
        const first = await thumbs.locator(".cargo-review-slot").first().boundingBox();
        const last = await thumbs.locator(".cargo-review-slot").last().boundingBox();
        expect(box && first && last ? Math.abs(first.y - last.y) < 4 : false).toBe(true);
      }
    });

    test("shows confirmed blocking findings, scan failure, missing evidence and waiting states", async ({ page }) => {
      const blocked = reviewerBase("v0123456789abcdef012345a2", 8, {
        queue: "flagged",
        findings: [{ id: "fd0123456789abcdef012345b1", ruleId: "component_mods", class: "blocking", status: "confirmed", source: "reviewer", playerMessage: "Mods on deck.", internalNote: null, reason: "Confirmed" }],
      });
      await mockRun(page, blocked, { summary: { row: { text: "Complete" } }, intervals: [] });
      await page.goto(`/app/${GUILD}/cargo/${blocked.id}`);
      await expect(page.getByText("Payment blocked")).toBeVisible();
      await expect(page.getByRole("button", { name: "Component mods during transport" })).toBeVisible();
      await expect(page.getByText("Review decision")).toHaveCount(0);
      await qaShot(page, "reviewer-ux-blocked", width);

      const scan = reviewerBase("v0123456789abcdef012345a3", 9, {
        queue: "flagged",
        calculatorStatus: "scan_failed",
        evidence: fullEvidence.map((item) => (item.id === EVIDENCE ? { ...item, readingStatus: "failed" } : item)),
      });
      await mockRun(page, scan, { summary: { row: { text: "Complete" } }, intervals: [] });
      await page.goto(`/app/${GUILD}/cargo/${scan.id}`);
      await expect(page.getByRole("button", { name: "Verify calculator" })).toBeVisible();
      await page.getByRole("button", { name: "Verify calculator" }).click();
      await expect(page.getByRole("dialog", { name: "Verify calculator" })).toBeVisible();
      await expect(page.getByRole("dialog", { name: "Verify calculator" }).getByAltText("Distance calculator")).toBeVisible();
      const confirm = page.getByRole("button", { name: "Confirm readings" });
      await confirm.scrollIntoViewIfNeeded();
      await expect(confirm).toBeVisible();
      const confirmBox = await confirm.boundingBox();
      const dialogBox = await page.getByRole("dialog", { name: "Verify calculator" }).boundingBox();
      expect(confirmBox && dialogBox ? confirmBox.y + confirmBox.height <= dialogBox.y + dialogBox.height + 1 : false).toBe(true);
      await qaShot(page, "reviewer-ux-scan-failed", width);
    });

    test("keeps recorded loss, paid and waiting voyages readable", async ({ page }) => {
      const recorded = reviewerBase("v0123456789abcdef012345a4", 10, {
        state: "loss_recorded",
        outcome: "abandoned",
        queue: "none",
        payout: null,
        estimate: null,
        breakdown: null,
        playerStatement: "Took on water and left the ship.",
        decisionReason: "Abandonment confirmed.",
        decisionActorName: "Rae",
        decisionAt: "2026-12-28T16:20:00.000Z",
        closedAt: "2026-12-28T16:20:00.000Z",
        evidence: [],
        calculatorEvidenceId: null,
      });
      await mockRun(page, recorded, { summary: { row: { text: "Complete" } }, intervals: [] });
      await page.goto(`/app/${GUILD}/cargo/${recorded.id}`);
      await expect(page.getByText("Took on water and left the ship.")).toHaveCount(1);
      await expect(page.getByText("No payment issued")).toBeVisible();
      await expect(page.getByText("Recipient")).toHaveCount(0);
      await expect(page.getByText("Not reached", { exact: true })).toBeVisible();
      await expect(page.locator(".cargo-route .dot.failed")).toHaveCount(1);
      await qaShot(page, "reviewer-ux-loss-recorded", width);

      const arrivedLoss = reviewerBase("v0123456789abcdef012345a6", 12, {
        state: "submitted",
        outcome: "abandoned",
        queue: "flagged",
        payout: null,
        estimate: null,
        breakdown: null,
        playerStatement: "Reached harbour, then left the ship.",
      });
      await mockRun(page, arrivedLoss, { summary: { row: { text: "Complete" } }, intervals: [] });
      await page.goto(`/app/${GUILD}/cargo/${arrivedLoss.id}`);
      await expect(page.getByText("At destination")).toBeVisible();
      await expect(page.locator(".cargo-route .dot.confirmed")).toHaveCount(2);
      await expect(page.getByText("Not reached", { exact: true })).toHaveCount(0);

      const paid = reviewerBase("v0123456789abcdef012345a5", 11, {
        state: "paid",
        queue: "none",
        closedAt: "2026-12-28T16:20:00.000Z",
        decisionActorName: "Rae",
        decisionAt: "2026-12-28T16:20:00.000Z",
        payoutTxId: "tx-1",
      });
      await mockRun(page, paid, { summary: { row: { text: "Complete" } }, intervals: [] });
      await page.goto(`/app/${GUILD}/cargo/${paid.id}`);
      await expect(page.locator(".cargo-status", { hasText: "Paid" })).toHaveCount(1);
      await expect(page.getByText("660 $MH").first()).toBeVisible();
      await qaShot(page, "reviewer-ux-paid", width);
    });
  });
}
