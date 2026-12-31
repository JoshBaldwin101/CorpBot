import { afterEach, describe, expect, it } from "vitest";
import { cargoMeSchema, cargoPlayerRunSchema, cargoReviewerRunSchema } from "@corpbot/shared";
import { writeAccess } from "../src/domains/cargo/access.js";
import { GUILD_A, GUILD_B, USER_B, walletBalance } from "./helpers.js";
import { ADMIN, PLAYER_B, createCargoAppHarness, jpeg, type CargoAppHarness } from "./cargo-app-harness.js";

const harnesses: CargoAppHarness[] = [];

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.close();
});

async function setup(options?: { openai?: boolean; reading?: Record<string, unknown> }) {
  const harness = await createCargoAppHarness(options);
  harnesses.push(harness);
  return harness;
}

function runOf(body: Record<string, unknown>) {
  return (body.run ?? body) as Record<string, unknown>;
}

async function dashboardStart(harness: CargoAppHarness, cargo: string[] = ["coal"], guildId = GUILD_A, who: "player" | "playerB" = "player") {
  const ports = guildId === GUILD_A ? harness.portsA : harness.portsB;
  const started = await harness.bff(who, "POST", `/api/guilds/${guildId}/cargo/runs`, {
    requestId: crypto.randomUUID(),
    vesselName: "Kestrel",
    propulsion: "steam",
    registrationStatus: "registered",
    fromPortId: ports.from.id,
    toPortId: ports.to.id,
    cargo,
  });
  expect(started.status).toBe(200);
  const run = cargoPlayerRunSchema.parse(runOf(started.body));
  expect(run.state).toBe("active");
  return run.id;
}

async function dashboardFinishDraft(
  harness: CargoAppHarness,
  runId: string,
  values: {
    travelledMetres?: number;
    maxSpeedHundredths?: number;
    lines?: { type: string; loaded: number; delivered: number; lost: number }[];
  } = {},
  guildId = GUILD_A,
  who: "player" | "playerB" = "player",
) {
  let view = await harness.bff(who, "GET", `/api/guilds/${guildId}/cargo/runs/${runId}`);
  expect(view.status).toBe(200);
  let run = cargoPlayerRunSchema.parse(runOf(view.body));
  expect((await harness.bff(who, "POST", `/api/guilds/${guildId}/cargo/runs/${runId}/finish`, { requestId: crypto.randomUUID(), expectedEditVersion: run.editVersion })).status).toBe(200);
  view = await harness.bff(who, "GET", `/api/guilds/${guildId}/cargo/runs/${runId}`);
  run = cargoPlayerRunSchema.parse(runOf(view.body));
  expect(
    (
      await harness.bff(who, "PATCH", `/api/guilds/${guildId}/cargo/runs/${runId}/draft`, {
        requestId: crypto.randomUUID(),
        expectedEditVersion: run.editVersion,
        travelledMetres: values.travelledMetres ?? 37_400,
        maxSpeedHundredths: values.maxSpeedHundredths ?? 1_410,
        lines: values.lines ?? [{ type: "coal", loaded: 150_262, delivered: 150_262, lost: 0 }],
      })
    ).status,
  ).toBe(200);
}

async function dashboardSubmit(harness: CargoAppHarness, runId: string, guildId = GUILD_A, who: "player" | "playerB" = "player") {
  const view = await harness.bff(who, "GET", `/api/guilds/${guildId}/cargo/runs/${runId}`);
  const run = cargoPlayerRunSchema.parse(runOf(view.body));
  const submitted = await harness.bff(who, "POST", `/api/guilds/${guildId}/cargo/runs/${runId}/submit`, {
    requestId: crypto.randomUUID(),
    expectedEditVersion: run.editVersion,
    statement: "This voyage followed the cargo rules",
    declarations: [],
  });
  expect(submitted.status).toBe(200);
}

async function verifyAndApprove(harness: CargoAppHarness, runId: string, guildId = GUILD_A, who: "reviewer" | "reviewerB" = "reviewer") {
  let view = await harness.bff(who, "GET", `/api/guilds/${guildId}/cargo/runs/${runId}`);
  expect(view.status).toBe(200);
  let run = cargoReviewerRunSchema.parse(runOf(view.body));
  expect(
    (
      await harness.bff(who, "POST", `/api/guilds/${guildId}/cargo/runs/${runId}/verify-attendance`, {
        requestId: crypto.randomUUID(),
        expectedVersion: run.version,
        how: "Checked the recording",
      })
    ).status,
  ).toBe(200);
  view = await harness.bff(who, "GET", `/api/guilds/${guildId}/cargo/runs/${runId}`);
  run = cargoReviewerRunSchema.parse(runOf(view.body));
  const approved = await harness.bff(who, "POST", `/api/guilds/${guildId}/cargo/runs/${runId}/approve`, {
    requestId: crypto.randomUUID(),
    expectedVersion: run.version,
    quoteHash: run.quoteHash,
  });
  return { approved, run };
}

describe("batch 5 full application integration", () => {
  it("pays a clean coal voyage from Dashboard start through approval", async () => {
    const harness = await setup();
    const before = walletBalance(harness.sqlite, GUILD_A, USER_B);
    const runId = await dashboardStart(harness);
    harness.advance(45 * 60_000);
    await harness.sweep();
    await dashboardFinishDraft(harness, runId);
    await harness.uploadRequired("player", GUILD_A, runId, ["coal"]);
    await dashboardSubmit(harness, runId);
    await harness.sweep();
    const queued = await harness.bff("reviewer", "GET", `/api/guilds/${GUILD_A}/cargo/runs?scope=review`);
    expect((queued.body.runs as { id: string }[]).some((run) => run.id === runId)).toBe(true);
    const { approved } = await verifyAndApprove(harness, runId);
    expect(approved.status).toBe(200);
    expect(approved.body.amount).toBe(605);
    await harness.sweep();
    expect(walletBalance(harness.sqlite, GUILD_A, USER_B)).toBe(before + 605);
    const paid = harness.services.cargo.runs.load(GUILD_A, runId);
    expect(paid.state).toBe("paid");
    expect(paid.payout).toBe(605);
    const ledger = harness.sqlite.prepare("SELECT COUNT(*) AS n FROM ledger_transactions WHERE id = ?").get(paid.payout_tx_id) as { n: number };
    expect(ledger.n).toBe(1);
    const events = harness.sqlite.prepare("SELECT action FROM cargo_events WHERE guild_id = ? AND run_id = ?").all(GUILD_A, runId) as { action: string }[];
    expect(events.map((row) => row.action)).toEqual(expect.arrayContaining(["start", "finish", "submit", "approve"]));
    const notices = harness.sqlite.prepare("SELECT kind FROM notifications WHERE guild_id = ? AND recipient_user_id = ?").all(GUILD_A, USER_B) as { kind: string }[];
    expect(notices.length).toBeGreaterThan(0);
    const outbox = harness.sqlite.prepare("SELECT kind, status, last_error FROM cargo_outbox WHERE guild_id = ? AND run_id = ?").all(GUILD_A, runId) as {
      kind: string;
      status: string;
      last_error: string | null;
    }[];
    expect(outbox.length).toBeGreaterThan(0);
    expect(outbox.filter((row) => row.status !== "sent")).toEqual([]);
    expect(harness.discordPosts.length).toBeGreaterThan(0);
    expect(harness.check().problems).toEqual([]);
    const attendance = await harness.bff("reviewer", "GET", `/api/guilds/${GUILD_A}/cargo/runs/${runId}/attendance`);
    expect(attendance.status).toBe(200);
    const playerView = await harness.bff("player", "GET", `/api/guilds/${GUILD_A}/cargo/runs/${runId}`);
    expect(JSON.stringify(playerView.body)).not.toContain("internal");
  });

  it("starts on Discord and finishes on the Dashboard", async () => {
    const harness = await setup();
    const runId = await harness.discordStart(GUILD_A, USER_B, "Bea", harness.portsA.from.id, harness.portsA.to.id);
    await dashboardFinishDraft(harness, runId);
    await harness.uploadRequired("player", GUILD_A, runId, ["coal"]);
    await dashboardSubmit(harness, runId);
    const { approved } = await verifyAndApprove(harness, runId);
    expect(approved.status).toBe(200);
    expect(harness.services.cargo.runs.load(GUILD_A, runId).payout).toBe(605);
  });

  it("starts on the Dashboard and finishes on Discord", async () => {
    const harness = await setup();
    const runId = await dashboardStart(harness);
    await harness.uploadRequired("player", GUILD_A, runId, ["coal"]);
    await harness.discordFinish(GUILD_A, runId);
    await harness.discordDraft(GUILD_A, runId, "coal", { travelled: "37.4", speed: "14.1", delivered: "150262" });
    await harness.discordSubmit(GUILD_A, runId);
    const { approved } = await verifyAndApprove(harness, runId);
    expect(approved.status).toBe(200);
    expect(harness.services.cargo.runs.load(GUILD_A, runId).state).toBe("paid");
  });

  it("pays mixed cargo with a partial loss", async () => {
    const harness = await setup();
    const runId = await dashboardStart(harness, ["coal", "oil"]);
    await dashboardFinishDraft(harness, runId, {
      lines: [
        { type: "coal", loaded: 150_262, delivered: 140_000, lost: 10_262 },
        { type: "oil", loaded: 10_000, delivered: 10_000, lost: 0 },
      ],
    });
    await harness.uploadRequired("player", GUILD_A, runId, ["coal", "oil"]);
    await dashboardSubmit(harness, runId);
    const { approved, run } = await verifyAndApprove(harness, runId);
    expect(approved.status).toBe(200);
    expect(run.lines.find((line) => line.type === "coal")?.lost).toBe(10_262);
    expect(typeof approved.body.amount).toBe("number");
    expect(approved.body.amount).toBeGreaterThan(0);
    expect(approved.body.amount).toBeLessThan(605);
  });

  it("pauses, restarts the process, and resumes the same voyage", async () => {
    const harness = await setup();
    const runId = await dashboardStart(harness);
    let view = await harness.bff("player", "GET", `/api/guilds/${GUILD_A}/cargo/runs/${runId}`);
    let run = cargoPlayerRunSchema.parse(runOf(view.body));
    expect((await harness.bff("player", "POST", `/api/guilds/${GUILD_A}/cargo/runs/${runId}/pause`, { requestId: crypto.randomUUID(), expectedEditVersion: run.editVersion })).status).toBe(200);
    await harness.restart();
    view = await harness.bff("player", "GET", `/api/guilds/${GUILD_A}/cargo/runs/${runId}`);
    run = cargoPlayerRunSchema.parse(runOf(view.body));
    expect(run.state).toBe("paused");
    expect((await harness.bff("player", "POST", `/api/guilds/${GUILD_A}/cargo/runs/${runId}/resume`, { requestId: crypto.randomUUID(), expectedEditVersion: run.editVersion })).status).toBe(200);
    view = await harness.bff("player", "GET", `/api/guilds/${GUILD_A}/cargo/runs/${runId}`);
    expect(cargoPlayerRunSchema.parse(runOf(view.body)).state).toBe("active");
  });

  it("holds a missing-evidence voyage until the player replies, then pays", async () => {
    const harness = await setup();
    const runId = await dashboardStart(harness);
    await dashboardFinishDraft(harness, runId);
    await harness.uploadRequired("player", GUILD_A, runId, ["coal"]);
    const photos = harness.sqlite.prepare("SELECT id, path FROM cargo_evidence WHERE run_id = ? AND category = 'arrival'").get(runId) as { id: string; path: string };
    expect((await harness.bff("player", "DELETE", `/api/guilds/${GUILD_A}/cargo/runs/${runId}/evidence/${photos.id}`)).status).toBe(200);
    await dashboardSubmit(harness, runId);
    const flagged = await harness.bff("reviewer", "GET", `/api/guilds/${GUILD_A}/cargo/runs?scope=flagged`);
    expect((flagged.body.runs as { id: string }[]).some((run) => run.id === runId)).toBe(true);
    let view = await harness.bff("reviewer", "GET", `/api/guilds/${GUILD_A}/cargo/runs/${runId}`);
    let run = cargoReviewerRunSchema.parse(runOf(view.body));
    expect(run.findings.some((finding) => finding.ruleId === "missing_photo" && finding.status === "open")).toBe(true);
    expect(
      (
        await harness.bff("reviewer", "POST", `/api/guilds/${GUILD_A}/cargo/runs/${runId}/evidence-requests`, {
          requestId: crypto.randomUUID(),
          expectedVersion: run.version,
          question: "Please upload the arrival photo.",
        })
      ).status,
    ).toBe(200);
    const waiting = await harness.bff("reviewer", "GET", `/api/guilds/${GUILD_A}/cargo/runs?scope=waiting`);
    expect((waiting.body.runs as { id: string }[]).some((item) => item.id === runId)).toBe(true);
    view = await harness.bff("player", "GET", `/api/guilds/${GUILD_A}/cargo/runs/${runId}`);
    const player = cargoPlayerRunSchema.parse(runOf(view.body));
    expect(player.openRequest?.question).toContain("arrival");
    expect(
      (
        await harness.bff(
          "player",
          "POST",
          `/api/guilds/${GUILD_A}/cargo/runs/${runId}/evidence?category=arrival&requestId=${crypto.randomUUID()}&evidenceRequestId=${player.openRequest?.id}`,
          await jpeg({ r: 9, g: 9, b: 9 }),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await harness.bff("player", "POST", `/api/guilds/${GUILD_A}/cargo/runs/${runId}/evidence-requests/${player.openRequest?.id}/reply`, {
          requestId: crypto.randomUUID(),
          message: "Arrival photo uploaded.",
        })
      ).status,
    ).toBe(200);
    view = await harness.bff("reviewer", "GET", `/api/guilds/${GUILD_A}/cargo/runs/${runId}`);
    run = cargoReviewerRunSchema.parse(runOf(view.body));
    const finding = run.findings.find((item) => item.ruleId === "missing_photo");
    if (finding && (finding.status === "open" || finding.status === "confirmed")) {
      expect(
        (
          await harness.bff("reviewer", "POST", `/api/guilds/${GUILD_A}/cargo/runs/${runId}/findings/${finding.id}/dismiss`, {
            requestId: crypto.randomUUID(),
            expectedVersion: run.version,
            reason: "Arrival photo supplied",
          })
        ).status,
      ).toBe(200);
    }
    view = await harness.bff("reviewer", "GET", `/api/guilds/${GUILD_A}/cargo/runs/${runId}`);
    run = cargoReviewerRunSchema.parse(runOf(view.body));
    if (run.openRequest) {
      expect(
        (
          await harness.bff("reviewer", "POST", `/api/guilds/${GUILD_A}/cargo/runs/${runId}/evidence-requests/${run.openRequest.id}/resolve`, {
            requestId: crypto.randomUUID(),
            expectedVersion: run.version,
          })
        ).status,
      ).toBe(200);
    }
    const { approved } = await verifyAndApprove(harness, runId);
    expect(approved.status).toBe(200);
  });

  it("lets the player and reviewer correct an incorrect AI reading before payment", async () => {
    const harness = await setup({ openai: true, reading: { travelledKm: 12.0, maxSpeedKn: 18.0, cargoAmount: 1000 } });
    expect((await harness.bff("player", "POST", `/api/guilds/${GUILD_A}/cargo/consent`, {})).status).toBe(200);
    const runId = await dashboardStart(harness);
    await dashboardFinishDraft(harness, runId, { travelledMetres: 12_000, maxSpeedHundredths: 1_800, lines: [{ type: "coal", loaded: 1000, delivered: 1000, lost: 0 }] });
    await harness.uploadRequired("player", GUILD_A, runId, ["coal"]);
    expect(harness.openaiCalls.length).toBeGreaterThan(0);
    let view = await harness.bff("player", "GET", `/api/guilds/${GUILD_A}/cargo/runs/${runId}`);
    const player = cargoPlayerRunSchema.parse(runOf(view.body));
    expect(
      (
        await harness.bff("player", "PATCH", `/api/guilds/${GUILD_A}/cargo/runs/${runId}/draft`, {
          requestId: crypto.randomUUID(),
          expectedEditVersion: player.editVersion,
          travelledMetres: 37_400,
          maxSpeedHundredths: 1_410,
          lines: [{ type: "coal", loaded: 150_262, delivered: 150_262, lost: 0 }],
        })
      ).status,
    ).toBe(200);
    await dashboardSubmit(harness, runId);
    view = await harness.bff("reviewer", "GET", `/api/guilds/${GUILD_A}/cargo/runs/${runId}`);
    const run = cargoReviewerRunSchema.parse(runOf(view.body));
    expect(
      (
        await harness.bff("reviewer", "POST", `/api/guilds/${GUILD_A}/cargo/runs/${runId}/correct`, {
          requestId: crypto.randomUUID(),
          expectedVersion: run.version,
          travelledMetres: 37_400,
          maxSpeedHundredths: 1_410,
        })
      ).status,
    ).toBe(200);
    const { approved } = await verifyAndApprove(harness, runId);
    expect(approved.status).toBe(200);
    expect(approved.body.amount).toBe(605);
  });

  it("denies a confirmed component-mod violation", async () => {
    const harness = await setup();
    const before = walletBalance(harness.sqlite, GUILD_A, USER_B);
    const runId = await dashboardStart(harness);
    await dashboardFinishDraft(harness, runId);
    await harness.uploadRequired("player", GUILD_A, runId, ["coal"]);
    await dashboardSubmit(harness, runId);
    let view = await harness.bff("reviewer", "GET", `/api/guilds/${GUILD_A}/cargo/runs/${runId}`);
    let run = cargoReviewerRunSchema.parse(runOf(view.body));
    expect(
      (
        await harness.bff("reviewer", "POST", `/api/guilds/${GUILD_A}/cargo/runs/${runId}/findings`, {
          requestId: crypto.randomUUID(),
          expectedVersion: run.version,
          ruleId: "component_mods",
          note: "Mods reported",
        })
      ).status,
    ).toBe(200);
    view = await harness.bff("reviewer", "GET", `/api/guilds/${GUILD_A}/cargo/runs/${runId}`);
    run = cargoReviewerRunSchema.parse(runOf(view.body));
    const finding = run.findings.find((item) => item.ruleId === "component_mods");
    expect(finding).toBeTruthy();
    expect(
      (
        await harness.bff("reviewer", "POST", `/api/guilds/${GUILD_A}/cargo/runs/${runId}/findings/${finding!.id}/confirm`, {
          requestId: crypto.randomUUID(),
          expectedVersion: run.version,
          reason: "Recording shows component mods",
        })
      ).status,
    ).toBe(200);
    view = await harness.bff("reviewer", "GET", `/api/guilds/${GUILD_A}/cargo/runs/${runId}`);
    run = cargoReviewerRunSchema.parse(runOf(view.body));
    const denied = await harness.bff("reviewer", "POST", `/api/guilds/${GUILD_A}/cargo/runs/${runId}/deny`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      reason: "Confirmed component mods",
    });
    expect(denied.status).toBe(200);
    expect(harness.services.cargo.runs.load(GUILD_A, runId).state).toBe("denied");
    expect(walletBalance(harness.sqlite, GUILD_A, USER_B)).toBe(before);
  });

  it("pays after a discretionary missing-photo exception", async () => {
    const harness = await setup();
    const runId = await dashboardStart(harness);
    await dashboardFinishDraft(harness, runId);
    await harness.uploadRequired("player", GUILD_A, runId, ["coal"]);
    const photo = harness.sqlite.prepare("SELECT id FROM cargo_evidence WHERE run_id = ? AND category = 'during_voyage'").get(runId) as { id: string };
    expect((await harness.bff("player", "DELETE", `/api/guilds/${GUILD_A}/cargo/runs/${runId}/evidence/${photo.id}`)).status).toBe(200);
    await dashboardSubmit(harness, runId);
    const view = await harness.bff("reviewer", "GET", `/api/guilds/${GUILD_A}/cargo/runs/${runId}`);
    const run = cargoReviewerRunSchema.parse(runOf(view.body));
    const finding = run.findings.find((item) => item.ruleId === "missing_photo");
    expect(finding).toBeTruthy();
    expect(
      (
        await harness.bff("reviewer", "POST", `/api/guilds/${GUILD_A}/cargo/runs/${runId}/findings/${finding!.id}/except`, {
          requestId: crypto.randomUUID(),
          expectedVersion: run.version,
          reason: "Voyage photo was corrupted in transit",
        })
      ).status,
    ).toBe(200);
    const { approved } = await verifyAndApprove(harness, runId);
    expect(approved.status).toBe(200);
    expect(approved.body.amount).toBe(605);
  });

  it("records a full loss without photographs", async () => {
    const harness = await setup();
    const before = walletBalance(harness.sqlite, GUILD_A, USER_B);
    const runId = await dashboardStart(harness);
    let view = await harness.bff("player", "GET", `/api/guilds/${GUILD_A}/cargo/runs/${runId}`);
    let run = cargoPlayerRunSchema.parse(runOf(view.body));
    expect(
      (
        await harness.bff("player", "POST", `/api/guilds/${GUILD_A}/cargo/runs/${runId}/loss`, {
          requestId: crypto.randomUUID(),
          expectedEditVersion: run.editVersion,
          outcome: "sunk",
          reason: "Hit a rock",
        })
      ).status,
    ).toBe(200);
    view = await harness.bff("reviewer", "GET", `/api/guilds/${GUILD_A}/cargo/runs/${runId}`);
    run = cargoReviewerRunSchema.parse(runOf(view.body)) as never;
    const recorded = await harness.bff("reviewer", "POST", `/api/guilds/${GUILD_A}/cargo/runs/${runId}/record-loss`, {
      requestId: crypto.randomUUID(),
      expectedVersion: (run as { version: number }).version,
      reason: "Confirmed sunk",
    });
    expect(recorded.status).toBe(200);
    expect(harness.services.cargo.runs.load(GUILD_A, runId).state).toBe("loss_recorded");
    expect(walletBalance(harness.sqlite, GUILD_A, USER_B)).toBe(before);
  });

  it("cancels before departure and sends an after-departure cancel to review", async () => {
    const harness = await setup();
    const early = await dashboardStart(harness);
    let view = await harness.bff("player", "GET", `/api/guilds/${GUILD_A}/cargo/runs/${early}`);
    let run = cargoPlayerRunSchema.parse(runOf(view.body));
    expect(
      (
        await harness.bff("player", "POST", `/api/guilds/${GUILD_A}/cargo/runs/${early}/cancel`, {
          requestId: crypto.randomUUID(),
          expectedEditVersion: run.editVersion,
          reason: "Wrong port",
          statement: "The ship never left port and no cargo was lost.",
        })
      ).status,
    ).toBe(200);
    expect(harness.services.cargo.runs.load(GUILD_A, early).state).toBe("cancelled");

    const late = await dashboardStart(harness);
    await harness.uploadRequired("player", GUILD_A, late, ["coal"]);
    view = await harness.bff("player", "GET", `/api/guilds/${GUILD_A}/cargo/runs/${late}`);
    run = cargoPlayerRunSchema.parse(runOf(view.body));
    expect(
      (
        await harness.bff("player", "POST", `/api/guilds/${GUILD_A}/cargo/runs/${late}/cancel`, {
          requestId: crypto.randomUUID(),
          expectedEditVersion: run.editVersion,
          reason: "Need to stop",
          statement: "The ship never left port and no cargo was lost.",
        })
      ).status,
    ).toBe(200);
    expect(harness.services.cargo.runs.load(GUILD_A, late).state).toBe("submitted");
    expect(harness.services.cargo.runs.load(GUILD_A, late).outcome).toBe("cancel_request");
  });

  it("reverses a payment as an administrator", async () => {
    const harness = await setup();
    const before = walletBalance(harness.sqlite, GUILD_A, USER_B);
    const runId = await dashboardStart(harness);
    await dashboardFinishDraft(harness, runId);
    await harness.uploadRequired("player", GUILD_A, runId, ["coal"]);
    await dashboardSubmit(harness, runId);
    const { approved } = await verifyAndApprove(harness, runId);
    expect(approved.status).toBe(200);
    expect(walletBalance(harness.sqlite, GUILD_A, USER_B)).toBe(before + 605);
    const preview = await harness.bff("admin", "GET", `/api/guilds/${GUILD_A}/cargo/runs/${runId}/reversal`);
    expect(preview.status).toBe(200);
    const reversed = await harness.bff("admin", "POST", `/api/guilds/${GUILD_A}/cargo/runs/${runId}/reverse`, {
      requestId: crypto.randomUUID(),
      expectedVersion: harness.services.cargo.runs.load(GUILD_A, runId).version,
      reason: "Paid in error",
      balance: preview.body.balance,
    });
    expect(reversed.status).toBe(200);
    expect(harness.services.cargo.runs.load(GUILD_A, runId).state).toBe("reversed");
    expect(walletBalance(harness.sqlite, GUILD_A, USER_B)).toBe(before);
    expect(harness.check().problems).toEqual([]);
    void ADMIN;
  });

  it("pays once when two reviewers approve together", async () => {
    const harness = await setup();
    const before = walletBalance(harness.sqlite, GUILD_A, USER_B);
    const runId = await dashboardStart(harness);
    await dashboardFinishDraft(harness, runId);
    await harness.uploadRequired("player", GUILD_A, runId, ["coal"]);
    await dashboardSubmit(harness, runId);
    let view = await harness.bff("reviewer", "GET", `/api/guilds/${GUILD_A}/cargo/runs/${runId}`);
    let run = cargoReviewerRunSchema.parse(runOf(view.body));
    await harness.bff("reviewer", "POST", `/api/guilds/${GUILD_A}/cargo/runs/${runId}/verify-attendance`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      how: "Checked the recording",
    });
    view = await harness.bff("reviewer", "GET", `/api/guilds/${GUILD_A}/cargo/runs/${runId}`);
    run = cargoReviewerRunSchema.parse(runOf(view.body));
    const payload = { expectedVersion: run.version, quoteHash: run.quoteHash };
    const [first, second] = await Promise.all([
      harness.bff("reviewer", "POST", `/api/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, { requestId: crypto.randomUUID(), ...payload }),
      harness.bff("reviewerB", "POST", `/api/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, { requestId: crypto.randomUUID(), ...payload }),
    ]);
    const statuses = [first.status, second.status].sort();
    expect(statuses[0]).toBe(200);
    expect(statuses[1]).toBeGreaterThanOrEqual(409);
    expect(walletBalance(harness.sqlite, GUILD_A, USER_B)).toBe(before + 605);
    const credits = harness.sqlite.prepare("SELECT COUNT(*) AS n FROM cargo_runs WHERE id = ? AND payout_tx_id IS NOT NULL").get(runId) as { n: number };
    expect(credits.n).toBe(1);
  });

  it("keeps two servers independent", async () => {
    const harness = await setup();
    const runA = await dashboardStart(harness, ["coal"], GUILD_A, "player");
    const runB = await dashboardStart(harness, ["coal"], GUILD_B, "playerB");
    await dashboardFinishDraft(harness, runA);
    await dashboardFinishDraft(harness, runB, {}, GUILD_B, "playerB");
    await harness.uploadRequired("player", GUILD_A, runA, ["coal"]);
    await harness.uploadRequired("playerB", GUILD_B, runB, ["coal"]);
    await dashboardSubmit(harness, runA);
    await dashboardSubmit(harness, runB, GUILD_B, "playerB");
    const queueA = await harness.bff("reviewer", "GET", `/api/guilds/${GUILD_A}/cargo/runs?scope=review`);
    const queueB = await harness.bff("reviewer", "GET", `/api/guilds/${GUILD_B}/cargo/runs?scope=review`);
    expect((queueA.body.runs as { id: string }[]).map((run) => run.id)).toEqual([runA]);
    expect((queueB.body.runs as { id: string }[]).map((run) => run.id)).toEqual([runB]);
    const paidA = await verifyAndApprove(harness, runA, GUILD_A, "reviewer");
    expect(paidA.approved.status).toBe(200);
    expect(harness.services.cargo.runs.load(GUILD_B, runB).state).toBe("submitted");
    expect(walletBalance(harness.sqlite, GUILD_B, PLAYER_B)).toBe(0);
    const me = await harness.bff("player", "GET", `/api/guilds/${GUILD_A}/cargo/me`);
    expect(cargoMeSchema.parse(me.body).cargoVisible).toBe(true);
    writeAccess(harness.sqlite, { mode: "pilot", guildIds: [GUILD_A, GUILD_B] });
  });
});
