import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { cargoReviewerRunSchema } from "@corpbot/shared";
import { qaShot } from "./qa-shot";

const GUILD = "100000000000000001";
const RUN_CLEAN = "v0123456789abcdef01234570";
const RUN_FLAGGED = "v0123456789abcdef01234571";
const RUN_MISSING = "v0123456789abcdef01234577";
const RUN_LOSS = "v0123456789abcdef01234574";
const RUN_PAID = "v0123456789abcdef01234572";
const RUN_UNREADABLE = "v0123456789abcdef01234578";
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

function reviewerBase(id: string, number: number, state: string) {
  return {
    id,
    number,
    state,
    outcome: state === "paid" ? "delivered" : "delivered",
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
    closedAt: state === "paid" ? "2026-12-28T16:20:00.000Z" : null,
    lines: [{ type: "coal", loaded: 150262, delivered: 150262, lost: 0 }],
    travelledMetres: 37400,
    directMetres: 22500,
    maxSpeedHundredths: 1410,
    estimate: 605,
    photosRemoved: false,
    evidence: fullEvidence,
    messages: [],
    openRequest: null,
    queue: state === "submitted" ? "review" : "none",
    calculatorEvidenceId: EVIDENCE,
    ownerUserId: "200000000000000002",
    ownerName: "oMoxxie",
    ownerUsername: "omoxxie",
    ownerAvatar: "c1b2c3d4e5f6789012345678abcdef01",
    ownerGuildAvatar: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    findings: [],
    attendanceSummary: "Complete",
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
    distanceBonusRemoved: false,
    payoutTxId: state === "paid" ? "tx-2198" : null,
  };
}

const cleanRun = reviewerBase(RUN_CLEAN, 1048, "submitted");
const flaggedRun = {
  ...reviewerBase(RUN_FLAGGED, 1041, "submitted"),
  queue: "flagged",
  findings: [
    {
      id: "fd0123456789abcdef01234567",
      ruleId: "component_mods",
      class: "blocking",
      status: "open",
      source: "reviewer",
      playerMessage: "Component mods reported during the voyage.",
      internalNote: null,
      reason: null,
    },
  ],
};
const missingRun = {
  ...reviewerBase(RUN_MISSING, 1042, "submitted"),
  queue: "flagged",
  evidence: fullEvidence.filter((item) => item.category === "distance_calculator" || item.category === "during_loading"),
  findings: [
    {
      id: "fd0123456789abcdef01234568",
      ruleId: "missing_photo",
      class: "discretionary",
      status: "open",
      source: "automatic",
      playerMessage: "Before loading, departure, during voyage, arrival",
      internalNote: null,
      reason: null,
    },
  ],
};
const lossRun = {
  ...reviewerBase(RUN_LOSS, 1052, "submitted"),
  outcome: "abandoned",
  queue: "flagged",
  estimate: null,
  payout: null,
  breakdown: null,
  playerStatement: "Took on water and left the ship.",
  evidence: [],
  calculatorEvidenceId: null,
};
const paidRun = { ...reviewerBase(RUN_PAID, 1046, "paid"), payoutTxId: "tx-2198" };
const unreadableRun = {
  ...reviewerBase(RUN_UNREADABLE, 1043, "submitted"),
  queue: "flagged",
  evidence: fullEvidence.filter((item) => item.category !== "distance_calculator"),
  calculatorEvidenceId: null,
  calculatorStatus: "missing",
  findings: [
    {
      id: "fd0123456789abcdef01234569",
      ruleId: "calculator_missing",
      class: "blocking",
      status: "open",
      source: "automatic",
      playerMessage: null,
      internalNote: null,
      reason: null,
    },
  ],
};

for (const run of [cleanRun, flaggedRun, missingRun, lossRun, paidRun, unreadableRun]) {
  cargoReviewerRunSchema.parse(run);
}

const runs: Record<string, typeof cleanRun> = {
  [RUN_CLEAN]: cleanRun,
  [RUN_FLAGGED]: flaggedRun,
  [RUN_MISSING]: missingRun,
  [RUN_LOSS]: lossRun,
  [RUN_PAID]: paidRun,
  [RUN_UNREADABLE]: unreadableRun,
};

async function mockReviewer(page: Page) {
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
        consent: { accepted: true, noticeVersion: "2026-12-30", readingAvailable: false },
        dashboard: { earnings: 0, paidRuns: 0, distanceMetres: 0, awaitingReview: 1, currencySymbol: "$MH", moneyUnit: "custom" },
      });
    }
    const detail = path.match(new RegExp(`/api/guilds/${GUILD}/cargo/runs/(v[0-9a-f]{24})$`));
    if (detail && runs[detail[1]!]) return json({ view: "reviewer", run: runs[detail[1]!] });
    if (path.endsWith("/attendance")) {
      return json({ summary: { row: { text: "Complete" } }, intervals: [] });
    }
    if (path.endsWith("/reversal")) return json({ amount: 605, balance: 1200, resultingBalance: 595 });
    return json({});
  });
}

async function shot(page: Page, name: string, width: number) {
  await qaShot(page, name, width);
}

for (const width of [1440, 390]) {
  test.describe(`cargo reviewer layout ${width}px`, () => {
    test("shows clean, flagged, missing, loss, unreadable and paid voyages", async ({ page }) => {
      await mockReviewer(page);
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });

      await page.goto(`/app/${GUILD}/cargo/${RUN_CLEAN}`);
      await expect(page.getByRole("main").getByRole("link", { name: "Cargo runs" })).toBeVisible();
      await expect(page.getByText("Ready to pay")).toBeVisible();
      await expect(page.getByRole("heading", { name: "Voyage evidence" })).toBeVisible();
      await expect(page.getByText("7 of 7")).toBeVisible();
      await expect(page.getByText("Image scan")).toBeVisible();
      await expect(page.getByText("Payment", { exact: true })).toBeVisible();
      await expect(page.getByText("Ready for approval")).toHaveCount(0);
      await expect(page.getByText("150,262 pieces of coal").first()).toBeVisible();
      await expect(page.getByRole("button", { name: "Approve & pay" })).toBeEnabled();
      await expect(page.getByText("Add photos")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Remove photo" })).toHaveCount(0);
      await expect(page.getByText("Jump to a screen")).toHaveCount(0);
      await shot(page, "reviewer-clean", width);

      await page.getByRole("button", { name: "Before loading" }).click();
      await expect(page.locator(".cargo-review-caption").getByText("Before loading")).toBeVisible();
      await page.getByRole("button", { name: "Enlarge Before loading photo" }).click();
      await expect(page.getByRole("dialog", { name: "Voyage photo" })).toBeVisible();
      await page.keyboard.press("Escape");

      await page.goto(`/app/${GUILD}/cargo/${RUN_FLAGGED}`);
      await expect(page.getByText("Payment on hold")).toBeVisible();
      await expect(page.getByText("Estimated payment")).toBeVisible();
      await expect(page.getByText("1 issue to review")).toBeVisible();
      await expect(page.getByText("Component mods reported during the voyage.").first()).toBeVisible();
      await expect(page.getByRole("button", { name: "Approve & pay" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Review issues" })).toBeVisible();
      await expect(page.getByRole("button", { name: "More actions" })).toBeVisible();
      await shot(page, "reviewer-flagged", width);

      await page.goto(`/app/${GUILD}/cargo/${RUN_MISSING}`);
      await expect(page.getByText("2 of 7")).toBeVisible();
      await expect(page.getByLabel("Before loading missing")).toBeVisible();
      await expect(page.getByRole("button", { name: /missing photos/ })).toBeVisible();
      await shot(page, "reviewer-missing", width);

      await page.goto(`/app/${GUILD}/cargo/${RUN_LOSS}`);
      await expect(page.getByText("Vessel abandoned").first()).toBeVisible();
      await expect(page.getByText("Took on water and left the ship.").first()).toBeVisible();
      await expect(page.getByText("No payment issued")).toBeVisible();
      await expect(page.getByText("Estimated payment")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Approve & pay" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Record loss" })).toBeVisible();
      await shot(page, "reviewer-loss", width);

      await page.goto(`/app/${GUILD}/cargo/${RUN_UNREADABLE}`);
      await expect(page.getByText("No calculator screenshot is attached. A readable calculator is required for payment.")).toBeVisible();
      await expect(page.getByText("Missing").first()).toBeVisible();
      await expect(page.getByText("Payment on hold")).toBeVisible();
      await expect(page.getByRole("button", { name: "Request calculator" })).toBeVisible();
      await page.getByRole("button", { name: "Request calculator" }).click();
      await expect(page.getByRole("dialog", { name: "Request evidence" })).toBeVisible();
      await expect(page.getByLabel(/Message to player/)).toHaveValue("Please upload a clear screenshot of your distance calculator showing the voyage readings.");
      await page.getByRole("button", { name: "Cancel" }).click();
      await shot(page, "reviewer-unreadable", width);

      await page.goto(`/app/${GUILD}/cargo/${RUN_PAID}`);
      await expect(page.getByText("Paid", { exact: true }).first()).toBeVisible();
      await expect(page.getByRole("button", { name: "Approve & pay" })).toHaveCount(0);
      await page.getByRole("button", { name: "More actions" }).click();
      await expect(page.getByRole("menuitem", { name: "Correct a reading" })).toHaveCount(0);
      await page.keyboard.press("Escape");
      await shot(page, "reviewer-paid", width);

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
      expect(overflow).toBe(false);
    });

    test("resolves a five-issue voyage, confirms and reopens a blocking finding, then returns to payable", async ({ page }) => {
      const runId = "v0123456789abcdef01234579";
      let version = 4;
      const findings = [
        { id: "fd0123456789abcdef01234561", ruleId: "declared_exception", class: "blocking", status: "open", source: "player", playerMessage: null, internalNote: null, reason: null },
        { id: "fd0123456789abcdef01234562", ruleId: "noclip_teleport", class: "blocking", status: "open", source: "automatic", playerMessage: null, internalNote: null, reason: null },
        { id: "fd0123456789abcdef01234563", ruleId: "forbidden_equipment", class: "blocking", status: "open", source: "reviewer", playerMessage: "Check the deck.", internalNote: null, reason: null },
        { id: "fd0123456789abcdef01234564", ruleId: "attendance", class: "discretionary", status: "open", source: "automatic", playerMessage: null, internalNote: null, reason: null },
        { id: "fd0123456789abcdef01234565", ruleId: "missing_photo", class: "discretionary", status: "open", source: "automatic", playerMessage: null, internalNote: null, reason: null },
      ];
      const current = () => {
        const open = findings.some((finding) => finding.status === "open");
        const blocked = findings.some((finding) => finding.status === "confirmed" && finding.class === "blocking");
        return {
          ...reviewerBase(runId, 1055, "submitted"),
          version,
          queue: open || blocked ? "flagged" : "review",
          playerStatement: "I used a different seed.",
          declarations: ["seed_or_host"],
          findings: findings.map((finding) => ({ ...finding })),
        };
      };
      await page.route("**/api/**", async (route) => {
        const url = new URL(route.request().url());
        const path = url.pathname;
        if (path.includes("/evidence/")) {
          await route.fulfill({ status: 200, contentType: "image/webp", body: MONITOR });
          return;
        }
        const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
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
            reviewCount: 0,
            flaggedCount: 1,
            consent: { accepted: true, noticeVersion: "2026-12-30", readingAvailable: false },
            dashboard: { earnings: 0, paidRuns: 0, distanceMetres: 0, awaitingReview: 0, currencySymbol: "$MH", moneyUnit: "custom" },
          });
        }
        if (path === `/api/guilds/${GUILD}/cargo/runs/${runId}`) return json({ view: "reviewer", run: current() });
        if (path.endsWith("/attendance")) {
          return json({
            summary: {
              row: { text: "Voice absent 3 min · 100%" },
              totals: { activeMs: 180000, voiceAbsentMs: 180000, voiceUnknownMs: 0, streamAbsentMs: 180000, streamUnknownMs: 0 },
            },
            intervals: [],
          });
        }
        if (path === `/api/guilds/${GUILD}/cargo/settings`) {
          return json({ limits: { minDistanceMetres: 10000, maxSpeedHundredths: 2000 } });
        }
        const action = path.match(/\/findings\/(fd[0-9a-f]{24})\/(dismiss|confirm|except|reopen)$/);
        if (action && route.request().method() === "POST") {
          const finding = findings.find((item) => item.id === action[1]);
          if (!finding) return json({ error: { message: "missing" } }, 404);
          finding.status = action[2] === "dismiss" ? "dismissed" : action[2] === "confirm" ? "confirmed" : action[2] === "except" ? "excepted" : "open";
          version += 1;
          return json(current());
        }
        return json({});
      });

      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.goto(`/app/${GUILD}/cargo/${runId}`);
      await expect(page.getByText("5 issues to review")).toBeVisible();
      await page.getByRole("button", { name: "Review issues" }).click();
      await expect(page.getByRole("heading", { name: "Player declared an exception" })).toBeVisible();
      await expect(page.getByText("I used a different seed.")).toBeVisible();
      await expect(page.getByRole("button", { name: /Allow exception/ })).toHaveCount(0);
      await shot(page, "reviewer-finding-detail", width);
      await page.getByRole("button", { name: /False alarm/ }).click();
      await expect(page.getByRole("heading", { name: "Abuse of no-clip or teleport" })).toBeVisible();
      await page.getByRole("button", { name: /False alarm/ }).click();
      await expect(page.getByRole("heading", { name: "Forbidden equipment on the ship" })).toBeVisible();
      await page.getByRole("button", { name: /Confirm violation/ }).click();
      await expect(page.getByText("Payment blocked")).toBeVisible();
      await expect(page.getByText("2 issues to review")).toBeVisible();
      await page.getByRole("button", { name: "Forbidden equipment on the ship" }).click();
      await page.getByRole("button", { name: /Reopen finding/ }).click();
      await expect(page.getByText("3 issues to review")).toBeVisible();
      await page.getByRole("button", { name: "Review issues" }).click();
      await page.getByRole("button", { name: /False alarm/ }).click();
      await expect(page.getByRole("heading", { name: "Voice or stream absence" })).toBeVisible();
      await expect(page.getByText("Voice absent 3 min (100%)")).toBeVisible();
      await page.getByRole("button", { name: /Allow exception/ }).click();
      await expect(page.getByRole("heading", { name: "Missing photo" })).toBeVisible();
      await page.getByRole("button", { name: /False alarm/ }).click();
      await expect(page.getByText("Ready for approval")).toHaveCount(0);
      await expect(page.getByText("Resolved findings")).toBeVisible();
      await expect(page.getByRole("button", { name: "Approve & pay" })).toBeVisible();
      await expect(page.getByRole("button", { name: "More actions" })).toBeVisible();
      await shot(page, "reviewer-five-issues-cleared", width);
    });
  });
}
