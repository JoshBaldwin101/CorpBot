import {
  CARGO_RULE_BY_ID,
  calculateCargoPayout,
  capacityExceeded,
  departureStatus,
  requiredPhotoCategories,
  attendanceRow,
  attendanceCoverageFromStored,
  attendanceVerificationRequired,
  attendanceAbsenceRestriction,
  attendanceAbsenceResolved,
  evaluateChecks,
  holdsPayment,
  genuineCargoPlayerStatement,
  hasCargoReviewerAccess,
  isClosedState,
  isFullLossOutcome,
  isOverdue,
  jsonSafe,
  lossOutcomeLabel,
  moreThan30DaysAtSea,
  olderThanCalendarMonth,
  queueOf,
  resolveCargoTimeZone,
  voyageHistoryMonth,
  type CargoCapability,
  type CargoLineInput,
  type CargoOutcome,
  type CargoRunState,
  type CargoType,
  type DepartureStatus,
  type FindingView,
  type Propulsion,
} from "@corpbot/shared";
import type { SqliteDatabase } from "../../db/connection.js";
import { withImmediate } from "../../db/tx.js";
import { AppError } from "../../errors.js";
import { newId, payloadHash } from "../../ids.js";
import { readReceiptReplay, writeReceipt } from "../ledger.js";
import { createMemberIdentityLookup, displayUser, type MemberIdentityLookup, type UniverseDomain } from "../universe.js";
import { accessAllows, requireAccess } from "./access.js";
import type { AttendanceDomain } from "./attendance.js";
import {
  calculatorEvidenceStatus,
  calculatorNeedsManualVerification,
  currentCalculatorVerification,
  eligibleCalculator,
} from "./calculator.js";
import { closeEvidenceRequests, openRequest, photosForRequest, replyToEvidenceRequest } from "./evidence-requests.js";
import { closeFindings, listFindings, raiseFinding, recheckAutomaticFindings } from "./findings.js";
import { ackKey, cargoHash } from "./hash.js";
import { enqueueCargoPost } from "../../cargo/outbox.js";
import { cargoForumContent } from "../../cargo/voyage-marker.js";
import { cargoVoyageUrl, defaultPublicWebOrigin } from "../../cargo/voyage-url.js";
import type { CargoSettingsDomain } from "./settings.js";

export type RunRow = {
  guild_id: string;
  id: string;
  number: number;
  owner_user_id: string;
  vessel_id: string | null;
  vessel_snapshot_json: string;
  from_port_id: string;
  to_port_id: string;
  from_port_name: string;
  to_port_name: string;
  cargo_types_json: string;
  custom_car: number;
  state: CargoRunState;
  outcome: CargoOutcome | null;
  departure: DepartureStatus;
  departure_source: "evidence" | "reviewer" | "cancel" | null;
  version: number;
  edit_version: number;
  ruleset_id: string;
  started_at: string;
  ended_at: string | null;
  submitted_at: string | null;
  closed_at: string | null;
  travelled_metres: number | null;
  direct_metres: number | null;
  max_speed_hundredths: number | null;
  avg_speed_hundredths: number | null;
  declarations_json: string;
  attendance_json: string | null;
  attendance_verified_by: string | null;
  attendance_verified_at: string | null;
  attendance_verified_how: string | null;
  distance_bonus_removed: number;
  distance_bonus_reason: string | null;
  sail_bonus_removed: number;
  payout: number | null;
  breakdown_json: string | null;
  payout_tx_id: string | null;
  reversal_tx_id: string | null;
  overdue_notified: number;
  photos_purged_at: string | null;
  cancel_reason: string | null;
  player_statement: string | null;
  assist_most_of_trip: number;
  assist_propulsion: Propulsion | null;
  assist_auxiliary_engine: number;
  loss_reason: string | null;
};

type VesselSnapshot = {
  name: string;
  propulsion: Propulsion;
  auxiliaryEngine: boolean;
  registrationStatus: "registered" | "pending" | "unregistered";
  navigationAids: boolean;
};

export type Actor = {
  userId: string;
  username: string;
  globalName?: string | null;
  capabilities: CargoCapability | "unavailable" | "absent";
};

export type CargoListOptions = {
  limit?: number;
  offset?: number;
  q?: string;
  status?: string;
  month?: string;
  timeZone?: string;
};

function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export type AttendanceHooks = {
  begin(guildId: string, runId: string): Promise<void> | void;
  stop(guildId: string, runId: string): void;
  resume(guildId: string, runId: string): Promise<void> | void;
  streamerChanged(guildId: string, runId: string, previousUserId: string | null): Promise<void> | void;
  liveStatus?(guildId: string, runId: string): unknown;
  validateCalculator?(guildId: string, runId: string): Promise<unknown>;
};

export function createCargoRuns(
  sqlite: SqliteDatabase,
  universe: UniverseDomain,
  settings: CargoSettingsDomain,
  attendance: AttendanceDomain,
  clock: () => Date,
  hooks?: AttendanceHooks,
  notifications?: { create: (input: import("../../notifications/service.js").CreateNotification) => unknown },
  publicWebOrigin = defaultPublicWebOrigin(),
) {
  function breakdownView(json: string | null): Record<string, string> | null {
    if (!json) return null;
    const parsed = JSON.parse(json) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) out[key] = String(value);
    return out;
  }

  function enqueueForum(guildId: string, runId: string, event: "submit" | "loss" | "cancel_request"): void {
    const forumId = settings.get(guildId).forumChannelId;
    if (!forumId) return;
    const submitted = load(guildId, runId);
    enqueueCargoPost(
      sqlite,
      guildId,
      runId,
      "forum",
      {
        channelId: forumId,
        content: cargoForumContent(
          `Cargo run #${submitted.number} submitted. ${submitted.from_port_name} to ${submitted.to_port_name}. ${cargoVoyageUrl(publicWebOrigin, guildId, runId)}`,
          runId,
        ),
        runId,
      },
      `forum:${runId}:${event}`,
    );
  }

  function now(): string {
    return clock().toISOString();
  }

  function load(guildId: string, runId: string): RunRow {
    const row = sqlite.prepare("SELECT * FROM cargo_runs WHERE guild_id = ? AND id = ?").get(guildId, runId) as RunRow | undefined;
    if (!row) throw new AppError("NOT_FOUND", "That voyage is not in this server.", 404);
    return row;
  }

  function lines(guildId: string, runId: string): CargoLineInput[] {
    return (
      sqlite.prepare("SELECT cargo_type AS type, loaded, delivered, lost FROM cargo_lines WHERE guild_id = ? AND run_id = ? ORDER BY rowid").all(guildId, runId) as {
        type: CargoType;
        loaded: number | null;
        delivered: number | null;
        lost: number | null;
      }[]
    ).map((row) => ({ type: row.type, loaded: row.loaded, delivered: row.delivered, lost: row.lost }));
  }

  function evidenceCategories(guildId: string, runId: string): string[] {
    return (
      sqlite.prepare("SELECT category FROM cargo_evidence WHERE guild_id = ? AND run_id = ? AND removed = 0 AND reviewer_only = 0").all(guildId, runId) as {
        category: string;
      }[]
    ).map((row) => row.category);
  }

  function snapshot(row: RunRow): VesselSnapshot {
    return parseJson(row.vessel_snapshot_json, {
      name: "Ship",
      propulsion: "diesel",
      auxiliaryEngine: false,
      registrationStatus: "registered",
      navigationAids: false,
    });
  }

  function bump(guildId: string, runId: string, edit: boolean): void {
    sqlite
      .prepare(`UPDATE cargo_runs SET version = version + 1${edit ? ", edit_version = edit_version + 1" : ""} WHERE guild_id = ? AND id = ?`)
      .run(guildId, runId);
  }

  function event(guildId: string, runId: string, actor: string | null, action: string, visibility: "player" | "reviewer" | "internal", details: unknown): void {
    sqlite
      .prepare("INSERT INTO cargo_events (guild_id, id, run_id, actor_user_id, action, visibility, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(guildId, newId("ce"), runId, actor, action, visibility, JSON.stringify(jsonSafe(details)), now());
  }

  function ack(
    guildId: string,
    action: string,
    run: RunRow,
    actorId: string,
    requestId: string,
    extra: Record<string, unknown> = {},
    payload: unknown = {},
  ) {
    const result = {
      runId: run.id,
      number: run.number,
      action,
      state: run.state,
      amount: run.payout,
      transactionId: action === "reverse" ? run.reversal_tx_id : run.payout_tx_id,
      at: now(),
      ...extra,
    };
    writeReceipt(sqlite, guildId, ackKey(action, run.id, actorId, requestId), payloadHash({ action, runId: run.id, requestId, payload }), result);
    return result;
  }

  function replay(guildId: string, action: string, runId: string, actorId: string, requestId: string, payload: unknown = {}) {
    return readReceiptReplay(sqlite, guildId, ackKey(action, runId, actorId, requestId), payloadHash({ action, runId, requestId, payload }));
  }

  function replayStart(guildId: string, actorId: string, requestId: string, payload: unknown) {
    return readReceiptReplay(sqlite, guildId, `cargo:start:${actorId}:${requestId}`, payloadHash({ action: "start", requestId, payload }));
  }

  function requireOwner(row: RunRow, actor: Actor): void {
    if (row.owner_user_id !== actor.userId) throw new AppError("FORBIDDEN", "That voyage belongs to someone else.", 403);
  }

  function requireEdit(row: RunRow, expected: number): void {
    if (row.edit_version !== expected) {
      throw new AppError("STALE", "This voyage changed. Reload and try again.", 409, { version: row.version, editVersion: row.edit_version });
    }
  }

  function requireVersion(row: RunRow, expected: number): void {
    if (row.version !== expected) {
      throw new AppError("STALE", "This voyage changed. Reload and try again.", 409, { version: row.version, editVersion: row.edit_version });
    }
  }

  function requireMutable(row: RunRow): void {
    if (isClosedState(row.state)) throw new AppError("ALREADY_DECIDED", "That voyage was already decided.", 409, { state: row.state, amount: row.payout });
  }

  function storedAttendance(row: RunRow): {
    row: { text: string };
    totals: ReturnType<typeof attendanceCoverageFromStored>;
    verificationRequired: boolean;
    absenceRestriction: boolean;
  } {
    if (!row.attendance_json) {
      return { row: { text: "Unknown" }, totals: null, verificationRequired: true, absenceRestriction: false };
    }
    try {
      const stored = JSON.parse(row.attendance_json) as {
        summary?: string;
        activeMs?: number;
        voicePresentMs?: number;
        voiceAbsentMs?: number;
        voiceUnknownMs?: number;
        streamPresentMs?: number;
        streamAbsentMs?: number;
        streamUnknownMs?: number;
        voiceObserved?: boolean;
        streamObserved?: boolean;
      };
      const totals = attendanceCoverageFromStored(stored);
      const text =
        stored.summary ??
        ((stored.activeMs ?? 0) === 0
          ? "Unknown"
          : attendanceRow({
              activeMs: stored.activeMs ?? 0,
              voiceAbsentMs: stored.voiceAbsentMs ?? 0,
              voiceUnknownMs: stored.voiceUnknownMs ?? 0,
              streamAbsentMs: stored.streamAbsentMs ?? 0,
              streamUnknownMs: stored.streamUnknownMs ?? 0,
            }).text);
      return {
        row: { text },
        totals,
        verificationRequired: attendanceVerificationRequired(totals),
        absenceRestriction: attendanceAbsenceRestriction(totals),
      };
    } catch {
      return { row: { text: "Unknown" }, totals: null, verificationRequired: true, absenceRestriction: false };
    }
  }

  function attendanceSummaryText(row: RunRow): string {
    const live = attendance.intervals(row.guild_id, row.id);
    if (live.length > 0) return attendance.summary(row.guild_id, row.id, now()).row.text;
    return storedAttendance(row).row.text;
  }

  function calculatorReadable(guildId: string, runId: string): boolean {
    return eligibleCalculator(sqlite, guildId, runId) !== null;
  }

  function identityLookup(guildId: string): MemberIdentityLookup {
    return createMemberIdentityLookup(sqlite, guildId);
  }

  function calculatorView(row: RunRow, includeActor: boolean, lookup?: MemberIdentityLookup) {
    const verification = currentCalculatorVerification(sqlite, row.guild_id, row.id);
    const identity = includeActor && verification ? (lookup ?? identityLookup(row.guild_id)).get(verification.actorUserId) : null;
    return {
      calculatorStatus: calculatorEvidenceStatus(sqlite, row.guild_id, row.id),
      calculatorVerification: verification
        ? {
            ...(includeActor
              ? {
                  actorUserId: verification.actorUserId,
                  actorName: identity?.name ?? null,
                  actorUsername: identity?.username ?? null,
                  actorAvatar: identity?.avatar ?? null,
                  actorGuildAvatar: identity?.guildAvatar ?? null,
                }
              : {}),
            verifiedAt: verification.createdAt,
            evidenceId: verification.evidenceId,
          }
        : null,
    };
  }

  function readingRows(guildId: string, runId: string, lookup = identityLookup(guildId)) {
    const rows = sqlite
      .prepare("SELECT field, value, source, actor_user_id, created_at, evidence_id FROM cargo_readings WHERE guild_id = ? AND run_id = ? ORDER BY created_at")
      .all(guildId, runId) as {
      field: string;
      value: string | null;
      source: string;
      actor_user_id: string | null;
      created_at: string;
      evidence_id: string | null;
    }[];
    lookup.preload(rows.map((reading) => reading.actor_user_id));
    return rows.map((reading) => {
      const identity = reading.actor_user_id ? lookup.get(reading.actor_user_id) : null;
      return {
        field: reading.field,
        value: reading.value,
        source: reading.source,
        actorUserId: reading.actor_user_id,
        actorName: identity?.name ?? null,
        actorUsername: identity?.username ?? null,
        actorAvatar: identity?.avatar ?? null,
        actorGuildAvatar: identity?.guildAvatar ?? null,
        createdAt: reading.created_at,
        evidenceId: reading.evidence_id,
      };
    });
  }

  function eventRows(guildId: string, runId: string, lookup = identityLookup(guildId)) {
    const rows = sqlite
      .prepare("SELECT actor_user_id, action, details_json, created_at FROM cargo_events WHERE guild_id = ? AND run_id = ? ORDER BY created_at")
      .all(guildId, runId) as { actor_user_id: string | null; action: string; details_json: string; created_at: string }[];
    lookup.preload(rows.map((event) => event.actor_user_id));
    return rows.map((event) => {
      const identity = event.actor_user_id ? lookup.get(event.actor_user_id) : null;
      return {
        actorUserId: event.actor_user_id,
        actorName: identity?.name ?? null,
        actorUsername: identity?.username ?? null,
        actorAvatar: identity?.avatar ?? null,
        actorGuildAvatar: identity?.guildAvatar ?? null,
        action: event.action,
        details: parseJson<Record<string, unknown>>(event.details_json, {}),
        createdAt: event.created_at,
      };
    });
  }

  function requestMessages(guildId: string, runId: string) {
    return (
      sqlite
        .prepare("SELECT author_user_id, role, body, created_at FROM cargo_evidence_request_messages WHERE guild_id = ? AND run_id = ? ORDER BY created_at")
        .all(guildId, runId) as { author_user_id: string; role: string; body: string; created_at: string }[]
    ).map((message) => ({
      authorUserId: message.author_user_id,
      role: message.role,
      body: message.body,
      createdAt: message.created_at,
    }));
  }

  function adjustmentActive(guildId: string, runId: string, ruleId: string, snapshotFlag: boolean, declarations: string[]): boolean {
    const rows = listFindings(sqlite, guildId, runId).filter((finding) => finding.rule_id === ruleId);
    if (rows.some((finding) => finding.status === "confirmed")) return true;
    const dismissed = rows.some((finding) => finding.status === "dismissed") && !rows.some((finding) => finding.status === "open" || finding.status === "confirmed");
    if (dismissed) return false;
    return snapshotFlag || declarations.includes(ruleId) || rows.some((finding) => finding.status === "open");
  }

  function refreshDerived(guildId: string, runId: string): RunRow {
    const row = load(guildId, runId);
    if (isClosedState(row.state)) return row;
    const cats = evidenceCategories(guildId, runId);
    if (row.departure_source !== "reviewer") {
      const departure = departureStatus({
        categories: cats,
        travelledMetres: row.travelled_metres,
        outcome: row.outcome,
      });
      const storedDeparture = row.departure === "no" && departure !== "yes" ? "no" : departure === "unknown" && row.departure === "no" ? "no" : departure;
      if (storedDeparture !== row.departure && row.departure !== "no") {
        sqlite.prepare("UPDATE cargo_runs SET departure = ?, departure_source = 'evidence' WHERE guild_id = ? AND id = ?").run(storedDeparture, guildId, runId);
      } else if (departure === "yes" && row.departure !== "yes") {
        sqlite.prepare("UPDATE cargo_runs SET departure = 'yes', departure_source = 'evidence' WHERE guild_id = ? AND id = ?").run(guildId, runId);
      }
    }
    const current = load(guildId, runId);
    const rules = settings.ruleset(guildId, current.ruleset_id);
    const voyageLines = lines(guildId, runId);
    const deliveredLines = voyageLines
      .filter((line) => line.delivered !== null)
      .map((line) => ({ type: line.type, delivered: line.delivered ?? 0 }));
    const vessel = snapshot(current);
    const declarations = parseJson<string[]>(current.declarations_json, []);
    const payout =
      deliveredLines.length > 0 && current.travelled_metres !== null && current.max_speed_hundredths !== null
        ? calculateCargoPayout({
            lines: deliveredLines,
            travelledMetres: current.travelled_metres,
            maxSpeedHundredths: current.max_speed_hundredths,
            propulsion: vessel.propulsion,
            auxiliaryEngine: vessel.auxiliaryEngine,
            assistMostOfTrip: current.assist_most_of_trip === 1,
            assistPropulsion: current.assist_propulsion,
            assistAuxiliaryEngine: current.assist_auxiliary_engine === 1,
            distanceBonusRemoved: current.distance_bonus_removed === 1 || adjustmentActive(guildId, runId, "nav_assist", vessel.navigationAids, declarations),
            sailBonusRemoved:
              current.sail_bonus_removed === 1 ||
              adjustmentActive(
                guildId,
                runId,
                "auxiliary_engine",
                current.assist_most_of_trip === 1 ? current.assist_auxiliary_engine === 1 : vessel.auxiliaryEngine,
                declarations,
              ),
            rates: rules.rates,
            bonuses: rules.bonuses,
          })
        : null;
    const openRules = new Set<string>();
    if (voyageLines.some((line) => line.loaded !== null) && capacityExceeded(voyageLines.map((line) => ({ type: line.type, loaded: line.loaded ?? 0 })), rules.limits)) {
      openRules.add("over_capacity");
    }
    if (current.submitted_at && olderThanCalendarMonth(current.started_at, current.submitted_at)) openRules.add("voyage_age");
    const seaEnd = current.ended_at ?? current.submitted_at ?? now();
    if (moreThan30DaysAtSea(current.started_at, seaEnd) && !isClosedState(current.state)) openRules.add("deemed_sunk");
    if (vessel.registrationStatus === "unregistered") openRules.add("unregistered");
    if (vessel.registrationStatus === "pending") openRules.add("registration_pending");
    if (vessel.navigationAids) openRules.add("nav_assist");
    if (current.assist_most_of_trip === 1 ? current.assist_auxiliary_engine === 1 : vessel.auxiliaryEngine) openRules.add("auxiliary_engine");
    if (current.custom_car === 1) {
      const proof = sqlite
        .prepare("SELECT 1 AS ok FROM cargo_evidence WHERE guild_id = ? AND run_id = ? AND category = 'proof_of_mass' AND removed = 0 AND reviewer_only = 0")
        .get(guildId, runId);
      if (!proof) openRules.add("custom_car");
    }
    const calculatorOk = calculatorReadable(guildId, runId);
    if (current.state === "submitted" && current.outcome === "delivered" && !calculatorOk) openRules.add("calculator_missing");
    if (current.state === "submitted" && current.outcome === "delivered") {
      const present = new Set(evidenceCategories(guildId, runId));
      const missing = requiredPhotoCategories(
        voyageLines.map((line) => line.type),
        current.custom_car === 1,
      ).filter((category) => category !== "distance_calculator" && category !== "proof_of_mass" && !present.has(category));
      if (missing.length > 0) openRules.add("missing_photo");
    }
    if (current.state === "submitted" && current.outcome === "delivered" && attendanceHold(current).absenceRestriction) {
      openRules.add("attendance");
    }
    const blockingDeclarations = declarations.filter((ruleId) => CARGO_RULE_BY_ID.get(ruleId)?.class === "blocking");
    const unmappedDeclarations = declarations.filter((ruleId) => !CARGO_RULE_BY_ID.has(ruleId));
    const mappedDeclarationFindings = new Set(
      listFindings(sqlite, guildId, runId)
        .filter((finding) => finding.status !== "superseded")
        .map((finding) => finding.rule_id),
    );
    const uncoveredDeclarations = blockingDeclarations.filter((ruleId) => !mappedDeclarationFindings.has(ruleId));
    if (unmappedDeclarations.length > 0 || uncoveredDeclarations.length > 0) openRules.add("declared_exception");
    for (const ruleId of declarations) {
      const rule = CARGO_RULE_BY_ID.get(ruleId);
      if (rule?.class === "adjusting") openRules.add(ruleId);
    }
    recheckAutomaticFindings(sqlite, guildId, runId, openRules, (ruleId) => {
      if (ruleId === "over_capacity") return cargoHash(voyageLines.map((line) => ({ type: line.type, loaded: line.loaded })));
      if (ruleId === "voyage_age") return cargoHash({ started: current.started_at, submitted: current.submitted_at });
      if (ruleId === "deemed_sunk") return cargoHash({ started: current.started_at, ended: current.ended_at, submitted: current.submitted_at });
      if (ruleId === "unregistered" || ruleId === "registration_pending") return cargoHash(vessel.registrationStatus);
      if (ruleId === "calculator_missing") return cargoHash(calculatorOk);
      if (ruleId === "missing_photo") {
        const present = new Set(evidenceCategories(guildId, runId));
        return cargoHash(
          requiredPhotoCategories(
            voyageLines.map((line) => line.type),
            current.custom_car === 1,
          ).filter((category) => category !== "distance_calculator" && category !== "proof_of_mass" && !present.has(category)),
        );
      }
      if (ruleId === "custom_car") return cargoHash({ custom: current.custom_car, proof: Boolean(sqlite.prepare("SELECT 1 AS ok FROM cargo_evidence WHERE guild_id = ? AND run_id = ? AND category = 'proof_of_mass' AND removed = 0 AND reviewer_only = 0").get(guildId, runId)) });
      if (ruleId === "attendance") {
        const coverage = attendanceHold(current).totals;
        return cargoHash({
          activeMs: coverage?.activeMs ?? 0,
          voiceAbsentMs: coverage?.voiceAbsentMs ?? 0,
          streamAbsentMs: coverage?.streamAbsentMs ?? 0,
          voicePresentMs: coverage?.voicePresentMs ?? 0,
          streamPresentMs: coverage?.streamPresentMs ?? 0,
        });
      }
      if (ruleId === "declared_exception") return cargoHash({ blockingDeclarations, unmappedDeclarations, uncoveredDeclarations });
      if (ruleId === "nav_assist") return cargoHash({ aids: vessel.navigationAids, declared: declarations.includes("nav_assist") });
      if (ruleId === "auxiliary_engine") return cargoHash({ aux: vessel.auxiliaryEngine, declared: declarations.includes("auxiliary_engine") });
      return cargoHash({ lines: voyageLines, travelled: current.travelled_metres, speed: current.max_speed_hundredths });
    });
    if (payout) {
      sqlite.prepare("UPDATE cargo_runs SET payout = ?, breakdown_json = ? WHERE guild_id = ? AND id = ?").run(payout.amount, JSON.stringify(jsonSafe(payout)), guildId, runId);
    }
    return load(guildId, runId);
  }

  function declaredExceptionRequired(guildId: string, runId: string): boolean {
    const current = load(guildId, runId);
    const declarations = parseJson<string[]>(current.declarations_json, []);
    const blockingDeclarations = declarations.filter((ruleId) => CARGO_RULE_BY_ID.get(ruleId)?.class === "blocking");
    const unmappedDeclarations = declarations.filter((ruleId) => !CARGO_RULE_BY_ID.has(ruleId));
    const mappedDeclarationFindings = new Set(
      listFindings(sqlite, guildId, runId)
        .filter((finding) => finding.status !== "superseded")
        .map((finding) => finding.rule_id),
    );
    const uncoveredDeclarations = blockingDeclarations.filter((ruleId) => !mappedDeclarationFindings.has(ruleId));
    return unmappedDeclarations.length > 0 || uncoveredDeclarations.length > 0;
  }

  function presentedAttendanceFindingId(guildId: string, runId: string): string {
    return `fd${cargoHash({ guildId, runId, presented: "attendance" }).slice(0, 24)}`;
  }

  function storedAttendanceFinding(guildId: string, runId: string) {
    return listFindings(sqlite, guildId, runId).find(
      (finding) => finding.rule_id === "attendance" && finding.status !== "superseded",
    );
  }

  function presentedAttendanceFinding(row: RunRow) {
    if (isClosedState(row.state) || row.state !== "submitted" || row.outcome !== "delivered") return null;
    if (!attendanceHold(row).absenceRestriction) return null;
    if (storedAttendanceFinding(row.guild_id, row.id)) return null;
    const stamp = row.submitted_at ?? row.ended_at ?? row.started_at;
    return {
      guild_id: row.guild_id,
      id: presentedAttendanceFindingId(row.guild_id, row.id),
      run_id: row.id,
      rule_id: "attendance",
      class: "discretionary" as const,
      source: "automatic" as const,
      status: "open" as const,
      internal_note: null,
      player_message: null,
      resolver_user_id: null,
      reason: null,
      values_hash: cargoHash({
        activeMs: attendanceHold(row).totals?.activeMs ?? 0,
        voiceAbsentMs: attendanceHold(row).totals?.voiceAbsentMs ?? 0,
        streamAbsentMs: attendanceHold(row).totals?.streamAbsentMs ?? 0,
        voicePresentMs: attendanceHold(row).totals?.voicePresentMs ?? 0,
        streamPresentMs: attendanceHold(row).totals?.streamPresentMs ?? 0,
      }),
      created_at: stamp,
      updated_at: stamp,
    };
  }

  function presentedFindings(guildId: string, runId: string) {
    const row = load(guildId, runId);
    const findings = listFindings(sqlite, guildId, runId);
    const presented =
      isClosedState(row.state) || declaredExceptionRequired(guildId, runId)
        ? findings
        : findings.map((finding) =>
            finding.rule_id === "declared_exception" && finding.source === "automatic" && finding.status === "open"
              ? { ...finding, status: "superseded" as const }
              : finding,
          );
    const attendanceFinding = presentedAttendanceFinding(row);
    return attendanceFinding ? [...presented, attendanceFinding] : presented;
  }

  function findingsView(guildId: string, runId: string): FindingView[] {
    return presentedFindings(guildId, runId).map((row) => ({ ruleId: row.rule_id, class: row.class, status: row.status }));
  }

  function attendanceHold(row: RunRow): {
    row: { text: string };
    totals: {
      activeMs: number;
      voicePresentMs: number;
      voiceAbsentMs: number;
      voiceUnknownMs: number;
      streamPresentMs: number;
      streamAbsentMs: number;
      streamUnknownMs: number;
    } | null;
    verificationRequired: boolean;
    absenceRestriction: boolean;
  } {
    const live = attendance.intervals(row.guild_id, row.id);
    if (live.length > 0) {
      const summary = attendance.summary(row.guild_id, row.id, now());
      return {
        row: summary.row,
        totals: summary.totals,
        verificationRequired: summary.verificationRequired,
        absenceRestriction: attendanceAbsenceRestriction(summary.totals),
      };
    }
    return storedAttendance(row);
  }

  function attendanceAbsenceHold(row: RunRow): boolean {
    if (row.state !== "submitted" || row.outcome !== "delivered") return false;
    if (!attendanceHold(row).absenceRestriction) return false;
    return !attendanceAbsenceResolved(findingsView(row.guild_id, row.id));
  }

  function materializePresentedFinding(guildId: string, runId: string, findingId: string): string {
    const stored = listFindings(sqlite, guildId, runId).find((finding) => finding.id === findingId);
    if (stored) return findingId;
    const presented = presentedAttendanceFinding(load(guildId, runId));
    if (!presented || presented.id !== findingId) return findingId;
    return raiseFinding(sqlite, {
      guildId,
      runId,
      ruleId: "attendance",
      source: "automatic",
      valuesHash: presented.values_hash,
    }).id;
  }

  function holding(row: RunRow): boolean {
    const rules = settings.ruleset(row.guild_id, row.ruleset_id);
    const voyageLines = lines(row.guild_id, row.id);
    const failed = evaluateChecks({
      travelledMetres: row.travelled_metres,
      maxSpeedHundredths: row.max_speed_hundredths,
      lines: voyageLines,
      payoutAmount: row.payout,
      limits: rules.limits,
    });
    const attendanceSummary = attendanceHold(row);
    const calculatorHold = row.state === "submitted" && row.outcome === "delivered" && calculatorNeedsManualVerification(sqlite, row.guild_id, row.id);
    if (attendanceAbsenceHold(row)) return true;
    return holdsPayment({
      findings: findingsView(row.guild_id, row.id),
      failedCheck: row.state === "submitted" && row.outcome === "delivered" && failed.length > 0,
      outcome: row.state === "submitted" ? row.outcome : null,
      attendanceVerificationRequired: attendanceSummary.verificationRequired,
      attendanceVerified: Boolean(row.attendance_verified_at),
      calculatorVerificationRequired: calculatorHold,
      calculatorVerified: !calculatorHold,
    });
  }

  function reviewerDecisionMeta(row: RunRow, lookup = identityLookup(row.guild_id)): {
    decisionReason: string | null;
    decisionActorUserId: string | null;
    decisionActorName: string | null;
    decisionActorUsername: string | null;
    decisionActorAvatar: string | null;
    decisionActorGuildAvatar: string | null;
    decisionAt: string | null;
  } {
    const actions =
      row.state === "paid"
        ? ["approve"]
        : row.state === "denied"
          ? ["deny"]
          : row.state === "loss_recorded"
            ? ["record-loss"]
            : row.state === "cancelled"
              ? ["close", "cancel"]
              : row.state === "reversed"
                ? ["reverse"]
                : [];
    if (actions.length === 0) {
      return {
        decisionReason: null,
        decisionActorUserId: null,
        decisionActorName: null,
        decisionActorUsername: null,
        decisionActorAvatar: null,
        decisionActorGuildAvatar: null,
        decisionAt: null,
      };
    }
    const placeholders = actions.map(() => "?").join(", ");
    const event = sqlite
      .prepare(
        `SELECT actor_user_id, details_json, created_at FROM cargo_events
         WHERE guild_id = ? AND run_id = ? AND action IN (${placeholders})
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(row.guild_id, row.id, ...actions) as { actor_user_id: string | null; details_json: string; created_at: string } | undefined;
    const details = event ? parseJson<{ reason?: string }>(event.details_json, {}) : {};
    const actorUserId = event?.actor_user_id ?? null;
    const identity = actorUserId ? lookup.get(actorUserId) : null;
    return {
      decisionReason: details.reason?.trim() || null,
      decisionActorUserId: actorUserId,
      decisionActorName: identity?.name ?? null,
      decisionActorUsername: identity?.username ?? null,
      decisionActorAvatar: identity?.avatar ?? null,
      decisionActorGuildAvatar: identity?.guildAvatar ?? null,
      decisionAt: event?.created_at ?? row.closed_at,
    };
  }

  function placement(row: RunRow) {
    const findings = findingsView(row.guild_id, row.id);
    return queueOf({
      state: row.state,
      openEvidenceRequest: openRequest(sqlite, row.guild_id, row.id)?.status === "open",
      holding: holding(row),
      overdue: isOverdue(row.started_at, now(), Boolean(row.submitted_at)),
      openOrBlockingConfirmedFinding: findings.some((finding) => finding.status === "open" || (finding.status === "confirmed" && finding.class === "blocking")),
    });
  }

  function queueIssue(row: RunRow, findings: ReturnType<typeof listFindings>, requestStatus: "open" | "answered" | null, overdue: boolean) {
    const outstanding = findings.filter((finding) => finding.status === "open" || (finding.status === "confirmed" && finding.class === "blocking"));
    const first = outstanding[0];
    const firstLabel = first ? (CARGO_RULE_BY_ID.get(first.rule_id)?.label ?? first.rule_id.replaceAll("_", " ")) : null;
    const confirmed = outstanding.some((finding) => finding.status === "confirmed" && finding.class === "blocking");
    if (isClosedState(row.state)) {
      if (row.state === "paid") return { issueCount: 0, issueLabel: null as string | null };
      if (row.state === "denied") return { issueCount: 0, issueLabel: "Denied" };
      if (row.state === "cancelled") return { issueCount: 0, issueLabel: "Cancelled" };
      if (row.state === "reversed") return { issueCount: 0, issueLabel: "Reversed" };
      if (row.state === "loss_recorded") return { issueCount: 0, issueLabel: lossOutcomeLabel(row.outcome) };
    }
    if (requestStatus === "open") return { issueCount: outstanding.length, issueLabel: "Waiting for player" };
    if (row.state === "submitted" && isFullLossOutcome(row.outcome)) {
      return { issueCount: Math.max(outstanding.length, 1), issueLabel: lossOutcomeLabel(row.outcome) };
    }
    if (row.state === "submitted" && row.outcome === "cancel_request") {
      return { issueCount: Math.max(outstanding.length, 1), issueLabel: "Cancellation requested" };
    }
    if (overdue && !row.submitted_at) return { issueCount: Math.max(outstanding.length, 1), issueLabel: "Overdue" };
    if (outstanding.length === 1 && firstLabel) {
      return { issueCount: 1, issueLabel: confirmed ? `Confirmed violation · ${firstLabel}` : firstLabel };
    }
    if (outstanding.length > 1) {
      return { issueCount: outstanding.length, issueLabel: `${outstanding.length} issues · ${firstLabel ?? "Needs review"}` };
    }
    if (requestStatus === "answered") return { issueCount: 0, issueLabel: "Evidence received" };
    if (row.state === "submitted" && attendanceHold(row).verificationRequired && !row.attendance_verified_at) {
      return { issueCount: 1, issueLabel: "Attendance verification required" };
    }
    if (attendanceAbsenceHold(row)) {
      return { issueCount: 1, issueLabel: "Voice or stream absence" };
    }
    return { issueCount: 0, issueLabel: null as string | null };
  }

  function reviewerQueueView(row: RunRow, lookup = identityLookup(row.guild_id)) {
    const request = openRequest(sqlite, row.guild_id, row.id);
    const requestStatus = request ? (request.status === "answered" ? "answered" : "open") : null;
    const findings = presentedFindings(row.guild_id, row.id);
    const overdue = isOverdue(row.started_at, now(), Boolean(row.submitted_at));
    const issue = queueIssue(row, findings, requestStatus, overdue);
    const voyageLines = lines(row.guild_id, row.id);
    const owner = lookup.get(row.owner_user_id);
    return {
      id: row.id,
      number: row.number,
      state: row.state,
      outcome: row.outcome,
      ownerName: owner.name,
      ownerUserId: row.owner_user_id,
      ownerUsername: owner.username,
      ownerAvatar: owner.avatar,
      ownerGuildAvatar: owner.guildAvatar,
      vesselName: snapshot(row).name,
      fromPort: row.from_port_name,
      toPort: row.to_port_name,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      submittedAt: row.submitted_at,
      closedAt: row.closed_at,
      lines: voyageLines,
      estimate: row.payout,
      payout: row.payout,
      queue: placement(row),
      overdue,
      evidenceReceived: requestStatus === "answered",
      openRequestStatus: requestStatus,
      issueCount: issue.issueCount,
      issueLabel: requestStatus === "answered" && issue.issueLabel !== "Evidence received" ? `Evidence received · ${issue.issueLabel}` : issue.issueLabel,
    };
  }

  function unfinishedCount(guildId: string, userId: string): number {
    const row = sqlite
      .prepare("SELECT COUNT(*) AS n FROM cargo_runs WHERE guild_id = ? AND owner_user_id = ? AND state IN ('active', 'paused', 'ended')")
      .get(guildId, userId) as { n: number };
    return row.n;
  }

  function playerView(row: RunRow) {
    const request = openRequest(sqlite, row.guild_id, row.id);
    const question = request
      ? ((sqlite.prepare("SELECT body FROM cargo_evidence_request_messages WHERE guild_id = ? AND request_id = ? ORDER BY created_at DESC LIMIT 1").get(row.guild_id, request.id) as
          | { body: string }
          | undefined)?.body ?? "")
      : "";
    const evidence = sqlite
      .prepare(
        "SELECT id, category, cargo_type, resized, removed, reviewer_only, created_at, reading_status, decoded_ok FROM cargo_evidence WHERE guild_id = ? AND run_id = ? AND reviewer_only = 0 AND removed = 0 ORDER BY created_at, id",
      )
      .all(row.guild_id, row.id) as {
      id: string;
      category: string;
      cargo_type: string | null;
      resized: number;
      removed: number;
      reviewer_only: number;
      created_at: string;
      reading_status: string;
      decoded_ok: number | null;
    }[];
    const messages = sqlite
      .prepare("SELECT created_at AS at, details_json FROM cargo_events WHERE guild_id = ? AND run_id = ? AND visibility = 'player' ORDER BY created_at")
      .all(row.guild_id, row.id) as { at: string; details_json: string }[];
    const decision =
      row.state === "loss_recorded"
        ? (sqlite
            .prepare(
              "SELECT details_json FROM cargo_events WHERE guild_id = ? AND run_id = ? AND action = 'record-loss' AND visibility = 'player' ORDER BY created_at DESC LIMIT 1",
            )
            .get(row.guild_id, row.id) as { details_json: string } | undefined)
        : undefined;
    const decisionReason = decision ? parseJson<{ reason?: string }>(decision.details_json, {}).reason?.trim() || null : null;
    return {
      id: row.id,
      number: row.number,
      state: row.state,
      outcome: row.outcome,
      departure: row.departure,
      version: row.version,
      editVersion: row.edit_version,
      vesselName: snapshot(row).name,
      fromPort: row.from_port_name,
      toPort: row.to_port_name,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      submittedAt: row.submitted_at,
      closedAt: row.closed_at,
      lines: lines(row.guild_id, row.id),
      travelledMetres: row.travelled_metres,
      directMetres: row.direct_metres,
      maxSpeedHundredths: row.max_speed_hundredths,
      estimate: row.payout,
      photosRemoved: Boolean(row.photos_purged_at),
      evidence: evidence.map((item) => ({
        id: item.id,
        category: item.category,
        cargoType: item.cargo_type,
        resized: item.resized === 1,
        removed: item.removed === 1,
        reviewerOnly: false,
        createdAt: item.created_at,
        readingStatus: item.reading_status,
        decodedOk: item.decoded_ok == null ? null : item.decoded_ok === 1,
      })),
      messages: messages.map((item) => ({ at: item.at, text: parseJson<{ text?: string }>(item.details_json, {}).text ?? "" })),
      openRequest: request ? { id: request.id, status: request.status === "answered" ? "answered" : "open", question } : null,
      propulsion: snapshot(row).propulsion,
      auxiliaryEngine: snapshot(row).auxiliaryEngine,
      navigationAids: snapshot(row).navigationAids,
      customCar: row.custom_car === 1,
      declarations: parseJson<string[]>(row.declarations_json, []),
      assistMostOfTrip: row.assist_most_of_trip === 1,
      assistPropulsion: row.assist_propulsion,
      assistAuxiliaryEngine: row.assist_auxiliary_engine === 1,
      uncertainFields: (
        sqlite
          .prepare(
            `SELECT DISTINCT field FROM cargo_readings
             WHERE guild_id = ? AND run_id = ? AND source = 'ai' AND uncertain = 1
               AND evidence_id IN (SELECT id FROM cargo_evidence WHERE guild_id = ? AND run_id = ? AND removed = 0)`,
          )
          .all(row.guild_id, row.id, row.guild_id, row.id) as { field: string }[]
      ).map((item) => item.field),
      liveAttendance: row.state === "active" || row.state === "paused" ? (hooks?.liveStatus?.(row.guild_id, row.id) ?? null) : null,
      calculatorEvidenceId: eligibleCalculator(sqlite, row.guild_id, row.id)?.id ?? null,
      playerStatement: genuineCargoPlayerStatement(row.player_statement),
      decisionReason,
      ...calculatorView(row, false),
    };
  }

  function reviewerView(row: RunRow, lookup = identityLookup(row.guild_id)) {
    const player = playerView(row);
    const owner = lookup.get(row.owner_user_id);
    const evidence = sqlite
      .prepare("SELECT id, category, cargo_type, resized, removed, reviewer_only, created_at, reading_status, decoded_ok FROM cargo_evidence WHERE guild_id = ? AND run_id = ? AND removed = 0 ORDER BY created_at, id")
      .all(row.guild_id, row.id) as {
      id: string;
      category: string;
      cargo_type: string | null;
      resized: number;
      removed: number;
      reviewer_only: number;
      created_at: string;
      reading_status: string;
      decoded_ok: number | null;
    }[];
    return {
      ...player,
      ...calculatorView(row, true, lookup),
      ownerUserId: row.owner_user_id,
      ownerName: owner.name,
      ownerUsername: owner.username,
      ownerAvatar: owner.avatar,
      ownerGuildAvatar: owner.guildAvatar,
      evidence: evidence.map((item) => ({
        id: item.id,
        category: item.category,
        cargoType: item.cargo_type,
        resized: item.resized === 1,
        removed: item.removed === 1,
        reviewerOnly: item.reviewer_only === 1,
        createdAt: item.created_at,
        readingStatus: item.reading_status,
        decodedOk: item.decoded_ok == null ? null : item.decoded_ok === 1,
      })),
      findings: presentedFindings(row.guild_id, row.id).map((finding) => ({
        id: finding.id,
        ruleId: finding.rule_id,
        class: finding.class,
        status: finding.status,
        source: finding.source,
        playerMessage: finding.player_message,
        internalNote: finding.internal_note,
        reason: finding.reason,
      })),
      attendanceSummary: attendanceSummaryText(row),
      attendanceVerified: Boolean(row.attendance_verified_at),
      attendanceVerificationRequired: attendanceHold(row).verificationRequired,
      overdue: isOverdue(row.started_at, now(), Boolean(row.submitted_at)),
      attendanceVerifiedHow:
        [...attendance.notes(row.guild_id, row.id)].reverse().find((note) => note.kind === "verification")?.body ?? null,
      notes: attendance.notes(row.guild_id, row.id).map((note) => ({
        id: note.id,
        authorUserId: note.author_user_id,
        kind: note.kind,
        body: note.body,
        createdAt: note.created_at,
      })),
      readings: readingRows(row.guild_id, row.id, lookup),
      events: eventRows(row.guild_id, row.id, lookup),
      requestMessages: requestMessages(row.guild_id, row.id),
      quoteHash: quoteHash(row),
      payout: row.payout,
      breakdown: breakdownView(row.breakdown_json),
      distanceBonusRemoved: row.distance_bonus_removed === 1,
      payoutTxId: row.payout_tx_id,
      queue: placement(row),
      limits: settings.ruleset(row.guild_id, row.ruleset_id).limits,
      openRequest: reviewerOpenRequest(row, lookup),
      ...reviewerDecisionMeta(row, lookup),
    };
  }

  function reviewerOpenRequest(row: RunRow, lookup = identityLookup(row.guild_id)) {
    const request = openRequest(sqlite, row.guild_id, row.id);
    if (!request) return null;
    const question =
      (sqlite.prepare("SELECT body FROM cargo_evidence_request_messages WHERE guild_id = ? AND request_id = ? ORDER BY created_at DESC LIMIT 1").get(row.guild_id, request.id) as
        | { body: string }
        | undefined)?.body ?? "";
    const photoIds = (
      sqlite
        .prepare("SELECT id FROM cargo_evidence WHERE guild_id = ? AND run_id = ? AND evidence_request_id = ? AND removed = 0 ORDER BY created_at, id")
        .all(row.guild_id, row.id, request.id) as { id: string }[]
    ).map((item) => item.id);
    const author = lookup.get(request.created_by);
    return {
      id: request.id,
      status: request.status === "answered" ? "answered" : "open",
      question,
      createdAt: request.created_at,
      createdBy: request.created_by,
      createdByName: author.name,
      createdByUsername: author.username,
      createdByAvatar: author.avatar,
      createdByGuildAvatar: author.guildAvatar,
      photoIds,
    };
  }

  function adminClosedView(row: RunRow, lookup = identityLookup(row.guild_id)) {
    const player = playerView(row);
    const owner = lookup.get(row.owner_user_id);
    return {
      ...player,
      ...calculatorView(row, true, lookup),
      ownerUserId: row.owner_user_id,
      ownerName: owner.name,
      ownerUsername: owner.username,
      ownerAvatar: owner.avatar,
      ownerGuildAvatar: owner.guildAvatar,
      payout: row.payout,
      breakdown: breakdownView(row.breakdown_json),
      payoutTxId: row.payout_tx_id,
      reversalTxId: row.reversal_tx_id,
      attendanceSummary: attendanceSummaryText(row),
      liveAttendance: null,
      findings: listFindings(sqlite, row.guild_id, row.id).map((finding) => ({
        id: finding.id,
        ruleId: finding.rule_id,
        class: finding.class,
        status: finding.status,
        source: finding.source,
        playerMessage: finding.player_message,
        reason: finding.reason,
      })),
      readings: readingRows(row.guild_id, row.id, lookup),
      events: eventRows(row.guild_id, row.id, lookup),
      requestMessages: requestMessages(row.guild_id, row.id),
      queue: "none" as const,
    };
  }

  function quoteHash(row: RunRow): string {
    return cargoHash({
      guildId: row.guild_id,
      runId: row.id,
      version: String(row.version),
      ruleset: row.ruleset_id,
      lines: lines(row.guild_id, row.id).map((line) => ({ type: line.type, delivered: String(line.delivered ?? "") })),
      distance: String(row.travelled_metres ?? ""),
      speed: String(row.max_speed_hundredths ?? ""),
      propulsion: snapshot(row).propulsion,
      auxiliaryEngine: snapshot(row).auxiliaryEngine,
      assistMostOfTrip: row.assist_most_of_trip === 1,
      assistPropulsion: row.assist_propulsion,
      assistAuxiliaryEngine: row.assist_auxiliary_engine === 1,
      sailBonusRemoved: row.sail_bonus_removed === 1,
      distanceBonusRemoved: row.distance_bonus_removed === 1,
      attendance: attendanceSummaryText(row),
      amount: String(row.payout ?? ""),
      calculator: eligibleCalculator(sqlite, row.guild_id, row.id),
      calculatorVerification: currentCalculatorVerification(sqlite, row.guild_id, row.id)?.id ?? null,
    });
  }

  function closeRun(row: RunRow, state: CargoRunState, actor: string | null, action: string, reason?: string): RunRow {
    const closedAt = now();
    attendance.closeOpen(row.guild_id, row.id, closedAt);
    const totals = attendance.totals(row.guild_id, row.id, closedAt);
    sqlite
      .prepare("UPDATE cargo_runs SET state = ?, closed_at = ?, attendance_json = ?, version = version + 1, edit_version = edit_version + 1 WHERE guild_id = ? AND id = ?")
      .run(state, closedAt, JSON.stringify({ summary: attendance.summary(row.guild_id, row.id, closedAt).row.text, ...totals }), row.guild_id, row.id);
    closeFindings(sqlite, row.guild_id, row.id);
    closeEvidenceRequests(sqlite, row.guild_id, row.id);
    event(row.guild_id, row.id, actor, action, "player", reason?.trim() ? { text: action, reason: reason.trim() } : { text: action });
    return load(row.guild_id, row.id);
  }

  const closedStateSql = "'paid', 'denied', 'loss_recorded', 'cancelled', 'reversed'";

  function ownerNameCache(guildId: string) {
    const names = new Map<string, string>();
    return (userId: string) => {
      const cached = names.get(userId);
      if (cached !== undefined) return cached;
      const name = displayUser(sqlite, userId, { guildId });
      names.set(userId, name);
      return name;
    };
  }

  function historyZone(timeZone: string | undefined): string {
    try {
      return resolveCargoTimeZone(timeZone);
    } catch {
      return "UTC";
    }
  }

  function matchesHistoryFilters(row: RunRow, options: CargoListOptions, ownerName: (userId: string) => string): boolean {
    if (!isClosedState(row.state)) return false;
    if (options.status && row.state !== options.status) return false;
    if (options.month && voyageHistoryMonth({ closedAt: row.closed_at, submittedAt: row.submitted_at, startedAt: row.started_at }, historyZone(options.timeZone)) !== options.month) {
      return false;
    }
    if (options.q?.trim()) {
      const haystack = `${row.number} ${snapshot(row).name} ${row.from_port_name} ${row.to_port_name} ${ownerName(row.owner_user_id)} ${row.state}`.toLowerCase();
      if (!haystack.includes(options.q.trim().toLowerCase())) return false;
    }
    return true;
  }

  function closedHistoryRows(guildId: string, options: CargoListOptions): RunRow[] {
    if (options.status && isClosedState(options.status as RunRow["state"])) {
      return sqlite.prepare("SELECT * FROM cargo_runs WHERE guild_id = ? AND state = ? ORDER BY started_at DESC").all(guildId, options.status) as RunRow[];
    }
    if (options.status) return [];
    return sqlite
      .prepare(`SELECT * FROM cargo_runs WHERE guild_id = ? AND state IN (${closedStateSql}) ORDER BY started_at DESC`)
      .all(guildId) as RunRow[];
  }

  function openQueueRows(guildId: string, actor: Actor): RunRow[] {
    const rows = sqlite
      .prepare(`SELECT * FROM cargo_runs WHERE guild_id = ? AND owner_user_id != ? AND state NOT IN (${closedStateSql}) ORDER BY started_at DESC`)
      .all(guildId, actor.userId) as RunRow[];
    return rows;
  }

  function historyView(row: RunRow, actor: Actor, reviewer: boolean, lookup = identityLookup(row.guild_id)) {
    if (row.owner_user_id === actor.userId && !reviewer) return playerView(row);
    if (actor.capabilities !== "unavailable" && actor.capabilities !== "absent" && !reviewer) return adminClosedView(row, lookup);
    if (row.owner_user_id === actor.userId) return reviewer ? reviewerQueueView(row, lookup) : playerView(row);
    return reviewerQueueView(row, lookup);
  }

  function counts(guildId: string, actor: Actor) {
    const history = (
      sqlite.prepare(`SELECT COUNT(*) AS n FROM cargo_runs WHERE guild_id = ? AND state IN (${closedStateSql})`).get(guildId) as { n: number }
    ).n;
    let review = 0;
    let flagged = 0;
    let waiting = 0;
    let live = 0;
    for (const row of openQueueRows(guildId, actor)) {
      const queue = placement(row);
      if (queue === "review") review += 1;
      if (queue === "flagged") flagged += 1;
      if (queue === "waiting") waiting += 1;
      if (queue === "live") live += 1;
    }
    return { review, flagged, waiting, live, history };
  }

  function listPage(guildId: string, actor: Actor, scope: string, options: CargoListOptions = {}) {
    const resolvedScope = scope === "underway" ? "live" : scope;
    const reviewer = actor.capabilities !== "unavailable" && actor.capabilities !== "absent" && hasCargoReviewerAccess(actor.capabilities);
    const offset = Math.max(0, options.offset ?? 0);
    const requestedLimit = options.limit && options.limit > 0 ? Math.min(options.limit, 100) : undefined;
    if (resolvedScope === "mine") {
      const rows = sqlite
        .prepare("SELECT * FROM cargo_runs WHERE guild_id = ? AND owner_user_id = ? ORDER BY started_at DESC")
        .all(guildId, actor.userId) as RunRow[];
      const limit = requestedLimit ?? rows.length;
      return {
        runs: rows.slice(offset, offset + limit).map((row) => playerView(row)),
        total: rows.length,
        counts: reviewer ? counts(guildId, actor) : { review: 0, flagged: 0, waiting: 0, live: 0, history: 0 },
      };
    }
    if (resolvedScope === "history") {
      const ownerName = ownerNameCache(guildId);
      const needsScan = Boolean(options.month || options.q?.trim());
      if (!needsScan) {
        const status = options.status && isClosedState(options.status as RunRow["state"]) ? options.status : null;
        if (options.status && !status) {
          return {
            runs: [],
            total: 0,
            paidTotal: 0,
            counts: reviewer ? counts(guildId, actor) : { review: 0, flagged: 0, waiting: 0, live: 0, history: 0 },
          };
        }
        const where = status ? "guild_id = ? AND state = ?" : `guild_id = ? AND state IN (${closedStateSql})`;
        const params = status ? [guildId, status] : [guildId];
        const total = (sqlite.prepare(`SELECT COUNT(*) AS n FROM cargo_runs WHERE ${where}`).get(...params) as { n: number }).n;
        const paidTotal = (
          sqlite
            .prepare(`SELECT COALESCE(SUM(payout), 0) AS n FROM cargo_runs WHERE ${where} AND state = 'paid'`)
            .get(...params) as { n: number }
        ).n;
        const limit = requestedLimit ?? total;
        const page = sqlite
          .prepare(`SELECT * FROM cargo_runs WHERE ${where} ORDER BY started_at DESC LIMIT ? OFFSET ?`)
          .all(...params, limit, offset) as RunRow[];
        const lookup = identityLookup(guildId);
        lookup.preload(page.map((row) => row.owner_user_id));
        return {
          runs: page.map((row) => historyView(row, actor, reviewer, lookup)),
          total,
          paidTotal,
          counts: reviewer ? counts(guildId, actor) : { review: 0, flagged: 0, waiting: 0, live: 0, history: 0 },
        };
      }
      const visible = closedHistoryRows(guildId, options).filter((row) => matchesHistoryFilters(row, options, ownerName));
      const total = visible.length;
      const paidTotal = visible.filter((row) => row.state === "paid").reduce((sum, row) => sum + (row.payout ?? 0), 0);
      const limit = requestedLimit ?? visible.length;
      const page = visible.slice(offset, offset + limit);
      const lookup = identityLookup(guildId);
      lookup.preload(page.map((row) => row.owner_user_id));
      return {
        runs: page.map((row) => historyView(row, actor, reviewer, lookup)),
        total,
        paidTotal,
        counts: reviewer ? counts(guildId, actor) : { review: 0, flagged: 0, waiting: 0, live: 0, history: 0 },
      };
    }
    const visible = openQueueRows(guildId, actor).filter((row) => placement(row) === resolvedScope);
    const total = visible.length;
    const limit = requestedLimit ?? visible.length;
    const page = visible.slice(offset, offset + limit);
    const lookup = identityLookup(guildId);
    lookup.preload(page.map((row) => row.owner_user_id));
    return {
      runs: page.map((row) => reviewerQueueView(row, lookup)),
      total,
      counts: reviewer ? counts(guildId, actor) : { review: 0, flagged: 0, waiting: 0, live: 0, history: 0 },
    };
  }

  return {
    load,
    lines,
    placement,
    holding,
    quoteHash,
    playerView,
    reviewerView,
    reviewerQueueView,
    refreshDerived,
    materializePresentedFinding,
    replay,
    ack,
    bump,
    event,
    requireOwner,
    requireEdit,
    requireVersion,
    requireMutable,
    calculatorReadable,
    calculatorNeedsManualVerification: (guildId: string, runId: string) => calculatorNeedsManualVerification(sqlite, guildId, runId),
    currentCalculatorVerification: (guildId: string, runId: string) => currentCalculatorVerification(sqlite, guildId, runId),
    eligibleCalculator: (guildId: string, runId: string) => eligibleCalculator(sqlite, guildId, runId),
    validateCalculator: (guildId: string, runId: string) => hooks?.validateCalculator?.(guildId, runId) ?? Promise.resolve(null),
    ruleInputHash(guildId: string, runId: string, ruleId: string): string {
      const current = load(guildId, runId);
      const voyageLines = lines(guildId, runId);
      const vessel = snapshot(current);
      const declarations = parseJson<string[]>(current.declarations_json, []);
      const blockingDeclarations = declarations.filter((id) => CARGO_RULE_BY_ID.get(id)?.class === "blocking");
      const unmappedDeclarations = declarations.filter((id) => !CARGO_RULE_BY_ID.has(id));
      const mappedDeclarationFindings = new Set(
        listFindings(sqlite, guildId, runId)
          .filter((finding) => finding.status !== "superseded")
          .map((finding) => finding.rule_id),
      );
      const uncoveredDeclarations = blockingDeclarations.filter((id) => !mappedDeclarationFindings.has(id));
      if (ruleId === "over_capacity") return cargoHash(voyageLines.map((line) => ({ type: line.type, loaded: line.loaded })));
      if (ruleId === "voyage_age") return cargoHash({ started: current.started_at, submitted: current.submitted_at });
      if (ruleId === "deemed_sunk") return cargoHash({ started: current.started_at, ended: current.ended_at, submitted: current.submitted_at });
      if (ruleId === "unregistered" || ruleId === "registration_pending") return cargoHash(vessel.registrationStatus);
      if (ruleId === "calculator_missing") return cargoHash(calculatorReadable(guildId, runId));
      if (ruleId === "missing_photo") {
        const present = new Set(evidenceCategories(guildId, runId));
        return cargoHash(
          requiredPhotoCategories(
            voyageLines.map((line) => line.type),
            current.custom_car === 1,
          ).filter((category) => category !== "distance_calculator" && category !== "proof_of_mass" && !present.has(category)),
        );
      }
      if (ruleId === "custom_car") {
        return cargoHash({
          custom: current.custom_car,
          proof: Boolean(
            sqlite.prepare("SELECT 1 AS ok FROM cargo_evidence WHERE guild_id = ? AND run_id = ? AND category = 'proof_of_mass' AND removed = 0 AND reviewer_only = 0").get(guildId, runId),
          ),
        });
      }
      if (ruleId === "attendance") {
        const coverage = attendanceHold(current).totals;
        return cargoHash({
          activeMs: coverage?.activeMs ?? 0,
          voiceAbsentMs: coverage?.voiceAbsentMs ?? 0,
          streamAbsentMs: coverage?.streamAbsentMs ?? 0,
          voicePresentMs: coverage?.voicePresentMs ?? 0,
          streamPresentMs: coverage?.streamPresentMs ?? 0,
        });
      }
      if (ruleId === "declared_exception") return cargoHash({ blockingDeclarations, unmappedDeclarations, uncoveredDeclarations });
      if (ruleId === "nav_assist") return cargoHash({ aids: vessel.navigationAids, declared: declarations.includes("nav_assist") });
      if (ruleId === "auxiliary_engine") return cargoHash({ aux: vessel.auxiliaryEngine, declared: declarations.includes("auxiliary_engine") });
      return cargoHash({ lines: voyageLines, travelled: current.travelled_metres, speed: current.max_speed_hundredths });
    },
    closeRun,
    now,
    start(
      guildId: string,
      actor: Actor,
      input: {
        requestId: string;
        vesselId?: string;
        vesselName?: string;
        propulsion?: Propulsion;
        auxiliaryEngine?: boolean;
        navigationAids?: boolean;
        customCar?: boolean;
        registrationStatus?: "registered" | "pending" | "unregistered";
        fromPortId: string;
        toPortId: string;
        cargo: CargoType[];
        streamerUserId?: string | null;
        streamLink?: string | null;
      },
    ) {
      return withImmediate(sqlite, () => {
        requireAccess(sqlite, guildId);
        const replayed = replayStart(guildId, actor.userId, input.requestId, input);
        if (replayed) return replayed as { ack: ReturnType<typeof ack>; run: ReturnType<typeof playerView> };
        const cargoSettings = settings.ensureUnlocked(guildId);
        if (!cargoSettings.enabled) throw new AppError("FORBIDDEN", "Cargo runs are off in this server.", 403);
        universe.ensurePersonUnlocked(guildId, actor.userId, actor.username, actor.globalName);
        if (unfinishedCount(guildId, actor.userId) >= 10) throw new AppError("INVALID", "Finish an earlier voyage first.", 422);
        const active = sqlite.prepare("SELECT id FROM cargo_runs WHERE guild_id = ? AND owner_user_id = ? AND state = 'active'").get(guildId, actor.userId);
        if (active) throw new AppError("CONFLICT", "Finish or pause the voyage already underway.", 409);
        const from = sqlite.prepare("SELECT * FROM cargo_ports WHERE guild_id = ? AND id = ? AND active = 1").get(guildId, input.fromPortId) as
          | { id: string; name: string }
          | undefined;
        const to = sqlite.prepare("SELECT * FROM cargo_ports WHERE guild_id = ? AND id = ? AND active = 1").get(guildId, input.toPortId) as
          | { id: string; name: string }
          | undefined;
        if (!from || !to) throw new AppError("INVALID", "Choose listed ports.", 422);
        let vesselId = input.vesselId ?? null;
        let vessel: VesselSnapshot;
        if (vesselId) {
          const row = sqlite.prepare("SELECT * FROM cargo_vessels WHERE guild_id = ? AND id = ? AND owner_user_id = ? AND archived = 0").get(guildId, vesselId, actor.userId) as
            | {
                name: string;
                propulsion: Propulsion;
                auxiliary_engine: number;
                registration_status: VesselSnapshot["registrationStatus"];
                navigation_aids: number;
              }
            | undefined;
          if (!row) throw new AppError("NOT_FOUND", "That ship is not in this server.", 404);
          vessel = {
            name: row.name,
            propulsion: row.propulsion,
            auxiliaryEngine: row.auxiliary_engine === 1,
            registrationStatus: row.registration_status,
            navigationAids: row.navigation_aids === 1,
          };
        } else {
          if (!input.vesselName || !input.propulsion || !input.registrationStatus) throw new AppError("INVALID", "Name the ship and its propulsion.", 422);
          vesselId = newId("vs");
          vessel = {
            name: input.vesselName,
            propulsion: input.propulsion,
            auxiliaryEngine: input.auxiliaryEngine === true,
            registrationStatus: input.registrationStatus,
            navigationAids: input.navigationAids === true,
          };
          sqlite
            .prepare(
              `INSERT INTO cargo_vessels (guild_id, id, owner_user_id, name, propulsion, auxiliary_engine, company_id, registration_status, navigation_aids, archived, revision, created_at)
               VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, 0, 1, ?)`,
            )
            .run(
              guildId,
              vesselId,
              actor.userId,
              vessel.name,
              vessel.propulsion,
              vessel.auxiliaryEngine ? 1 : 0,
              vessel.registrationStatus,
              vessel.navigationAids ? 1 : 0,
              now(),
            );
        }
        const runId = newId("v");
        const number = settings.nextNumber(guildId);
        const started = now();
        sqlite
          .prepare(
            `INSERT INTO cargo_runs (
              guild_id, id, number, owner_user_id, vessel_id, vessel_snapshot_json, from_port_id, to_port_id, from_port_name, to_port_name,
              cargo_types_json, custom_car, state, outcome, departure, version, edit_version, ruleset_id, started_at, declarations_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', NULL, 'unknown', 1, 1, ?, ?, '[]')`,
          )
          .run(
            guildId,
            runId,
            number,
            actor.userId,
            vesselId,
            JSON.stringify(vessel),
            from.id,
            to.id,
            from.name,
            to.name,
            JSON.stringify(input.cargo),
            input.customCar === true ? 1 : 0,
            cargoSettings.currentRulesetId,
            started,
          );
        for (const type of input.cargo) {
          sqlite.prepare("INSERT INTO cargo_lines (guild_id, run_id, cargo_type, loaded, delivered, lost) VALUES (?, ?, ?, NULL, NULL, NULL)").run(guildId, runId, type);
        }
        attendance.setStreamer(guildId, runId, input.streamerUserId ?? actor.userId, input.streamLink ?? null, started);
        attendance.openInterval({ guildId, runId, userId: actor.userId, kind: "voice", status: "unknown", at: started });
        attendance.openInterval({
          guildId,
          runId,
          userId: input.streamerUserId ?? actor.userId,
          kind: "stream",
          status: input.streamLink ? "unknown" : "unknown",
          at: started,
        });
        event(guildId, runId, actor.userId, "start", "player", { text: "Voyage started" });
        if (cargoSettings.announcementChannelId) {
          enqueueCargoPost(
            sqlite,
            guildId,
            runId,
            "announce",
            {
              channelId: cargoSettings.announcementChannelId,
              content: `#${number} ${from.name} to ${to.name} · ${vessel.name} · ${actor.globalName || actor.username} · underway`,
              runId,
            },
            `announce:${runId}`,
          );
        }
        const row = refreshDerived(guildId, runId);
        const view = playerView(row);
        const result = { ack: ack(guildId, "start", row, actor.userId, input.requestId, {}, input), run: view };
        writeReceipt(
          sqlite,
          guildId,
          `cargo:start:${actor.userId}:${input.requestId}`,
          payloadHash({ action: "start", requestId: input.requestId, payload: input }),
          { ...result, run: { ...view, liveAttendance: null } },
        );
        return result;
      });
    },
    pause(guildId: string, runId: string, actor: Actor, requestId: string, expectedEditVersion: number) {
      return withImmediate(sqlite, () => {
        requireAccess(sqlite, guildId);
        const replayed = replay(guildId, "pause", runId, actor.userId, requestId, { expectedEditVersion });
        if (replayed) return replayed;
        const row = load(guildId, runId);
        requireOwner(row, actor);
        requireEdit(row, expectedEditVersion);
        if (row.state !== "active") throw new AppError("INVALID", "That voyage is not underway.", 422);
        sqlite.prepare("UPDATE cargo_runs SET state = 'paused', version = version + 1, edit_version = edit_version + 1 WHERE guild_id = ? AND id = ?").run(guildId, runId);
        attendance.closeOpen(guildId, runId, now());
        hooks?.stop(guildId, runId);
        event(guildId, runId, actor.userId, "pause", "player", { text: "Paused" });
        const pausedSettings = settings.get(guildId);
        if (pausedSettings.announcementChannelId) {
          const paused = load(guildId, runId);
          enqueueCargoPost(
            sqlite,
            guildId,
            runId,
            "announce_edit",
            {
              channelId: pausedSettings.announcementChannelId,
              content: `#${row.number} ${row.from_port_name} to ${row.to_port_name} · paused`,
              runId,
            },
            `announce_edit:${runId}:${paused.edit_version}`,
          );
          enqueueCargoPost(
            sqlite,
            guildId,
            runId,
            "announce_reply",
            {
              channelId: pausedSettings.announcementChannelId,
              content: `#${row.number} paused.`,
              runId,
            },
            `announce_reply:${runId}:${paused.edit_version}`,
          );
        }
        return ack(guildId, "pause", load(guildId, runId), actor.userId, requestId, {}, { expectedEditVersion });
      });
    },
    resume(guildId: string, runId: string, actor: Actor, requestId: string, expectedEditVersion: number) {
      return withImmediate(sqlite, () => {
        requireAccess(sqlite, guildId);
        const replayed = replay(guildId, "resume", runId, actor.userId, requestId, { expectedEditVersion });
        if (replayed) return replayed;
        const row = load(guildId, runId);
        requireOwner(row, actor);
        requireEdit(row, expectedEditVersion);
        if (row.state !== "paused" && row.state !== "ended") throw new AppError("INVALID", "That voyage cannot be resumed.", 422);
        const active = sqlite.prepare("SELECT id FROM cargo_runs WHERE guild_id = ? AND owner_user_id = ? AND state = 'active'").get(guildId, actor.userId);
        if (active) throw new AppError("CONFLICT", "Finish or pause the voyage already underway.", 409);
        sqlite.prepare("UPDATE cargo_runs SET state = 'active', ended_at = NULL, version = version + 1, edit_version = edit_version + 1 WHERE guild_id = ? AND id = ?").run(guildId, runId);
        const stamp = now();
        const streamer = attendance.streamer(guildId, runId);
        attendance.openInterval({ guildId, runId, userId: actor.userId, kind: "voice", status: "unknown", at: stamp });
        attendance.openInterval({
          guildId,
          runId,
          userId: streamer?.userId ?? actor.userId,
          kind: "stream",
          status: "unknown",
          at: stamp,
        });
        event(guildId, runId, actor.userId, "resume", "player", { text: "Resumed" });
        const resumedSettings = settings.get(guildId);
        if (resumedSettings.announcementChannelId) {
          const resumed = load(guildId, runId);
          enqueueCargoPost(
            sqlite,
            guildId,
            runId,
            "announce_edit",
            {
              channelId: resumedSettings.announcementChannelId,
              content: `#${row.number} ${row.from_port_name} to ${row.to_port_name} · underway`,
              runId,
            },
            `announce_edit:${runId}:${resumed.edit_version}`,
          );
          enqueueCargoPost(
            sqlite,
            guildId,
            runId,
            "announce_reply",
            {
              channelId: resumedSettings.announcementChannelId,
              content: `#${row.number} resumed.`,
              runId,
            },
            `announce_reply:${runId}:${resumed.edit_version}`,
          );
        }
        return ack(guildId, "resume", load(guildId, runId), actor.userId, requestId, {}, { expectedEditVersion });
      });
    },
    finish(guildId: string, runId: string, actor: Actor, requestId: string, expectedEditVersion: number) {
      return withImmediate(sqlite, () => {
        requireAccess(sqlite, guildId);
        const replayed = replay(guildId, "finish", runId, actor.userId, requestId, { expectedEditVersion });
        if (replayed) return replayed;
        const row = load(guildId, runId);
        requireOwner(row, actor);
        requireEdit(row, expectedEditVersion);
        if (row.state !== "active" && row.state !== "paused") throw new AppError("INVALID", "That voyage cannot be finished.", 422);
        const stamp = now();
        sqlite.prepare("UPDATE cargo_runs SET state = 'ended', ended_at = ?, version = version + 1, edit_version = edit_version + 1 WHERE guild_id = ? AND id = ?").run(stamp, guildId, runId);
        attendance.closeOpen(guildId, runId, stamp);
        const totals = attendance.totals(guildId, runId, stamp);
        sqlite
          .prepare("UPDATE cargo_runs SET attendance_json = ? WHERE guild_id = ? AND id = ?")
          .run(JSON.stringify({ summary: attendance.summary(guildId, runId, stamp).row.text, ...totals }), guildId, runId);
        event(guildId, runId, actor.userId, "finish", "player", { text: "Finished" });
        const finishedSettings = settings.get(guildId);
        if (finishedSettings.announcementChannelId) {
          const finished = load(guildId, runId);
          enqueueCargoPost(
            sqlite,
            guildId,
            runId,
            "announce_edit",
            {
              channelId: finishedSettings.announcementChannelId,
              content: `#${row.number} ${row.from_port_name} to ${row.to_port_name} · finished`,
              runId,
            },
            `announce_edit:${runId}:${finished.edit_version}`,
          );
        }
        refreshDerived(guildId, runId);
        return ack(guildId, "finish", load(guildId, runId), actor.userId, requestId, {}, { expectedEditVersion });
      });
    },
    draft(
      guildId: string,
      runId: string,
      actor: Actor,
      input: {
        requestId: string;
        expectedEditVersion: number;
        travelledMetres?: number | null;
        directMetres?: number | null;
        maxSpeedHundredths?: number | null;
        avgSpeedHundredths?: number | null;
        lines?: CargoLineInput[];
        declarations?: string[];
        lostCargo?: boolean;
        customCar?: boolean;
        assistMostOfTrip?: boolean;
        assistPropulsion?: Propulsion | null;
        assistAuxiliaryEngine?: boolean;
      },
    ) {
      return withImmediate(sqlite, () => {
        requireAccess(sqlite, guildId);
        const replayed = replay(guildId, "draft", runId, actor.userId, input.requestId, input);
        if (replayed) return playerView(load(guildId, runId));
        const row = load(guildId, runId);
        requireOwner(row, actor);
        requireEdit(row, input.expectedEditVersion);
        if (row.state !== "ended" && row.state !== "active" && row.state !== "paused") throw new AppError("INVALID", "Those values cannot be changed now.", 422);
        if (input.travelledMetres !== undefined) sqlite.prepare("UPDATE cargo_runs SET travelled_metres = ? WHERE guild_id = ? AND id = ?").run(input.travelledMetres, guildId, runId);
        if (input.directMetres !== undefined) sqlite.prepare("UPDATE cargo_runs SET direct_metres = ? WHERE guild_id = ? AND id = ?").run(input.directMetres, guildId, runId);
        if (input.maxSpeedHundredths !== undefined) sqlite.prepare("UPDATE cargo_runs SET max_speed_hundredths = ? WHERE guild_id = ? AND id = ?").run(input.maxSpeedHundredths, guildId, runId);
        if (input.avgSpeedHundredths !== undefined) sqlite.prepare("UPDATE cargo_runs SET avg_speed_hundredths = ? WHERE guild_id = ? AND id = ?").run(input.avgSpeedHundredths, guildId, runId);
        if (input.declarations) sqlite.prepare("UPDATE cargo_runs SET declarations_json = ? WHERE guild_id = ? AND id = ?").run(JSON.stringify(input.declarations), guildId, runId);
        if (input.customCar !== undefined) sqlite.prepare("UPDATE cargo_runs SET custom_car = ? WHERE guild_id = ? AND id = ?").run(input.customCar ? 1 : 0, guildId, runId);
        if (input.assistMostOfTrip !== undefined) sqlite.prepare("UPDATE cargo_runs SET assist_most_of_trip = ? WHERE guild_id = ? AND id = ?").run(input.assistMostOfTrip ? 1 : 0, guildId, runId);
        if (input.assistPropulsion !== undefined) sqlite.prepare("UPDATE cargo_runs SET assist_propulsion = ? WHERE guild_id = ? AND id = ?").run(input.assistPropulsion, guildId, runId);
        if (input.assistAuxiliaryEngine !== undefined) {
          sqlite.prepare("UPDATE cargo_runs SET assist_auxiliary_engine = ? WHERE guild_id = ? AND id = ?").run(input.assistAuxiliaryEngine ? 1 : 0, guildId, runId);
        }
        if (input.lines) {
          const existing = new Map(lines(guildId, runId).map((line) => [line.type, line]));
          for (const line of input.lines) {
            const previous = existing.get(line.type);
            if (!previous) throw new AppError("INVALID", "That cargo is not on this voyage.", 422);
            let loaded = line.loaded ?? previous.loaded;
            const delivered = line.delivered === undefined ? previous.delivered : line.delivered;
            let lost = line.lost ?? previous.lost;
            if (input.lostCargo === true) {
              if (loaded !== null && delivered !== null) lost = loaded - delivered;
            } else if (input.lostCargo === false && delivered !== null) {
              loaded = delivered;
              lost = 0;
            } else if (previous.lost != null && line.lost == null && line.loaded == null) {
              loaded = previous.loaded;
              lost = previous.lost;
            } else if (delivered !== null && lost !== null) {
              loaded = delivered + lost;
            } else if (delivered !== null && (previous.lost ?? 0) === 0) {
              loaded = delivered;
              lost = 0;
            }
            if (loaded !== null && delivered !== null && lost !== null && loaded !== delivered + lost) {
              throw new AppError("INVALID", "Loaded, delivered and lost quantities must agree.", 422);
            }
            sqlite
              .prepare("UPDATE cargo_lines SET loaded = ?, delivered = ?, lost = ? WHERE guild_id = ? AND run_id = ? AND cargo_type = ?")
              .run(loaded, delivered, lost, guildId, runId, line.type);
          }
        }
        const stamp = now();
        const mark = sqlite.prepare(
          `INSERT INTO cargo_readings (guild_id, id, run_id, field, value, source, evidence_id, uncertain, actor_user_id, created_at)
           VALUES (?, ?, ?, ?, ?, 'player', NULL, 0, ?, ?)`,
        );
        if (input.travelledMetres !== undefined) mark.run(guildId, newId("rd"), runId, "travelledKm", input.travelledMetres === null ? null : String(input.travelledMetres / 1000), actor.userId, stamp);
        if (input.directMetres !== undefined) mark.run(guildId, newId("rd"), runId, "directKm", input.directMetres === null ? null : String(input.directMetres / 1000), actor.userId, stamp);
        if (input.maxSpeedHundredths !== undefined) mark.run(guildId, newId("rd"), runId, "maxSpeedKn", input.maxSpeedHundredths === null ? null : String(input.maxSpeedHundredths / 100), actor.userId, stamp);
        if (input.lines) {
          for (const line of input.lines) {
            mark.run(guildId, newId("rd"), runId, `cargoAmount:${line.type}`, line.delivered == null ? null : String(line.delivered), actor.userId, stamp);
          }
        }
        bump(guildId, runId, true);
        refreshDerived(guildId, runId);
        const view = playerView(load(guildId, runId));
        ack(guildId, "draft", load(guildId, runId), actor.userId, input.requestId, {}, input);
        return view;
      });
    },
    async submit(guildId: string, runId: string, actor: Actor, requestId: string, expectedEditVersion: number, statement: string, declarations: string[]) {
      await hooks?.validateCalculator?.(guildId, runId);
      return withImmediate(sqlite, () => {
        requireAccess(sqlite, guildId);
        const replayed = replay(guildId, "submit", runId, actor.userId, requestId, { expectedEditVersion, statement, declarations });
        if (replayed) return replayed;
        const row = load(guildId, runId);
        requireOwner(row, actor);
        requireEdit(row, expectedEditVersion);
        if (row.state !== "ended") throw new AppError("INVALID", "Finish the voyage before submitting.", 422);
        const voyageLines = lines(guildId, runId);
        if (voyageLines.some((line) => line.delivered === null || line.loaded === null || line.lost === null)) {
          throw new AppError("INVALID", "Enter the delivered cargo.", 422);
        }
        if (row.travelled_metres === null || row.max_speed_hundredths === null) throw new AppError("INVALID", "Enter the calculator values.", 422);
        const stamp = now();
        sqlite
          .prepare(
            "UPDATE cargo_runs SET state = 'submitted', outcome = 'delivered', submitted_at = ?, player_statement = ?, declarations_json = ?, version = version + 1, edit_version = edit_version + 1 WHERE guild_id = ? AND id = ?",
          )
          .run(stamp, genuineCargoPlayerStatement(statement), JSON.stringify(declarations), guildId, runId);
        for (const ruleId of declarations) {
          if (CARGO_RULE_BY_ID.has(ruleId)) raiseFinding(sqlite, { guildId, runId, ruleId, source: "player" });
        }
        attendance.closeOpen(guildId, runId, stamp);
        const totals = attendance.totals(guildId, runId, stamp);
        sqlite
          .prepare("UPDATE cargo_runs SET attendance_json = ? WHERE guild_id = ? AND id = ?")
          .run(JSON.stringify({ summary: attendance.summary(guildId, runId, stamp).row.text, ...totals }), guildId, runId);
        refreshDerived(guildId, runId);
        event(guildId, runId, actor.userId, "submit", "player", { text: "Submitted" });
        const submitted = load(guildId, runId);
        enqueueForum(guildId, runId, "submit");
        return ack(guildId, "submit", submitted, actor.userId, requestId, {}, { expectedEditVersion, statement, declarations });
      });
    },
    reportLoss(
      guildId: string,
      runId: string,
      actor: Actor,
      requestId: string,
      expectedEditVersion: number,
      outcome: "sunk" | "abandoned" | "cargo_lost",
      inputLines?: CargoLineInput[],
      reason?: string,
    ) {
      return withImmediate(sqlite, () => {
        requireAccess(sqlite, guildId);
        const replayed = replay(guildId, "loss", runId, actor.userId, requestId, { expectedEditVersion, outcome, inputLines, reason });
        if (replayed) return replayed;
        const row = load(guildId, runId);
        requireOwner(row, actor);
        requireEdit(row, expectedEditVersion);
        if (isClosedState(row.state) || row.state === "submitted") throw new AppError("INVALID", "That voyage cannot take a loss report.", 422);
        if (inputLines) {
          for (const line of inputLines) {
            sqlite
              .prepare("UPDATE cargo_lines SET loaded = ?, delivered = ?, lost = ? WHERE guild_id = ? AND run_id = ? AND cargo_type = ?")
              .run(line.loaded, line.delivered, line.lost, guildId, runId, line.type);
          }
        }
        const stamp = now();
        sqlite
          .prepare(
            "UPDATE cargo_runs SET state = 'submitted', outcome = ?, submitted_at = ?, ended_at = COALESCE(ended_at, ?), departure = CASE WHEN ? IN ('sunk', 'abandoned') THEN 'yes' ELSE departure END, player_statement = ?, loss_reason = ?, version = version + 1, edit_version = edit_version + 1 WHERE guild_id = ? AND id = ?",
          )
          .run(outcome, stamp, stamp, outcome, reason ?? null, reason ?? null, guildId, runId);
        attendance.closeOpen(guildId, runId, stamp);
        const totals = attendance.totals(guildId, runId, stamp);
        sqlite
          .prepare("UPDATE cargo_runs SET attendance_json = ? WHERE guild_id = ? AND id = ?")
          .run(JSON.stringify({ summary: attendance.summary(guildId, runId, stamp).row.text, ...totals }), guildId, runId);
        refreshDerived(guildId, runId);
        event(guildId, runId, actor.userId, "loss", "player", { text: "Loss reported" });
        enqueueForum(guildId, runId, "loss");
        return ack(guildId, "loss", load(guildId, runId), actor.userId, requestId, {}, { expectedEditVersion, outcome, inputLines, reason });
      });
    },
    cancel(guildId: string, runId: string, actor: Actor, requestId: string, expectedEditVersion: number, reason: string, statement: string) {
      return withImmediate(sqlite, () => {
        requireAccess(sqlite, guildId);
        const replayed = replay(guildId, "cancel", runId, actor.userId, requestId, { expectedEditVersion, reason, statement });
        if (replayed) return replayed;
        const row = refreshDerived(guildId, runId);
        requireOwner(row, actor);
        requireEdit(row, expectedEditVersion);
        if (isClosedState(row.state) || row.state === "submitted") throw new AppError("INVALID", "That voyage cannot be cancelled.", 422);
        if (statement.trim() !== "The ship never left port and no cargo was lost.") {
          throw new AppError("INVALID", "Confirm that the ship never left port and no cargo was lost.", 422);
        }
        const unresolved = listFindings(sqlite, guildId, runId).some(
          (finding) =>
            (finding.status === "open" && finding.class !== "adjusting" && finding.class !== "information") ||
            (finding.status === "confirmed" && finding.class === "blocking"),
        );
        if (unresolved || openRequest(sqlite, guildId, runId)) throw new AppError("INVALID", "A reviewer needs to close this voyage.", 422);
        const departure =
          row.departure_source === "reviewer"
            ? row.departure
            : departureStatus({
                categories: evidenceCategories(guildId, runId),
                travelledMetres: row.travelled_metres,
                outcome: row.outcome,
                cancelled: true,
                startedAt: row.started_at,
                cancelledAt: now(),
                reviewerDecision: undefined,
              });
        sqlite
          .prepare("UPDATE cargo_runs SET cancel_reason = ?, player_statement = ?, departure = ?, departure_source = COALESCE(departure_source, 'cancel') WHERE guild_id = ? AND id = ?")
          .run(reason, statement, departure, guildId, runId);
        if (departure === "no") {
          const closed = closeRun(load(guildId, runId), "cancelled", actor.userId, "cancel", reason);
          return ack(guildId, "cancel", closed, actor.userId, requestId, {}, { expectedEditVersion, reason, statement });
        }
        sqlite
          .prepare(
            "UPDATE cargo_runs SET state = 'submitted', outcome = 'cancel_request', submitted_at = ?, version = version + 1, edit_version = edit_version + 1 WHERE guild_id = ? AND id = ?",
          )
          .run(now(), guildId, runId);
        attendance.closeOpen(guildId, runId, now());
        event(guildId, runId, actor.userId, "cancel_request", "player", { text: "Sent to a reviewer to close" });
        enqueueForum(guildId, runId, "cancel_request");
        return ack(guildId, "cancel", load(guildId, runId), actor.userId, requestId, {}, { expectedEditVersion, reason, statement });
      });
    },
    setStreamer(
      guildId: string,
      runId: string,
      actor: Actor,
      expectedEditVersion: number,
      streamerUserId: string | null,
      streamLink: string | null,
      requestId?: string,
    ) {
      return withImmediate(sqlite, () => {
        requireAccess(sqlite, guildId);
        if (requestId) {
          const replayed = replay(guildId, "streamer", runId, actor.userId, requestId, { expectedEditVersion, streamerUserId, streamLink });
          if (replayed) return playerView(load(guildId, runId));
        }
        const row = load(guildId, runId);
        requireOwner(row, actor);
        requireEdit(row, expectedEditVersion);
        if (row.state !== "active" && row.state !== "paused" && row.state !== "ended") {
          throw new AppError("INVALID", "The streamer can only be changed before submission.", 422);
        }
        const stamp = now();
        const previous = attendance.streamer(guildId, runId);
        if (previous?.userId) attendance.closeOpenForKind(guildId, runId, previous.userId, "stream", stamp);
        attendance.setStreamer(guildId, runId, streamerUserId, streamLink, stamp);
        if (row.state === "active") {
          attendance.openInterval({
            guildId,
            runId,
            userId: streamerUserId ?? actor.userId,
            kind: "stream",
            status: "unknown",
            at: stamp,
          });
        }
        bump(guildId, runId, true);
        if (requestId) ack(guildId, "streamer", load(guildId, runId), actor.userId, requestId, {}, { expectedEditVersion, streamerUserId, streamLink });
        return playerView(load(guildId, runId));
      });
    },
    reply(guildId: string, runId: string, requestId: string, actor: Actor, body: { requestId: string; message: string }) {
      return withImmediate(sqlite, () => {
        requireAccess(sqlite, guildId);
        const row = load(guildId, runId);
        requireOwner(row, actor);
        const photos = photosForRequest(sqlite, guildId, runId, requestId);
        replyToEvidenceRequest(sqlite, { guildId, runId, requestId, actorUserId: actor.userId, message: body.message, newPhotoCount: photos });
        bump(guildId, runId, true);
        return playerView(load(guildId, runId));
      });
    },
    list(guildId: string, actor: Actor, scope: string, options: CargoListOptions = {}) {
      if (scope === "mine") return listPage(guildId, actor, scope, options).runs as Array<ReturnType<typeof playerView>>;
      const resolvedScope = scope === "underway" ? "live" : scope;
      const reviewer = actor.capabilities !== "unavailable" && actor.capabilities !== "absent" && hasCargoReviewerAccess(actor.capabilities);
      if (resolvedScope === "history") {
        const rows = closedHistoryRows(guildId, options);
        const lookup = identityLookup(guildId);
        lookup.preload(rows.map((row) => row.owner_user_id));
        return rows.map((row) => {
          if (row.owner_user_id === actor.userId) return playerView(row);
          if (!reviewer) return adminClosedView(row, lookup);
          return reviewerView(row, lookup);
        });
      }
      const rows = openQueueRows(guildId, actor).filter((row) => placement(row) === resolvedScope);
      const lookup = identityLookup(guildId);
      lookup.preload(rows.map((row) => row.owner_user_id));
      return rows.map((row) => reviewerView(row, lookup));
    },
    listPage,
    attendanceReview(guildId: string, runId: string) {
      return attendanceHold(load(guildId, runId));
    },
    getForViewer(guildId: string, runId: string, actor: Actor, reviewer: boolean) {
      const loaded = load(guildId, runId);
      if (loaded.owner_user_id === actor.userId) return { view: "player" as const, run: playerView(loaded) };
      if (reviewer || (actor.capabilities !== "unavailable" && actor.capabilities !== "absent" && hasCargoReviewerAccess(actor.capabilities))) {
        return { view: "reviewer" as const, run: reviewerView(loaded) };
      }
      const row = loaded;
      const admin = actor.capabilities !== "unavailable" && actor.capabilities !== "absent" && (actor.capabilities.owner || actor.capabilities.administrator);
      if (admin && isClosedState(row.state)) return { view: "admin" as const, run: adminClosedView(row) };
      throw new AppError("FORBIDDEN", "A cargo reviewer has to do that.", 403);
    },
    counts,
    activeInGuild(guildId: string): RunRow[] {
      return sqlite.prepare("SELECT * FROM cargo_runs WHERE guild_id = ? AND state = 'active'").all(guildId) as RunRow[];
    },
    sweepOverdue() {
      const rows = sqlite.prepare("SELECT * FROM cargo_runs WHERE submitted_at IS NULL AND overdue_notified = 0 AND state IN ('active', 'paused', 'ended')").all() as RunRow[];
      for (const row of rows) {
        if (!isOverdue(row.started_at, now(), false)) continue;
        try {
          withImmediate(sqlite, () => {
            const current = load(row.guild_id, row.id);
            if (current.overdue_notified === 1 || current.submitted_at || !isOverdue(current.started_at, now(), false)) return;
            sqlite.prepare("UPDATE cargo_runs SET overdue_notified = 1 WHERE guild_id = ? AND id = ? AND overdue_notified = 0").run(row.guild_id, row.id);
            refreshDerived(row.guild_id, row.id);
            notifications?.create({
              guildId: row.guild_id,
              recipientUserId: row.owner_user_id,
              kind: "cargo_update",
              interactive: false,
              title: "Cargo run overdue",
              summary: `Cargo run #${row.number} has been at sea for 30 days or more.`,
              icon: "info",
              payload: { details: [{ label: "Voyage", type: "text", value: String(row.number), voyageId: row.id }] },
              subjectType: "cargo_run",
              subjectId: row.id,
              dedupeKey: `cargo-overdue:${row.id}`,
            });
          });
        } catch {
          // Leave overdue_notified unset so the next sweep can retry.
        }
      }
    },
    visible(guildId: string, _userId: string): boolean {
      if (!accessAllows(sqlite, guildId)) {
        const existing = sqlite.prepare("SELECT 1 AS ok FROM cargo_runs WHERE guild_id = ? LIMIT 1").get(guildId);
        return Boolean(existing);
      }
      const settingsRow = sqlite.prepare("SELECT enabled FROM cargo_settings WHERE guild_id = ?").get(guildId) as { enabled: number } | undefined;
      if (settingsRow?.enabled === 1) return true;
      const existing = sqlite.prepare("SELECT 1 AS ok FROM cargo_runs WHERE guild_id = ? LIMIT 1").get(guildId);
      return Boolean(existing);
    },
    createVessel(
      guildId: string,
      actor: Actor,
      input: { name: string; propulsion: Propulsion; auxiliaryEngine: boolean; registrationStatus: "registered" | "pending" | "unregistered"; navigationAids?: boolean },
    ) {
      return withImmediate(sqlite, () => {
        requireAccess(sqlite, guildId);
        universe.ensurePersonUnlocked(guildId, actor.userId, actor.username, actor.globalName);
        const id = newId("vs");
        sqlite
          .prepare(
            `INSERT INTO cargo_vessels (guild_id, id, owner_user_id, name, propulsion, auxiliary_engine, company_id, registration_status, navigation_aids, archived, revision, created_at)
             VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, 0, 1, ?)`,
          )
          .run(guildId, id, actor.userId, input.name, input.propulsion, input.auxiliaryEngine ? 1 : 0, input.registrationStatus, input.navigationAids ? 1 : 0, now());
        return { id };
      });
    },
    listVessels(guildId: string, userId: string) {
      return sqlite
        .prepare("SELECT id, name, propulsion, auxiliary_engine, company_id, registration_status, navigation_aids, archived, revision FROM cargo_vessels WHERE guild_id = ? AND owner_user_id = ?")
        .all(guildId, userId);
    },
    patchVessel(
      guildId: string,
      vesselId: string,
      actor: Actor,
      expectedRevision: number,
      patch: Partial<{ name: string; propulsion: Propulsion; auxiliaryEngine: boolean; registrationStatus: "registered" | "pending" | "unregistered"; navigationAids: boolean }>,
    ) {
      return withImmediate(sqlite, () => {
        requireAccess(sqlite, guildId);
        const row = sqlite.prepare("SELECT * FROM cargo_vessels WHERE guild_id = ? AND id = ? AND owner_user_id = ?").get(guildId, vesselId, actor.userId) as
          | {
              name: string;
              propulsion: Propulsion;
              auxiliary_engine: number;
              registration_status: "registered" | "pending" | "unregistered";
              navigation_aids: number;
              revision: number;
            }
          | undefined;
        if (!row) throw new AppError("NOT_FOUND", "That ship is not in this server.", 404);
        if (row.revision !== expectedRevision) throw new AppError("STALE", "That ship changed. Reload and try again.", 409);
        sqlite
          .prepare(
            "UPDATE cargo_vessels SET name = ?, propulsion = ?, auxiliary_engine = ?, registration_status = ?, navigation_aids = ?, revision = revision + 1 WHERE guild_id = ? AND id = ? AND revision = ?",
          )
          .run(
            patch.name ?? row.name,
            patch.propulsion ?? row.propulsion,
            (patch.auxiliaryEngine ?? row.auxiliary_engine === 1) ? 1 : 0,
            patch.registrationStatus ?? row.registration_status,
            (patch.navigationAids ?? row.navigation_aids === 1) ? 1 : 0,
            guildId,
            vesselId,
            expectedRevision,
          );
        return { id: vesselId };
      });
    },
    archiveVessel(guildId: string, vesselId: string, actor: Actor, expectedRevision: number) {
      return withImmediate(sqlite, () => {
        requireAccess(sqlite, guildId);
        const row = sqlite.prepare("SELECT revision FROM cargo_vessels WHERE guild_id = ? AND id = ? AND owner_user_id = ?").get(guildId, vesselId, actor.userId) as
          | { revision: number }
          | undefined;
        if (!row) throw new AppError("NOT_FOUND", "That ship is not in this server.", 404);
        if (row.revision !== expectedRevision) throw new AppError("STALE", "That ship changed. Reload and try again.", 409);
        sqlite.prepare("UPDATE cargo_vessels SET archived = 1, revision = revision + 1 WHERE guild_id = ? AND id = ? AND revision = ?").run(guildId, vesselId, expectedRevision);
        return { id: vesselId };
      });
    },
  };
}

export type CargoRunsDomain = ReturnType<typeof createCargoRuns>;
