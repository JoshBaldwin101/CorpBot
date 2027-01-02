import { CARGO_NOTICE_VERSION, calendarMonthInTimeZone, currentCalendarMonth, moneyUnitFor, resolveCargoTimeZone } from "@corpbot/shared";
import type { SqliteDatabase } from "../../db/connection.js";
import { withImmediate } from "../../db/tx.js";
import { nowIso } from "../../ids.js";
import type { CreateNotification } from "../../notifications/service.js";
import type { UniverseDomain } from "../universe.js";
import { accessAllows, readAccess, requireAccess } from "./access.js";
import { createAttendance, type AttendanceDomain } from "./attendance.js";
import { migrateVerificationHow } from "./migrate-verification.js";
import { openPrivateStore, type PrivateStore } from "./private-store.js";
import { createCargoReview } from "./review.js";
import { createCargoRuns, type Actor } from "./runs.js";
import { createCargoSettings } from "./settings.js";
import { listCargoDeliveryJobs, retryCargoDeliveryJob } from "../../cargo/outbox.js";
import { createCargoEvidence } from "./evidence.js";
import { evidenceRoot } from "../../cargo/evidence-store.js";
import { createRetention } from "../../cargo/retention.js";
import { createExtraction, loadExtractionConfig, writeAiReadings, type CargoReading } from "../../cargo/extraction.js";
import { createAttendanceTracker, type VoiceDirectory } from "../../cargo/attendance-tracker.js";
import { withImmediate as withCargoTx } from "../../db/tx.js";
import { AppError } from "../../errors.js";

export function createCargo(
  sqlite: SqliteDatabase,
  universe: UniverseDomain,
  notifications: {
    create: (input: CreateNotification) => unknown;
    register: (kind: string, handler: { actions: () => []; outcomeLabel: (resolution: string) => string }) => void;
  },
  clock: () => Date = () => new Date(),
  options: { fetchImpl?: typeof fetch; directory?: VoiceDirectory | null; publicWebOrigin?: string } = {},
) {
  let privateStore: PrivateStore | null = null;
  let attendanceDomain: AttendanceDomain | null = null;
  let deliveryWake: (() => void) | null = null;

  function store(): PrivateStore {
    if (!privateStore) privateStore = openPrivateStore(sqlite.name);
    return privateStore;
  }

  function attendance(): AttendanceDomain {
    if (!attendanceDomain) attendanceDomain = createAttendance(store().sqlite);
    return attendanceDomain;
  }

  const settings = createCargoSettings(sqlite, universe);
  const attendanceProxy = new Proxy({} as AttendanceDomain, {
    get(_target, property, receiver) {
      return Reflect.get(attendance(), property, receiver);
    },
  });
  const hookBox: { current?: ReturnType<typeof createAttendanceTracker>; validateCalculator?: (guildId: string, runId: string) => Promise<unknown> } = {};
  const runs = createCargoRuns(sqlite, universe, settings, attendanceProxy, clock, {
    begin: (guildId, runId) => hookBox.current?.begin(guildId, runId),
    stop: (guildId, runId) => hookBox.current?.stop(guildId, runId),
    resume: (guildId, runId) => hookBox.current?.resume(guildId, runId),
    streamerChanged: (guildId, runId, previous) => hookBox.current?.streamerChanged(guildId, runId, previous),
    liveStatus: (guildId, runId) => hookBox.current?.liveStatus(guildId, runId),
    validateCalculator: (guildId, runId) => hookBox.validateCalculator?.(guildId, runId) ?? Promise.resolve(null),
  }, notifications, options.publicWebOrigin);
  const tracker = createAttendanceTracker(runs, settings, attendanceProxy, clock, options.directory ?? null);
  hookBox.current = tracker;
  const review = createCargoReview(sqlite, universe, runs, attendanceProxy, notifications);
  const evidence = createCargoEvidence(sqlite, runs, evidenceRoot(sqlite.name));
  hookBox.validateCalculator = (guildId, runId) => evidence.validateCalculator(guildId, runId);
  migrateVerificationHow(sqlite, attendanceProxy);
  const retention = createRetention(sqlite, attendanceProxy, evidenceRoot(sqlite.name), () => privateStore?.truncateWal());
  const extraction = createExtraction(
    sqlite,
    loadExtractionConfig(),
    (guildId, runId, evidenceId, reading) => {
      applyAiReading(guildId, runId, evidenceId, reading);
    },
    options.fetchImpl,
  );

  function dashboard(guildId: string, userId: string, timeZone = "UTC") {
    const month = currentCalendarMonth(clock(), timeZone);
    const rows = sqlite
      .prepare("SELECT state, payout, travelled_metres, closed_at FROM cargo_runs WHERE guild_id = ? AND owner_user_id = ?")
      .all(guildId, userId) as { state: string; payout: number | null; travelled_metres: number | null; closed_at: string | null }[];
    let earnings = 0;
    let paidRuns = 0;
    let distanceMetres = 0;
    let awaitingReview = 0;
    for (const row of rows) {
      if (row.state === "submitted") awaitingReview += 1;
      if (row.state !== "paid" || !row.closed_at || calendarMonthInTimeZone(row.closed_at, timeZone) !== month) continue;
      paidRuns += 1;
      earnings += row.payout ?? 0;
      distanceMetres += row.travelled_metres ?? 0;
    }
    let currencySymbol = "";
    try {
      currencySymbol = universe.getSettings(guildId).currencySymbol;
    } catch {
      currencySymbol = "";
    }
    return {
      earnings,
      paidRuns,
      distanceMetres,
      awaitingReview,
      currencySymbol,
      moneyUnit: moneyUnitFor("", currencySymbol),
      month,
      timeZone,
    };
  }

  function humanLocked(guildId: string, runId: string, field: string): boolean {
    const reviewer = sqlite
      .prepare("SELECT 1 AS ok FROM cargo_readings WHERE guild_id = ? AND run_id = ? AND field = ? AND source = 'reviewer' LIMIT 1")
      .get(guildId, runId, field);
    if (reviewer) return true;
    if (runs.currentCalculatorVerification(guildId, runId) && (field === "travelledKm" || field === "directKm" || field === "maxSpeedKn" || field === "avgSpeedKn")) {
      return true;
    }
    return Boolean(
      sqlite.prepare("SELECT 1 AS ok FROM cargo_readings WHERE guild_id = ? AND run_id = ? AND field = ? AND source = 'player' LIMIT 1").get(guildId, runId, field),
    );
  }

  function applyAiReading(guildId: string, runId: string, evidenceId: string, reading: CargoReading): void {
    withCargoTx(sqlite, () => {
      const run = runs.load(guildId, runId);
      const photo = sqlite.prepare("SELECT removed, reviewer_only, category, cargo_type FROM cargo_evidence WHERE guild_id = ? AND id = ?").get(guildId, evidenceId) as
        | { removed: number; reviewer_only: number; category: string; cargo_type: string | null }
        | undefined;
      if (!photo || photo.removed === 1 || photo.reviewer_only === 1 || run.state === "submitted" || ["paid", "denied", "loss_recorded", "cancelled", "reversed"].includes(run.state)) {
        return;
      }
      if (photo.category !== "distance_calculator" && photo.category !== "cargo_amount") return;
      if (!accessAllows(sqlite, guildId) || !consent(run.owner_user_id).accepted) return;
      writeAiReadings(sqlite, guildId, runId, evidenceId, reading);
      const newest = sqlite
        .prepare(
          `SELECT id FROM cargo_evidence
           WHERE guild_id = ? AND run_id = ? AND category = ? AND IFNULL(cargo_type, '') = IFNULL(?, '') AND removed = 0 AND reviewer_only = 0
           ORDER BY created_at DESC LIMIT 1`,
        )
        .get(guildId, runId, photo.category, photo.cargo_type) as { id: string } | undefined;
      if (newest && newest.id !== evidenceId) return;
      if (!reading.uncertain) {
        if (photo.category === "distance_calculator") {
          if (!humanLocked(guildId, runId, "travelledKm") && reading.travelledKm !== null) {
            sqlite.prepare("UPDATE cargo_runs SET travelled_metres = ? WHERE guild_id = ? AND id = ?").run(Math.round(reading.travelledKm * 1000), guildId, runId);
          }
          if (!humanLocked(guildId, runId, "directKm") && reading.directKm !== null) {
            sqlite.prepare("UPDATE cargo_runs SET direct_metres = ? WHERE guild_id = ? AND id = ?").run(Math.round(reading.directKm * 1000), guildId, runId);
          }
          if (!humanLocked(guildId, runId, "maxSpeedKn") && reading.maxSpeedKn !== null) {
            sqlite.prepare("UPDATE cargo_runs SET max_speed_hundredths = ? WHERE guild_id = ? AND id = ?").run(Math.round(reading.maxSpeedKn * 100), guildId, runId);
          }
          if (!humanLocked(guildId, runId, "avgSpeedKn") && reading.avgSpeedKn !== null) {
            sqlite.prepare("UPDATE cargo_runs SET avg_speed_hundredths = ? WHERE guild_id = ? AND id = ?").run(Math.round(reading.avgSpeedKn * 100), guildId, runId);
          }
        }
        if (photo.category === "cargo_amount" && reading.cargoAmount !== null) {
          const amount = Math.floor(reading.cargoAmount);
          const gauges = sqlite
            .prepare("SELECT cargo_type FROM cargo_lines WHERE guild_id = ? AND run_id = ? AND cargo_type IN ('coal', 'oil')")
            .all(guildId, runId) as { cargo_type: string }[];
          const target = photo.cargo_type && gauges.some((line) => line.cargo_type === photo.cargo_type) ? photo.cargo_type : gauges.length === 1 ? gauges[0]?.cargo_type : null;
          if (target && !humanLocked(guildId, runId, `cargoAmount:${target}`) && !humanLocked(guildId, runId, "cargoAmount")) {
            sqlite
              .prepare("UPDATE cargo_lines SET delivered = ?, loaded = ?, lost = 0 WHERE guild_id = ? AND run_id = ? AND cargo_type = ?")
              .run(amount, amount, guildId, runId, target);
          }
        }
      }
      runs.bump(guildId, runId, false);
      runs.refreshDerived(guildId, runId);
    });
  }

  notifications.register("cargo_update", { actions: () => [], outcomeLabel: (resolution) => resolution });
  notifications.register("cargo_request", { actions: () => [], outcomeLabel: (resolution) => resolution });

  function consent(userId: string) {
    const row = sqlite.prepare("SELECT notice_version, accepted, withdrawn FROM cargo_consents WHERE user_id = ?").get(userId) as
      | { notice_version: string; accepted: number; withdrawn: number }
      | undefined;
    const accepted = Boolean(row && row.accepted === 1 && row.withdrawn === 0 && row.notice_version === CARGO_NOTICE_VERSION);
    return { accepted, noticeVersion: CARGO_NOTICE_VERSION, readingAvailable: Boolean(process.env.OPENAI_API_KEY?.trim()) };
  }

  return {
    settings,
    get attendance() {
      return attendance();
    },
    runs,
    tracker,
    review,
    evidence,
    retention,
    extraction,
    get privateStore() {
      return store();
    },
    access: () => readAccess(sqlite),
    accessOn: (guildId: string) => accessAllows(sqlite, guildId),
    setDeliveryWake(wake: (() => void) | null) {
      deliveryWake = wake;
    },
    wakeDelivery() {
      deliveryWake?.();
    },
    listDelivery(guildId: string) {
      return listCargoDeliveryJobs(sqlite, guildId);
    },
    retryDelivery(guildId: string, jobId: string) {
      const job = retryCargoDeliveryJob(sqlite, guildId, jobId);
      deliveryWake?.();
      return job;
    },
    consent,
    acceptConsent(userId: string, guildId?: string) {
      withImmediate(sqlite, () => {
        if (guildId) requireAccess(sqlite, guildId);
        sqlite
          .prepare(
            `INSERT INTO cargo_consents (user_id, notice_version, accepted, withdrawn, updated_at) VALUES (?, ?, 1, 0, ?)
             ON CONFLICT(user_id) DO UPDATE SET notice_version = excluded.notice_version, accepted = 1, withdrawn = 0, updated_at = excluded.updated_at`,
          )
          .run(userId, CARGO_NOTICE_VERSION, nowIso());
      });
      return consent(userId);
    },
    withdrawConsent(userId: string) {
      withImmediate(sqlite, () => {
        sqlite
          .prepare(
            `INSERT INTO cargo_consents (user_id, notice_version, accepted, withdrawn, updated_at) VALUES (?, ?, 0, 1, ?)
             ON CONFLICT(user_id) DO UPDATE SET accepted = 0, withdrawn = 1, updated_at = excluded.updated_at`,
          )
          .run(userId, CARGO_NOTICE_VERSION, nowIso());
      });
      return consent(userId);
    },
    me(guildId: string, actor: Actor, timeZone?: string) {
      const settingsRow = settings.get(guildId);
      const flags = typeof actor.capabilities === "object" ? actor.capabilities : null;
      const counts = flags && (flags.reviewer || flags.owner || flags.administrator) ? runs.counts(guildId, actor) : { review: 0, flagged: 0, waiting: 0, live: 0, history: 0 };
      let zone = "UTC";
      try {
        zone = resolveCargoTimeZone(timeZone);
      } catch {
        throw new AppError("INVALID", "Choose a valid time zone.", 422);
      }
      return {
        capabilities: flags ? { ...flags, reviewer: flags.reviewer || flags.owner || flags.administrator } : flags,
        unavailable: actor.capabilities === "unavailable",
        cargoVisible: runs.visible(guildId, actor.userId),
        moduleEnabled: settingsRow.enabled,
        accessOn: accessAllows(sqlite, guildId),
        reviewCount: counts.review,
        flaggedCount: counts.flagged,
        waitingCount: counts.waiting,
        liveCount: counts.live,
        historyCount: counts.history,
        consent: consent(actor.userId),
        dashboard: dashboard(guildId, actor.userId, zone),
      };
    },
    close() {
      privateStore?.close();
      privateStore = null;
      attendanceDomain = null;
    },
  };
}

export type CargoDomain = ReturnType<typeof createCargo>;
export type { Actor };
