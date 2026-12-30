import { displayPerson } from "./governance.js";

export type MemberHit = {
  userId: string;
  username: string | null;
  globalName: string | null;
  avatar?: string | null;
};

export function memberHitDisplayName(hit: Pick<MemberHit, "username" | "globalName">): string {
  return displayPerson(hit.globalName?.trim() || hit.username);
}

export function memberHitUsername(hit: Pick<MemberHit, "username">): string | null {
  const username = hit.username?.trim() ?? "";
  return username || null;
}

export function shareOfferRecipientLabel(hit: MemberHit | null, raw: string, userId: string | null): string {
  if (hit) {
    const name = memberHitDisplayName(hit);
    const username = memberHitUsername(hit);
    return username && username !== name ? `${name} (${username})` : name;
  }
  const trimmed = raw.trim();
  if (trimmed) return trimmed;
  if (userId) return userId;
  return "Member";
}

export function shareOfferConfirmMessage(input: {
  recipient: string;
  shares: number;
  price: number;
  priceLabel: string;
}): string {
  const shares = `${input.shares.toLocaleString("en-US")} ${input.shares === 1 ? "share" : "shares"}`;
  if (input.price === 0) {
    return `Gift ${shares} to ${input.recipient}. This is a gift with a total price of zero.`;
  }
  return `Offer ${shares} to ${input.recipient} for ${input.priceLabel}.`;
}

export function parseWholeShares(raw: string): number | null {
  const next = raw.trim();
  if (!/^\d+$/.test(next) || Number(next) < 1) return null;
  const value = Number(next);
  return Number.isSafeInteger(value) ? value : null;
}

export function parseWholePrice(raw: string): number | null {
  const next = raw.trim();
  if (!/^\d+$/.test(next)) return null;
  const value = Number(next);
  return Number.isSafeInteger(value) ? value : null;
}

export function reviewShareOffer(input: {
  recipient: MemberHit | null;
  shares: string;
  price: string;
}):
  | { ok: false; message: string }
  | { ok: true; recipientUserId: string; recipient: string; shares: number; price: number } {
  if (!input.recipient) return { ok: false, message: "Choose a recipient." };
  const shares = parseWholeShares(input.shares);
  if (shares === null) return { ok: false, message: "Enter a whole number of shares." };
  const price = parseWholePrice(input.price);
  if (price === null) return { ok: false, message: "Enter a whole total price. Zero is a gift." };
  return {
    ok: true,
    recipientUserId: input.recipient.userId,
    recipient: shareOfferRecipientLabel(input.recipient, "", input.recipient.userId),
    shares,
    price,
  };
}
