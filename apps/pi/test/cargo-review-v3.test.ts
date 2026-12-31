import { existsSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import sharp from "sharp";
import { cargoImageQueue } from "../src/cargo/image-queue.js";
import { evidenceRoot } from "../src/cargo/evidence-store.js";
import { backupDatabase } from "../src/db/backup.js";
import { openDatabase } from "../src/db/connection.js";
import { createServices } from "../src/domains/services.js";
import { writeAccess } from "../src/domains/cargo/access.js";
import { withImmediate } from "../src/db/tx.js";
import { GUILD_A, USER_A, USER_B, plantEvidenceFile, plantRequiredPhotos, primeWork, tempApp } from "./helpers.js";
import { privateDatabasePath } from "../src/domains/cargo/private-store.js";
import { ADMIN, REVIEWER, createCargoHarness } from "./cargo-harness.js";

const SENTINEL = "SENTINEL-VERIFY-HOW-v3-9f3c";
const STREAM_LINK = "https://example.test/sentinel-stream-v3";
const apps: ReturnType<typeof tempApp>[] = [];
const harnesses: Awaited<ReturnType<typeof createCargoHarness>>[] = [];
const held: Array<() => void> = [];

async function holdUploadSlots(): Promise<void> {
  for (let index = 0; index < 3; index += 1) held.push(await cargoImageQueue.acquire("upload"));
}

function releaseHeld(): void {
  for (const release of held.splice(0)) release();
}

afterEach(async () => {
  releaseHeld();
  for (const app of apps.splice(0)) app.close();
  for (const harness of harnesses.splice(0)) await harness.close();
});

async function jpeg(color = { r: 20, g: 40, b: 60 }): Promise<Buffer> {
  return sharp({ create: { width: 12, height: 12, channels: 3, background: color } }).jpeg().toBuffer();
}

function owner() {
  return { userId: USER_B, username: "Bea", capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: false } };
}

async function setupHarness() {
  const harness = await createCargoHarness();
  harnesses.push(harness);
  return harness;
}

async function start(harness: Awaited<ReturnType<typeof createCargoHarness>>) {
  const started = await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs`, {
    requestId: crypto.randomUUID(),
    vesselName: "Kestrel",
    propulsion: "steam",
    registrationStatus: "registered",
    fromPortId: harness.from.id,
    toPortId: harness.to.id,
    cargo: ["coal"],
  });
  expect(started.status).toBe(200);
  return (started.body.run as { id: string }).id;
}

async function finishDraft(harness: Awaited<ReturnType<typeof createCargoHarness>>, runId: string) {
  let run = harness.app.services.cargo.runs.load(GUILD_A, runId);
  expect((await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/finish`, { requestId: crypto.randomUUID(), expectedEditVersion: run.edit_version })).status).toBe(200);
  run = harness.app.services.cargo.runs.load(GUILD_A, runId);
  expect(
    (
      await harness.call("player", "PATCH", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/draft`, {
        requestId: crypto.randomUUID(),
        expectedEditVersion: run.edit_version,
        travelledMetres: 37_400,
        maxSpeedHundredths: 1_410,
        lines: [{ type: "coal", loaded: 150_262, delivered: 150_262, lost: 0 }],
      })
    ).status,
  ).toBe(200);
}

async function uploadPhoto(
  harness: Awaited<ReturnType<typeof createCargoHarness>>,
  runId: string,
  category: string,
  bytes: Buffer,
) {
  return harness.app.services.cargo.evidence.upload(GUILD_A, runId, owner(), {
    requestId: crypto.randomUUID(),
    category,
    bytes,
  });
}

async function submit(harness: Awaited<ReturnType<typeof createCargoHarness>>, runId: string) {
  const run = harness.app.services.cargo.runs.load(GUILD_A, runId);
  return harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/submit`, {
    requestId: crypto.randomUUID(),
    expectedEditVersion: run.edit_version,
    statement: "This voyage followed the cargo rules",
    declarations: [],
  });
}

async function verify(harness: Awaited<ReturnType<typeof createCargoHarness>>, runId: string, how = "Checked the recording") {
  const run = harness.app.services.cargo.runs.load(GUILD_A, runId);
  return harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/verify-attendance`, {
    requestId: crypto.randomUUID(),
    expectedVersion: run.version,
    how,
  });
}

function evidenceFiles(dir: string, runId: string): string[] {
  const folder = join(evidenceRoot(join(dir, "corpbot.sqlite")), GUILD_A, runId);
  if (!existsSync(folder)) return [];
  return readdirSync(folder);
}

describe("v3 attendance privacy", () => {
  it("keeps verification text out of the main database and backups", async () => {
    const harness = await setupHarness();
    const runId = await start(harness);
    await finishDraft(harness, runId);
    plantRequiredPhotos(harness.app.sqlite, harness.app.dir, GUILD_A, runId, USER_B);
    await harness.app.services.cargo.evidence.validateCalculator(GUILD_A, runId);
    expect((await submit(harness, runId)).status).toBe(200);
    expect((await verify(harness, runId, SENTINEL)).status).toBe(200);
    const row = harness.app.sqlite.prepare("SELECT attendance_verified_by, attendance_verified_at, attendance_verified_how FROM cargo_runs WHERE id = ?").get(runId) as {
      attendance_verified_by: string | null;
      attendance_verified_at: string | null;
      attendance_verified_how: string | null;
    };
    expect(row.attendance_verified_by).toBe(REVIEWER);
    expect(row.attendance_verified_at).toBeTruthy();
    expect(row.attendance_verified_how).toBeNull();
    expect(JSON.stringify(harness.app.sqlite.prepare("SELECT * FROM cargo_runs WHERE id = ?").get(runId))).not.toContain(SENTINEL);
    const notes = harness.app.services.cargo.attendance.notes(GUILD_A, runId);
    expect(notes.some((note) => note.kind === "verification" && note.body === SENTINEL)).toBe(true);
    const view = harness.app.services.cargo.runs.reviewerView(harness.app.services.cargo.runs.load(GUILD_A, runId));
    expect(view.attendanceVerified).toBe(true);
    expect(view.attendanceVerifiedHow).toBe(SENTINEL);
    const backup = await backupDatabase(harness.app.sqlite, join(harness.app.dir, "backups"));
    expect(readFileSync(backup).includes(SENTINEL)).toBe(false);
    const copy = openDatabase(backup);
    expect(JSON.stringify(copy.prepare("SELECT * FROM cargo_runs WHERE id = ?").get(runId))).not.toContain(SENTINEL);
    copy.close();
  });

  it("keeps start stream links out of main database backups", async () => {
    const harness = await setupHarness();
    const started = await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs`, {
      requestId: crypto.randomUUID(),
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: harness.from.id,
      toPortId: harness.to.id,
      cargo: ["coal"],
      streamLink: STREAM_LINK,
    });
    expect(started.status).toBe(200);
    const receipts = harness.app.sqlite.prepare("SELECT result_json FROM operation_receipts").all() as { result_json: string }[];
    expect(receipts.some((row) => row.result_json.includes(STREAM_LINK))).toBe(false);
    const backup = await backupDatabase(harness.app.sqlite, join(harness.app.dir, "backups"));
    expect(readFileSync(backup).includes(STREAM_LINK)).toBe(false);
  });

  it("moves existing verification text into private storage on startup", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 10);
    withImmediate(app.sqlite, () => app.services.universe.ensurePersonUnlocked(GUILD_A, USER_B, "Bea"));
    writeAccess(app.sqlite, { mode: "pilot", guildIds: [GUILD_A] });
    const settings = app.services.cargo.settings.get(GUILD_A);
    app.services.cargo.settings.update(GUILD_A, USER_A, settings.revision, { enabled: true, reviewerRoleId: "300000000000000001" });
    const from = app.services.cargo.settings.addPort(GUILD_A, "Oconomowoc", "OCO");
    const to = app.services.cargo.settings.addPort(GUILD_A, "Milwaukee", "MKE");
    const started = app.services.cargo.runs.start(GUILD_A, owner(), {
      requestId: "start-legacy-how",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: from.id,
      toPortId: to.id,
      cargo: ["coal"],
    });
    app.sqlite.prepare("UPDATE cargo_runs SET attendance_verified_by = ?, attendance_verified_at = ?, attendance_verified_how = ? WHERE id = ?").run(REVIEWER, new Date().toISOString(), SENTINEL, started.run.id);
    app.services.cargo.close();
    const restarted = createServices(app.sqlite, {
      cargo: {
        fetchImpl: async () => {
          throw new Error("Tests must not call external APIs.");
        },
      },
    });
    expect((app.sqlite.prepare("SELECT attendance_verified_how FROM cargo_runs WHERE id = ?").get(started.run.id) as { attendance_verified_how: string | null }).attendance_verified_how).toBeNull();
    expect(restarted.cargo.attendance.notes(GUILD_A, started.run.id).some((note) => note.body === SENTINEL)).toBe(true);
    restarted.cargo.close();
  });

  it("hides live attendance and stream links from a closed administrator view", async () => {
    const harness = await setupHarness();
    const runId = await start(harness);
    harness.app.services.cargo.attendance.setStreamer(GUILD_A, runId, USER_B, STREAM_LINK);
    await finishDraft(harness, runId);
    plantRequiredPhotos(harness.app.sqlite, harness.app.dir, GUILD_A, runId, USER_B);
    await harness.app.services.cargo.evidence.validateCalculator(GUILD_A, runId);
    expect((await submit(harness, runId)).status).toBe(200);
    expect((await verify(harness, runId, SENTINEL)).status).toBe(200);
    const run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, {
          requestId: crypto.randomUUID(),
          expectedVersion: run.version,
          quoteHash: harness.app.services.cargo.runs.quoteHash(run),
        })
      ).status,
    ).toBe(200);
    const admin = await harness.call("admin", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`);
    expect(admin.status).toBe(200);
    expect(admin.body.view).toBe("admin");
    const encoded = JSON.stringify(admin.body);
    expect(encoded).not.toContain(STREAM_LINK);
    expect(encoded).not.toContain(SENTINEL);
    expect(encoded).not.toContain("streamLink");
    expect(encoded).not.toContain("channelName");
    expect((admin.body.run as { liveAttendance?: unknown }).liveAttendance ?? null).toBeNull();
    expect((await harness.call("admin", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/attendance`)).status).toBe(403);
    void ADMIN;
  });
});

describe("v3 calculator evidence consistency", () => {
  it("approves using calculator A after B is uploaded and removed", async () => {
    const harness = await setupHarness();
    const runId = await start(harness);
    await finishDraft(harness, runId);
    const first = await uploadPhoto(harness, runId, "distance_calculator", await jpeg({ r: 10, g: 20, b: 30 }));
    const second = await uploadPhoto(harness, runId, "distance_calculator", await jpeg({ r: 40, g: 50, b: 60 }));
    expect((await harness.call("player", "DELETE", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/evidence/${second.evidenceId}`)).status).toBe(200);
    plantRequiredPhotos(harness.app.sqlite, harness.app.dir, GUILD_A, runId, USER_B, ["distance_calculator"]);
    expect((await submit(harness, runId)).status).toBe(200);
    expect((await verify(harness, runId)).status).toBe(200);
    const run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    const chosen = await harness.app.services.cargo.evidence.validateCalculator(GUILD_A, runId);
    expect(chosen?.id).toBe(first.evidenceId);
    expect(harness.app.services.cargo.runs.calculatorReadable(GUILD_A, runId)).toBe(true);
    const view = harness.app.services.cargo.runs.reviewerView(run);
    expect(view.calculatorEvidenceId).toBe(first.evidenceId);
    const approve = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, {
      requestId: crypto.randomUUID(),
      expectedVersion: harness.app.services.cargo.runs.load(GUILD_A, runId).version,
      quoteHash: harness.app.services.cargo.runs.quoteHash(harness.app.services.cargo.runs.load(GUILD_A, runId)),
    });
    expect(approve.status).toBe(200);
  });

  it("keeps a valid calculator A payable after a later corrupt calculator B", async () => {
    const harness = await setupHarness();
    const runId = await start(harness);
    await finishDraft(harness, runId);
    const first = await uploadPhoto(harness, runId, "distance_calculator", await jpeg({ r: 11, g: 21, b: 31 }));
    const second = await uploadPhoto(harness, runId, "distance_calculator", await jpeg({ r: 41, g: 51, b: 61 }));
    const path = (harness.app.sqlite.prepare("SELECT path FROM cargo_evidence WHERE id = ?").get(second.evidenceId) as { path: string }).path;
    const { writeFileSync } = await import("node:fs");
    writeFileSync(path, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 7)]));
    plantRequiredPhotos(harness.app.sqlite, harness.app.dir, GUILD_A, runId, USER_B, ["distance_calculator"]);
    expect((await submit(harness, runId)).status).toBe(200);
    expect((await verify(harness, runId)).status).toBe(200);
    const chosen = await harness.app.services.cargo.evidence.validateCalculator(GUILD_A, runId);
    expect(chosen?.id).toBe(first.evidenceId);
    const run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    expect(harness.app.services.cargo.runs.reviewerView(run).calculatorEvidenceId).toBe(first.evidenceId);
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, {
          requestId: crypto.randomUUID(),
          expectedVersion: run.version,
          quoteHash: harness.app.services.cargo.runs.quoteHash(run),
        })
      ).status,
    ).toBe(200);
  });

  it("refuses approval when the calculator is replaced after validation", async () => {
    const harness = await setupHarness();
    const runId = await start(harness);
    await finishDraft(harness, runId);
    await uploadPhoto(harness, runId, "distance_calculator", await jpeg({ r: 12, g: 22, b: 32 }));
    plantRequiredPhotos(harness.app.sqlite, harness.app.dir, GUILD_A, runId, USER_B, ["distance_calculator"]);
    expect((await submit(harness, runId)).status).toBe(200);
    expect((await verify(harness, runId)).status).toBe(200);
    const run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    const quote = harness.app.services.cargo.runs.quoteHash(run);
    const before = await harness.app.services.cargo.evidence.validateCalculator(GUILD_A, runId);
    harness.app.sqlite
      .prepare(
        `INSERT INTO cargo_evidence (
          guild_id, id, run_id, path, thumb_path, source_hash, byte_size, width, height, category, uploader_user_id,
          finding_id, evidence_request_id, reviewer_only, resized, removed, reading_status, reading_attempts, purge_at, created_at, decoded_ok
        ) VALUES (?, 'evreplace0123456789abcdef01', ?, ?, 'y', 'replace-hash', 10, 10, 10, 'distance_calculator', ?, NULL, NULL, 0, 0, 0, 'none', 0, NULL, ?, 1)`,
      )
      .run(GUILD_A, runId, plantEvidenceFile(harness.app.dir, "replace-calc.png"), USER_B, new Date(Date.now() + 1000).toISOString());
    await harness.app.services.cargo.evidence.validateCalculator(GUILD_A, runId);
    const after = harness.app.services.cargo.runs.eligibleCalculator(GUILD_A, runId);
    expect(after?.id).not.toBe(before?.id);
    const approve = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, {
      requestId: crypto.randomUUID(),
      expectedVersion: harness.app.services.cargo.runs.load(GUILD_A, runId).version,
      quoteHash: quote,
    });
    expect(approve.status).toBe(409);
  });

  it("selects the same eligible calculator when several photos and thumbnails exist", async () => {
    const harness = await setupHarness();
    const runId = await start(harness);
    await finishDraft(harness, runId);
    await uploadPhoto(harness, runId, "arrival", await jpeg({ r: 1, g: 2, b: 3 }));
    const first = await uploadPhoto(harness, runId, "distance_calculator", await jpeg({ r: 13, g: 23, b: 33 }));
    await uploadPhoto(harness, runId, "departure", await jpeg({ r: 4, g: 5, b: 6 }));
    const second = await uploadPhoto(harness, runId, "distance_calculator", await jpeg({ r: 43, g: 53, b: 63 }));
    plantRequiredPhotos(harness.app.sqlite, harness.app.dir, GUILD_A, runId, USER_B, ["distance_calculator", "arrival", "departure"]);
    expect((await submit(harness, runId)).status).toBe(200);
    const chosen = await harness.app.services.cargo.evidence.validateCalculator(GUILD_A, runId);
    const run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    const view = harness.app.services.cargo.runs.reviewerView(run);
    expect(chosen?.id).toBe(second.evidenceId);
    expect(view.calculatorEvidenceId).toBe(second.evidenceId);
    expect(view.calculatorEvidenceId).not.toBe(first.evidenceId);
    const hashed = harness.app.services.cargo.runs.quoteHash(run);
    expect(hashed).toBe(harness.app.services.cargo.runs.quoteHash(harness.app.services.cargo.runs.load(GUILD_A, runId)));
  });
});

describe("v3 upload lifecycle", () => {
  it("rejects an upload that finishes after the voyage is submitted", async () => {
    const harness = await setupHarness();
    const runId = await start(harness);
    await finishDraft(harness, runId);
    plantRequiredPhotos(harness.app.sqlite, harness.app.dir, GUILD_A, runId, USER_B);
    await harness.app.services.cargo.evidence.validateCalculator(GUILD_A, runId);
    const before = evidenceFiles(harness.app.dir, runId);
    await holdUploadSlots();
    const pending = uploadPhoto(harness, runId, "arrival", await jpeg({ r: 9, g: 8, b: 7 }));
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect((await submit(harness, runId)).status).toBe(200);
    releaseHeld();
    await expect(pending).rejects.toMatchObject({ status: 422 });
    expect(evidenceFiles(harness.app.dir, runId).sort()).toEqual(before.sort());
  });

  it("rejects an upload that finishes after the voyage is closed", async () => {
    const harness = await setupHarness();
    const runId = await start(harness);
    const run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    const before = evidenceFiles(harness.app.dir, runId);
    await holdUploadSlots();
    const pending = uploadPhoto(harness, runId, "departure", await jpeg({ r: 3, g: 3, b: 3 }));
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(
      (
        await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/cancel`, {
          requestId: crypto.randomUUID(),
          expectedEditVersion: run.edit_version,
          reason: "Stopped before departure",
          statement: "The ship never left port and no cargo was lost.",
        })
      ).status,
    ).toBe(200);
    releaseHeld();
    await expect(pending).rejects.toMatchObject({ status: 422 });
    expect(evidenceFiles(harness.app.dir, runId)).toEqual(before);
  });

  it("rejects a late restoration after the evidence request is resolved", async () => {
    const harness = await setupHarness();
    const runId = await start(harness);
    await finishDraft(harness, runId);
    const bytes = await jpeg({ r: 15, g: 25, b: 35 });
    const uploaded = await uploadPhoto(harness, runId, "arrival", bytes);
    plantRequiredPhotos(harness.app.sqlite, harness.app.dir, GUILD_A, runId, USER_B);
    await harness.app.services.cargo.evidence.validateCalculator(GUILD_A, runId);
    expect((await submit(harness, runId)).status).toBe(200);
    let run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/evidence-requests`, {
          requestId: crypto.randomUUID(),
          expectedVersion: run.version,
          question: "Need the arrival photo again.",
        })
      ).status,
    ).toBe(200);
    expect((await harness.call("player", "DELETE", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/evidence/${uploaded.evidenceId}`)).status).toBeGreaterThanOrEqual(400);
    harness.app.sqlite.prepare("UPDATE cargo_evidence SET removed = 1 WHERE id = ?").run(uploaded.evidenceId);
    await holdUploadSlots();
    const pending = uploadPhoto(harness, runId, "arrival", bytes);
    await new Promise((resolve) => setTimeout(resolve, 40));
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    const requestId = (harness.app.services.cargo.runs.playerView(run).openRequest as { id: string }).id;
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/evidence-requests/${requestId}/resolve`, {
          requestId: crypto.randomUUID(),
          expectedVersion: run.version,
        })
      ).status,
    ).toBe(200);
    releaseHeld();
    await expect(pending).rejects.toMatchObject({ status: 422 });
    expect((harness.app.sqlite.prepare("SELECT removed FROM cargo_evidence WHERE id = ?").get(uploaded.evidenceId) as { removed: number }).removed).toBe(1);
  });

  it("bumps the voyage version when a removed photo is restored", async () => {
    const harness = await setupHarness();
    const runId = await start(harness);
    await finishDraft(harness, runId);
    const bytes = await jpeg({ r: 18, g: 28, b: 38 });
    const uploaded = await uploadPhoto(harness, runId, "arrival", bytes);
    expect((await harness.call("player", "DELETE", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/evidence/${uploaded.evidenceId}`)).status).toBe(200);
    const before = harness.app.services.cargo.runs.load(GUILD_A, runId).version;
    const restored = await uploadPhoto(harness, runId, "arrival", bytes);
    expect(restored.evidenceId).toBe(uploaded.evidenceId);
    expect(harness.app.services.cargo.runs.load(GUILD_A, runId).version).toBeGreaterThan(before);
    expect((harness.app.sqlite.prepare("SELECT removed FROM cargo_evidence WHERE id = ?").get(uploaded.evidenceId) as { removed: number }).removed).toBe(0);
  });

  it("restores physically missing calculator bytes so the photo can be paid", async () => {
    const harness = await setupHarness();
    const runId = await start(harness);
    await finishDraft(harness, runId);
    const bytes = await jpeg({ r: 22, g: 44, b: 66 });
    const uploaded = await uploadPhoto(harness, runId, "distance_calculator", bytes);
    const stored = harness.app.sqlite.prepare("SELECT path, thumb_path FROM cargo_evidence WHERE id = ?").get(uploaded.evidenceId) as {
      path: string;
      thumb_path: string | null;
    };
    unlinkSync(stored.path);
    if (stored.thumb_path && existsSync(stored.thumb_path)) unlinkSync(stored.thumb_path);
    harness.app.sqlite.prepare("UPDATE cargo_evidence SET removed = 1, decoded_ok = 0 WHERE id = ?").run(uploaded.evidenceId);
    const restored = await uploadPhoto(harness, runId, "distance_calculator", bytes);
    expect(restored.evidenceId).toBe(uploaded.evidenceId);
    const opened = harness.app.services.cargo.evidence.read(GUILD_A, runId, restored.evidenceId, owner(), "full", false);
    expect(opened.bytes.length).toBeGreaterThan(0);
    const thumb = harness.app.services.cargo.evidence.read(GUILD_A, runId, restored.evidenceId, owner(), "thumb", false);
    expect(thumb.bytes.length).toBeGreaterThan(0);
    const chosen = await harness.app.services.cargo.evidence.validateCalculator(GUILD_A, runId);
    expect(chosen?.id).toBe(restored.evidenceId);
    plantRequiredPhotos(harness.app.sqlite, harness.app.dir, GUILD_A, runId, USER_B, ["distance_calculator"]);
    expect((await submit(harness, runId)).status).toBe(200);
    expect((await verify(harness, runId)).status).toBe(200);
    const run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, {
          requestId: crypto.randomUUID(),
          expectedVersion: run.version,
          quoteHash: harness.app.services.cargo.runs.quoteHash(run),
        })
      ).status,
    ).toBe(200);
  });

  it("keeps cargo association, thumbnail and reading eligibility when missing evidence is restored", async () => {
    const harness = await setupHarness();
    const started = await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs`, {
      requestId: crypto.randomUUID(),
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: harness.from.id,
      toPortId: harness.to.id,
      cargo: ["coal", "oil"],
    });
    expect(started.status).toBe(200);
    const runId = (started.body.run as { id: string }).id;
    await finishDraft(harness, runId);
    const bytes = await jpeg({ r: 70, g: 10, b: 10 });
    const uploaded = await harness.app.services.cargo.evidence.upload(GUILD_A, runId, owner(), {
      requestId: crypto.randomUUID(),
      category: "cargo_amount",
      bytes,
      cargoType: "oil",
    });
    const stored = harness.app.sqlite.prepare("SELECT path, thumb_path, cargo_type FROM cargo_evidence WHERE id = ?").get(uploaded.evidenceId) as {
      path: string;
      thumb_path: string | null;
      cargo_type: string | null;
    };
    expect(stored.cargo_type).toBe("oil");
    unlinkSync(stored.path);
    if (stored.thumb_path && existsSync(stored.thumb_path)) unlinkSync(stored.thumb_path);
    harness.app.sqlite
      .prepare("UPDATE cargo_evidence SET removed = 1, reading_attempts = 3, created_at = ? WHERE id = ?")
      .run(new Date(Date.now() - 10 * 60 * 1000).toISOString(), uploaded.evidenceId);
    const restored = await harness.app.services.cargo.evidence.upload(GUILD_A, runId, owner(), {
      requestId: crypto.randomUUID(),
      category: "cargo_amount",
      bytes,
      cargoType: "coal",
    });
    expect(restored.evidenceId).toBe(uploaded.evidenceId);
    const after = harness.app.sqlite
      .prepare("SELECT cargo_type, reading_attempts, reading_status, thumb_path FROM cargo_evidence WHERE id = ?")
      .get(uploaded.evidenceId) as { cargo_type: string | null; reading_attempts: number; reading_status: string; thumb_path: string | null };
    expect(after.cargo_type).toBe("oil");
    expect(after.reading_attempts).toBe(0);
    expect(after.reading_status).toBe("pending");
    expect(after.thumb_path && existsSync(after.thumb_path)).toBe(true);
    expect(harness.app.services.cargo.evidence.read(GUILD_A, runId, restored.evidenceId, owner(), "thumb", false).bytes.length).toBeGreaterThan(0);
    if (after.thumb_path && existsSync(after.thumb_path)) unlinkSync(after.thumb_path);
    const thumbRestored = await harness.app.services.cargo.evidence.upload(GUILD_A, runId, owner(), {
      requestId: crypto.randomUUID(),
      category: "cargo_amount",
      bytes,
      cargoType: "coal",
    });
    expect(thumbRestored.evidenceId).toBe(uploaded.evidenceId);
    expect(harness.app.services.cargo.evidence.read(GUILD_A, runId, restored.evidenceId, owner(), "thumb", false).bytes.length).toBeGreaterThan(0);
    expect((harness.app.sqlite.prepare("SELECT cargo_type FROM cargo_evidence WHERE id = ?").get(uploaded.evidenceId) as { cargo_type: string }).cargo_type).toBe("oil");
  });
});

describe("v3 extraction request counting", () => {
  it("counts each outbound reading request toward the three-attempt limit", async () => {
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      return new Response("nope", { status: 500 });
    };
    process.env.OPENAI_API_KEY = "test-key";
    const app = tempApp({ cargo: { fetchImpl } });
    apps.push(app);
    primeWork(app.services, GUILD_A, 10);
    withImmediate(app.sqlite, () => app.services.universe.ensurePersonUnlocked(GUILD_A, USER_B, "Bea"));
    writeAccess(app.sqlite, { mode: "pilot", guildIds: [GUILD_A] });
    const settings = app.services.cargo.settings.get(GUILD_A);
    app.services.cargo.settings.update(GUILD_A, USER_A, settings.revision, { enabled: true, reviewerRoleId: "300000000000000001" });
    const from = app.services.cargo.settings.addPort(GUILD_A, "Oconomowoc", "OCO");
    const to = app.services.cargo.settings.addPort(GUILD_A, "Milwaukee", "MKE");
    const started = app.services.cargo.runs.start(GUILD_A, owner(), {
      requestId: "start-attempts",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: from.id,
      toPortId: to.id,
      cargo: ["coal"],
    });
    app.services.cargo.acceptConsent(USER_B, GUILD_A);
    const uploaded = await app.services.cargo.evidence.upload(GUILD_A, started.run.id, owner(), {
      requestId: "upload-attempts",
      category: "distance_calculator",
      bytes: await jpeg(),
    });
    const input = {
      guildId: GUILD_A,
      runId: started.run.id,
      evidenceId: uploaded.evidenceId,
      ownerUserId: USER_B,
      bytes: await jpeg(),
      category: "distance_calculator",
    };
    await app.services.cargo.extraction.readPhoto(input);
    app.sqlite.prepare("UPDATE cargo_evidence SET reading_status = 'pending' WHERE id = ?").run(uploaded.evidenceId);
    await app.services.cargo.extraction.readPhoto(input);
    app.sqlite.prepare("UPDATE cargo_evidence SET reading_status = 'pending' WHERE id = ?").run(uploaded.evidenceId);
    await app.services.cargo.extraction.readPhoto(input);
    expect(calls).toBe(3);
    expect((app.sqlite.prepare("SELECT reading_attempts, reading_status FROM cargo_evidence WHERE id = ?").get(uploaded.evidenceId) as { reading_attempts: number; reading_status: string }).reading_attempts).toBe(3);
  });
});

describe("v3 reviewer history", () => {
  it("returns audit events, readings and evidence-request conversation to a reviewer", async () => {
    const harness = await setupHarness();
    const runId = await start(harness);
    await finishDraft(harness, runId);
    plantRequiredPhotos(harness.app.sqlite, harness.app.dir, GUILD_A, runId, USER_B);
    await harness.app.services.cargo.evidence.validateCalculator(GUILD_A, runId);
    expect((await submit(harness, runId)).status).toBe(200);
    let run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/evidence-requests`, {
          requestId: crypto.randomUUID(),
          expectedVersion: run.version,
          question: "Please add the arrival photo.",
        })
      ).status,
    ).toBe(200);
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    const requestId = (harness.app.services.cargo.runs.playerView(run).openRequest as { id: string }).id;
    expect(
      (
        await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/evidence-requests/${requestId}/reply`, {
          requestId: crypto.randomUUID(),
          message: "Uploaded from the dock.",
        })
      ).status,
    ).toBe(200);
    const detail = await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`);
    const view = detail.body.run as {
      events?: { action: string; actorUserId: string | null }[];
      readings?: { field: string }[];
      requestMessages?: { body: string; role: string }[];
    };
    expect(view.events?.some((event) => event.action === "submit" || event.action === "start")).toBe(true);
    expect((view.readings ?? []).length).toBeGreaterThan(0);
    expect(view.requestMessages?.some((message) => message.body.includes("arrival photo"))).toBe(true);
    expect(view.requestMessages?.some((message) => message.body.includes("dock"))).toBe(true);
    expect(view.events?.some((event) => event.action === "ask")).toBe(true);
  });

  it("records deny reasons on the voyage history", async () => {
    const harness = await setupHarness();
    const runId = await start(harness);
    await finishDraft(harness, runId);
    plantRequiredPhotos(harness.app.sqlite, harness.app.dir, GUILD_A, runId, USER_B);
    await harness.app.services.cargo.evidence.validateCalculator(GUILD_A, runId);
    expect((await submit(harness, runId)).status).toBe(200);
    const run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/deny`, {
          requestId: crypto.randomUUID(),
          expectedVersion: run.version,
          reason: "The calculator photo is unreadable.",
        })
      ).status,
    ).toBe(200);
    const detail = await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`);
    const events = (detail.body.run as { events?: { action: string; details?: { reason?: string } }[] }).events ?? [];
    expect(events.some((event) => event.action === "deny" && event.details?.reason === "The calculator photo is unreadable.")).toBe(true);
  });
});

describe("v3 attendance follow-up", () => {
  it("returns Unknown rather than Complete after a never-finished voyage is purged", async () => {
    const harness = await setupHarness();
    const runId = await start(harness);
    harness.app.sqlite.prepare("UPDATE cargo_runs SET started_at = ? WHERE id = ?").run("2026-01-01T00:00:00.000Z", runId);
    harness.app.services.cargo.retention.sweep(new Date("2026-06-01T00:00:00.000Z"));
    const attendance = await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/attendance`);
    expect(attendance.status).toBe(200);
    expect((attendance.body.summary as { row: { text: string } }).row.text).toBe("Unknown");
  });

  it("keeps the last voice status visible while a voyage is paused", async () => {
    const harness = await setupHarness();
    const runId = await start(harness);
    harness.app.services.cargo.attendance.openInterval({
      guildId: GUILD_A,
      runId,
      userId: USER_B,
      kind: "voice",
      status: "present",
      channelName: "The Lounge",
      at: new Date().toISOString(),
    });
    const run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    expect((await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/pause`, { requestId: crypto.randomUUID(), expectedEditVersion: run.edit_version })).status).toBe(200);
    const view = harness.app.services.cargo.runs.playerView(harness.app.services.cargo.runs.load(GUILD_A, runId));
    const live = view.liveAttendance as { voice?: string; channelName?: string | null } | null;
    expect(live?.voice).toBe("present");
    expect(live?.channelName).toBe("The Lounge");
  });
});

describe("v3 deletion privacy", () => {
  it("removes a player's voyage attendance notes and witness rows without touching payment records", async () => {
    const harness = await setupHarness();
    const witness = "200000000000000008";
    withImmediate(harness.app.sqlite, () => harness.app.services.universe.ensurePersonUnlocked(GUILD_A, witness, "Wit"));
    const runId = await start(harness);
    harness.app.services.cargo.attendance.openInterval({
      guildId: GUILD_A,
      runId,
      userId: USER_B,
      kind: "voice",
      status: "present",
      channelName: "The Lounge",
      at: new Date().toISOString(),
    });
    harness.app.services.cargo.attendance.setStreamer(GUILD_A, runId, USER_B, STREAM_LINK);
    harness.app.services.cargo.attendance.addNote(GUILD_A, runId, USER_B, "claim", "Player claim WAL-DELETE");
    harness.app.services.cargo.attendance.addNote(GUILD_A, runId, REVIEWER, "verification", "Reviewer verified the player voyage WAL-DELETE");
    await finishDraft(harness, runId);
    plantRequiredPhotos(harness.app.sqlite, harness.app.dir, GUILD_A, runId, USER_B);
    await harness.app.services.cargo.evidence.validateCalculator(GUILD_A, runId);
    expect((await submit(harness, runId)).status).toBe(200);
    expect((await verify(harness, runId, "Reviewer verified the player voyage WAL-DELETE")).status).toBe(200);
    const run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, {
          requestId: crypto.randomUUID(),
          expectedVersion: run.version,
          quoteHash: harness.app.services.cargo.runs.quoteHash(run),
        })
      ).status,
    ).toBe(200);
    const paid = harness.app.services.cargo.runs.load(GUILD_A, runId);
    harness.app.services.cargo.retention.deleteUser(USER_B);
    expect(harness.app.services.cargo.attendance.notes(GUILD_A, runId)).toEqual([]);
    expect(harness.app.services.cargo.attendance.intervals(GUILD_A, runId)).toEqual([]);
    const walPath = `${privateDatabasePath(harness.app.sqlite.name)}-wal`;
    if (existsSync(walPath)) {
      const wal = readFileSync(walPath);
      expect(wal.includes("Player claim WAL-DELETE")).toBe(false);
      expect(wal.includes("Reviewer verified the player voyage WAL-DELETE")).toBe(false);
      expect(wal.includes(STREAM_LINK)).toBe(false);
    }
    expect(harness.app.services.cargo.runs.load(GUILD_A, runId).state).toBe("paid");
    expect(harness.app.services.cargo.runs.load(GUILD_A, runId).payout).toBe(605);
    expect(paid.payout_tx_id).toBeTruthy();
    expect((harness.app.sqlite.prepare("SELECT COUNT(*) AS n FROM ledger_transactions WHERE id = ?").get(paid.payout_tx_id) as { n: number }).n).toBe(1);
    const other = await start(harness);
    harness.app.services.cargo.attendance.openInterval({
      guildId: GUILD_A,
      runId: other,
      userId: witness,
      kind: "witness",
      status: "present",
      channelName: "The Lounge",
      at: new Date().toISOString(),
    });
    harness.app.services.cargo.attendance.addNote(GUILD_A, other, witness, "claim", "Witness claim on another voyage");
    harness.app.services.cargo.retention.deleteUser(witness);
    expect(harness.app.services.cargo.attendance.intervals(GUILD_A, other).some((row) => row.user_id === witness)).toBe(false);
    expect(harness.app.services.cargo.runs.load(GUILD_A, other).state).toBe("active");
  });
});
