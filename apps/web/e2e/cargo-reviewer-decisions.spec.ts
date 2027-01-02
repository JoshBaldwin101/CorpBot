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

function reviewerBase(id: string, number: number, state: string) {
  return {
    id,
    number,
    state,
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
    closedAt: ["paid", "denied", "loss_recorded", "cancelled", "reversed"].includes(state) ? "2026-12-28T16:20:00.000Z" : null,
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
    findings: [],
    attendanceSummary: "Complete",
    attendanceVerified: true,
    attendanceVerificationRequired: false,
    quoteHash: "quote-1",
    payout: 605,
    breakdown: { baseMillionths: "525917000", distanceBps: "500", speedBps: "500", propulsionBps: "500", bonusBps: "1500", amount: "605" },
    distanceBonusRemoved: false,
    payoutTxId: state === "paid" || state === "reversed" ? "tx-2198" : null,
    playerStatement: null,
    decisionReason: null,
    decisionActorName: state === "submitted" ? null : "Rae",
    decisionAt: ["paid", "denied", "loss_recorded", "cancelled", "reversed"].includes(state) ? "2026-12-28T16:20:00.000Z" : null,
  };
}

async function mockSession(page: Page, getRun: () => Record<string, unknown>, writes?: {
  approve?: (body: unknown) => { status: number; body: unknown };
  deny?: (body: unknown) => { status: number; body: unknown };
  recordLoss?: (body: unknown) => { status: number; body: unknown };
  close?: (body: unknown) => { status: number; body: unknown };
}) {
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
        reviewCount: 1,
        flaggedCount: 1,
        consent: { accepted: true, noticeVersion: "2026-12-30", readingAvailable: false },
        dashboard: { earnings: 0, paidRuns: 0, distanceMetres: 0, awaitingReview: 1, currencySymbol: "$MH", moneyUnit: "custom" },
      });
    }
    const run = getRun();
    if (path === `/api/guilds/${GUILD}/cargo/runs/${run.id}`) return json({ view: "reviewer", run });
    if (path.endsWith("/attendance")) return json({ summary: { row: { text: "Complete" } }, intervals: [] });
    if (path.endsWith("/reversal")) return json({ amount: 605, balance: 1200, resultingBalance: 595 });
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON() as unknown;
      if (path.endsWith("/approve") && writes?.approve) {
        const result = writes.approve(body);
        return json(result.body, result.status);
      }
      if (path.endsWith("/deny") && writes?.deny) {
        const result = writes.deny(body);
        return json(result.body, result.status);
      }
      if (path.endsWith("/record-loss") && writes?.recordLoss) {
        const result = writes.recordLoss(body);
        return json(result.body, result.status);
      }
      if (path.endsWith("/close") && writes?.close) {
        const result = writes.close(body);
        return json(result.body, result.status);
      }
    }
    return json({});
  });
}

async function shot(page: Page, name: string, width: number) {
  await qaShot(page, name, width);
}

for (const width of [1440, 390]) {
  test.describe(`cargo reviewer decisions ${width}px`, () => {
    test("confirms payment, cancels confirmation, and rejects a changed quote", async ({ page }) => {
      let run = reviewerBase("v0123456789abcdef01234580", 1101, "submitted");
      cargoReviewerRunSchema.parse(run);
      const approvals: unknown[] = [];
      await mockSession(
        page,
        () => run,
        {
          approve: (body) => {
            approvals.push(body);
            run = { ...run, state: "paid", queue: "none", closedAt: "2026-12-28T16:20:00.000Z", payoutTxId: "tx-2198", decisionActorName: "Rae", decisionAt: "2026-12-28T16:20:00.000Z" };
            return { status: 200, body: { runId: run.id, number: run.number, action: "approve", state: "paid", amount: 605, transactionId: "tx-2198", at: "2026-12-28T16:20:00.000Z" } };
          },
        },
      );
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.goto(`/app/${GUILD}/cargo/${run.id}`);
      const approve = page.getByRole("button", { name: "Approve & Pay" });
      await expect(approve).toBeVisible();
      await expect(approve).toBeEnabled();
      await approve.click();
      await expect(page.getByRole("dialog", { name: "Confirm payment" })).toBeVisible();
      await expect(page.getByText("Oconomowoc · Voyage #1101")).toBeVisible();
      await expect(page.getByRole("dialog").getByText("oMoxxie")).toBeVisible();
      await expect(page.getByRole("dialog").getByText("605 $MH").first()).toBeVisible();
      await expect(page.getByText("This credits the player and closes the voyage.")).toBeVisible();
      await shot(page, "reviewer-confirm-payment", width);
      await page.getByRole("button", { name: "Cancel" }).click();
      await expect(page.getByRole("dialog", { name: "Confirm payment" })).toHaveCount(0);
      expect(approvals).toHaveLength(0);

      await approve.click();
      run = { ...run, version: 5, quoteHash: "quote-2", payout: 580 };
      await expect(page.getByRole("dialog", { name: "Voyage changed" })).toBeVisible({ timeout: 10_000 });
      await expect(page.getByRole("dialog", { name: "Voyage changed" }).getByText("580 $MH")).toBeVisible();
      await page.getByRole("button", { name: "Load latest" }).click();
      expect(approvals).toHaveLength(0);

      await expect(page.getByRole("button", { name: "Approve & Pay" })).toBeEnabled();
      await page.getByRole("button", { name: "Approve & Pay" }).click();
      await page.getByRole("button", { name: /Pay / }).dblclick();
      await expect.poll(() => approvals.length).toBe(1);
      await expect(page.getByText("Paid", { exact: true }).first()).toBeVisible();
      await expect(page.getByRole("button", { name: "Identity for oMoxxie" })).toBeVisible();
      await shot(page, "reviewer-paid-receipt", width);
    });

    test("requires a player-facing reason for denial, loss and cancellation", async ({ page }) => {
      const blocked = {
        ...reviewerBase("v0123456789abcdef01234581", 1102, "submitted"),
        queue: "flagged",
        findings: [
          {
            id: "fd0123456789abcdef01234567",
            ruleId: "declared_exception",
            class: "blocking",
            status: "confirmed",
            source: "player",
            playerMessage: null,
            internalNote: "Internal suspicion",
            reason: "Confirmed during review.",
          },
        ],
      };
      cargoReviewerRunSchema.parse(blocked);
      let current: Record<string, unknown> = blocked;
      const denials: Array<{ reason?: string }> = [];
      await mockSession(page, () => current, {
        deny: (body) => {
          denials.push(body as { reason?: string });
          current = { ...blocked, state: "denied", queue: "none", decisionReason: (body as { reason: string }).reason, decisionActorName: "Rae", closedAt: "2026-12-28T16:20:00.000Z" };
          return { status: 200, body: { runId: blocked.id, number: 1102, action: "deny", state: "denied", amount: 605, transactionId: null, at: "2026-12-28T16:20:00.000Z" } };
        },
      });
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.goto(`/app/${GUILD}/cargo/${blocked.id}`);
      await expect(page.getByRole("button", { name: "Deny payment" })).toBeVisible();
      await page.getByRole("button", { name: "Deny payment" }).click();
      await expect(page.getByRole("dialog", { name: "Deny payment" })).toBeVisible();
      await expect(page.getByText("Reason shown to player")).toBeVisible();
      await expect(page.getByText("Internal suspicion")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Deny payment" }).last()).toBeDisabled();
      await page.getByLabel(/Reason shown to player/).fill("Confirmed exception during review.");
      await page.getByRole("dialog").getByRole("button", { name: "Deny payment" }).click();
      await expect(page.getByRole("heading", { name: "Denied" })).toBeVisible();
      await expect(page.getByText("Confirmed exception during review.")).toBeVisible();
      await expect(page.getByText("Internal suspicion")).toHaveCount(0);
      expect(denials).toHaveLength(1);
      await shot(page, "reviewer-denied-receipt", width);
    });

    test("records a reported loss and confirms a cancellation separately", async ({ page }) => {
      let current: Record<string, unknown> = {
        ...reviewerBase("v0123456789abcdef01234582", 1103, "submitted"),
        outcome: "abandoned",
        queue: "flagged",
        payout: null,
        estimate: null,
        breakdown: null,
        playerStatement: "Took on water and left the ship.",
        evidence: [],
        calculatorEvidenceId: null,
      };
      cargoReviewerRunSchema.parse(current);
      await mockSession(page, () => current, {
        recordLoss: (body) => {
          current = {
            ...current,
            state: "loss_recorded",
            queue: "none",
            decisionReason: (body as { reason: string }).reason,
            decisionActorName: "Rae",
            closedAt: "2026-12-28T16:20:00.000Z",
          };
          return { status: 200, body: { runId: current.id, number: 1103, action: "record-loss", state: "loss_recorded", amount: null, transactionId: null, at: "2026-12-28T16:20:00.000Z" } };
        },
        close: (body) => {
          current = { ...current, state: "cancelled", queue: "none", decisionReason: (body as { reason: string }).reason, closedAt: "2026-12-28T16:20:00.000Z" };
          return { status: 200, body: { runId: current.id, number: current.number, action: "close", state: "cancelled", amount: null, transactionId: null, at: "2026-12-28T16:20:00.000Z" } };
        },
      });
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.goto(`/app/${GUILD}/cargo/${String(current.id)}`);
      await expect(page.getByText("Vessel abandoned").first()).toBeVisible();
      await expect(page.getByText("Took on water and left the ship.").first()).toBeVisible();
      await expect(page.getByText("Recording this loss closes the voyage without payment.")).toBeVisible();
      await page.getByRole("button", { name: "Record loss" }).click();
      await expect(page.getByRole("dialog", { name: "Record loss" })).toBeVisible();
      await page.getByLabel(/Reason shown to player/).fill("Abandonment confirmed.");
      await page.getByRole("dialog").getByRole("button", { name: "Record loss" }).click();
      await expect(page.getByText("Loss recorded").first()).toBeVisible();
      await expect(page.getByText("Took on water and left the ship.")).toHaveCount(1);
      await shot(page, "reviewer-loss-recorded", width);

      current = {
        ...reviewerBase("v0123456789abcdef01234583", 1104, "submitted"),
        outcome: "cancel_request",
        queue: "flagged",
        payout: null,
        estimate: null,
        breakdown: null,
        playerStatement: "Created by mistake. The ship never left port and no cargo was lost.",
        declarations: ["seed_or_host"],
      };
      cargoReviewerRunSchema.parse(current);
      await page.goto(`/app/${GUILD}/cargo/${String(current.id)}`);
      await expect(page.getByText("Cancellation requested").first()).toBeVisible();
      await expect(page.getByRole("button", { name: "Confirm cancellation" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Record loss" })).toHaveCount(0);
      await page.getByRole("button", { name: "Confirm cancellation" }).click();
      await page.getByLabel(/Reason shown to player/).fill("Cancellation confirmed.");
      await page.getByRole("dialog").getByRole("button", { name: "Confirm cancellation" }).click();
      await expect(page.getByRole("heading", { name: "Cancelled" })).toBeVisible();
      await expect(page.getByText("Cancellation confirmed.")).toBeVisible();
    });

    test("reconciles a lost payment acknowledgement and shows closed reversed presentation", async ({ page }) => {
      let current = reviewerBase("v0123456789abcdef01234584", 1105, "submitted");
      cargoReviewerRunSchema.parse(current);
      let approveCalls = 0;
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
            capabilities: { owner: true, administrator: true, manageGuild: true, reviewer: true },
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
        if (path === `/api/guilds/${GUILD}/cargo/runs/${current.id}`) return json({ view: "reviewer", run: current });
        if (path.endsWith("/attendance")) return json({ summary: { row: { text: "Complete" } }, intervals: [] });
        if (path.endsWith("/reversal")) return json({ amount: 605, balance: 1200, resultingBalance: 595 });
        if (route.request().method() === "POST" && path.endsWith("/approve")) {
          approveCalls += 1;
          current = { ...current, state: "paid", queue: "none", payoutTxId: "tx-2198", closedAt: "2026-12-28T16:20:00.000Z", decisionActorName: "Rae" };
          await route.abort("failed");
          return;
        }
        return json({});
      });
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.goto(`/app/${GUILD}/cargo/${current.id}`);
      await expect(page.getByRole("button", { name: "Approve & Pay" })).toBeEnabled();
      await page.getByRole("button", { name: "Approve & Pay" }).click();
      await page.getByRole("button", { name: /Pay / }).click();
      await expect(page.getByText("Payment status unknown")).toBeVisible();
      await expect(page.getByText("The response was lost. Check the ledger before attempting another payment.")).toBeVisible();
      await expect(page.getByText(/payment failed/i)).toHaveCount(0);
      await page.getByRole("button", { name: "Check payment status" }).click();
      await expect(page.getByText("Paid", { exact: true }).first()).toBeVisible();
      expect(approveCalls).toBe(1);
      await shot(page, "reviewer-payment-reconciled", width);

      current = {
        ...reviewerBase("v0123456789abcdef01234585", 1106, "reversed"),
        decisionReason: "Duplicate payout.",
        decisionActorName: "Ada",
      };
      cargoReviewerRunSchema.parse(current);
      await page.goto(`/app/${GUILD}/cargo/${current.id}`);
      await expect(page.getByRole("heading", { name: "Payment reversed" })).toBeVisible();
      await expect(page.getByText("Duplicate payout.")).toBeVisible();
      await expect(page.getByRole("button", { name: "Approve & Pay" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Reverse payment" })).toHaveCount(0);
    });

    test("pays an excused known absence without requiring attendance verification", async ({ page }) => {
      const excused = {
        ...reviewerBase("v0123456789abcdef01234586", 1107, "submitted"),
        attendanceSummary: "Voice absent 3m · 100% · Stream absent 3m · 100%",
        attendanceVerified: false,
        attendanceVerificationRequired: false,
        findings: [
          {
            id: "fd0123456789abcdef01234586",
            ruleId: "attendance",
            class: "discretionary",
            status: "excepted",
            source: "automatic",
            playerMessage: null,
            internalNote: null,
            reason: "Absence permitted for this voyage",
          },
        ],
      };
      cargoReviewerRunSchema.parse(excused);
      await mockSession(page, () => excused);
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.goto(`/app/${GUILD}/cargo/${excused.id}`);
      await expect(page.getByRole("button", { name: "Approve & Pay" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Verify attendance" })).toHaveCount(0);
      await page.getByText("Resolved findings").click();
      await expect(page.getByRole("button", { name: "Exception allowed", exact: true })).toBeVisible();

      const mixed = {
        ...excused,
        id: "v0123456789abcdef01234587",
        number: 1108,
        queue: "flagged",
        attendanceVerificationRequired: true,
        attendanceSummary: "Voice absent 3m · 100% · Stream unknown 3m · 100%",
      };
      cargoReviewerRunSchema.parse(mixed);
      await mockSession(page, () => mixed);
      await page.goto(`/app/${GUILD}/cargo/${mixed.id}`);
      await expect(page.getByRole("button", { name: "Verify attendance" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Approve & Pay" })).toHaveCount(0);
    });
  });
}
