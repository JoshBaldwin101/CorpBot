import { AppError } from "../errors.js";
import type { MemberLookup } from "../governance/attestation.js";
import type { MemberDirectory } from "./member-search.js";

export type MembershipRole = "actor" | "recipient" | "candidate" | "streamer" | "payer";

export type MembershipLookup = (guildId: string, userId: string) => Promise<MemberLookup>;

export type MemberPayload = {
  user?: { bot?: boolean; username?: string; globalName?: string | null; global_name?: string | null } | null;
  pending?: boolean | null;
  nick?: string | null;
} | null;

export function lookupFromMemberPayload(payload: MemberPayload, user?: { bot?: boolean; username?: string; globalName?: string | null }): MemberLookup | null {
  if (!payload || typeof payload.pending !== "boolean") return null;
  return {
    status: "member",
    isBot: payload.user?.bot === true || user?.bot === true,
    pending: payload.pending,
    username: payload.user?.username ?? user?.username,
    globalName: payload.user?.globalName ?? payload.user?.global_name ?? user?.globalName ?? null,
  };
}

export function lookupPreferringPayload(lookup: MembershipLookup | undefined, payload: MemberPayload, user?: { bot?: boolean; username?: string; globalName?: string | null }): MembershipLookup {
  return async (guildId, userId) => {
    const fromPayload = lookupFromMemberPayload(payload, user);
    if (fromPayload) return fromPayload;
    if (!lookup) return { status: "unknown" };
    return lookup(guildId, userId);
  };
}

export function lookupFromDirectory(directory: MemberDirectory): MembershipLookup {
  return async (guildId, userId) => {
    try {
      const member = await directory.get(guildId, userId);
      if (member === null) return { status: "absent" };
      if (!member) return { status: "unknown" };
      return {
        status: "member",
        isBot: member.bot,
        pending: member.pending,
        username: member.username,
        globalName: member.globalName,
      };
    } catch {
      return { status: "unknown" };
    }
  };
}

export function membershipFailure(lookup: MemberLookup, role: MembershipRole): AppError | null {
  if (lookup.status === "unknown") {
    return new AppError("UNAVAILABLE", "Discord could not confirm that member. Try again.", 503);
  }
  if (lookup.status === "absent" || lookup.status !== "member") {
    return new AppError("NOT_FOUND", absentMessage(role), 404);
  }
  if (lookup.isBot) return new AppError("INVALID", botMessage(role), 422);
  if (lookup.pending) return new AppError("FORBIDDEN", pendingMessage(role), 403);
  return null;
}

export function assertEligibleMember(lookup: MemberLookup, role: MembershipRole): void {
  const error = membershipFailure(lookup, role);
  if (error) throw error;
}

export async function requireEligibleMembers(
  lookup: MembershipLookup | undefined,
  guildId: string,
  subjects: { userId: string; role: MembershipRole }[],
): Promise<Map<string, MemberLookup>> {
  if (!lookup) throw new AppError("UNAVAILABLE", "Discord could not confirm that member. Try again.", 503);
  const found = new Map<string, MemberLookup>();
  for (const subject of subjects) {
    const cached = found.get(subject.userId);
    let result = cached;
    if (!result) {
      try {
        result = await lookup(guildId, subject.userId);
      } catch {
        result = { status: "unknown" };
      }
    }
    found.set(subject.userId, result);
    assertEligibleMember(result, subject.role);
  }
  return found;
}

function absentMessage(role: MembershipRole): string {
  if (role === "actor" || role === "payer") return "You are not in this server.";
  if (role === "streamer") return "That streamer is not in this server.";
  if (role === "candidate") return "That candidate is not in this server.";
  return "That person is not in this server.";
}

function pendingMessage(role: MembershipRole): string {
  if (role === "actor" || role === "payer") return "Finish joining this server before doing that.";
  if (role === "streamer") return "That streamer has not finished joining this server.";
  if (role === "candidate") return "That candidate has not finished joining this server.";
  return "That person has not finished joining this server.";
}

function botMessage(role: MembershipRole): string {
  if (role === "streamer") return "Bots cannot stream a voyage.";
  if (role === "payer") return "Bots do not hold a wallet in this server.";
  if (role === "candidate") return "Bots cannot be nominated.";
  return "Bots cannot take part in that action.";
}
