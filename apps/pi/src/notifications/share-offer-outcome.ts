import { formatMoney, moneyUnitFor, shareCountLabel, type MoneyUnit } from "@corpbot/shared";
import type { SqliteDatabase } from "../db/connection.js";
import { displayUser } from "../domains/universe.js";
import type { NotificationPayload, StoredDetail } from "./kinds.js";

export const SHARE_OFFER_OUTCOMES = ["accepted", "declined", "expired", "rescinded"] as const;

export type ShareOfferOutcome = (typeof SHARE_OFFER_OUTCOMES)[number];

export type ShareOfferOutcomeSnapshot = {
  outcome: ShareOfferOutcome;
  companyId: string | null;
  companyName: string | null;
  shares: number | null;
  price: number | null;
  recipientUserId: string | null;
  sellerUserId: string | null;
};

type OfferRow = {
  id: string;
  company_id: string;
  seller_user_id: string;
  recipient_user_id: string;
  shares: number;
  price: number;
};

const OUTCOME_TITLES: Record<ShareOfferOutcome, string> = {
  accepted: "Share offer accepted",
  declined: "Share offer declined",
  expired: "Share offer expired",
  rescinded: "Share offer rescinded",
};

const OUTCOME_ICONS: Record<ShareOfferOutcome, string> = {
  accepted: "check",
  declined: "x",
  expired: "clock",
  rescinded: "undo",
};

export function isShareOfferOutcome(value: string | null | undefined): value is ShareOfferOutcome {
  return SHARE_OFFER_OUTCOMES.includes(value as ShareOfferOutcome);
}

export function shareOfferOutcomeTitle(outcome: ShareOfferOutcome): string {
  return OUTCOME_TITLES[outcome];
}

export function shareOfferOutcomeFromNotice(input: { dedupeKey: string; title: string; subjectType: string | null }): ShareOfferOutcome | null {
  const fromKey = outcomeFromDedupe(input.dedupeKey);
  if (fromKey) return fromKey;
  const title = input.title.trim().toLowerCase();
  if (title === "share offer accepted" || title === "offer accepted") return "accepted";
  if (title === "share offer declined" || title === "offer declined") return "declined";
  if (title === "share offer expired" || title === "offer expired") return "expired";
  if (title === "share offer rescinded" || title === "offer withdrawn" || title === "share offer withdrawn") return "rescinded";
  return null;
}

export function shareOfferIdFromNotice(input: { dedupeKey: string; subjectType: string | null; subjectId: string | null }): string | null {
  if (input.subjectType === "share_offer" && input.subjectId) return input.subjectId;
  const outcome = input.dedupeKey.match(/^share_offer_outcome:(so[0-9a-f]{24}):(?:accepted|declined|expired)$/);
  if (outcome?.[1]) return outcome[1];
  const withdrawn = input.dedupeKey.match(/^share_offer_withdrawn:(so[0-9a-f]{24})$/);
  return withdrawn?.[1] ?? null;
}

export function shareOfferOutcomePayload(input: {
  outcome: ShareOfferOutcome;
  companyId: string;
  companyName: string;
  shares: number;
  price: number;
  recipientUserId: string;
  sellerUserId: string;
}): NotificationPayload {
  const details: StoredDetail[] = [
    { label: "Corporation", type: "text", value: input.companyName, companyId: input.companyId },
    { label: input.outcome === "rescinded" ? "From" : "Recipient", type: "user", value: input.outcome === "rescinded" ? input.sellerUserId : input.recipientUserId },
    { label: "Shares", type: "text", value: String(input.shares) },
    input.price === 0
      ? { label: input.outcome === "accepted" ? "Amount received" : "Total price", type: "text", value: "Gift" }
      : { label: input.outcome === "accepted" ? "Amount received" : "Total price", type: "money", value: String(input.price) },
  ];
  return {
    source: input.companyName,
    body: "",
    details,
  };
}

export function overlayShareOfferOutcome(
  sqlite: SqliteDatabase,
  input: {
    guildId: string;
    title: string;
    summary: string;
    payload: NotificationPayload;
    subjectType: string | null;
    subjectId: string | null;
    dedupeKey: string;
  },
): { title: string; summary: string; icon: string; payload: NotificationPayload } | null {
  const outcome = shareOfferOutcomeFromNotice(input);
  if (!outcome) return null;
  const snapshot = recoverShareOfferSnapshot(sqlite, input, outcome);
  const settings = guildMoney(sqlite, input.guildId);
  const copy = shareOfferOutcomeCopy(sqlite, input.guildId, snapshot, settings);
  return {
    title: copy.title,
    summary: copy.summary,
    icon: OUTCOME_ICONS[outcome],
    payload: {
      source: snapshot.companyName ?? input.payload.source,
      body: copy.body,
      details: copy.details.length > 0 ? copy.details : input.payload.details,
    },
  };
}

export function formatShareDetailDisplay(detail: { label: string; type: string; value: string }, fallback: string): string {
  if (detail.label === "Shares" || detail.label === "Shares sold" || detail.label === "Shares offered") {
    const shares = Number(detail.value);
    if (Number.isSafeInteger(shares) && shares > 0) return shareCountLabel(shares);
  }
  if ((detail.label === "Price" || detail.label === "Total price" || detail.label === "Amount received") && (detail.value === "0" || detail.value === "Gift")) {
    return "Gift";
  }
  return fallback;
}

function recoverShareOfferSnapshot(
  sqlite: SqliteDatabase,
  input: {
    guildId: string;
    title: string;
    summary: string;
    payload: NotificationPayload;
    subjectType: string | null;
    subjectId: string | null;
    dedupeKey: string;
  },
  outcome: ShareOfferOutcome,
): ShareOfferOutcomeSnapshot {
  const details = input.payload.details ?? [];
  const corporation = details.find((detail) => detail.label === "Corporation");
  const recipient = details.find((detail) => detail.label === "Recipient");
  const seller = details.find((detail) => detail.label === "From" || detail.label === "Seller");
  const sharesDetail = details.find((detail) => detail.label === "Shares" || detail.label === "Shares sold" || detail.label === "Shares offered");
  const priceDetail = details.find((detail) => detail.label === "Price" || detail.label === "Total price" || detail.label === "Amount received");
  const offerId = shareOfferIdFromNotice(input);
  const offer = offerId ? loadOffer(sqlite, input.guildId, offerId) : undefined;
  const companyId = corporation?.companyId ?? offer?.company_id ?? null;
  const liveCompany = companyId ? companyName(sqlite, input.guildId, companyId) : null;
  const snapshotName = corporation?.value?.trim() || input.payload.source?.trim() || null;
  return {
    outcome,
    companyId,
    companyName: snapshotName || liveCompany,
    shares: parseShares(sharesDetail?.value) ?? parseSharesFromText(input.payload.body) ?? parseSharesFromText(input.summary) ?? offer?.shares ?? null,
    price: parsePrice(priceDetail) ?? offer?.price ?? null,
    recipientUserId: recipient?.value ?? offer?.recipient_user_id ?? null,
    sellerUserId: seller?.value ?? offer?.seller_user_id ?? null,
  };
}

function shareOfferOutcomeCopy(
  sqlite: SqliteDatabase,
  guildId: string,
  snapshot: ShareOfferOutcomeSnapshot,
  money: { unit: MoneyUnit; symbol: string },
): { title: string; summary: string; body: string; details: StoredDetail[] } {
  const recipient = snapshot.recipientUserId ? displayUser(sqlite, snapshot.recipientUserId, { guildId }) : null;
  const seller = snapshot.sellerUserId ? displayUser(sqlite, snapshot.sellerUserId, { guildId }) : null;
  const company = snapshot.companyName;
  const shares = snapshot.shares !== null ? shareCountLabel(snapshot.shares) : null;
  const gift = snapshot.price === 0;
  const price = snapshot.price === null ? null : gift ? "a gift" : formatMoney(snapshot.price, money.unit, money.symbol);
  const details = snapshotDetails(snapshot);
  if (snapshot.outcome === "accepted") {
    return {
      title: OUTCOME_TITLES.accepted,
      summary: acceptedSummary(recipient, shares, company, gift, price),
      body: acceptedBody(recipient, shares, company, gift),
      details,
    };
  }
  if (snapshot.outcome === "declined") {
    return {
      title: OUTCOME_TITLES.declined,
      summary: declinedSummary(recipient, shares, company, gift),
      body: declinedBody(recipient, shares, company, gift),
      details,
    };
  }
  if (snapshot.outcome === "expired") {
    return {
      title: OUTCOME_TITLES.expired,
      summary: expiredSummary(recipient, shares, company, gift),
      body: expiredBody(recipient, shares, company, gift),
      details,
    };
  }
  return {
    title: OUTCOME_TITLES.rescinded,
    summary: rescindedSummary(seller, shares, company, gift),
    body: rescindedBody(seller, shares, company, gift),
    details,
  };
}

function snapshotDetails(snapshot: ShareOfferOutcomeSnapshot): StoredDetail[] {
  const details: StoredDetail[] = [];
  if (snapshot.companyName) {
    details.push({
      label: "Corporation",
      type: "text",
      value: snapshot.companyName,
      ...(snapshot.companyId ? { companyId: snapshot.companyId } : {}),
    });
  }
  if (snapshot.outcome === "rescinded") {
    if (snapshot.sellerUserId) details.push({ label: "From", type: "user", value: snapshot.sellerUserId });
  } else if (snapshot.recipientUserId) {
    details.push({ label: "Recipient", type: "user", value: snapshot.recipientUserId });
  }
  if (snapshot.shares !== null) details.push({ label: "Shares", type: "text", value: String(snapshot.shares) });
  if (snapshot.price !== null) {
    const label = snapshot.outcome === "accepted" ? "Amount received" : "Total price";
    details.push(snapshot.price === 0 ? { label, type: "text", value: "Gift" } : { label, type: "money", value: String(snapshot.price) });
  }
  return details;
}

function acceptedSummary(recipient: string | null, shares: string | null, company: string | null, gift: boolean, price: string | null): string {
  if (recipient && shares && company && gift) return `${recipient} accepted your gift of ${shares} of ${company}.`;
  if (recipient && shares && company && price) return `${recipient} purchased ${shares} of ${company} for ${price}.`;
  if (recipient && company) return `${recipient} accepted your share offer for ${company}.`;
  if (company) return `Your share offer for ${company} was accepted.`;
  return "Your share offer was accepted.";
}

function acceptedBody(recipient: string | null, shares: string | null, company: string | null, gift: boolean): string {
  if (recipient && shares && company && gift) return `${recipient} accepted your gift of ${shares} of ${company}.`;
  if (recipient && shares && company) return `${recipient} accepted your offer and purchased ${shares} of ${company}.`;
  if (recipient) return `${recipient} accepted your share offer.`;
  return "The recipient accepted your share offer.";
}

function declinedSummary(recipient: string | null, shares: string | null, company: string | null, gift: boolean): string {
  if (recipient && shares && company && gift) return `${recipient} declined your gift of ${shares} of ${company}.`;
  if (recipient && shares && company) return `${recipient} declined your offer of ${shares} of ${company}.`;
  if (recipient && company) return `${recipient} declined your share offer for ${company}.`;
  return "Your share offer was declined.";
}

function declinedBody(recipient: string | null, shares: string | null, company: string | null, gift: boolean): string {
  const offer = gift ? "gift" : "offer";
  if (recipient && shares && company) return `${recipient} declined your ${offer} of ${shares} of ${company}. No shares or money were transferred.`;
  if (recipient) return `${recipient} declined your share offer. No shares or money were transferred.`;
  return "The recipient declined the share offer. No shares or money were transferred.";
}

function expiredSummary(recipient: string | null, shares: string | null, company: string | null, gift: boolean): string {
  const offer = gift ? "gift" : "offer";
  if (recipient && shares && company) return `Your ${offer} of ${shares} of ${company} to ${recipient} expired.`;
  if (company) return `Your share offer for ${company} expired.`;
  return "Your share offer expired.";
}

function expiredBody(recipient: string | null, shares: string | null, company: string | null, gift: boolean): string {
  const offer = gift ? "gift" : "offer";
  if (recipient && shares && company) return `Your ${offer} of ${shares} of ${company} to ${recipient} expired after 7 days. No shares or money were transferred.`;
  return "The share offer expired after 7 days. No shares or money were transferred.";
}

function rescindedSummary(seller: string | null, shares: string | null, company: string | null, gift: boolean): string {
  const offer = gift ? "gift" : "offer";
  if (seller && shares && company) return `${seller} rescinded the ${offer} of ${shares} of ${company}.`;
  if (company) return `The share offer for ${company} was rescinded.`;
  return "The share offer was rescinded.";
}

function rescindedBody(seller: string | null, shares: string | null, company: string | null, gift: boolean): string {
  const offer = gift ? "gift" : "offer";
  if (seller && shares && company) return `${seller} rescinded the ${offer} of ${shares} of ${company}. No shares or money were transferred.`;
  if (seller) return `${seller} rescinded the share offer. No shares or money were transferred.`;
  return "The seller rescinded the share offer. No shares or money were transferred.";
}

function outcomeFromDedupe(dedupeKey: string): ShareOfferOutcome | null {
  const matched = dedupeKey.match(/^share_offer_outcome:so[0-9a-f]{24}:(accepted|declined|expired)$/);
  if (matched?.[1] && isShareOfferOutcome(matched[1])) return matched[1];
  if (/^share_offer_withdrawn:so[0-9a-f]{24}$/.test(dedupeKey)) return "rescinded";
  return null;
}

function loadOffer(sqlite: SqliteDatabase, guildId: string, offerId: string): OfferRow | undefined {
  return sqlite
    .prepare("SELECT id, company_id, seller_user_id, recipient_user_id, shares, price FROM share_offers WHERE guild_id = ? AND id = ?")
    .get(guildId, offerId) as OfferRow | undefined;
}

function companyName(sqlite: SqliteDatabase, guildId: string, companyId: string): string | null {
  const row = sqlite.prepare("SELECT name FROM companies WHERE guild_id = ? AND id = ?").get(guildId, companyId) as { name: string } | undefined;
  return row?.name ?? null;
}

function guildMoney(sqlite: SqliteDatabase, guildId: string): { unit: MoneyUnit; symbol: string } {
  const row = sqlite.prepare("SELECT currency_name AS currencyName, currency_symbol AS currencySymbol FROM guild_settings WHERE guild_id = ?").get(guildId) as
    | { currencyName: string; currencySymbol: string }
    | undefined;
  const symbol = row?.currencySymbol ?? "CR";
  return { unit: moneyUnitFor(row?.currencyName ?? "Credits", symbol), symbol };
}

function parseShares(value: string | undefined): number | null {
  if (!value) return null;
  const shares = Number(value);
  return Number.isSafeInteger(shares) && shares > 0 ? shares : null;
}

function parsePrice(detail: StoredDetail | undefined): number | null {
  if (!detail) return null;
  if (detail.value === "Gift") return 0;
  const price = Number(detail.value);
  return Number.isSafeInteger(price) && price >= 0 ? price : null;
}

function parseSharesFromText(text: string | undefined): number | null {
  if (!text) return null;
  const matched = text.match(/\b(\d+) shares?\b/i);
  return matched?.[1] ? parseShares(matched[1]) : null;
}
