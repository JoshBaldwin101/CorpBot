import {
  DEFAULT_CARGO_BONUSES,
  DEFAULT_CARGO_LIMITS,
  DEFAULT_CARGO_RATES,
  type CargoBonuses,
  type CargoLimits,
  type CargoRates,
} from "@corpbot/shared";
import type { SqliteDatabase } from "../../db/connection.js";
import { withImmediate } from "../../db/tx.js";
import { AppError } from "../../errors.js";
import { newId, nowIso } from "../../ids.js";
import type { UniverseDomain } from "../universe.js";
import { requireAccess } from "./access.js";

export type CargoSettings = {
  guildId: string;
  enabled: boolean;
  reviewerRoleId: string | null;
  announcementChannelId: string | null;
  forumChannelId: string | null;
  forumTagIds: string[];
  voiceChannelMode: "all" | "listed";
  voiceChannelIds: string[];
  currentRulesetId: string | null;
  nextVoyageNumber: number;
  commandId: string | null;
  commandHash: string | null;
  revision: number;
};

type SettingsRow = {
  guild_id: string;
  enabled: number;
  reviewer_role_id: string | null;
  announcement_channel_id: string | null;
  forum_channel_id: string | null;
  forum_tag_ids: string;
  voice_channel_mode: "all" | "listed";
  voice_channel_ids: string;
  current_ruleset_id: string | null;
  next_voyage_number: number;
  command_id: string | null;
  command_hash: string | null;
  revision: number;
};

function parseList(raw: string): string[] {
  try {
    const value = JSON.parse(raw) as unknown;
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function fromRow(row: SettingsRow): CargoSettings {
  return {
    guildId: row.guild_id,
    enabled: row.enabled === 1,
    reviewerRoleId: row.reviewer_role_id,
    announcementChannelId: row.announcement_channel_id,
    forumChannelId: row.forum_channel_id,
    forumTagIds: parseList(row.forum_tag_ids),
    voiceChannelMode: row.voice_channel_mode,
    voiceChannelIds: parseList(row.voice_channel_ids),
    currentRulesetId: row.current_ruleset_id,
    nextVoyageNumber: row.next_voyage_number,
    commandId: row.command_id,
    commandHash: row.command_hash,
    revision: row.revision,
  };
}

export function serializeRates(rates: CargoRates): Record<string, string> {
  return {
    coalMillionths: rates.coalMillionths.toString(),
    oilMillionths: rates.oilMillionths.toString(),
    largeCrateMillionths: rates.largeCrateMillionths.toString(),
    smallCrateMillionths: rates.smallCrateMillionths.toString(),
    carMillionths: rates.carMillionths.toString(),
    log10mMillionths: rates.log10mMillionths.toString(),
    log5mMillionths: rates.log5mMillionths.toString(),
  };
}

export function parseRates(raw: string): CargoRates {
  const value = JSON.parse(raw) as Record<string, string>;
  return {
    coalMillionths: BigInt(value.coalMillionths ?? DEFAULT_CARGO_RATES.coalMillionths),
    oilMillionths: BigInt(value.oilMillionths ?? DEFAULT_CARGO_RATES.oilMillionths),
    largeCrateMillionths: BigInt(value.largeCrateMillionths ?? DEFAULT_CARGO_RATES.largeCrateMillionths),
    smallCrateMillionths: BigInt(value.smallCrateMillionths ?? DEFAULT_CARGO_RATES.smallCrateMillionths),
    carMillionths: BigInt(value.carMillionths ?? DEFAULT_CARGO_RATES.carMillionths),
    log10mMillionths: BigInt(value.log10mMillionths ?? DEFAULT_CARGO_RATES.log10mMillionths),
    log5mMillionths: BigInt(value.log5mMillionths ?? DEFAULT_CARGO_RATES.log5mMillionths),
  };
}

export function createCargoSettings(sqlite: SqliteDatabase, universe: UniverseDomain) {
  function ensureUnlocked(guildId: string): CargoSettings {
    universe.getSettings(guildId);
    const existing = sqlite.prepare("SELECT * FROM cargo_settings WHERE guild_id = ?").get(guildId) as SettingsRow | undefined;
    if (existing) return fromRow(existing);
    const now = nowIso();
    const rulesetId = newId("rs");
    sqlite
      .prepare(
        `INSERT INTO cargo_settings (
          guild_id, enabled, reviewer_role_id, announcement_channel_id, forum_channel_id, forum_tag_ids,
          voice_channel_mode, voice_channel_ids, current_ruleset_id, next_voyage_number, command_id, command_hash, revision, updated_at
        ) VALUES (?, 0, NULL, NULL, NULL, '[]', 'all', '[]', ?, 1, NULL, NULL, 1, ?)`,
      )
      .run(guildId, rulesetId, now);
    sqlite
      .prepare(
        `INSERT INTO cargo_rulesets (guild_id, id, label, rates_json, bonuses_json, limits_json, creator_user_id, created_at)
         VALUES (?, ?, 'December 2026', ?, ?, ?, NULL, ?)`,
      )
      .run(guildId, rulesetId, JSON.stringify(serializeRates(DEFAULT_CARGO_RATES)), JSON.stringify(DEFAULT_CARGO_BONUSES), JSON.stringify(DEFAULT_CARGO_LIMITS), now);
    return fromRow(sqlite.prepare("SELECT * FROM cargo_settings WHERE guild_id = ?").get(guildId) as SettingsRow);
  }

  function get(guildId: string): CargoSettings {
    return withImmediate(sqlite, () => ensureUnlocked(guildId));
  }

  function ruleset(guildId: string, rulesetId: string): { rates: CargoRates; bonuses: CargoBonuses; limits: CargoLimits; label: string } {
    const row = sqlite.prepare("SELECT * FROM cargo_rulesets WHERE guild_id = ? AND id = ?").get(guildId, rulesetId) as
      | { rates_json: string; bonuses_json: string; limits_json: string; label: string }
      | undefined;
    if (!row) throw new AppError("NOT_FOUND", "That ruleset is not in this server.", 404);
    return {
      rates: parseRates(row.rates_json),
      bonuses: JSON.parse(row.bonuses_json) as CargoBonuses,
      limits: JSON.parse(row.limits_json) as CargoLimits,
      label: row.label,
    };
  }

  return {
    ensureUnlocked,
    get,
    ruleset,
    update(
      guildId: string,
      actorUserId: string,
      expectedRevision: number,
      patch: Partial<{
        enabled: boolean;
        reviewerRoleId: string | null;
        announcementChannelId: string | null;
        forumChannelId: string | null;
        forumTagIds: string[];
        voiceChannelMode: "all" | "listed";
        voiceChannelIds: string[];
      }>,
    ) {
      return withImmediate(sqlite, () => {
        requireAccess(sqlite, guildId);
        const current = ensureUnlocked(guildId);
        if (current.revision !== expectedRevision) throw new AppError("STALE", "Those settings changed. Reload and try again.", 409);
        const next = {
          enabled: patch.enabled ?? current.enabled,
          reviewerRoleId: patch.reviewerRoleId === undefined ? current.reviewerRoleId : patch.reviewerRoleId,
          announcementChannelId: patch.announcementChannelId === undefined ? current.announcementChannelId : patch.announcementChannelId,
          forumChannelId: patch.forumChannelId === undefined ? current.forumChannelId : patch.forumChannelId,
          forumTagIds: patch.forumTagIds ?? current.forumTagIds,
          voiceChannelMode: patch.voiceChannelMode ?? current.voiceChannelMode,
          voiceChannelIds: patch.voiceChannelIds ?? current.voiceChannelIds,
        };
        sqlite
          .prepare(
            `UPDATE cargo_settings SET enabled = ?, reviewer_role_id = ?, announcement_channel_id = ?, forum_channel_id = ?,
             forum_tag_ids = ?, voice_channel_mode = ?, voice_channel_ids = ?, revision = revision + 1, updated_at = ?
             WHERE guild_id = ? AND revision = ?`,
          )
          .run(
            next.enabled ? 1 : 0,
            next.reviewerRoleId,
            next.announcementChannelId,
            next.forumChannelId,
            JSON.stringify(next.forumTagIds),
            next.voiceChannelMode,
            JSON.stringify(next.voiceChannelIds),
            nowIso(),
            guildId,
            expectedRevision,
          );
        sqlite
          .prepare(
            "INSERT INTO audit_events (guild_id, id, actor_user_id, action, subject_type, subject_id, detail_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          )
          .run(guildId, newId("a"), actorUserId, "cargo.settings", "cargo_settings", guildId, JSON.stringify({ enabled: next.enabled }), nowIso());
        return ensureUnlocked(guildId);
      });
    },
    addPort(guildId: string, name: string, abbreviation: string) {
      return withImmediate(sqlite, () => {
        requireAccess(sqlite, guildId);
        ensureUnlocked(guildId);
        if (!name.trim() || !abbreviation.trim()) throw new AppError("INVALID", "Name the port.", 422);
        const id = newId("pt");
        sqlite.prepare("INSERT INTO cargo_ports (guild_id, id, name, abbreviation, active, revision) VALUES (?, ?, ?, ?, 1, 1)").run(guildId, id, name.trim(), abbreviation.trim());
        return { id, name: name.trim(), abbreviation: abbreviation.trim(), active: true, revision: 1 };
      });
    },
    listPorts(guildId: string) {
      ensureUnlocked(guildId);
      return (
        sqlite.prepare("SELECT id, name, abbreviation, active, revision FROM cargo_ports WHERE guild_id = ? ORDER BY name").all(guildId) as {
          id: string;
          name: string;
          abbreviation: string;
          active: number;
          revision: number;
        }[]
      ).map((row) => ({ ...row, active: row.active === 1 }));
    },
    patchPort(guildId: string, portId: string, expectedRevision: number, patch: { name?: string; abbreviation?: string; active?: boolean }) {
      return withImmediate(sqlite, () => {
        requireAccess(sqlite, guildId);
        const row = sqlite.prepare("SELECT * FROM cargo_ports WHERE guild_id = ? AND id = ?").get(guildId, portId) as
          | { name: string; abbreviation: string; active: number; revision: number }
          | undefined;
        if (!row) throw new AppError("NOT_FOUND", "That port is not in this server.", 404);
        if (row.revision !== expectedRevision) throw new AppError("STALE", "That port changed. Reload and try again.", 409);
        sqlite
          .prepare("UPDATE cargo_ports SET name = ?, abbreviation = ?, active = ?, revision = revision + 1 WHERE guild_id = ? AND id = ? AND revision = ?")
          .run(patch.name ?? row.name, patch.abbreviation ?? row.abbreviation, (patch.active ?? row.active === 1) ? 1 : 0, guildId, portId, expectedRevision);
        return this.listPorts(guildId).find((port) => port.id === portId);
      });
    },
    addRuleset(guildId: string, actorUserId: string, label: string, rates: CargoRates, bonuses: CargoBonuses, limits: CargoLimits) {
      return withImmediate(sqlite, () => {
        requireAccess(sqlite, guildId);
        ensureUnlocked(guildId);
        for (const value of Object.values(rates)) {
          if (value < 0n) throw new AppError("INVALID", "Rates cannot be negative.", 422);
        }
        const id = newId("rs");
        sqlite
          .prepare(
            `INSERT INTO cargo_rulesets (guild_id, id, label, rates_json, bonuses_json, limits_json, creator_user_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(guildId, id, label, JSON.stringify(serializeRates(rates)), JSON.stringify(bonuses), JSON.stringify(limits), actorUserId, nowIso());
        sqlite.prepare("UPDATE cargo_settings SET current_ruleset_id = ?, revision = revision + 1, updated_at = ? WHERE guild_id = ?").run(id, nowIso(), guildId);
        return { id, label };
      });
    },
    saveCommand(guildId: string, commandId: string | null, commandHash: string | null) {
      withImmediate(sqlite, () => {
        ensureUnlocked(guildId);
        sqlite.prepare("UPDATE cargo_settings SET command_id = ?, command_hash = ? WHERE guild_id = ?").run(commandId, commandHash, guildId);
      });
    },
    nextNumber(guildId: string): number {
      const settings = ensureUnlocked(guildId);
      sqlite.prepare("UPDATE cargo_settings SET next_voyage_number = next_voyage_number + 1 WHERE guild_id = ?").run(guildId);
      return settings.nextVoyageNumber;
    },
  };
}

export type CargoSettingsDomain = ReturnType<typeof createCargoSettings>;
