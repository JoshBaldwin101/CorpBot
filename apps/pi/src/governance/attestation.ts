import { DEFAULT_GOVERNANCE_POLICY } from "@corpbot/shared";
import { AppError } from "../errors.js";

const brand = Symbol("corpbot.attestation");

export type AttestationPurpose = "share_recipient" | "share_buyer" | "voter" | "candidate" | "initiator" | "ceo_recipient" | "job_recipient";

export type MemberLookup = {
  status: "member" | "absent" | "unknown";
  isBot?: boolean;
  pending?: boolean;
  username?: string | null;
  globalName?: string | null;
};

export type Attestation = {
  readonly [brand]: true;
  readonly guildId: string;
  readonly subjectUserId: string;
  readonly purpose: AttestationPurpose;
  readonly status: "member" | "absent" | "unknown";
  readonly isBot: boolean;
  readonly pending: boolean;
  readonly lookedUpAt: string;
  readonly username: string | null;
  readonly globalName: string | null;
};

export function createAttestation(input: {
  guildId: string;
  subjectUserId: string;
  purpose: AttestationPurpose;
  lookup: MemberLookup;
  lookedUpAt?: Date;
}): Attestation {
  return {
    [brand]: true,
    guildId: input.guildId,
    subjectUserId: input.subjectUserId,
    purpose: input.purpose,
    status: input.lookup.status,
    isBot: input.lookup.isBot === true,
    pending: input.lookup.pending === true,
    lookedUpAt: (input.lookedUpAt ?? new Date()).toISOString(),
    username: input.lookup.username ?? null,
    globalName: input.lookup.globalName ?? null,
  };
}

export function isAttestation(value: unknown): value is Attestation {
  return typeof value === "object" && value !== null && (value as Attestation)[brand] === true;
}

export function classifyAttestation(
  attestation: Attestation | undefined,
  input: { guildId: string; userId: string; purpose: AttestationPurpose; now: string },
): "member" | "absent" {
  if (!attestation || !isAttestation(attestation)) {
    throw new AppError("INVALID", "That member could not be verified.", 422);
  }
  if (attestation.guildId !== input.guildId || attestation.subjectUserId !== input.userId || attestation.purpose !== input.purpose) {
    throw new AppError("FORBIDDEN", "That member could not be verified for this action.", 403);
  }
  const age = Date.parse(input.now) - Date.parse(attestation.lookedUpAt);
  if (!Number.isFinite(age) || age < 0 || age > DEFAULT_GOVERNANCE_POLICY.attestationTtlMs) {
    throw new AppError("CONFLICT", "That member check expired. Try again.", 409);
  }
  if (attestation.isBot) throw new AppError("INVALID", "Bots cannot take part in that action.", 422);
  if (attestation.status === "unknown") throw new AppError("UNAVAILABLE", "Discord could not confirm that member. Try again.", 503);
  if (attestation.status === "absent") return "absent";
  if (attestation.pending) throw new AppError("FORBIDDEN", "That person has not finished joining this server.", 403);
  if (attestation.status !== "member") throw new AppError("FORBIDDEN", "That member is not eligible.", 403);
  return "member";
}

export function requireMember(attestation: Attestation | undefined, input: { guildId: string; userId: string; purpose: AttestationPurpose; now: string }): void {
  if (classifyAttestation(attestation, input) !== "member") {
    throw new AppError("NOT_FOUND", "That person is not in this server.", 404);
  }
}
