export const DEFAULT_GOVERNANCE_POLICY = {
  votingMs: 48 * 60 * 60 * 1000,
  offerMs: 24 * 60 * 60 * 1000,
  cooldownMs: 24 * 60 * 60 * 1000,
  shareOfferMs: 7 * 24 * 60 * 60 * 1000,
  reminderMs: 24 * 60 * 60 * 1000,
  attestationTtlMs: 60 * 1000,
} as const;

export type GovernancePolicy = {
  votingMs: number;
  offerMs: number;
  cooldownMs: number;
  shareOfferMs: number;
  reminderMs: number;
  attestationTtlMs: number;
};

export function winningWeight(outstanding: number): number {
  assertOutstanding(outstanding);
  return Math.floor(outstanding / 2) + 1;
}

export function initiationThreshold(outstanding: number): number {
  assertOutstanding(outstanding);
  const base = Math.floor(outstanding / 10);
  return outstanding % 10 === 0 ? base : base + 1;
}

export function assertSafeInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value)) throw new RangeError(`${label} must be a safe integer.`);
}

export function assertNonNegative(value: number, label: string): void {
  assertSafeInteger(value, label);
  if (value < 0) throw new RangeError(`${label} must be zero or greater.`);
}

export function assertPositiveShares(value: number): void {
  assertSafeInteger(value, "Share quantity");
  if (value < 1) throw new RangeError("Share quantity must be a positive whole number.");
}

function assertOutstanding(outstanding: number): void {
  assertSafeInteger(outstanding, "Outstanding shares");
  if (outstanding <= 0) throw new RangeError("Outstanding shares must be positive.");
}
