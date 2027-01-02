import { cargoTypeLabel, formatCargoQuantity } from "@corpbot/shared";

export function formatCargoAmount(type: string, amount: number | null | undefined): string {
  if (amount == null || !Number.isFinite(amount)) return "—";
  const quantity = formatCargoQuantity(type, amount);
  if (type === "coal") return `${quantity} of coal`;
  if (type === "oil") return `${quantity} of oil`;
  return quantity;
}

export function formatCargoAmountOrType(type: string, amount: number | null | undefined): string {
  if (amount == null || !Number.isFinite(amount)) return cargoTypeLabel(type);
  return formatCargoAmount(type, amount);
}
