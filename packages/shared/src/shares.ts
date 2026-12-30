export function shareCountLabel(shares: number): string {
  const count = Number.isSafeInteger(shares) ? shares : 0;
  return `${count.toLocaleString("en-US")} ${count === 1 ? "share" : "shares"}`;
}
