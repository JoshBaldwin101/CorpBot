import { canPlayerUploadEvidence, evidenceCategorySchema, hasCargoReviewerAccess, isClosedState, READING_CATEGORIES } from "@corpbot/shared";
import { existsSync } from "node:fs";
import type { SqliteDatabase } from "../../db/connection.js";
import { withImmediate } from "../../db/tx.js";
import { AppError } from "../../errors.js";
import { newId, nowIso } from "../../ids.js";
import { decodeEvidenceImage, diskAllowsUpload, prepareEvidenceImage, readEvidenceFile, removeEvidenceFiles, writeEvidenceFiles } from "../../cargo/evidence-store.js";
import { cargoImageQueue as imageQueue } from "../../cargo/image-queue.js";
import { payloadHash } from "../../ids.js";
import { readReceiptReplay, writeReceipt } from "../ledger.js";
import { ackKey } from "./hash.js";
import { requireAccess } from "./access.js";
import { openRequest } from "./evidence-requests.js";
import { listCalculatorEvidence } from "./calculator.js";
import type { Actor, CargoRunsDomain, RunRow } from "./runs.js";

function humanLocked(sqlite: SqliteDatabase, guildId: string, runId: string, field: string): boolean {
  return Boolean(
    sqlite
      .prepare("SELECT 1 AS ok FROM cargo_readings WHERE guild_id = ? AND run_id = ? AND field = ? AND source IN ('player', 'reviewer') LIMIT 1")
      .get(guildId, runId, field),
  );
}

function clearAiValues(sqlite: SqliteDatabase, guildId: string, runId: string, evidenceId: string): void {
  const fields = sqlite
    .prepare("SELECT DISTINCT field FROM cargo_readings WHERE guild_id = ? AND run_id = ? AND evidence_id = ? AND source = 'ai'")
    .all(guildId, runId, evidenceId) as { field: string }[];
  for (const { field } of fields) {
    if (humanLocked(sqlite, guildId, runId, field)) continue;
    const replacement = sqlite
      .prepare(
        `SELECT r.value, r.uncertain FROM cargo_readings r
         JOIN cargo_evidence e ON e.guild_id = r.guild_id AND e.id = r.evidence_id
         WHERE r.guild_id = ? AND r.run_id = ? AND r.field = ? AND r.source = 'ai' AND e.removed = 0 AND e.reviewer_only = 0
         ORDER BY e.created_at DESC LIMIT 1`,
      )
      .get(guildId, runId, field) as { value: string | null; uncertain: number } | undefined;
    const usable = replacement && replacement.uncertain === 0 && replacement.value != null ? Number(replacement.value) : null;
    if (field === "travelledKm") sqlite.prepare("UPDATE cargo_runs SET travelled_metres = ? WHERE guild_id = ? AND id = ?").run(usable == null ? null : Math.round(usable * 1000), guildId, runId);
    if (field === "directKm") sqlite.prepare("UPDATE cargo_runs SET direct_metres = ? WHERE guild_id = ? AND id = ?").run(usable == null ? null : Math.round(usable * 1000), guildId, runId);
    if (field === "maxSpeedKn") sqlite.prepare("UPDATE cargo_runs SET max_speed_hundredths = ? WHERE guild_id = ? AND id = ?").run(usable == null ? null : Math.round(usable * 100), guildId, runId);
    if (field === "avgSpeedKn") sqlite.prepare("UPDATE cargo_runs SET avg_speed_hundredths = ? WHERE guild_id = ? AND id = ?").run(usable == null ? null : Math.round(usable * 100), guildId, runId);
    if (field === "cargoAmount") {
      const photo = sqlite.prepare("SELECT cargo_type FROM cargo_evidence WHERE guild_id = ? AND id = ?").get(guildId, evidenceId) as { cargo_type: string | null } | undefined;
      const gauges = sqlite.prepare("SELECT cargo_type FROM cargo_lines WHERE guild_id = ? AND run_id = ? AND cargo_type IN ('coal', 'oil')").all(guildId, runId) as { cargo_type: string }[];
      const line = photo?.cargo_type ?? (gauges.length === 1 ? gauges[0]?.cargo_type : null);
      if (line && !humanLocked(sqlite, guildId, runId, `cargoAmount:${line}`)) {
        const amount = usable == null ? null : Math.floor(usable);
        sqlite.prepare("UPDATE cargo_lines SET delivered = ?, loaded = ?, lost = ? WHERE guild_id = ? AND run_id = ? AND cargo_type = ?").run(amount, amount, amount == null ? null : 0, guildId, runId, line);
      }
    }
  }
}

export function createCargoEvidence(sqlite: SqliteDatabase, runs: CargoRunsDomain, evidenceRoot: string) {
  function photoCount(guildId: string, runId: string): number {
    return (sqlite.prepare("SELECT COUNT(*) AS n FROM cargo_evidence WHERE guild_id = ? AND run_id = ? AND removed = 0").get(guildId, runId) as { n: number }).n;
  }

  function photosToday(guildId: string, userId: string): number {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    return (
      sqlite
        .prepare("SELECT COUNT(*) AS n FROM cargo_evidence WHERE guild_id = ? AND uploader_user_id = ? AND created_at >= ?")
        .get(guildId, userId, since) as { n: number }
    ).n;
  }

  function assertUploadAllowed(
    guildId: string,
    runId: string,
    actor: Actor,
    input: { reviewerOnly?: boolean; findingId?: string | null; evidenceRequestId?: string | null },
    row: RunRow,
  ): void {
    const owner = row.owner_user_id === actor.userId;
    if (input.reviewerOnly) {
      if (owner) throw new AppError("FORBIDDEN", "You cannot review your own voyage.", 403);
      if (actor.capabilities === "unavailable") throw new AppError("UNAVAILABLE", "CorpBot can't reach Discord right now.", 503);
      if (actor.capabilities === "absent") throw new AppError("FORBIDDEN", "You are not in this server.", 403);
      if (!hasCargoReviewerAccess(actor.capabilities)) throw new AppError("FORBIDDEN", "A cargo reviewer has to do that.", 403);
      if (isClosedState(row.state)) throw new AppError("INVALID", "That voyage is closed.", 422);
      if (input.findingId) {
        const finding = sqlite.prepare("SELECT id FROM cargo_findings WHERE guild_id = ? AND run_id = ? AND id = ?").get(guildId, runId, input.findingId);
        if (!finding) throw new AppError("NOT_FOUND", "That finding is not in this server.", 404);
      }
      return;
    }
    runs.requireOwner(row, actor);
    const request = openRequest(sqlite, guildId, runId);
    if (!canPlayerUploadEvidence(row.state, request?.status === "open" ? "open" : request?.status ?? null)) {
      if (isClosedState(row.state)) throw new AppError("INVALID", "That voyage is closed.", 422);
      throw new AppError("INVALID", "This voyage was already submitted.", 422);
    }
    if (row.state === "submitted" && input.evidenceRequestId && request && input.evidenceRequestId !== request.id) {
      throw new AppError("INVALID", "This voyage was already submitted.", 422);
    }
  }

  return {
    async upload(
      guildId: string,
      runId: string,
      actor: Actor,
      input: {
        requestId: string;
        category: string;
        bytes: Buffer;
        evidenceRequestId?: string | null;
        resized?: boolean;
        reviewerOnly?: boolean;
        findingId?: string | null;
        cargoType?: string | null;
      },
    ) {
      const category = evidenceCategorySchema.safeParse(input.category);
      if (!category.success) throw new AppError("INVALID", "Choose a photo category.", 422);
      const sourceHash = payloadHash({ action: "upload", runId, requestId: input.requestId, category: input.category, hash: input.bytes.length });
      const replayed = readReceiptReplay(sqlite, guildId, ackKey("upload", runId, actor.userId, input.requestId), payloadHash({ action: "upload", runId, requestId: input.requestId, category: input.category }));
      if (replayed) {
        const stored = sqlite.prepare("SELECT source_hash FROM cargo_evidence WHERE guild_id = ? AND id = ?").get(guildId, (replayed as { evidenceId: string }).evidenceId) as
          | { source_hash: string }
          | undefined;
        const { sourceHash: incomingHash } = await import("../../cargo/evidence-store.js");
        if (stored && stored.source_hash !== incomingHash(input.bytes)) {
          throw new AppError("CONFLICT", "That was already used for something else. Nothing new was changed.", 409);
        }
        return replayed as { evidenceId: string; version: number; editVersion: number; category?: string; ownerUserId?: string };
      }
      const rowBefore = runs.load(guildId, runId);
      assertUploadAllowed(guildId, runId, actor, input, rowBefore);
      const lossReport = rowBefore.outcome === "sunk" || rowBefore.outcome === "abandoned" || rowBefore.outcome === "cargo_lost";
      if (!diskAllowsUpload(evidenceRoot, sqlite.name, lossReport)) {
        throw new AppError("UNAVAILABLE", "Photos can't be uploaded right now. Your voyage is saved.", 503);
      }
      void sourceHash;
      const releaseUpload = await imageQueue.acquire("upload");
      let releaseImage: (() => void) | null = null;
      const evidenceId = newId("ev");
      let prepared: Awaited<ReturnType<typeof prepareEvidenceImage>> | null = null;
      let stored: Awaited<ReturnType<typeof writeEvidenceFiles>> | null = null;
      let decodedOk = false;
      try {
        releaseImage = await imageQueue.acquire("image");
        prepared = await prepareEvidenceImage(input.bytes, input.resized === true);
        decodedOk = await decodeEvidenceImage(prepared.bytes);
        if (!decodedOk) throw new AppError("INVALID", "That file is not a photo CorpBot can read.", 422);
        stored = await writeEvidenceFiles(evidenceRoot, guildId, runId, evidenceId, prepared);
      } catch (error) {
        if (stored) removeEvidenceFiles(stored.path, stored.thumbPath);
        throw error;
      } finally {
        releaseImage?.();
        releaseUpload();
      }
      try {
        return withImmediate(sqlite, () => {
          requireAccess(sqlite, guildId);
          const row = runs.load(guildId, runId);
          assertUploadAllowed(guildId, runId, actor, input, row);
          const existing = sqlite
            .prepare(
              "SELECT id, removed, path, thumb_path, cargo_type FROM cargo_evidence WHERE guild_id = ? AND run_id = ? AND category = ? AND IFNULL(finding_id, '') = ? AND source_hash = ?",
            )
            .get(guildId, runId, category.data, input.findingId ?? "", prepared!.hash) as
            | { id: string; removed: number; path: string; thumb_path: string | null; cargo_type: string | null }
            | undefined;
          if (existing) {
            const missing =
              existing.removed === 1 ||
              !existsSync(existing.path) ||
              Boolean(existing.thumb_path && !existsSync(existing.thumb_path));
            if (!missing) {
              removeEvidenceFiles(stored!.path, stored!.thumbPath);
            } else {
              if (existing.removed === 1 && photoCount(guildId, runId) >= 100) {
                throw new AppError("INVALID", "Photos can't be uploaded right now. Your voyage is saved.", 422);
              }
              const reading = !input.reviewerOnly && (category.data === "distance_calculator" || category.data === "cargo_amount") ? "pending" : "none";
              const gauges = sqlite
                .prepare("SELECT cargo_type FROM cargo_lines WHERE guild_id = ? AND run_id = ? AND cargo_type IN ('coal', 'oil')")
                .all(guildId, runId) as { cargo_type: string }[];
              const cargoType =
                existing.cargo_type ?? input.cargoType ?? (category.data === "cargo_amount" && gauges.length === 1 ? gauges[0]?.cargo_type ?? null : null);
              sqlite
                .prepare(
                  `UPDATE cargo_evidence SET path = ?, thumb_path = ?, byte_size = ?, width = ?, height = ?, cargo_type = ?, resized = ?,
                   removed = 0, reading_status = ?, reading_attempts = 0, created_at = ?, decoded_ok = ? WHERE guild_id = ? AND id = ?`,
                )
                .run(
                  stored!.path,
                  stored!.thumbPath,
                  prepared!.bytes.length,
                  prepared!.width,
                  prepared!.height,
                  cargoType,
                  prepared!.resized ? 1 : 0,
                  reading,
                  nowIso(),
                  decodedOk ? 1 : 0,
                  guildId,
                  existing.id,
                );
              if (existing.path !== stored!.path) removeEvidenceFiles(existing.path, existing.thumb_path);
              runs.bump(guildId, runId, false);
              runs.refreshDerived(guildId, runId);
            }
            const current = runs.load(guildId, runId);
            const result = {
              evidenceId: existing.id,
              version: current.version,
              editVersion: current.edit_version,
              category: category.data,
              ownerUserId: row.owner_user_id,
            };
            writeReceipt(sqlite, guildId, ackKey("upload", runId, actor.userId, input.requestId), payloadHash({ action: "upload", runId, requestId: input.requestId, category: input.category }), result);
            return result;
          }
          if (photoCount(guildId, runId) >= 100) throw new AppError("INVALID", "Photos can't be uploaded right now. Your voyage is saved.", 422);
          if (!input.reviewerOnly && photosToday(guildId, actor.userId) >= 200) {
            throw new AppError("INVALID", "Photos can't be uploaded right now. Your voyage is saved.", 422);
          }
          if (input.findingId) {
            const attachments = (
              sqlite.prepare("SELECT COUNT(*) AS n FROM cargo_evidence WHERE guild_id = ? AND finding_id = ? AND removed = 0").get(guildId, input.findingId) as {
                n: number;
              }
            ).n;
            if (attachments >= 20) throw new AppError("INVALID", "Photos can't be uploaded right now. Your voyage is saved.", 422);
          }
          const gauges = sqlite
            .prepare("SELECT cargo_type FROM cargo_lines WHERE guild_id = ? AND run_id = ? AND cargo_type IN ('coal', 'oil')")
            .all(guildId, runId) as { cargo_type: string }[];
          const cargoType = input.cargoType ?? (category.data === "cargo_amount" && gauges.length === 1 ? gauges[0]?.cargo_type ?? null : null);
          const reading = !input.reviewerOnly && (category.data === "distance_calculator" || category.data === "cargo_amount") ? "pending" : "none";
          sqlite
            .prepare(
              `INSERT INTO cargo_evidence (
                guild_id, id, run_id, path, thumb_path, source_hash, byte_size, width, height, category, cargo_type, uploader_user_id,
                finding_id, evidence_request_id, reviewer_only, resized, removed, reading_status, reading_attempts, purge_at, created_at, decoded_ok
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, NULL, ?, ?)`,
            )
            .run(
              guildId,
              evidenceId,
              runId,
              stored!.path,
              stored!.thumbPath,
              prepared!.hash,
              prepared!.bytes.length,
              prepared!.width,
              prepared!.height,
              category.data,
              cargoType,
              actor.userId,
              input.findingId ?? null,
              input.reviewerOnly ? null : (input.evidenceRequestId ?? openRequest(sqlite, guildId, runId)?.id ?? null),
              input.reviewerOnly ? 1 : 0,
              prepared!.resized ? 1 : 0,
              reading,
              nowIso(),
              decodedOk ? 1 : 0,
            );
          runs.bump(guildId, runId, false);
          runs.refreshDerived(guildId, runId);
          const current = runs.load(guildId, runId);
          const result = { evidenceId, version: current.version, editVersion: current.edit_version, category: category.data, ownerUserId: row.owner_user_id };
          writeReceipt(sqlite, guildId, ackKey("upload", runId, actor.userId, input.requestId), payloadHash({ action: "upload", runId, requestId: input.requestId, category: input.category }), result);
          return result;
        });
      } catch (error) {
        removeEvidenceFiles(stored!.path, stored!.thumbPath);
        throw error;
      }
    },
    recategorize(
      guildId: string,
      runId: string,
      evidenceId: string,
      actor: Actor,
      input: { requestId: string; category: string; cargoType?: string | null },
    ) {
      const category = evidenceCategorySchema.safeParse(input.category);
      if (!category.success) throw new AppError("INVALID", "Choose a photo category.", 422);
      return withImmediate(sqlite, () => {
        requireAccess(sqlite, guildId);
        const replayed = readReceiptReplay(
          sqlite,
          guildId,
          ackKey("recategorize", runId, actor.userId, input.requestId),
          payloadHash({ action: "recategorize", runId, evidenceId, requestId: input.requestId, category: input.category, cargoType: input.cargoType ?? null }),
        );
        if (replayed) return replayed as { evidenceId: string; version: number; editVersion: number; category: string; cargoType: string | null; shouldRead: boolean; ownerUserId: string };
        const row = runs.load(guildId, runId);
        assertUploadAllowed(guildId, runId, actor, {}, row);
        const evidence = sqlite
          .prepare(
            "SELECT id, category, cargo_type, source_hash, reviewer_only, removed, finding_id FROM cargo_evidence WHERE guild_id = ? AND run_id = ? AND id = ?",
          )
          .get(guildId, runId, evidenceId) as
          | { id: string; category: string; cargo_type: string | null; source_hash: string; reviewer_only: number; removed: number; finding_id: string | null }
          | undefined;
        if (!evidence || evidence.removed === 1 || evidence.reviewer_only === 1) throw new AppError("NOT_FOUND", "That photo is not in this server.", 404);
        const gauges = sqlite
          .prepare("SELECT cargo_type FROM cargo_lines WHERE guild_id = ? AND run_id = ? AND cargo_type IN ('coal', 'oil')")
          .all(guildId, runId) as { cargo_type: string }[];
        const cargoType =
          category.data === "cargo_amount"
            ? (input.cargoType ?? evidence.cargo_type ?? (gauges.length === 1 ? gauges[0]?.cargo_type ?? null : null))
            : null;
        if (category.data === "cargo_amount" && gauges.length > 1 && !cargoType) {
          throw new AppError("INVALID", "Choose which cargo this gauge shows.", 422);
        }
        const duplicate = sqlite
          .prepare(
            "SELECT id FROM cargo_evidence WHERE guild_id = ? AND run_id = ? AND category = ? AND IFNULL(finding_id, '') = ? AND source_hash = ? AND removed = 0 AND id <> ?",
          )
          .get(guildId, runId, category.data, evidence.finding_id ?? "", evidence.source_hash, evidenceId) as { id: string } | undefined;
        if (duplicate) throw new AppError("CONFLICT", "That photo is already saved in this category.", 409);
        const previousReading = (READING_CATEGORIES as readonly string[]).includes(evidence.category);
        const nextReading = (READING_CATEGORIES as readonly string[]).includes(category.data);
        const categoryChanged = evidence.category !== category.data || (evidence.cargo_type ?? null) !== cargoType;
        if (categoryChanged && previousReading) {
          sqlite.prepare("DELETE FROM cargo_readings WHERE guild_id = ? AND evidence_id = ? AND source = 'ai'").run(guildId, evidenceId);
          clearAiValues(sqlite, guildId, runId, evidenceId);
        }
        if (categoryChanged) {
          sqlite
            .prepare("UPDATE cargo_evidence SET category = ?, cargo_type = ?, reading_status = ?, reading_attempts = ? WHERE guild_id = ? AND id = ?")
            .run(category.data, cargoType, nextReading ? "pending" : "none", nextReading ? 0 : 0, guildId, evidenceId);
        } else {
          sqlite.prepare("UPDATE cargo_evidence SET category = ?, cargo_type = ? WHERE guild_id = ? AND id = ?").run(category.data, cargoType, guildId, evidenceId);
        }
        runs.bump(guildId, runId, true);
        runs.refreshDerived(guildId, runId);
        const current = runs.load(guildId, runId);
        const result = {
          evidenceId,
          version: current.version,
          editVersion: current.edit_version,
          category: category.data,
          cargoType,
          shouldRead: nextReading && categoryChanged,
          ownerUserId: row.owner_user_id,
        };
        writeReceipt(
          sqlite,
          guildId,
          ackKey("recategorize", runId, actor.userId, input.requestId),
          payloadHash({ action: "recategorize", runId, evidenceId, requestId: input.requestId, category: input.category, cargoType: input.cargoType ?? null }),
          result,
        );
        return result;
      });
    },
    remove(guildId: string, runId: string, evidenceId: string, actor: Actor) {
      return withImmediate(sqlite, () => {
        requireAccess(sqlite, guildId);
        const row = runs.load(guildId, runId);
        runs.requireOwner(row, actor);
        if (row.state === "submitted" || isClosedState(row.state)) throw new AppError("INVALID", "That photo cannot be removed.", 422);
        const evidence = sqlite.prepare("SELECT reviewer_only FROM cargo_evidence WHERE guild_id = ? AND run_id = ? AND id = ?").get(guildId, runId, evidenceId) as
          | { reviewer_only: number }
          | undefined;
        if (!evidence || evidence.reviewer_only === 1) throw new AppError("NOT_FOUND", "That photo is not in this server.", 404);
        sqlite.prepare("UPDATE cargo_evidence SET removed = 1, reading_status = 'cancelled' WHERE guild_id = ? AND id = ?").run(guildId, evidenceId);
        clearAiValues(sqlite, guildId, runId, evidenceId);
        runs.bump(guildId, runId, true);
        runs.refreshDerived(guildId, runId);
        return runs.playerView(runs.load(guildId, runId));
      });
    },
    async validateCalculator(guildId: string, runId: string) {
      const rows = listCalculatorEvidence(sqlite, guildId, runId);
      const release = await imageQueue.acquire("image");
      try {
        for (const row of rows) {
          let ok = false;
          try {
            ok = existsSync(row.path) && (await decodeEvidenceImage(readEvidenceFile(row.path)));
          } catch {
            ok = false;
          }
          sqlite.prepare("UPDATE cargo_evidence SET decoded_ok = ? WHERE guild_id = ? AND id = ?").run(ok ? 1 : 0, guildId, row.id);
        }
        runs.refreshDerived(guildId, runId);
        return runs.eligibleCalculator(guildId, runId);
      } finally {
        release();
      }
    },
    read(guildId: string, runId: string, evidenceId: string, actor: Actor, size: "thumb" | "full", reviewer: boolean) {
      const row = runs.load(guildId, runId);
      const evidence = sqlite
        .prepare("SELECT path, thumb_path, reviewer_only, removed FROM cargo_evidence WHERE guild_id = ? AND run_id = ? AND id = ?")
        .get(guildId, runId, evidenceId) as { path: string; thumb_path: string | null; reviewer_only: number; removed: number } | undefined;
      if (!evidence || evidence.removed === 1) throw new AppError("NOT_FOUND", "Image unavailable.", 404);
      if (row.owner_user_id === actor.userId) {
        if (evidence.reviewer_only === 1) throw new AppError("NOT_FOUND", "Image unavailable.", 404);
      } else if (!reviewer) {
        throw new AppError("FORBIDDEN", "A cargo reviewer has to do that.", 403);
      } else if (
        actor.capabilities !== "unavailable" &&
        actor.capabilities !== "absent" &&
        !hasCargoReviewerAccess(actor.capabilities) &&
        (evidence.reviewer_only === 1 || !isClosedState(row.state))
      ) {
        throw new AppError("FORBIDDEN", "A cargo reviewer has to do that.", 403);
      }
      const path = size === "thumb" && evidence.thumb_path ? evidence.thumb_path : evidence.path;
      if (!existsSync(path)) throw new AppError("NOT_FOUND", "Image unavailable.", 404);
      const bytes = readEvidenceFile(path);
      const contentType = path.endsWith(".png") ? "image/png" : path.endsWith(".webp") ? "image/webp" : "image/jpeg";
      return { bytes, contentType };
    },
  };
}

export type CargoEvidenceDomain = ReturnType<typeof createCargoEvidence>;
