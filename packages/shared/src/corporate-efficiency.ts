export const OPTIMAL_MEMBERSHIP_DIVISOR = 4;
export const CORPORATE_EFFICIENCY_EXPONENT = 1.5;

export function corporateEfficiency(memberCap: number, memberCount: number): number {
  const optimalMemberCount = Math.max(1, Math.floor(memberCap / OPTIMAL_MEMBERSHIP_DIVISOR));
  const ratio = optimalMemberCount / Math.max(1, memberCount);
  return Math.min(1, ratio ** CORPORATE_EFFICIENCY_EXPONENT);
}

export function corporateRevenue(employeeWorkPayout: number, revenueRateBps: number, efficiency: number): number {
  const configuredRevenueRate = revenueRateBps / 10_000;
  const effectiveRevenueRate = configuredRevenueRate * efficiency;
  return Math.round(employeeWorkPayout * effectiveRevenueRate);
}

export function formatCorporateEfficiency(efficiency: number): string {
  return `${(efficiency * 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;
}
