export type PayrollWage = {
  userId: string;
  wage: number;
};

export type PayrollPayout = PayrollWage & {
  paid: number;
};

/**
 * Split a treasury across wages in whole currency units.
 * A shortfall is shared by the largest remainder, and nobody is paid more than their wage.
 * Anything unpaid is simply not included in `paid`.
 */
export function allocatePayroll(treasury: number, wages: readonly PayrollWage[]): PayrollPayout[] {
  if (!Number.isSafeInteger(treasury) || treasury < 0) {
    throw new Error("Treasury must be a whole amount.");
  }
  const payable = wages.filter((member) => member.wage > 0);
  if (payable.length === 0) return [];
  for (const member of payable) {
    if (!Number.isSafeInteger(member.wage)) throw new Error("A wage must be a whole amount.");
  }
  const owed = payable.reduce((sum, member) => sum + member.wage, 0);
  if (!Number.isSafeInteger(owed)) throw new Error("Payroll wages are too large.");
  if (treasury === 0) {
    return payable.map((member) => ({ userId: member.userId, wage: member.wage, paid: 0 }));
  }
  if (treasury >= owed) {
    return payable.map((member) => ({ userId: member.userId, wage: member.wage, paid: member.wage }));
  }

  const divisor = BigInt(owed);
  const cash = BigInt(treasury);
  const shares = payable.map((member) => {
    const product = BigInt(member.wage) * cash;
    return {
      userId: member.userId,
      wage: member.wage,
      base: Number(product / divisor),
      remainder: product % divisor,
    };
  });
  let leftover = treasury - shares.reduce((sum, share) => sum + share.base, 0);
  const ranked = [...shares].sort((left, right) => {
    if (left.remainder !== right.remainder) return left.remainder > right.remainder ? -1 : 1;
    if (left.wage !== right.wage) return right.wage - left.wage;
    if (left.userId < right.userId) return -1;
    if (left.userId > right.userId) return 1;
    return 0;
  });
  const bonus = new Set<string>();
  for (const share of ranked) {
    if (leftover <= 0) break;
    bonus.add(share.userId);
    leftover -= 1;
  }
  if (leftover !== 0) throw new Error("Payroll could not be divided.");
  return shares.map((share) => ({
    userId: share.userId,
    wage: share.wage,
    paid: share.base + (bonus.has(share.userId) ? 1 : 0),
  }));
}
