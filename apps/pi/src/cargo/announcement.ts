import type { APIEmbed } from "discord.js";
import { discordMemberAvatarSources, type CargoOutcome, type CargoRunState, type Propulsion } from "@corpbot/shared";
import type { SqliteDatabase } from "../db/connection.js";
import { readMemberIdentity } from "../domains/universe.js";

export const CARGO_ANNOUNCEMENT_GREEN = 0xa8f07a;
export const CARGO_ANNOUNCEMENT_GREY = 0xa6acaf;
export const CARGO_ANNOUNCEMENT_RED_ORANGE = 0xff8665;

export type CargoAnnouncementButton = "Manage run" | "View run";

export type CargoAnnouncementSnapshot = {
  content: string;
  embed: APIEmbed;
  buttonLabel: CargoAnnouncementButton;
  editVersion: number;
  fingerprint: string;
};

type AnnouncementRun = {
  number: number;
  owner_user_id: string;
  vessel_snapshot_json: string;
  from_port_name: string;
  to_port_name: string;
  state: CargoRunState;
  outcome: CargoOutcome | null;
  edit_version: number;
};

type VesselSnapshot = {
  name: string;
  propulsion: Propulsion | string;
};

export function cargoAnnouncementStatus(state: CargoRunState, outcome: CargoOutcome | null): string {
  if (state === "active") return "Underway";
  if (state === "paused") return "Paused";
  if (state === "ended") return "Finished";
  if (state === "submitted") {
    if (outcome === "cancel_request") return "Cancellation requested";
    if (outcome === "sunk" || outcome === "abandoned" || outcome === "cargo_lost") return "Loss reported";
    return "Awaiting review";
  }
  if (state === "paid") return "Paid";
  if (state === "denied") return "Payment denied";
  if (state === "loss_recorded") return "Loss recorded";
  if (state === "cancelled") return "Cancelled";
  if (state === "reversed") return "Payment reversed";
  return "Underway";
}

export function cargoAnnouncementColor(status: string): number {
  if (status === "Underway" || status === "Paid") return CARGO_ANNOUNCEMENT_GREEN;
  if (status === "Loss reported" || status === "Payment denied" || status === "Loss recorded" || status === "Cancelled" || status === "Payment reversed") {
    return CARGO_ANNOUNCEMENT_RED_ORANGE;
  }
  return CARGO_ANNOUNCEMENT_GREY;
}

export function cargoAnnouncementButton(state: CargoRunState): CargoAnnouncementButton {
  return state === "active" || state === "paused" || state === "ended" ? "Manage run" : "View run";
}

export function cargoPropulsionLabel(propulsion: string): string {
  if (propulsion === "steam") return "Steam";
  if (propulsion === "sail") return "Sail";
  if (propulsion === "diesel") return "Diesel";
  return propulsion.trim() || "Ship";
}

export function cargoAnnouncementDescription(input: {
  vesselName: string;
  propulsion: string;
  status: string;
  companyName?: string | null;
}): string {
  const lines = [`${input.vesselName} · ${cargoPropulsionLabel(input.propulsion)}`];
  const company = input.companyName?.trim();
  if (company) lines.push(company);
  lines.push("", input.status);
  return lines.join("\n");
}

export function cargoAnnouncementFingerprint(embed: APIEmbed, buttonLabel: string): string {
  return JSON.stringify({
    color: embed.color ?? null,
    author: embed.author ?? null,
    title: embed.title ?? null,
    description: embed.description ?? null,
    footer: embed.footer ?? null,
    buttonLabel,
  });
}

function vesselSnapshot(snapshotJson: string): VesselSnapshot {
  try {
    const parsed = JSON.parse(snapshotJson) as { name?: unknown; propulsion?: unknown };
    return {
      name: typeof parsed.name === "string" && parsed.name.trim() ? parsed.name.trim() : "Ship",
      propulsion: typeof parsed.propulsion === "string" && parsed.propulsion.trim() ? parsed.propulsion.trim() : "diesel",
    };
  } catch {
    return { name: "Ship", propulsion: "diesel" };
  }
}

export function renderCargoAnnouncement(sqlite: SqliteDatabase, guildId: string, runId: string): CargoAnnouncementSnapshot | null {
  const row = sqlite
    .prepare(
      `SELECT number, owner_user_id, vessel_snapshot_json, from_port_name, to_port_name, state, outcome, edit_version
       FROM cargo_runs WHERE guild_id = ? AND id = ?`,
    )
    .get(guildId, runId) as AnnouncementRun | undefined;
  if (!row) return null;
  const identity = readMemberIdentity(sqlite, row.owner_user_id, guildId);
  const vessel = vesselSnapshot(row.vessel_snapshot_json);
  const status = cargoAnnouncementStatus(row.state, row.outcome);
  const buttonLabel = cargoAnnouncementButton(row.state);
  const embed: APIEmbed = {
    color: cargoAnnouncementColor(status),
    author: {
      name: identity.name,
      icon_url: discordMemberAvatarSources({
        guildId,
        userId: row.owner_user_id,
        guildAvatar: identity.guildAvatar,
        avatar: identity.avatar,
        size: 128,
      })[0],
    },
    title: `${row.from_port_name} → ${row.to_port_name}`,
    description: cargoAnnouncementDescription({
      vesselName: vessel.name,
      propulsion: vessel.propulsion,
      status,
    }),
    footer: { text: `Voyage #${row.number}` },
  };
  return {
    content: "",
    embed,
    buttonLabel,
    editVersion: row.edit_version,
    fingerprint: cargoAnnouncementFingerprint(embed, buttonLabel),
  };
}
