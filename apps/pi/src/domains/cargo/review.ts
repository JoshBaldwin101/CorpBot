import { existsSync } from "node:fs";
import { MAX_MONEY, hasCargoReviewerAccess, isClosedState, isOverdue } from "@corpbot/shared";
import type { SqliteDatabase } from "../../db/connection.js";
import { withImmediate } from "../../db/tx.js";
import { AppError } from "../../errors.js";
import { newId, payloadHash } from "../../ids.js";
import { accountBalance, postBalanced } from "../ledger.js";
import { walletId, type UniverseDomain } from "../universe.js";
import { renderCargoAnnouncement } from "../../cargo/announcement.js";
import { enqueueCargoPost } from "../../cargo/outbox.js";
import { cargoForumContent } from "../../cargo/voyage-marker.js";
import { requireAccess } from "./access.js";
import type { AttendanceDomain } from "./attendance.js";
import { createEvidenceRequest, openRequest, updateEvidenceRequest } from "./evidence-requests.js";
import { listFindings, raiseFinding, resolveFinding } from "./findings.js";
import type { Actor, CargoRunsDomain, RunRow } from "./runs.js";

function requireReviewer(actor: Actor, row: RunRow): void {
  if (actor.capabilities === "unavailable") throw new AppError("UNAVAILABLE", "CorpBot can't reach Discord right now.", 503);
  if (actor.capabilities === "absent") throw new AppError("FORBIDDEN", "You are not in this server.", 403);
  if (row.owner_user_id === actor.userId) throw new AppError("FORBIDDEN", "You cannot review your own voyage.", 403);
  if (!hasCargoReviewerAccess(actor.capabilities)) throw new AppError("FORBIDDEN", "A cargo reviewer has to do that.", 403);
}

function requireReverser(actor: Actor, row: RunRow): void {
  if (actor.capabilities === "unavailable") throw new AppError("UNAVAILABLE", "CorpBot can't reach Discord right now.", 503);
  if (actor.capabilities === "absent") throw new AppError("FORBIDDEN", "You are not in this server.", 403);
  if (row.owner_user_id === actor.userId) throw new AppError("FORBIDDEN", "You cannot reverse your own voyage.", 403);
  if (!actor.capabilities.owner && !actor.capabilities.administrator) {
    throw new AppError("FORBIDDEN", "The server owner or an Administrator has to reverse a payment.", 403);
  }
}

export function createCargoReview(
  sqlite: SqliteDatabase,
  universe: UniverseDomain,
  runs: CargoRunsDomain,
  attendance: AttendanceDomain,
  notifications: { create: (input: import("../../notifications/service.js").CreateNotification) => unknown },
) {
  function guildPresent(guildId: string): void {
    const guild = universe.getGuild(guildId);
    if (!guild || guild.status === "removed") throw new AppError("UNAVAILABLE", "CorpBot is not in this server.", 503);
  }

  function originalPayoutAmount(guildId: string, row: RunRow): number {
    if (!row.payout_tx_id) throw new AppError("INVALID", "That voyage has no payment to reverse.", 422);
    const entry = sqlite
      .prepare("SELECT delta FROM ledger_entries WHERE guild_id = ? AND transaction_id = ? AND account_id = ?")
      .get(guildId, row.payout_tx_id, walletId(row.owner_user_id)) as { delta: number } | undefined;
    if (!entry || entry.delta < 1) throw new AppError("INVALID", "That voyage has no payment to reverse.", 422);
    return entry.delta;
  }

  function assertDismissAllowed(guildId: string, runId: string, findingId: string): void {
    const finding = listFindings(sqlite, guildId, runId).find((row) => row.id === findingId);
    if (!finding) throw new AppError("NOT_FOUND", "That finding is not in this server.", 404);
    if (finding.rule_id === "calculator_missing" && !runs.calculatorReadable(guildId, runId)) {
      throw new AppError("INVALID", "Add a readable calculator photo first.", 422);
    }
  }

  return {
    raise(guildId: string, runId: string, actor: Actor, expectedVersion: number, ruleId: string, note: string | null, requestId?: string) {
      return withImmediate(sqlite, () => {
        if (requestId) {
          const replayed = runs.replay(guildId, "finding", runId, actor.userId, requestId, { expectedVersion, ruleId, note });
          if (replayed) return runs.reviewerView(runs.load(guildId, runId));
        }
        requireAccess(sqlite, guildId);
        const row = runs.load(guildId, runId);
        requireReviewer(actor, row);
        runs.requireMutable(row);
        runs.requireVersion(row, expectedVersion);
        raiseFinding(sqlite, { guildId, runId, ruleId, source: "reviewer", internalNote: note });
        runs.bump(guildId, runId, false);
        runs.event(guildId, runId, actor.userId, "finding", "reviewer", { ruleId });
        if (requestId) runs.ack(guildId, "finding", runs.load(guildId, runId), actor.userId, requestId, {}, { expectedVersion, ruleId, note });
        return runs.reviewerView(runs.load(guildId, runId));
      });
    },
    resolveFinding(
      guildId: string,
      runId: string,
      findingId: string,
      actor: Actor,
      expectedVersion: number,
      action: "confirm" | "except" | "dismiss" | "reopen",
      reason: string,
      requestId?: string,
    ) {
      return withImmediate(sqlite, () => {
        if (requestId) {
          const replayed = runs.replay(guildId, action, runId, actor.userId, requestId, { findingId, expectedVersion, reason });
          if (replayed) return runs.reviewerView(runs.load(guildId, runId));
        }
        requireAccess(sqlite, guildId);
        const row = runs.load(guildId, runId);
        requireReviewer(actor, row);
        runs.requireMutable(row);
        runs.requireVersion(row, expectedVersion);
        const resolvedFindingId = runs.materializePresentedFinding(guildId, runId, findingId);
        if (action === "dismiss") assertDismissAllowed(guildId, runId, resolvedFindingId);
        const finding = resolveFinding(sqlite, {
          guildId,
          findingId: resolvedFindingId,
          actorUserId: actor.userId,
          action,
          reason,
          valuesHash: action === "dismiss" ? runs.ruleInputHash(guildId, runId, listFindings(sqlite, guildId, runId).find((item) => item.id === resolvedFindingId)?.rule_id ?? "") : null,
        });
        if (finding.run_id !== runId) throw new AppError("NOT_FOUND", "That finding is not in this server.", 404);
        runs.bump(guildId, runId, false);
        runs.refreshDerived(guildId, runId);
        runs.event(guildId, runId, actor.userId, action, "reviewer", { findingId, ...(reason.trim() ? { reason: reason.trim() } : {}) });
        if (requestId) runs.ack(guildId, action, runs.load(guildId, runId), actor.userId, requestId, {}, { findingId, expectedVersion, reason });
        return runs.reviewerView(runs.load(guildId, runId));
      });
    },
    ask(guildId: string, runId: string, actor: Actor, expectedVersion: number, question: string, requestId?: string) {
      return withImmediate(sqlite, () => {
        if (requestId) {
          const replayed = runs.replay(guildId, "ask", runId, actor.userId, requestId, { expectedVersion, question });
          if (replayed) return runs.reviewerView(runs.load(guildId, runId));
        }
        requireAccess(sqlite, guildId);
        const row = runs.load(guildId, runId);
        requireReviewer(actor, row);
        runs.requireMutable(row);
        runs.requireVersion(row, expectedVersion);
        createEvidenceRequest(sqlite, { guildId, runId, actorUserId: actor.userId, question });
        runs.bump(guildId, runId, false);
        runs.event(guildId, runId, actor.userId, "ask", "reviewer", { text: "Evidence requested", reason: question.trim() });
        notifications.create({
          guildId,
          recipientUserId: row.owner_user_id,
          kind: "cargo_request",
          interactive: false,
          title: "Evidence requested",
          summary: `A reviewer asked for more evidence on cargo run #${row.number}.`,
          icon: "info",
          payload: { details: [{ label: "Voyage", type: "text", value: String(row.number), voyageId: runId }] },
          subjectType: "cargo_run",
          subjectId: runId,
          dedupeKey: `cargo-request:${runId}:${row.version}`,
        });
        if (requestId) runs.ack(guildId, "ask", runs.load(guildId, runId), actor.userId, requestId, {}, { expectedVersion, question });
        return runs.reviewerView(runs.load(guildId, runId));
      });
    },
    requestAction(
      guildId: string,
      runId: string,
      requestIdValue: string,
      actor: Actor,
      expectedVersion: number,
      action: "clarify" | "resolve" | "withdraw",
      message?: string,
      requestId?: string,
    ) {
      return withImmediate(sqlite, () => {
        if (requestId) {
          const replayed = runs.replay(guildId, action, runId, actor.userId, requestId, { requestIdValue, expectedVersion, message });
          if (replayed) return runs.reviewerView(runs.load(guildId, runId));
        }
        requireAccess(sqlite, guildId);
        const row = runs.load(guildId, runId);
        requireReviewer(actor, row);
        runs.requireMutable(row);
        runs.requireVersion(row, expectedVersion);
        updateEvidenceRequest(sqlite, { guildId, runId, requestId: requestIdValue, actorUserId: actor.userId, action, message });
        runs.bump(guildId, runId, false);
        runs.event(guildId, runId, actor.userId, action, "reviewer", {
          text: action === "clarify" ? "More evidence needed" : action === "withdraw" ? "Evidence request withdrawn" : "Evidence request resolved",
          ...(message?.trim() ? { reason: message.trim() } : {}),
        });
        if (action === "clarify" || action === "withdraw") {
          notifications.create({
            guildId,
            recipientUserId: row.owner_user_id,
            kind: "cargo_request",
            interactive: false,
            title: action === "clarify" ? "More evidence needed" : "Evidence request withdrawn",
            summary:
              action === "clarify"
                ? `A reviewer asked for clarification on cargo run #${row.number}.`
                : `A reviewer withdrew the evidence request on cargo run #${row.number}.`,
            icon: "info",
            payload: { details: [{ label: "Voyage", type: "text", value: String(row.number), voyageId: runId }] },
            subjectType: "cargo_run",
            subjectId: runId,
            dedupeKey: `cargo-${action}:${runId}:${row.version}`,
          });
        }
        if (requestId) runs.ack(guildId, action, runs.load(guildId, runId), actor.userId, requestId, {}, { requestIdValue, expectedVersion, message });
        return runs.reviewerView(runs.load(guildId, runId));
      });
    },
    correct(
      guildId: string,
      runId: string,
      actor: Actor,
      expectedVersion: number,
      patch: {
        travelledMetres?: number | null;
        directMetres?: number | null;
        maxSpeedHundredths?: number | null;
        outcome?: RunRow["outcome"];
        departure?: RunRow["departure"];
        lines?: { type: string; loaded: number | null; delivered: number | null; lost: number | null }[];
      },
      requestId?: string,
    ) {
      return withImmediate(sqlite, () => {
        if (requestId) {
          const replayed = runs.replay(guildId, "correct", runId, actor.userId, requestId, { expectedVersion, patch });
          if (replayed) return runs.reviewerView(runs.load(guildId, runId));
        }
        requireAccess(sqlite, guildId);
        const row = runs.load(guildId, runId);
        requireReviewer(actor, row);
        runs.requireMutable(row);
        runs.requireVersion(row, expectedVersion);
        const applied: typeof patch = {};
        if (patch.travelledMetres !== undefined && patch.travelledMetres !== row.travelled_metres) {
          sqlite.prepare("UPDATE cargo_runs SET travelled_metres = ? WHERE guild_id = ? AND id = ?").run(patch.travelledMetres, guildId, runId);
          applied.travelledMetres = patch.travelledMetres;
        }
        if (patch.directMetres !== undefined && patch.directMetres !== row.direct_metres) {
          sqlite.prepare("UPDATE cargo_runs SET direct_metres = ? WHERE guild_id = ? AND id = ?").run(patch.directMetres, guildId, runId);
          applied.directMetres = patch.directMetres;
        }
        if (patch.maxSpeedHundredths !== undefined && patch.maxSpeedHundredths !== row.max_speed_hundredths) {
          sqlite.prepare("UPDATE cargo_runs SET max_speed_hundredths = ? WHERE guild_id = ? AND id = ?").run(patch.maxSpeedHundredths, guildId, runId);
          applied.maxSpeedHundredths = patch.maxSpeedHundredths;
        }
        if (patch.outcome !== undefined && patch.outcome !== row.outcome) {
          sqlite.prepare("UPDATE cargo_runs SET outcome = ? WHERE guild_id = ? AND id = ?").run(patch.outcome, guildId, runId);
          applied.outcome = patch.outcome;
        }
        if (patch.departure !== undefined && patch.departure !== row.departure) {
          sqlite.prepare("UPDATE cargo_runs SET departure = ?, departure_source = 'reviewer' WHERE guild_id = ? AND id = ?").run(patch.departure, guildId, runId);
          applied.departure = patch.departure;
        }
        if (patch.lines) {
          const existing = new Map(runs.lines(guildId, runId).map((line) => [line.type, line]));
          const changedLines: NonNullable<typeof patch.lines> = [];
          for (const line of patch.lines) {
            const previous = existing.get(line.type as never);
            let loaded = line.loaded;
            const delivered = line.delivered;
            let lost = line.lost;
            if (delivered !== null && lost !== null) loaded = delivered + lost;
            else if (delivered !== null && (previous?.lost ?? 0) === 0) {
              loaded = delivered;
              lost = 0;
            } else if (loaded !== null && delivered !== null) lost = loaded - delivered;
            if (loaded !== null && delivered !== null && lost !== null && loaded !== delivered + lost) {
              throw new AppError("INVALID", "Loaded, delivered and lost quantities must agree.", 422);
            }
            if (previous && previous.loaded === loaded && previous.delivered === delivered && previous.lost === lost) continue;
            sqlite
              .prepare("UPDATE cargo_lines SET loaded = ?, delivered = ?, lost = ? WHERE guild_id = ? AND run_id = ? AND cargo_type = ?")
              .run(loaded, delivered, lost, guildId, runId, line.type);
            changedLines.push({ type: line.type, loaded, delivered, lost });
          }
          if (changedLines.length > 0) applied.lines = changedLines;
        }
        if (Object.keys(applied).length === 0) {
          if (requestId) runs.ack(guildId, "correct", runs.load(guildId, runId), actor.userId, requestId, {}, { expectedVersion, patch });
          return runs.reviewerView(runs.load(guildId, runId));
        }
        const stamp = runs.now();
        const mark = sqlite.prepare(
          `INSERT INTO cargo_readings (guild_id, id, run_id, field, value, source, evidence_id, uncertain, actor_user_id, created_at)
           VALUES (?, ?, ?, ?, ?, 'reviewer', NULL, 0, ?, ?)`,
        );
        if (applied.travelledMetres !== undefined) mark.run(guildId, newId("rd"), runId, "travelledKm", applied.travelledMetres === null ? null : String(applied.travelledMetres / 1000), actor.userId, stamp);
        if (applied.directMetres !== undefined) mark.run(guildId, newId("rd"), runId, "directKm", applied.directMetres === null ? null : String(applied.directMetres / 1000), actor.userId, stamp);
        if (applied.maxSpeedHundredths !== undefined) mark.run(guildId, newId("rd"), runId, "maxSpeedKn", applied.maxSpeedHundredths === null ? null : String(applied.maxSpeedHundredths / 100), actor.userId, stamp);
        if (applied.lines) {
          for (const line of applied.lines) {
            mark.run(guildId, newId("rd"), runId, `cargoAmount:${line.type}`, line.delivered == null ? null : String(line.delivered), actor.userId, stamp);
          }
        }
        runs.bump(guildId, runId, true);
        runs.refreshDerived(guildId, runId);
        runs.event(guildId, runId, actor.userId, "correct", "reviewer", applied);
        if (requestId) runs.ack(guildId, "correct", runs.load(guildId, runId), actor.userId, requestId, {}, { expectedVersion, patch });
        return runs.reviewerView(runs.load(guildId, runId));
      });
    },
    distanceBonus(guildId: string, runId: string, actor: Actor, expectedVersion: number, remove: boolean, reason: string, requestId?: string) {
      return withImmediate(sqlite, () => {
        if (requestId) {
          const replayed = runs.replay(guildId, "distance-bonus", runId, actor.userId, requestId, { expectedVersion, remove, reason });
          if (replayed) return runs.reviewerView(runs.load(guildId, runId));
        }
        requireAccess(sqlite, guildId);
        const row = runs.load(guildId, runId);
        requireReviewer(actor, row);
        runs.requireMutable(row);
        runs.requireVersion(row, expectedVersion);
        if (!reason.trim()) throw new AppError("INVALID", "A reason is required.", 422);
        sqlite
          .prepare("UPDATE cargo_runs SET distance_bonus_removed = ?, distance_bonus_reason = ? WHERE guild_id = ? AND id = ?")
          .run(remove ? 1 : 0, reason.trim(), guildId, runId);
        runs.bump(guildId, runId, false);
        runs.refreshDerived(guildId, runId);
        runs.event(guildId, runId, actor.userId, remove ? "distance_bonus_removed" : "distance_bonus_restored", "reviewer", { reason });
        if (requestId) runs.ack(guildId, "distance-bonus", runs.load(guildId, runId), actor.userId, requestId, {}, { expectedVersion, remove, reason });
        return runs.reviewerView(runs.load(guildId, runId));
      });
    },
    verifyAttendance(guildId: string, runId: string, actor: Actor, expectedVersion: number, how: string, requestId?: string) {
      return withImmediate(sqlite, () => {
        if (requestId) {
          const replayed = runs.replay(guildId, "verify-attendance", runId, actor.userId, requestId, { expectedVersion, how });
          if (replayed) return runs.reviewerView(runs.load(guildId, runId));
        }
        requireAccess(sqlite, guildId);
        const row = runs.load(guildId, runId);
        requireReviewer(actor, row);
        runs.requireMutable(row);
        runs.requireVersion(row, expectedVersion);
        if (!how.trim()) throw new AppError("INVALID", "Say how attendance was verified.", 422);
        sqlite
          .prepare("UPDATE cargo_runs SET attendance_verified_by = ?, attendance_verified_at = ?, attendance_verified_how = NULL WHERE guild_id = ? AND id = ?")
          .run(actor.userId, runs.now(), guildId, runId);
        attendance.addNote(guildId, runId, actor.userId, "verification", how.trim());
        runs.bump(guildId, runId, false);
        if (requestId) runs.ack(guildId, "verify-attendance", runs.load(guildId, runId), actor.userId, requestId, {}, { expectedVersion, how });
        return runs.reviewerView(runs.load(guildId, runId));
      });
    },
    async verifyCalculator(
      guildId: string,
      runId: string,
      actor: Actor,
      expectedVersion: number,
      input: {
        evidenceId: string;
        travelledMetres?: number;
        directMetres?: number;
        maxSpeedHundredths?: number;
      },
      requestId?: string,
    ) {
      const unchecked = sqlite
        .prepare(
          "SELECT 1 AS ok FROM cargo_evidence WHERE guild_id = ? AND run_id = ? AND category = 'distance_calculator' AND removed = 0 AND reviewer_only = 0 AND decoded_ok IS NULL",
        )
        .get(guildId, runId);
      if (unchecked) await runs.validateCalculator?.(guildId, runId);
      return withImmediate(sqlite, () => {
        if (requestId) {
          const replayed = runs.replay(guildId, "verify-calculator", runId, actor.userId, requestId, { expectedVersion, ...input });
          if (replayed) return runs.reviewerView(runs.load(guildId, runId));
        }
        requireAccess(sqlite, guildId);
        const row = runs.load(guildId, runId);
        requireReviewer(actor, row);
        runs.requireMutable(row);
        runs.requireVersion(row, expectedVersion);
        const eligible = runs.eligibleCalculator(guildId, runId);
        if (!eligible) throw new AppError("INVALID", "A readable calculator screenshot is required before verification.", 422);
        if (eligible.id !== input.evidenceId) throw new AppError("STALE", "This voyage changed. Reload and try again.", 409, { version: row.version });
        const photo = sqlite
          .prepare("SELECT path, decoded_ok, removed, category, reviewer_only FROM cargo_evidence WHERE guild_id = ? AND run_id = ? AND id = ?")
          .get(guildId, runId, input.evidenceId) as
          | { path: string; decoded_ok: number | null; removed: number; category: string; reviewer_only: number }
          | undefined;
        if (!photo || photo.removed === 1 || photo.reviewer_only === 1 || photo.category !== "distance_calculator") {
          throw new AppError("INVALID", "That calculator screenshot is not available for verification.", 422);
        }
        if (!existsSync(photo.path)) throw new AppError("INVALID", "That calculator screenshot is not available for verification.", 422);
        if (photo.decoded_ok !== 1) throw new AppError("INVALID", "That calculator screenshot cannot be verified.", 422);
        const applied: { travelledMetres?: number; directMetres?: number; maxSpeedHundredths?: number } = {};
        if (input.travelledMetres !== undefined && input.travelledMetres !== row.travelled_metres) {
          sqlite.prepare("UPDATE cargo_runs SET travelled_metres = ? WHERE guild_id = ? AND id = ?").run(input.travelledMetres, guildId, runId);
          applied.travelledMetres = input.travelledMetres;
        }
        if (input.directMetres !== undefined && input.directMetres !== row.direct_metres) {
          sqlite.prepare("UPDATE cargo_runs SET direct_metres = ? WHERE guild_id = ? AND id = ?").run(input.directMetres, guildId, runId);
          applied.directMetres = input.directMetres;
        }
        if (input.maxSpeedHundredths !== undefined && input.maxSpeedHundredths !== row.max_speed_hundredths) {
          sqlite.prepare("UPDATE cargo_runs SET max_speed_hundredths = ? WHERE guild_id = ? AND id = ?").run(input.maxSpeedHundredths, guildId, runId);
          applied.maxSpeedHundredths = input.maxSpeedHundredths;
        }
        const current = runs.load(guildId, runId);
        if (current.travelled_metres === null || current.max_speed_hundredths === null) {
          throw new AppError("INVALID", "Enter the calculator readings before verifying them.", 422);
        }
        const stamp = runs.now();
        const mark = sqlite.prepare(
          `INSERT INTO cargo_readings (guild_id, id, run_id, field, value, source, evidence_id, uncertain, actor_user_id, created_at)
           VALUES (?, ?, ?, ?, ?, 'reviewer', ?, 0, ?, ?)`,
        );
        if (applied.travelledMetres !== undefined) mark.run(guildId, newId("rd"), runId, "travelledKm", String(applied.travelledMetres / 1000), input.evidenceId, actor.userId, stamp);
        if (applied.directMetres !== undefined) mark.run(guildId, newId("rd"), runId, "directKm", String(applied.directMetres / 1000), input.evidenceId, actor.userId, stamp);
        if (applied.maxSpeedHundredths !== undefined) mark.run(guildId, newId("rd"), runId, "maxSpeedKn", String(applied.maxSpeedHundredths / 100), input.evidenceId, actor.userId, stamp);
        const verificationId = newId("cv");
        sqlite
          .prepare(
            `INSERT INTO cargo_calculator_verifications (guild_id, id, run_id, evidence_id, source_hash, actor_user_id, readings_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            guildId,
            verificationId,
            runId,
            eligible.id,
            eligible.sourceHash,
            actor.userId,
            JSON.stringify({
              travelledMetres: current.travelled_metres,
              directMetres: current.direct_metres,
              maxSpeedHundredths: current.max_speed_hundredths,
            }),
            stamp,
          );
        runs.bump(guildId, runId, Object.keys(applied).length > 0);
        runs.refreshDerived(guildId, runId);
        runs.event(guildId, runId, actor.userId, "verify-calculator", "reviewer", {
          evidenceId: eligible.id,
          verificationId,
          ...applied,
        });
        if (requestId) runs.ack(guildId, "verify-calculator", runs.load(guildId, runId), actor.userId, requestId, {}, { expectedVersion, ...input });
        return runs.reviewerView(runs.load(guildId, runId));
      });
    },
    note(guildId: string, runId: string, actor: Actor, expectedVersion: number, text: string, requestId?: string) {
      return withImmediate(sqlite, () => {
        if (requestId) {
          const replayed = runs.replay(guildId, "note", runId, actor.userId, requestId, { expectedVersion, text });
          if (replayed) return replayed;
        }
        requireAccess(sqlite, guildId);
        const row = runs.load(guildId, runId);
        requireReviewer(actor, row);
        runs.requireMutable(row);
        runs.requireVersion(row, expectedVersion);
        if (!text.trim()) throw new AppError("INVALID", "Write a note.", 422);
        attendance.addNote(guildId, runId, actor.userId, "claim", text.trim());
        runs.event(guildId, runId, actor.userId, "note", "internal", { noted: true });
        if (requestId) return runs.ack(guildId, "note", runs.load(guildId, runId), actor.userId, requestId, {}, { expectedVersion, text });
        return { ok: true };
      });
    },
    async approve(guildId: string, runId: string, actor: Actor, requestId: string, expectedVersion: number, quoteHash: string) {
      const replayed = runs.replay(guildId, "approve", runId, actor.userId, requestId, { expectedVersion, quoteHash });
      if (replayed) return replayed;
      requireReviewer(actor, runs.load(guildId, runId));
      const validated = (await runs.validateCalculator?.(guildId, runId)) as { id: string; sourceHash: string } | null | undefined;
      const current = runs.load(guildId, runId);
      if (current.state === "submitted" && current.outcome === "delivered" && (!runs.calculatorReadable(guildId, runId) || runs.calculatorNeedsManualVerification(guildId, runId))) {
        withImmediate(sqlite, () => {
          requireAccess(sqlite, guildId);
          runs.refreshDerived(guildId, runId);
        });
        throw new AppError("NOT_PAYABLE", "That voyage cannot be paid.", 409);
      }
      return withImmediate(sqlite, () => {
        const again = runs.replay(guildId, "approve", runId, actor.userId, requestId, { expectedVersion, quoteHash });
        if (again) return again;
        requireAccess(sqlite, guildId);
        guildPresent(guildId);
        const row = runs.refreshDerived(guildId, runId);
        requireReviewer(actor, row);
        if (row.state !== "submitted") {
          if (row.state === "paid" || row.state === "reversed") {
            throw new AppError("ALREADY_DECIDED", "That voyage was already decided.", 409, { state: row.state, amount: row.payout });
          }
          throw new AppError("NOT_PAYABLE", "That voyage cannot be paid.", 409);
        }
        runs.requireVersion(row, expectedVersion);
        if (runs.calculatorNeedsManualVerification(guildId, runId)) throw new AppError("NOT_PAYABLE", "That voyage cannot be paid.", 409);
        if (runs.placement(row) !== "review") throw new AppError("NOT_PAYABLE", "That voyage cannot be paid.", 409);
        if (openRequest(sqlite, guildId, runId)) throw new AppError("NOT_PAYABLE", "That voyage cannot be paid.", 409);
        if (runs.quoteHash(row) !== quoteHash) throw new AppError("STALE", "This voyage changed. Reload and try again.", 409, { version: row.version });
        const latest = runs.eligibleCalculator(guildId, runId);
        if (!validated || !latest || latest.id !== validated.id || latest.sourceHash !== validated.sourceHash) {
          throw new AppError("STALE", "This voyage changed. Reload and try again.", 409, { version: row.version });
        }
        const amount = row.payout ?? 0;
        if (!Number.isSafeInteger(amount) || amount < 1 || amount > MAX_MONEY) throw new AppError("NOT_PAYABLE", "That voyage cannot be paid.", 409);
        universe.ensureMembershipUnlocked(guildId, row.owner_user_id);
        const wallet = accountBalance(sqlite, guildId, walletId(row.owner_user_id));
        const issued = accountBalance(sqlite, guildId, "sys_issue");
        if (wallet + amount > MAX_MONEY || issued - amount < -MAX_MONEY) {
          throw new AppError("LEDGER_LIMIT", "That payment cannot be recorded.", 409);
        }
        const posted = postBalanced(sqlite, {
          guildId,
          idempotencyKey: `cargo-payout:${runId}`,
          payloadHash: payloadHash({ op: "cargo_payout", runId, amount: String(amount) }),
          actorUserId: actor.userId,
          operationType: "cargo_payout",
          context: { runId, number: row.number, amount: String(amount) },
          entries: [
            { accountId: walletId(row.owner_user_id), delta: amount },
            { accountId: "sys_issue", delta: -amount },
          ],
          result: { runId, amount },
        });
        const updated = sqlite
          .prepare(
            "UPDATE cargo_runs SET state = 'paid', payout_tx_id = ?, closed_at = ?, version = version + 1, edit_version = edit_version + 1 WHERE guild_id = ? AND id = ? AND state = 'submitted' AND version = ?",
          )
          .run(String(posted.transactionId), runs.now(), guildId, runId, row.version);
        if (updated.changes !== 1) throw new AppError("STALE", "This voyage changed. Reload and try again.", 409);
        const summary = attendance.summary(guildId, runId, runs.now()).row.text;
        sqlite.prepare("UPDATE cargo_runs SET attendance_json = ? WHERE guild_id = ? AND id = ?").run(JSON.stringify({ summary, ...attendance.totals(guildId, runId, runs.now()) }), guildId, runId);
        runs.closeRun(runs.load(guildId, runId), "paid", actor.userId, "approve");
        sqlite.prepare("UPDATE cargo_runs SET state = 'paid', payout_tx_id = ?, closed_at = COALESCE(closed_at, ?) WHERE guild_id = ? AND id = ?").run(String(posted.transactionId), runs.now(), guildId, runId);
        notifications.create({
          guildId,
          recipientUserId: row.owner_user_id,
          kind: "cargo_update",
          interactive: false,
          title: "Cargo payment",
          summary: `Cargo run #${row.number} was paid.`,
          icon: "check",
          payload: { details: [{ label: "Voyage", type: "text", value: String(row.number), voyageId: runId }] },
          subjectType: "cargo_run",
          subjectId: runId,
          dedupeKey: `cargo-paid:${runId}`,
        });
        enqueueForumOutcome(guildId, runId, row.number, "paid");
        return runs.ack(guildId, "approve", runs.load(guildId, runId), actor.userId, requestId, { amount, transactionId: posted.transactionId }, { expectedVersion, quoteHash });
      });
    },
    deny(guildId: string, runId: string, actor: Actor, requestId: string, expectedVersion: number, reason: string) {
      return decide(guildId, runId, actor, requestId, expectedVersion, "deny", "denied", reason);
    },
    recordLoss(guildId: string, runId: string, actor: Actor, requestId: string, expectedVersion: number, reason: string) {
      return decide(guildId, runId, actor, requestId, expectedVersion, "record-loss", "loss_recorded", reason);
    },
    close(guildId: string, runId: string, actor: Actor, requestId: string, expectedVersion: number, reason: string) {
      return decide(guildId, runId, actor, requestId, expectedVersion, "close", "cancelled", reason);
    },
    reversalPreview(guildId: string, runId: string, actor: Actor) {
      const row = runs.load(guildId, runId);
      requireReverser(actor, row);
      if (row.state !== "paid" || !row.payout_tx_id) throw new AppError("INVALID", "That voyage has no payment to reverse.", 422);
      const amount = originalPayoutAmount(guildId, row);
      const balance = accountBalance(sqlite, guildId, walletId(row.owner_user_id));
      return { recipientUserId: row.owner_user_id, amount, balance, resultingBalance: balance - amount, payoutTxId: row.payout_tx_id };
    },
    reverse(guildId: string, runId: string, actor: Actor, requestId: string, expectedVersion: number, shownBalance: number, reason: string) {
      const replayed = runs.replay(guildId, "reverse", runId, actor.userId, requestId, { expectedVersion, shownBalance, reason });
      if (replayed) return replayed;
      requireReverser(actor, runs.load(guildId, runId));
      return withImmediate(sqlite, () => {
        const again = runs.replay(guildId, "reverse", runId, actor.userId, requestId, { expectedVersion, shownBalance, reason });
        if (again) return again;
        requireAccess(sqlite, guildId);
        guildPresent(guildId);
        const row = runs.load(guildId, runId);
        requireReverser(actor, row);
        runs.requireVersion(row, expectedVersion);
        if (row.state !== "paid" || !row.payout_tx_id) throw new AppError("INVALID", "That voyage has no payment to reverse.", 422);
        if (!reason.trim()) throw new AppError("INVALID", "A reason is required.", 422);
        const amount = originalPayoutAmount(guildId, row);
        const balance = accountBalance(sqlite, guildId, walletId(row.owner_user_id));
        if (balance !== shownBalance) {
          throw new AppError("STALE", "The balance changed. Check the new numbers.", 409, { balance, amount, resultingBalance: balance - amount });
        }
        if (balance < amount) {
          throw new AppError("INSUFFICIENT_FUNDS", `This player has ${balance} $MH. The full ${amount} $MH is needed.`, 409);
        }
        const posted = postBalanced(sqlite, {
          guildId,
          idempotencyKey: `cargo-reversal:${runId}`,
          payloadHash: payloadHash({ op: "cargo_reversal", runId, amount: String(amount) }),
          actorUserId: actor.userId,
          operationType: "cargo_reversal",
          context: { runId, number: row.number, amount: String(amount), original: row.payout_tx_id, reason },
          entries: [
            { accountId: walletId(row.owner_user_id), delta: -amount },
            { accountId: "sys_issue", delta: amount },
          ],
          result: { runId, amount },
        });
        const updated = sqlite
          .prepare(
            "UPDATE cargo_runs SET state = 'reversed', reversal_tx_id = ?, version = version + 1, edit_version = edit_version + 1 WHERE guild_id = ? AND id = ? AND state = 'paid' AND version = ?",
          )
          .run(String(posted.transactionId), guildId, runId, row.version);
        if (updated.changes !== 1) throw new AppError("STALE", "This voyage changed. Reload and try again.", 409);
        notifications.create({
          guildId,
          recipientUserId: row.owner_user_id,
          kind: "cargo_update",
          interactive: false,
          title: "Cargo payment reversed",
          summary: `Cargo run #${row.number} was reversed. ${amount} $MH was taken back.`,
          icon: "undo",
          payload: {
            body: reason,
            details: [{ label: "Voyage", type: "text", value: String(row.number), voyageId: runId }],
          },
          subjectType: "cargo_run",
          subjectId: runId,
          dedupeKey: `cargo-reversed:${runId}`,
        });
        runs.event(guildId, runId, actor.userId, "reverse", "player", { text: "Payment reversed", reason });
        enqueueAnnouncementEdit(guildId, runId);
        return runs.ack(guildId, "reverse", runs.load(guildId, runId), actor.userId, requestId, { amount, transactionId: posted.transactionId }, { expectedVersion, shownBalance, reason });
      });
    },
  };

  function decide(
    guildId: string,
    runId: string,
    actor: Actor,
    requestId: string,
    expectedVersion: number,
    action: string,
    state: "denied" | "loss_recorded" | "cancelled",
    reason: string,
  ) {
    const replayed = runs.replay(guildId, action, runId, actor.userId, requestId, { expectedVersion, reason });
    if (replayed) return replayed;
    return withImmediate(sqlite, () => {
      const again = runs.replay(guildId, action, runId, actor.userId, requestId, { expectedVersion, reason });
      if (again) return again;
      requireAccess(sqlite, guildId);
      const row = runs.load(guildId, runId);
      requireReviewer(actor, row);
      runs.requireVersion(row, expectedVersion);
      if (isClosedState(row.state)) throw new AppError("ALREADY_DECIDED", "That voyage was already decided.", 409, { state: row.state, amount: row.payout });
      if (!reason.trim()) throw new AppError("INVALID", "A reason is required.", 422);
      const findings = listFindings(sqlite, guildId, runId);
      const confirmedBlocking = findings.some((finding) => finding.status === "confirmed" && finding.class === "blocking");
      const confirmedSunk = findings.some((finding) => finding.rule_id === "deemed_sunk" && finding.status === "confirmed");
      const overdue = isOverdue(row.started_at, runs.now(), Boolean(row.submitted_at));
      if (action === "deny") {
        if (row.state !== "submitted" && !confirmedBlocking) throw new AppError("INVALID", "That voyage cannot be denied yet.", 422);
      } else if (action === "record-loss") {
        const lossOutcome = row.outcome === "sunk" || row.outcome === "abandoned" || row.outcome === "cargo_lost";
        if (!(row.state === "submitted" && lossOutcome) && !confirmedSunk && !overdue) {
          throw new AppError("INVALID", "That voyage cannot be recorded as a loss yet.", 422);
        }
      } else if (action === "close") {
        const cancelRequest = row.state === "submitted" && row.outcome === "cancel_request";
        if (!cancelRequest && !overdue && !confirmedBlocking) throw new AppError("INVALID", "That voyage cannot be closed yet.", 422);
      }
      const closed = runs.closeRun(row, state, actor.userId, action, reason);
      notifications.create({
        guildId,
        recipientUserId: row.owner_user_id,
        kind: "cargo_update",
        interactive: false,
        title: "Cargo run update",
        summary:
          action === "deny"
            ? `Cargo run #${row.number} was denied.`
            : action === "record-loss"
              ? `Cargo run #${row.number} was recorded as a loss.`
              : `Cargo run #${row.number} was closed.`,
        icon: "info",
        payload: { body: reason, details: [{ label: "Voyage", type: "text", value: String(row.number), voyageId: runId }] },
        subjectType: "cargo_run",
        subjectId: runId,
        dedupeKey: `cargo-${action}:${runId}`,
      });
      enqueueForumOutcome(guildId, runId, row.number, state);
      return runs.ack(guildId, action, closed, actor.userId, requestId, {}, { expectedVersion, reason });
    });
  }

  function enqueueAnnouncementEdit(guildId: string, runId: string): void {
    const channelId = sqlite.prepare("SELECT announcement_channel_id FROM cargo_settings WHERE guild_id = ?").get(guildId) as
      | { announcement_channel_id: string | null }
      | undefined;
    if (!channelId?.announcement_channel_id) return;
    const row = runs.load(guildId, runId);
    const rendered = renderCargoAnnouncement(sqlite, guildId, runId);
    enqueueCargoPost(
      sqlite,
      guildId,
      runId,
      "announce_edit",
      {
        channelId: channelId.announcement_channel_id,
        content: rendered?.fingerprint ?? `#${row.number} ${row.from_port_name} to ${row.to_port_name}`,
        runId,
        editVersion: row.edit_version,
      },
      `announce_edit:${runId}:${row.edit_version}`,
    );
  }

  function enqueueForumOutcome(guildId: string, runId: string, number: number, state: string): void {
    const forumId = sqlite.prepare("SELECT forum_channel_id FROM cargo_settings WHERE guild_id = ?").get(guildId) as
      | { forum_channel_id: string | null }
      | undefined;
    if (!forumId?.forum_channel_id) return;
    enqueueCargoPost(
      sqlite,
      guildId,
      runId,
      "forum",
      {
        channelId: forumId.forum_channel_id,
        content: cargoForumContent(`Cargo run #${number} ${state.replaceAll("_", " ")}.`, runId),
        runId,
      },
      `forum:${runId}:${state}`,
    );
  }
}

export type CargoReviewDomain = ReturnType<typeof createCargoReview>;
