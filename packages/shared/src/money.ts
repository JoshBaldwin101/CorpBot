export type MoneyUnit = "usd" | "custom";

const usdFormat = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const wholeFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const percentFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

export function moneyUnitFor(_currencyName: string, currencySymbol: string): MoneyUnit {
  if (currencySymbol.trim() === "$") return "usd";
  return "custom";
}

export function formatMoney(amount: number, unit: MoneyUnit, symbol = ""): string {
  if (unit === "usd") return usdFormat.format(amount);
  const formatted = wholeFormat.format(amount);
  const unitSymbol = symbol.trim();
  return unitSymbol ? `${formatted} ${unitSymbol}` : formatted;
}

export function formatSignedMoney(amount: number, unit: MoneyUnit, symbol = ""): string {
  if (amount > 0) return `+${formatMoney(amount, unit, symbol)}`;
  return formatMoney(amount, unit, symbol);
}

export function currencyInputUnit(unit: MoneyUnit, symbol = ""): string {
  if (unit === "usd") return "$";
  return symbol.trim();
}

export function formatExactMoney(amount: number, unit: MoneyUnit, symbol = ""): string {
  if (unit === "usd") {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: 2,
      maximumFractionDigits: 3,
    }).format(amount);
  }
  const formatted = amount.toLocaleString("en-US", { maximumFractionDigits: 3 });
  const unitSymbol = symbol.trim();
  return unitSymbol ? `${formatted} ${unitSymbol}` : formatted;
}

export function formatChangePercent(percent: number): string {
  const rounded = percent.toFixed(2);
  return percent > 0 ? `+${rounded}%` : `${rounded}%`;
}

export function ownershipPercent(shares: number, issued: number | null): number | null {
  if (issued === null || !Number.isSafeInteger(issued) || issued <= 0) return null;
  if (!Number.isSafeInteger(shares) || shares < 0) return null;
  return (shares / issued) * 100;
}

export function formatOwnership(percent: number): string {
  return `${percentFormat.format(percent)}%`;
}

export function showAvailableCash(basis: string, availableCash: number | null): boolean {
  return basis !== "cash" && availableCash !== null;
}
