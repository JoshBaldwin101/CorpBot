export function formatEfficiencyStat(efficiency: number): string {
  if (!Number.isFinite(efficiency)) return "0%";
  const percent = efficiency * 100;
  const rounded = Math.round(percent * 100) / 100;
  if (Number.isInteger(rounded)) return `${rounded}%`;
  return `${rounded.toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
}

export function memberRoleLabel(input: { userId: string; ceoUserId: string | null; founderUserId: string }): string {
  const labels = [
    input.userId === input.ceoUserId ? "CEO" : null,
    input.userId === input.founderUserId ? "Founder" : null,
  ].filter((label): label is string => label !== null);
  return labels.length > 0 ? labels.join(" · ") : "Employee";
}

export function shareCountLabel(shares: number): string {
  return `${shares.toLocaleString("en-US")} ${shares === 1 ? "share" : "shares"}`;
}
