import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { cargoMeSchema, cargoPlayerRunSchema, cargoPortSchema, cargoReviewerRunSchema, cargoVesselSchema } from "@corpbot/shared";
import { countGetRequests, waitForAdditionalGets } from "./cargo-wait";
import { qaShot } from "./qa-shot";
import { waitForStartForm } from "./start-cargo";

const GUILD = "100000000000000001";
const RUN = "v0123456789abcdef01234567";
const RUN_ACTIVE = "v0123456789abcdef01234568";
const RUN_PAUSED = "v0123456789abcdef01234569";
const RUN_REVIEW = "v0123456789abcdef01234570";
const RUN_FLAGGED = "v0123456789abcdef01234571";
const RUN_PAID = "v0123456789abcdef01234572";
const RUN_LOSS_PENDING = "v0123456789abcdef01234574";
const RUN_LOSS_RECORDED = "v0123456789abcdef01234575";
const RUN_LOSS_ARRIVED = "v0123456789abcdef01234576";
const EVIDENCE = "ev0123456789abcdef01234567";
const EVIDENCE_COAL = "ev0123456789abcdef01234568";
const FROM = "pt0123456789abcdef01234567";
const TO = "pt0123456789abcdef01234568";
const REF = join(process.cwd(), "..", "..", "CorpBot-Cargo-Handoff-v2", "reference");
const FALLBACK = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const MONITOR = existsSync(join(REF, "monitor.webp")) ? readFileSync(join(REF, "monitor.webp")) : FALLBACK;
const COAL = existsSync(join(REF, "coal.webp")) ? readFileSync(join(REF, "coal.webp")) : FALLBACK;

const evidence = [
  { id: "ev0123456789abcdef01234561", category: "before_loading", resized: false, removed: false, reviewerOnly: false, createdAt: "2026-12-28T12:10:00.000Z", readingStatus: "none" },
  { id: "ev0123456789abcdef01234562", category: "during_loading", resized: false, removed: false, reviewerOnly: false, createdAt: "2026-12-28T12:20:00.000Z", readingStatus: "none" },
  { id: "ev0123456789abcdef01234563", category: "departure", resized: false, removed: false, reviewerOnly: false, createdAt: "2026-12-28T12:40:00.000Z", readingStatus: "none" },
  { id: "ev0123456789abcdef01234564", category: "during_voyage", resized: false, removed: false, reviewerOnly: false, createdAt: "2026-12-28T14:00:00.000Z", readingStatus: "none" },
  { id: "ev0123456789abcdef01234565", category: "arrival", resized: false, removed: false, reviewerOnly: false, createdAt: "2026-12-28T15:50:00.000Z", readingStatus: "none" },
  { id: EVIDENCE_COAL, category: "cargo_amount", resized: false, removed: false, reviewerOnly: false, createdAt: "2026-12-28T16:01:00.000Z", readingStatus: "done" },
  { id: EVIDENCE, category: "distance_calculator", resized: true, removed: false, reviewerOnly: false, createdAt: "2026-12-28T16:00:00.000Z", readingStatus: "done" },
];

function runBase(id: string, number: number, state: string) {
  return {
    id,
    number,
    state,
    outcome: state === "paid" ? "delivered" : null,
    departure: "yes",
    version: 4,
    editVersion: 3,
    vesselName: "Oconomowoc",
    propulsion: "steam",
    fromPort: "North Harbour",
    toPort: "FJ Warner Docks",
    startedAt: "2026-12-28T12:00:00.000Z",
    endedAt: state === "active" || state === "paused" ? null : "2026-12-28T16:00:00.000Z",
    submittedAt: state === "submitted" || state === "paid" ? "2026-12-28T16:05:00.000Z" : null,
    closedAt: state === "paid" ? "2026-12-28T16:20:00.000Z" : null,
    lines: [{ type: "coal", loaded: 150262, delivered: 150262, lost: 0 }],
    travelledMetres: 37400,
    directMetres: 22500,
    maxSpeedHundredths: 1410,
    estimate: 605,
    photosRemoved: false,
    evidence,
    messages: [{ at: "2026-12-28T16:20:00.000Z", text: "Approved 605" }],
    openRequest: null,
    queue: state === "submitted" ? "review" : "none",
    liveAttendance:
      state === "active" || state === "paused"
        ? { voice: "present", stream: "present", streamerUserId: "200000000000000001", streamLink: null, witnesses: 1, channelName: "The Lounge" }
        : null,
    calculatorEvidenceId: EVIDENCE,
  };
}

const playerRun = runBase(RUN, 1048, "ended");
const activeRun = runBase(RUN_ACTIVE, 1049, "active");
const pausedRun = runBase(RUN_PAUSED, 1050, "paused");
const paidRun = runBase(RUN_PAID, 1046, "paid");
const awaitingRun = { ...runBase(RUN_REVIEW, 1048, "submitted") };
const lossPendingRun = {
  ...runBase(RUN_LOSS_PENDING, 1052, "submitted"),
  outcome: "abandoned",
  submittedAt: "2026-12-28T16:05:00.000Z",
  playerStatement: "Took on water and left the ship.",
  decisionReason: null,
  estimate: null,
  lines: [{ type: "coal", loaded: 150262, delivered: null, lost: null }],
};
const lossRecordedRun = {
  ...runBase(RUN_LOSS_RECORDED, 1053, "loss_recorded"),
  outcome: "sunk",
  submittedAt: "2026-12-28T16:05:00.000Z",
  closedAt: "2026-12-28T17:10:00.000Z",
  playerStatement: "Hit the breakwater.",
  decisionReason: "Wreck confirmed from the voyage photos.",
  estimate: null,
  evidence: evidence.filter((item) => item.category !== "arrival"),
  lines: [{ type: "coal", loaded: 150262, delivered: 0, lost: 150262 }],
};
const lossArrivedRun = {
  ...runBase(RUN_LOSS_ARRIVED, 1054, "loss_recorded"),
  outcome: "cargo_lost",
  submittedAt: "2026-12-28T16:05:00.000Z",
  closedAt: "2026-12-28T17:10:00.000Z",
  playerStatement: "Crates went overboard in harbour.",
  decisionReason: "Cargo lost after arrival.",
  estimate: null,
};

const reviewerRun = {
  ...awaitingRun,
  ownerUserId: "200000000000000002",
  ownerName: "oMoxxie",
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
  payoutTxId: "tx-2198",
};

const flaggedRun = {
  ...reviewerRun,
  id: RUN_FLAGGED,
  number: 1041,
  queue: "flagged",
  state: "submitted",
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

cargoPlayerRunSchema.parse(playerRun);
cargoPlayerRunSchema.parse(activeRun);
cargoPlayerRunSchema.parse(pausedRun);
cargoPlayerRunSchema.parse(paidRun);
cargoPlayerRunSchema.parse(awaitingRun);
cargoPlayerRunSchema.parse(lossPendingRun);
cargoPlayerRunSchema.parse(lossRecordedRun);
cargoPlayerRunSchema.parse(lossArrivedRun);
cargoReviewerRunSchema.parse(reviewerRun);
cargoReviewerRunSchema.parse(flaggedRun);
cargoMeSchema.parse({
  capabilities: { owner: true, administrator: true, manageGuild: true, reviewer: true },
  unavailable: false,
  cargoVisible: true,
  moduleEnabled: true,
  accessOn: true,
  reviewCount: 1,
  flaggedCount: 1,
  consent: { accepted: true, noticeVersion: "2026-12-30", readingAvailable: false },
  dashboard: { earnings: 760, paidRuns: 2, distanceMetres: 68200, awaitingReview: 1, currencySymbol: "$MH", moneyUnit: "custom" },
});
cargoPortSchema.parse({ id: FROM, name: "North Harbour", abbreviation: "NH", active: true, revision: 1 });
cargoVesselSchema.parse({
  id: "vs0123456789abcdef01234567",
  name: "Oconomowoc",
  propulsion: "steam",
  auxiliaryEngine: false,
  companyId: null,
  registrationStatus: "registered",
  navigationAids: false,
  archived: false,
  revision: 1,
});

const mineRuns = [activeRun, pausedRun, playerRun, awaitingRun, paidRun, lossPendingRun, lossRecordedRun];

async function mockApi(page: Page, role: "player" | "reviewer", writes?: { approve: (runId: string) => unknown; reviewRuns: () => unknown[] }) {
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path.includes("/evidence/")) {
      const coal = path.includes(EVIDENCE_COAL) || path.includes("234561") || path.includes("234562");
      await route.fulfill({ status: 200, contentType: "image/webp", body: coal ? COAL : MONITOR });
      return;
    }
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    if (path === "/api/me") return json({ user: { id: "200000000000000001", username: "josh", globalName: "Josh", avatar: null } });
    if (path === "/api/config") return json({ inviteUrl: null, origin: "http://127.0.0.1:5173", privacyContact: "privacy@corpbot.app" });
    if (path === "/api/guilds") {
      return json({
        guilds: [{ id: GUILD, name: "My Ship Server", icon: null, canManage: true, canEditSettings: true, botInstalled: true, status: "active", cargoVisible: true }],
      });
    }
    if (path === `/api/guilds/${GUILD}/notifications/summary`) return json({ unreadCount: 0 });
    if (path === `/api/guilds/${GUILD}/overview`) {
      return json({
        guildId: GUILD,
        guildName: "My Ship Server",
        status: "active",
        botInstalled: true,
        canManage: true,
        canEditSettings: true,
        balance: 1200,
        currencyName: "Credits",
        currencySymbol: "$MH",
        transactions: [],
        basis: "cash",
        asOf: "2026-12-30T00:00:00.000Z",
        moneyUnit: "custom",
        features: { companiesEnabled: true },
        corporations: { status: "ok", items: [], total: 0 },
        availableCash: 1200,
      });
    }
    if (path === `/api/guilds/${GUILD}/cargo/me`) {
      return json({
        capabilities: { owner: role === "reviewer", administrator: role === "reviewer", manageGuild: true, reviewer: role === "reviewer" },
        unavailable: false,
        cargoVisible: true,
        moduleEnabled: true,
        accessOn: true,
        reviewCount: role === "reviewer" ? 1 : 0,
        flaggedCount: role === "reviewer" ? 1 : 0,
        consent: { accepted: true, noticeVersion: "2026-12-30", readingAvailable: false },
        dashboard: { earnings: 760, paidRuns: 2, distanceMetres: 68200, awaitingReview: 1, currencySymbol: "$MH", moneyUnit: "custom" },
      });
    }
    if (path === `/api/guilds/${GUILD}/cargo/ports`) {
      return json({
        ports: [
          { id: FROM, name: "North Harbour", abbreviation: "NH", active: true, revision: 1 },
          { id: TO, name: "FJ Warner Docks", abbreviation: "FJ", active: true, revision: 1 },
        ],
      });
    }
    if (path === `/api/guilds/${GUILD}/cargo/vessels`) {
      return json({
        vessels: [
          { id: "vs0123456789abcdef01234567", name: "Oconomowoc", propulsion: "steam", auxiliaryEngine: false, companyId: null, registrationStatus: "registered", navigationAids: false, archived: false, revision: 1 },
          { id: "vs0123456789abcdef01234568", name: "S.S. Montserrat", propulsion: "steam", auxiliaryEngine: false, companyId: null, registrationStatus: "registered", navigationAids: false, archived: false, revision: 1 },
        ],
      });
    }
    if (path === `/api/guilds/${GUILD}/cargo/members` || path.startsWith(`/api/guilds/${GUILD}/cargo/members?`)) {
      return json({ members: [{ id: "200000000000000001", name: "Josh" }, { id: "200000000000000002", name: "oMoxxie" }] });
    }
    if (path === `/api/guilds/${GUILD}/cargo/ready`) return json({ voiceChannel: "The Lounge", streaming: true });
    if (path === `/api/guilds/${GUILD}/cargo/runs` && url.searchParams.get("scope") === "review") return json({ runs: writes ? writes.reviewRuns() : [reviewerRun] });
    if (path === `/api/guilds/${GUILD}/cargo/runs` && url.searchParams.get("scope") === "flagged") return json({ runs: [flaggedRun] });
    if (path === `/api/guilds/${GUILD}/cargo/runs` && url.searchParams.get("scope") === "history") return json({ runs: [paidRun] });
    if (path === `/api/guilds/${GUILD}/cargo/runs` && url.searchParams.get("scope") === "live") return json({ runs: [] });
    if (path === `/api/guilds/${GUILD}/cargo/runs` && url.searchParams.get("scope") === "waiting") return json({ runs: [] });
    if (path === `/api/guilds/${GUILD}/cargo/runs`) return json({ runs: mineRuns });
    if (path === `/api/guilds/${GUILD}/cargo/runs/${RUN}`) return json({ view: "player", run: playerRun });
    if (path === `/api/guilds/${GUILD}/cargo/runs/${RUN_ACTIVE}`) return json({ view: "player", run: activeRun });
    if (path === `/api/guilds/${GUILD}/cargo/runs/${RUN_PAUSED}`) return json({ view: "player", run: pausedRun });
    if (path === `/api/guilds/${GUILD}/cargo/runs/${RUN_REVIEW}`) {
      const current = writes?.reviewRuns().find((item) => (item as { id: string }).id === RUN_REVIEW) ?? reviewerRun;
      return json({ view: role === "reviewer" ? "reviewer" : "player", run: role === "reviewer" ? current : awaitingRun });
    }
    if (path === `/api/guilds/${GUILD}/cargo/runs/${RUN_FLAGGED}`) return json({ view: "reviewer", run: flaggedRun });
    if (writes && route.request().method() === "GET" && path.startsWith(`/api/guilds/${GUILD}/cargo/runs/`)) {
      const id = path.split("/")[6];
      const found = writes.reviewRuns().find((item) => (item as { id: string }).id === id);
      if (found) return json({ view: "reviewer", run: found });
    }
    if (path === `/api/guilds/${GUILD}/cargo/runs/${RUN_PAID}`) return json({ view: role === "reviewer" ? "reviewer" : "player", run: role === "reviewer" ? { ...reviewerRun, ...paidRun, state: "paid", payout: 605 } : paidRun });
    if (path === `/api/guilds/${GUILD}/cargo/runs/${RUN_LOSS_PENDING}`) return json({ view: "player", run: lossPendingRun });
    if (path === `/api/guilds/${GUILD}/cargo/runs/${RUN_LOSS_RECORDED}`) {
      return json({
        view: role === "reviewer" ? "reviewer" : "player",
        run: role === "reviewer" ? { ...reviewerRun, ...lossRecordedRun, findings: [], attendanceSummary: "Complete", quoteHash: null, payout: null, breakdown: null } : lossRecordedRun,
      });
    }
    if (path === `/api/guilds/${GUILD}/cargo/runs/${RUN_LOSS_ARRIVED}`) {
      return json({
        view: role === "reviewer" ? "reviewer" : "player",
        run: role === "reviewer" ? { ...reviewerRun, ...lossArrivedRun, findings: [], attendanceSummary: "Complete", quoteHash: null, payout: null, breakdown: null } : lossArrivedRun,
      });
    }
    if (path.endsWith("/attendance")) {
      return json({
        summary: { row: { text: "Complete" } },
        intervals: [{ id: "in1", kind: "voice", status: "present", channel_name: "The Lounge", started_at: "2026-12-28T12:00:00.000Z", ended_at: "2026-12-28T16:00:00.000Z" }],
      });
    }
    if (path.endsWith("/reversal")) return json({ amount: 605, balance: 1200, resultingBalance: 595 });
    if (path === `/api/guilds/${GUILD}/settings`) {
      return json({
        guildId: GUILD,
        status: "active",
        settings: {
          workEnabled: true,
          workMin: 10,
          workMax: 25,
          workCooldownSeconds: 3600,
          transfersEnabled: true,
          companiesEnabled: true,
          currencyName: "Credits",
          currencySymbol: "$MH",
          filingFee: 0,
          minStartingCapital: 0,
          corporationCap: 100,
          memberCap: 100,
          corporateRevenueRateBps: 0,
          forumChannelId: null,
          memberName: "display_name",
          payCycle: "daily",
        },
      });
    }
    if (path === `/api/guilds/${GUILD}/cargo/settings`) {
      return json({
        enabled: true,
        reviewerRoleId: "300000000000000001",
        announcementChannelId: "400000000000000001",
        forumChannelId: "400000000000000002",
        forumTagIds: ["500000000000000001"],
        voiceChannelMode: "all",
        voiceChannelIds: [],
        revision: 1,
        rates: {
          coalMillionths: "3500",
          oilMillionths: "200",
          largeCrateMillionths: "12000000",
          smallCrateMillionths: "5000000",
          carMillionths: "10000000",
          log10mMillionths: "12000000",
          log5mMillionths: "5000000",
        },
        bonuses: { distanceBpsPer20km: 500, speedBps: 500, steamBps: 500, sailBps: 3500 },
        limits: { minDistanceMetres: 10000, maxSpeedHundredths: 2000 },
      });
    }
    if (path === `/api/guilds/${GUILD}/cargo/channels`) {
      return json({
        channels: [
          { id: "400000000000000001", name: "cargo-announcement", type: 0 },
          { id: "400000000000000002", name: "mission-submissions", type: 15, tags: [{ id: "500000000000000001", name: "Cargo" }] },
          { id: "400000000000000003", name: "The Lounge", type: 2 },
        ],
      });
    }
    if (path === `/api/guilds/${GUILD}/cargo/roles`) return json({ roles: [{ id: "300000000000000001", name: "Cargomaster" }] });
    if (path === `/api/guilds/${GUILD}/cargo/delivery`) return json({ jobs: [] });
    if (path === `/api/guilds/${GUILD}/forums`) return json({ forums: [] });
    if (path === `/api/guilds/${GUILD}/publications`) return json({ publications: [] });
    if (writes && route.request().method() === "POST" && path.endsWith("/approve")) {
      const runId = path.split("/").at(-2) ?? "";
      return json(writes.approve(runId));
    }
    if (route.request().method() !== "GET") return route.fulfill({ status: 501, contentType: "application/json", body: JSON.stringify({ error: { message: "This screenshot fixture does not accept writes." } }) });
    return json({});
  });
}

async function shot(page: Page, name: string, width: number) {
  await qaShot(page, name, width, { setViewport: true });
}

for (const width of [1440, 390]) {
  test.describe(`cargo dashboard ${width}px`, () => {
    test("player home, start, finish, review, settings and privacy", async ({ page }) => {
      await mockApi(page, "player");
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.goto(`/app/${GUILD}/cargo`);
      await expect(page.getByRole("heading", { name: "Cargo runs" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Start run" })).toBeVisible();
      await expect(page.getByText("Recent runs")).toBeVisible();
      await expect(page.getByText("Saved vessels")).toBeVisible();
      await shot(page, "cargo-home-player", width);

      await page.getByRole("button", { name: "Start run" }).click();
      await waitForStartForm(page);
      await expect(page.getByLabel("Vessel")).toBeVisible();
      await expect(page.getByText("Seed 8066, component mods off, multiplayer hosted by me.")).toBeVisible();
      await expect(page.getByRole("button", { name: "Coal" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Cars" })).toBeVisible();
      await expect(page.getByText("7 required photo types")).toBeVisible();
      await page.getByText("7 required photo types").click();
      await expect(page.getByText("Cargo amount")).toBeVisible();
      await page.getByRole("button", { name: "Cars" }).click();
      await expect(page.getByText("9 required photo types")).toBeVisible();
      await page.getByLabel("Custom car").check();
      await expect(page.getByText("10 required photo types")).toBeVisible();
      await page.getByLabel("Custom car").uncheck();
      await page.getByRole("button", { name: "Cars" }).click();
      await page.locator(".modal.cargo-start").evaluate((node) => {
        node.scrollTop = node.scrollHeight;
      });
      await expect(page.getByRole("button", { name: "Start & announce" })).toBeVisible();
      await page.locator(".modal.cargo-start").evaluate((node) => {
        node.scrollTop = 0;
      });
      await shot(page, "cargo-start", width);
      await page.keyboard.press("Escape");

      await page.goto(`/app/${GUILD}/cargo/${RUN_ACTIVE}`);
      await expect(page.getByRole("button", { name: "Finish run" })).toBeVisible();
      await expect(page.getByText("The Lounge")).toBeVisible();
      await expect(page.getByText("Streaming")).toBeVisible();
      await expect(page.getByRole("heading", { name: "Voyage photos" })).toBeVisible();
      await expect(page.getByText("Evidence,")).toBeVisible();
      const galleryImage = page.locator(".cargo-gallery-image").first();
      await expect(galleryImage).toBeVisible();
      const galleryBox = await galleryImage.boundingBox();
      expect(galleryBox?.width ?? 0).toBeGreaterThan(width === 390 ? 240 : 280);
      await shot(page, "cargo-active", width);

      await page.goto(`/app/${GUILD}/cargo/${RUN_PAUSED}`);
      await expect(page.getByRole("button", { name: "Resume" })).toBeVisible();
      await shot(page, "cargo-paused", width);

      await page.goto(`/app/${GUILD}/cargo/${RUN}`);
      await expect(page.getByRole("button", { name: "Submit" })).toBeVisible();
      await expect(page.getByText("This voyage followed the cargo rules.")).toHaveCount(0);
      await expect(page.getByText("Something to declare")).toBeVisible();
      await expect(page.getByText("Estimated payout")).toBeVisible();
      await expect(page.getByText("Resized copy.")).toHaveCount(0);
      await page.getByRole("button", { name: "View Distance calculator photo" }).click();
      await expect(page.getByRole("dialog", { name: "Voyage photo" })).toBeVisible();
      await expect(page.getByText("Resized copy.")).toBeVisible();
      await page.keyboard.press("Escape");
      await shot(page, "cargo-finish", width);

      await page.goto(`/app/${GUILD}/cargo/${RUN_REVIEW}`);
      await expect(page.getByText("Awaiting review")).toBeVisible();
      await shot(page, "cargo-awaiting", width);

      await mockApi(page, "reviewer");
      await page.goto(`/app/${GUILD}/cargo?scope=review`);
      await expect(page.getByRole("tab", { name: /Review · 2/ })).toBeVisible();
      await expect(page.getByRole("button", { name: "Approve & pay" })).toHaveCount(0);
      await expect(page.getByRole("link", { name: /#1048/ })).toBeVisible();
      await expect(page.getByText("Ready to pay")).toBeVisible();
      await shot(page, "cargo-review", width);

      await page.getByRole("link", { name: /#1048/ }).click();
      await expect(page.getByRole("button", { name: "Approve & pay" })).toBeEnabled();
      await expect(page.getByRole("button", { name: "More actions" })).toBeVisible();
      await page.getByRole("button", { name: "More actions" }).click();
      await page.getByRole("menuitem", { name: "Correct a reading" }).click();
      await expect(page.getByRole("button", { name: "Save correction" })).toBeVisible();
      await page.getByRole("button", { name: "Cancel" }).click();
      await shot(page, "cargo-review-detail", width);
      await page.getByRole("button", { name: "Complete" }).click();
      await expect(page.getByText("Go Live shows a stream was on, not what it showed.")).toBeVisible();
      await expect(page.getByText("The Lounge")).toBeVisible();
      await page.keyboard.press("Escape");

      await page.goto(`/app/${GUILD}/cargo?scope=flagged`);
      await expect(page.getByRole("tab", { name: /Review · 2/ })).toHaveAttribute("aria-selected", "true");
      await expect(page.getByRole("link", { name: /#1041/ })).toBeVisible();
      await shot(page, "cargo-flagged", width);

      await page.goto(`/app/${GUILD}/cargo/${RUN_FLAGGED}`);
      await expect(page.getByText("Component mods reported during the voyage.").first()).toBeVisible();
      await page.getByRole("button", { name: "More actions" }).click();
      await expect(page.getByRole("menuitem", { name: "Remove distance bonus" })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "Restore distance bonus" })).toHaveCount(0);
      await page.keyboard.press("Escape");
      await shot(page, "cargo-flagged-detail", width);

      await page.goto(`/app/${GUILD}/cargo?scope=history`);
      await expect(page.getByText("North Harbour")).toBeVisible();
      await expect(page.getByRole("tab", { name: /History/ })).toBeInViewport();
      const historyTab = page.getByRole("tab", { name: /History/ });
      const historyBox = await historyTab.boundingBox();
      const tabsBox = await page.getByRole("tablist", { name: "Cargo sections" }).boundingBox();
      expect(historyBox && tabsBox ? historyBox.x >= tabsBox.x - 1 && historyBox.x + historyBox.width <= tabsBox.x + tabsBox.width + 1 : false).toBe(true);
      await expect(page.getByText(/1 voyage/)).toBeVisible();
      await shot(page, "cargo-history", width);

      await page.goto(`/app/${GUILD}/cargo/${RUN_PAID}`);
      await expect(page.getByText("Paid", { exact: true }).first()).toBeVisible();
      await shot(page, "cargo-payment", width);

      await page.goto(`/app/${GUILD}/settings`);
      await expect(page.getByRole("heading", { name: "Cargo runs" })).toBeVisible();
      await page.locator("summary", { hasText: "Rates" }).click();
      await expect(page.getByText("Coal per piece")).toBeVisible();
      await shot(page, "cargo-settings", width);

      await page.goto("/privacy");
      await expect(page.getByRole("heading", { name: "Privacy" })).toBeVisible();
      await expect(page.getByText("privacy@corpbot.app")).toBeVisible();
      await expect(page.getByText("CorpBot does not record voice audio or stream video.")).toBeVisible();
      await expect(page.getByText("Discovery records are not wallets or employment records.")).toBeVisible();
      await expect(page.getByText("If CorpBot was offline when they left, the record is deleted after the next complete member-list reconciliation.")).toBeVisible();
      await expect(page.getByText("CorpBot uses GoatCounter for aggregate website usage on corpbot.app and sends general page labels without server or corporation IDs.")).toBeVisible();
      await expect(page.getByText("the earliest applicable deadline")).toBeVisible();
      await shot(page, "privacy", width);

      if (width === 390) {
        await page.goto(`/app/${GUILD}/cargo`);
        await expect(page.getByRole("navigation", { name: "Sections" })).toBeVisible();
        await expect(page.getByRole("link", { name: "Cargo" })).toBeVisible();
        await shot(page, "cargo-mobile-nav", width);
      }
    });

    test("shows submitted and recorded loss summaries without treating delivery photos as outstanding", async ({ page }) => {
      await mockApi(page, "player");
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.goto(`/app/${GUILD}/cargo?scope=history`);
      await expect(page.locator(".cargo-status.loss", { hasText: "Loss recorded" })).toBeVisible();
      await page.goto(`/app/${GUILD}/cargo/${RUN_LOSS_PENDING}`);
      await expect(page.getByRole("heading", { name: "Vessel abandoned" })).toBeVisible();
      await expect(page.getByText("Took on water and left the ship.")).toBeVisible();
      await expect(page.getByText("Awaiting reviewer approval.")).toBeVisible();
      await expect(page.getByText("Submitted")).toBeVisible();
      await expect(page.getByText("Evidence,")).toHaveCount(0);
      await expect(page.getByText("Estimated payout")).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "Voyage photos" })).toBeVisible();
      await shot(page, "cargo-loss-pending", width);

      await page.goto(`/app/${GUILD}/cargo/${RUN_LOSS_RECORDED}`);
      await expect(page.getByText("Loss recorded").first()).toBeVisible();
      await expect(page.getByRole("heading", { name: "Vessel sank" })).toBeVisible();
      await expect(page.getByText("Hit the breakwater.")).toBeVisible();
      await expect(page.getByText("Wreck confirmed from the voyage photos.")).toBeVisible();
      await expect(page.getByText("No payment was issued.")).toBeVisible();
      await expect(page.getByText("Resolved")).toBeVisible();
      await expect(page.getByText("Your report")).toBeVisible();
      await expect(page.getByText("Reviewer decision")).toBeVisible();
      await shot(page, "cargo-loss-recorded", width);

      await mockApi(page, "reviewer");
      await page.goto(`/app/${GUILD}/cargo/${RUN_LOSS_RECORDED}`);
      await expect(page.locator(".cargo-route .dot.confirmed")).toHaveCount(1);
      await expect(page.locator(".cargo-route .dot.failed")).toHaveCount(1);
      await expect(page.locator(".cargo-route .sr-only", { hasText: "Departure confirmed" })).toHaveCount(1);
      await expect(page.locator(".cargo-route .sr-only", { hasText: "Destination not reached" })).toHaveCount(1);
      await page.goto(`/app/${GUILD}/cargo/${RUN_LOSS_ARRIVED}`);
      await expect(page.locator(".cargo-route .dot.confirmed")).toHaveCount(2);
      await expect(page.locator(".cargo-route .dot.failed")).toHaveCount(0);
      await expect(page.locator(".cargo-route .sr-only", { hasText: "Arrival confirmed" })).toHaveCount(1);
    });

    test("player voyage gallery, batch categories, loss and cancel dialogs", async ({ page }) => {
      await mockApi(page, "player");
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.goto(`/app/${GUILD}/cargo/${RUN_ACTIVE}`);
      await expect(page.getByRole("heading", { name: "North Harbour → FJ Warner Docks" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Add photos" })).toBeVisible();
      await expect(page.getByRole("progressbar", { name: "Evidence progress" })).toBeVisible();
      await page.getByRole("button", { name: "Add photos" }).click();
      await expect(page.getByRole("heading", { name: "Add voyage photos" })).toBeVisible();
      await expect(page.getByRole("button", { name: /Save \d+ photos/ })).toBeDisabled();
      await page.locator('.cargo-batch input[type="file"]').first().setInputFiles([
        join(process.cwd(), "e2e", "generated-evidence.jpg"),
        join(process.cwd(), "e2e", "generated-evidence.jpg"),
      ]);
      const batchSelects = page.locator(".cargo-batch-card select");
      await expect(batchSelects).toHaveCount(2);
      await expect(batchSelects.nth(0)).toHaveValue("");
      await expect(batchSelects.nth(1)).toHaveValue("");
      await expect(page.getByRole("button", { name: "Save 2 photos" })).toBeDisabled();
      await batchSelects.nth(0).selectOption({ label: "Before loading" });
      await batchSelects.nth(1).selectOption({ label: "During voyage" });
      await expect(page.getByText("2 of 2 categorized")).toBeVisible();
      await expect(page.getByRole("button", { name: "Save 2 photos" })).toBeEnabled();
      await shot(page, "cargo-batch", width);
      await page.getByRole("button", { name: "Cancel" }).click();
      await page.getByRole("button", { name: "Voyage actions" }).click();
      await expect(page.getByRole("menuitem", { name: "Change streamer" })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "Report loss" })).toHaveClass(/menu-danger/);
      await page.getByRole("menuitem", { name: "Report loss" }).click();
      await expect(page.getByRole("heading", { name: "Report loss" })).toBeVisible();
      await expect(page.getByText("Choose what happened. Your report will be submitted for review.")).toBeVisible();
      await expect(page.getByRole("button", { name: "Report loss" })).toBeDisabled();
      await expect(page.getByLabel("The ship sank")).not.toBeChecked();
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Voyage actions" }).click();
      await page.getByRole("menuitem", { name: "Cancel voyage" }).click();
      await expect(page.getByRole("heading", { name: "Cancel voyage" })).toBeVisible();
      await expect(page.getByLabel("The ship never left port and no cargo was lost.")).not.toBeChecked();
      await expect(page.getByRole("button", { name: "Cancel voyage" })).toBeDisabled();
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "View Before loading photo" }).click();
      await expect(page.getByRole("dialog", { name: "Voyage photo" })).toBeVisible();
      await expect(page.getByText("Before loading · 1 of")).toBeVisible();
      await page.keyboard.press("ArrowRight");
      await expect(page.getByText("During loading · 2 of")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog", { name: "Voyage photo" })).toHaveCount(0);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
      expect(overflow).toBe(false);
    });

    test("approves consecutive voyages and ignores duplicate input", async ({ page }) => {
      const second = {
        ...reviewerRun,
        id: "v0123456789abcdef01234573",
        number: 1051,
        quoteHash: "quote-2",
        ownerName: "oMoxxie",
      };
      let queue = [reviewerRun, second];
      const approvals: string[] = [];
      await mockApi(page, "reviewer", {
        reviewRuns: () => queue,
        approve: (runId) => {
          approvals.push(runId);
          queue = queue.filter((run) => run.id !== runId);
          return { runId, number: 1048, action: "approve", state: "paid", amount: 605, transactionId: "tx-2198", at: "2026-12-28T16:20:00.000Z" };
        },
      });
      await page.goto(`/app/${GUILD}/cargo?scope=review`);
      await expect(page.getByRole("button", { name: "Approve & pay" })).toHaveCount(0);
      await page.getByRole("link", { name: /#1048/ }).click();
      const approve = page.getByRole("button", { name: "Approve & pay" });
      await expect(approve).toBeDisabled();
      await expect(approve).toBeEnabled();
      await approve.click();
      await expect(page.getByRole("dialog", { name: "Confirm payment" })).toBeVisible();
      await page.getByRole("button", { name: /Pay / }).dblclick();
      await expect.poll(() => approvals.length).toBe(1);
      await page.getByRole("main").getByRole("link", { name: "Cargo runs" }).click();
      await expect(page.getByText("#1051")).toBeVisible();
      await page.getByRole("link", { name: /#1051/ }).click();
      await expect(page.getByRole("button", { name: "Approve & pay" })).toBeEnabled();
      await page.getByRole("button", { name: "Approve & pay" }).click();
      await page.getByRole("button", { name: /Pay / }).dblclick();
      await expect.poll(() => approvals.length).toBe(2);
      expect(approvals).toEqual([RUN_REVIEW, second.id]);
    });

    test("ignores Space and rapid taps, keeps review usable when the calculator fails, and hides Approve on a paid voyage", async ({ page }) => {
      let queue = [reviewerRun];
      const approvals: string[] = [];
      await mockApi(page, "reviewer", {
        reviewRuns: () => queue,
        approve: (runId) => {
          approvals.push(runId);
          queue = queue.filter((run) => run.id !== runId);
          return { runId, number: 1048, action: "approve", state: "paid", amount: 605, transactionId: "tx-2198", at: "2026-12-28T16:20:00.000Z" };
        },
      });
      await page.route(`**/api/guilds/${GUILD}/cargo/runs/${RUN_REVIEW}/evidence/**`, async (route) => {
        await route.fulfill({ status: 404, body: "missing" });
      });
      await page.goto(`/app/${GUILD}/cargo?scope=review`);
      await expect(page.getByRole("button", { name: "Approve & pay" })).toHaveCount(0);
      await page.getByRole("link", { name: /#1048/ }).click();
      await expect(page.getByText("Image unavailable").first()).toBeVisible();
      const approve = page.getByRole("button", { name: "Approve & pay" });
      await expect(approve).toBeDisabled();

      await page.goto(`/app/${GUILD}/cargo/${RUN_PAID}`);
      await expect(page.getByRole("button", { name: "Approve & pay" })).toHaveCount(0);
      await page.getByRole("button", { name: "More actions" }).click();
      await expect(page.getByRole("menuitem", { name: "Correct a reading" })).toHaveCount(0);
      await page.getByRole("menuitem", { name: "Reverse payment" }).click();
      await expect(page.getByRole("heading", { name: "Reverse payment" })).toBeVisible();
      await expect(page.getByText("Original payment", { exact: true })).toBeVisible();
      await expect(page.getByText("605 $MH").first()).toBeVisible();
    });

    test("uses the same approval safeguards on the voyage detail page", async ({ page }) => {
      const approvals: string[] = [];
      await mockApi(page, "reviewer", {
        reviewRuns: () => [reviewerRun],
        approve: (runId) => {
          approvals.push(runId);
          return { runId, number: 1048, action: "approve", state: "paid", amount: 605, transactionId: "tx-2198", at: "2026-12-28T16:20:00.000Z" };
        },
      });
      await page.goto(`/app/${GUILD}/cargo/${RUN_REVIEW}`);
      const approve = page.getByRole("button", { name: "Approve & pay" });
      await expect(approve).toBeDisabled();
      await expect(approve).toBeEnabled();
      await approve.click();
      await expect(page.getByRole("dialog", { name: "Confirm payment" })).toBeVisible();
      await page.getByRole("button", { name: /Pay / }).dblclick();
      await expect.poll(() => approvals.length).toBe(1);
    });
  });
}

test.describe("cargo form focus and local month", () => {
  test.use({ timezoneId: "America/Los_Angeles" });

  test("keeps Report loss typing focused through background refreshes", async ({ page }) => {
    const detailGets = countGetRequests(page, `/api/guilds/${GUILD}/cargo/runs/${RUN_ACTIVE}`);
    await mockApi(page, "player");
    await page.goto(`/app/${GUILD}/cargo/${RUN_ACTIVE}`);
    await page.getByRole("button", { name: "Voyage actions" }).click();
    await page.getByRole("menuitem", { name: "Report loss" }).click();
    const reason = page.getByLabel("Reason");
    await reason.click();
    await reason.pressSequentially("ab", { delay: 40 });
    await expect(reason).toBeFocused();
    const typedGets = detailGets.count;
    await waitForAdditionalGets(page, detailGets, typedGets, 2);
    await expect(reason).toBeFocused();
    await reason.pressSequentially("andoned ship", { delay: 40 });
    await expect(reason).toHaveValue("abandoned ship");
    await expect(reason).toBeFocused();
    const caret = await reason.evaluate((node) => (node as HTMLInputElement).selectionStart);
    expect(caret).toBe("abandoned ship".length);
  });

  test("keeps cancel, finish and start form input through refreshes", async ({ page }) => {
    const activeGets = countGetRequests(page, `/api/guilds/${GUILD}/cargo/runs/${RUN_ACTIVE}`);
    const finishGets = countGetRequests(page, `/api/guilds/${GUILD}/cargo/runs/${RUN}`);
    await mockApi(page, "player");
    await page.goto(`/app/${GUILD}/cargo/${RUN_ACTIVE}`);
    await page.getByRole("button", { name: "Voyage actions" }).click();
    await page.getByRole("menuitem", { name: "Cancel voyage" }).click();
    const cancelReason = page.getByLabel("Reason");
    await cancelReason.click();
    await cancelReason.pressSequentially("never left", { delay: 30 });
    const cancelGets = activeGets.count;
    await waitForAdditionalGets(page, activeGets, cancelGets, 2);
    await expect(cancelReason).toHaveValue("never left");
    await expect(cancelReason).toBeFocused();
    await page.keyboard.press("Escape");

    await page.goto(`/app/${GUILD}/cargo/${RUN}`);
    const travelled = page.getByLabel("Travelled km");
    await travelled.click();
    await travelled.fill("");
    await travelled.pressSequentially("37.4", { delay: 30 });
    const typedFinishGets = finishGets.count;
    await waitForAdditionalGets(page, finishGets, typedFinishGets, 2);
    await expect(travelled).toHaveValue("37.4");
    await expect(travelled).toBeFocused();

    await page.goto(`/app/${GUILD}/cargo`);
    await page.getByRole("button", { name: "Start run" }).click();
    await page.getByLabel("Vessel").selectOption({ label: "New vessel" });
    const ship = page.getByLabel("Ship name");
    await ship.click();
    await ship.pressSequentially("Nightjar", { delay: 30 });
    await expect(ship).toHaveValue("Nightjar");
    await expect(ship).toBeFocused();
  });

  test("shows December dashboard totals and history for a Pacific evening after UTC has entered January", async ({ page }) => {
    await mockApi(page, "player");
    await page.route(`**/api/guilds/${GUILD}/cargo/me**`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: false },
          unavailable: false,
          cargoVisible: true,
          moduleEnabled: true,
          accessOn: true,
          reviewCount: 0,
          flaggedCount: 0,
          consent: { accepted: true, noticeVersion: "2026-12-30", readingAvailable: false },
          dashboard: {
            earnings: 605,
            paidRuns: 1,
            distanceMetres: 37400,
            awaitingReview: 0,
            currencySymbol: "$MH",
            moneyUnit: "custom",
            month: "2026-12",
            timeZone: "America/Los_Angeles",
          },
        }),
      });
    });
    await page.route(`**/api/guilds/${GUILD}/cargo/runs**`, async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname !== `/api/guilds/${GUILD}/cargo/runs`) {
        await route.fallback();
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          runs: [{ ...paidRun, closedAt: "2027-01-01T02:00:00.000Z", submittedAt: "2026-12-31T20:00:00.000Z", startedAt: "2026-12-31T18:00:00.000Z" }],
        }),
      });
    });
    await page.goto(`/app/${GUILD}/cargo`);
    await expect(page.getByText("December earnings")).toBeVisible();
    await expect(page.locator(".metric-value")).toHaveText("605 $MH");
    await expect(page.locator(".cargo-stat").filter({ hasText: "Paid runs" }).locator("strong")).toHaveText("1");
    await expect(page.locator(".cargo-stat").filter({ hasText: "Distance sailed" }).locator("strong")).toHaveText("37.4 km");
    await page.getByRole("tab", { name: "History" }).click();
    await page.getByLabel("Month").fill("2026-12");
    await expect(page.getByText("1 voyage")).toBeVisible();
    await page.getByLabel("Month").fill("2027-01");
    await expect(page.getByText("0 voyages")).toBeVisible();
  });
});

test("keeps homepage GitHub and Privacy links separate on short and narrow screens", async ({ page }) => {
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
    { width: 320, height: 568 },
    { width: 1280, height: 420 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto("/");
    const github = page.getByRole("link", { name: "CorpBot on GitHub" });
    const privacy = page.getByRole("link", { name: "Privacy" });
    await expect(github).toBeVisible();
    await expect(privacy).toBeVisible();
    const githubBox = await github.boundingBox();
    const privacyBox = await privacy.boundingBox();
    expect(githubBox).toBeTruthy();
    expect(privacyBox).toBeTruthy();
    const overlap = !(
      githubBox!.x + githubBox!.width <= privacyBox!.x ||
      privacyBox!.x + privacyBox!.width <= githubBox!.x ||
      githubBox!.y + githubBox!.height <= privacyBox!.y ||
      privacyBox!.y + privacyBox!.height <= githubBox!.y
    );
    expect(overlap).toBe(false);
    await github.click({ trial: true });
    await privacy.click({ trial: true });
  }
});

test("keeps a typed vessel name and later selection when saved vessels load late", async ({ page }) => {
  await mockApi(page, "player");
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(`**/api/guilds/${GUILD}/cargo/vessels`, async (route) => {
    await held;
    await route.fallback();
  });
  await page.goto(`/app/${GUILD}/cargo`);
  await expect(page.getByRole("heading", { name: "Cargo runs" })).toBeVisible();
  await page.getByRole("button", { name: "Start run" }).click();
  await expect(page.getByRole("heading", { name: "Start cargo run" })).toBeVisible();
  await expect(page.locator(".cargo-start form")).toHaveAttribute("data-ready", "false");
  await expect(page.getByText("Loading vessels.")).toBeVisible();
  await expect(page.getByLabel("Ship name")).toHaveCount(0);
  await expect(page.getByLabel("Vessel")).toHaveCount(0);
  await page.getByLabel("Departure").selectOption({ label: "North Harbour" });
  await expect(page.getByRole("button", { name: "Start & announce" })).toBeDisabled();
  release();
  await waitForStartForm(page);
  await expect(page.getByLabel("Vessel")).toBeVisible();
  await expect(page.getByLabel("Vessel").locator("option:checked")).toHaveText("Oconomowoc · Steam");
  await expect(page.getByLabel("Departure")).toHaveValue(FROM);
  await page.getByLabel("Vessel").selectOption({ label: "New vessel" });
  await page.getByLabel("Ship name").fill("Nightjar");
  await page.getByLabel("Propulsion").selectOption("diesel");
  await expect(page.getByLabel("Ship name")).toHaveValue("Nightjar");
  await expect(page.getByLabel("Propulsion")).toHaveValue("diesel");
  await page.getByLabel("Vessel").selectOption({ label: "S.S. Montserrat · Steam" });
  await expect(page.getByLabel("Vessel").locator("option:checked")).toHaveText("S.S. Montserrat · Steam");
  await expect(page.getByLabel("Ship name")).toHaveCount(0);
  await page.getByLabel("Vessel").selectOption({ label: "New vessel" });
  await page.getByLabel("Ship name").fill("Nightjar");
  await expect(page.getByLabel("Ship name")).toHaveValue("Nightjar");
  await expect(page.getByLabel("Departure")).toHaveValue(FROM);
});
