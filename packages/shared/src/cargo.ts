import { z } from "zod";
import { MAX_MONEY, snowflakeSchema } from "./settings.js";

export const CARGO_NOTICE_VERSION = "2026-12-30";

export const CARGO_RUN_STATES = [
  "active",
  "paused",
  "ended",
  "submitted",
  "paid",
  "denied",
  "loss_recorded",
  "cancelled",
  "reversed",
] as const;
export type CargoRunState = (typeof CARGO_RUN_STATES)[number];

export const CARGO_CLOSED_STATES = ["paid", "denied", "loss_recorded", "cancelled", "reversed"] as const;
export type CargoClosedState = (typeof CARGO_CLOSED_STATES)[number];

export const CARGO_OUTCOMES = ["delivered", "sunk", "abandoned", "cargo_lost", "cancel_request"] as const;
export type CargoOutcome = (typeof CARGO_OUTCOMES)[number];

export const DEPARTURE_STATUSES = ["yes", "no", "unknown"] as const;
export type DepartureStatus = (typeof DEPARTURE_STATUSES)[number];

export const CARGO_TYPES = ["coal", "oil", "large_crate", "small_crate", "car", "log_10m", "log_5m"] as const;
export type CargoType = (typeof CARGO_TYPES)[number];

export const PROPULSIONS = ["diesel", "steam", "sail"] as const;
export type Propulsion = (typeof PROPULSIONS)[number];

export const RULE_CLASSES = ["check", "blocking", "discretionary", "adjusting", "information"] as const;
export type RuleClass = (typeof RULE_CLASSES)[number];

export const FINDING_STATUSES = ["open", "confirmed", "excepted", "dismissed", "superseded"] as const;
export type FindingStatus = (typeof FINDING_STATUSES)[number];

export const CARGO_QUEUES = ["none", "waiting", "flagged", "review", "live"] as const;
export type CargoQueue = (typeof CARGO_QUEUES)[number];

export const REVIEWER_QUEUE_SCOPES = ["review", "flagged", "live", "waiting", "history"] as const;
export type ReviewerQueueScope = (typeof REVIEWER_QUEUE_SCOPES)[number];

export const EVIDENCE_CATEGORIES = [
  "before_loading",
  "during_loading",
  "departure",
  "during_voyage",
  "arrival",
  "distance_calculator",
  "cargo_amount",
  "during_unloading",
  "fully_unloaded",
  "proof_of_mass",
  "loss",
  "other",
] as const;
export type EvidenceCategory = (typeof EVIDENCE_CATEGORIES)[number];

export const DEPARTURE_PHOTO_CATEGORIES = [
  "departure",
  "during_voyage",
  "arrival",
  "during_unloading",
  "fully_unloaded",
] as const;

export const ARRIVAL_PHOTO_CATEGORIES = ["arrival", "during_unloading", "fully_unloaded"] as const;

export const FULL_LOSS_OUTCOMES = ["sunk", "abandoned", "cargo_lost"] as const;
export type FullLossOutcome = (typeof FULL_LOSS_OUTCOMES)[number];

export type RouteStopTone = "neutral" | "confirmed" | "failed";

export const READING_CATEGORIES = ["distance_calculator", "cargo_amount"] as const;

export const cargoRunIdSchema = z.string().regex(/^v[0-9a-f]{24}$/);
export const cargoEvidenceIdSchema = z.string().regex(/^ev[0-9a-f]{24}$/);
export const cargoVesselIdSchema = z.string().regex(/^vs[0-9a-f]{24}$/);
export const cargoFindingIdSchema = z.string().regex(/^fd[0-9a-f]{24}$/);
export const cargoEvidenceRequestIdSchema = z.string().regex(/^er[0-9a-f]{24}$/);
export const cargoPortIdSchema = z.string().regex(/^pt[0-9a-f]{24}$/);
export const cargoRulesetIdSchema = z.string().regex(/^rs[0-9a-f]{24}$/);
export const cargoRequestIdSchema = z.string().trim().min(8).max(80);

export const cargoQueueSchema = z.enum(CARGO_QUEUES);
export const reviewerQueueScopeSchema = z.enum(REVIEWER_QUEUE_SCOPES);
export const cargoRunStateSchema = z.enum(CARGO_RUN_STATES);
export const cargoOutcomeSchema = z.enum(CARGO_OUTCOMES);
export const departureStatusSchema = z.enum(DEPARTURE_STATUSES);
export const cargoTypeSchema = z.enum(CARGO_TYPES);
export const propulsionSchema = z.enum(PROPULSIONS);
export const ruleClassSchema = z.enum(RULE_CLASSES);
export const findingStatusSchema = z.enum(FINDING_STATUSES);
export const evidenceCategorySchema = z.enum(EVIDENCE_CATEGORIES);

export type CargoRule = {
  id: string;
  class: RuleClass;
  label: string;
};

export const CARGO_RULES: readonly CargoRule[] = [
  { id: "distance_short", class: "check", label: "Travelled distance under 10 km" },
  { id: "speed_high", class: "check", label: "Maximum speed over 20 kn" },
  { id: "nothing_delivered", class: "check", label: "Nothing delivered, or payout below 1" },
  { id: "quantities", class: "check", label: "Loaded, delivered and lost quantities do not agree" },
  { id: "over_capacity", class: "blocking", label: "Loaded cargo over capacity" },
  { id: "voyage_age", class: "blocking", label: "Voyage older than one calendar month" },
  { id: "deemed_sunk", class: "blocking", label: "Over 30 days at sea" },
  { id: "unregistered", class: "blocking", label: "Ship declared unregistered" },
  { id: "calculator_missing", class: "blocking", label: "Calculator photo missing or unreadable" },
  { id: "declared_exception", class: "blocking", label: "Player declared an exception" },
  { id: "seed_or_host", class: "blocking", label: "Seed other than 8066, or not hosted in multiplayer by the operator" },
  { id: "component_mods", class: "blocking", label: "Component mods during transport" },
  { id: "time_weather", class: "blocking", label: "Time or weather overrides away from loading and unloading" },
  { id: "sleep_weather", class: "blocking", label: "Sleeping to avoid weather" },
  { id: "infinite_fuel", class: "blocking", label: "Infinite fuel or electricity" },
  { id: "map_aids", class: "blocking", label: "Map players, map vehicles or 3D waypoints left on" },
  { id: "forbidden_equipment", class: "blocking", label: "Forbidden equipment on the ship" },
  { id: "noclip_teleport", class: "blocking", label: "Abuse of no-clip or teleport" },
  { id: "dock_limit", class: "blocking", label: "More than one coal dock or three oil docks" },
  { id: "cargo_handling", class: "blocking", label: "Cargo spawned, repaired, or not unloaded where required" },
  { id: "unknown_port", class: "blocking", label: "Unrecognized port" },
  { id: "detour", class: "discretionary", label: "Detour" },
  { id: "attendance", class: "discretionary", label: "Voice or stream absence" },
  { id: "missing_photo", class: "discretionary", label: "Missing photo" },
  { id: "custom_car", class: "discretionary", label: "Custom car without proof of mass" },
  { id: "nav_assist", class: "adjusting", label: "Radio direction finding or inertial navigation" },
  { id: "auxiliary_engine", class: "adjusting", label: "Auxiliary engine" },
  { id: "registration_pending", class: "information", label: "Registration pending" },
  { id: "information", class: "information", label: "Other information" },
];

export const CARGO_RULE_BY_ID: ReadonlyMap<string, CargoRule> = new Map(CARGO_RULES.map((rule) => [rule.id, rule]));

export type CargoRates = {
  coalMillionths: bigint;
  oilMillionths: bigint;
  largeCrateMillionths: bigint;
  smallCrateMillionths: bigint;
  carMillionths: bigint;
  log10mMillionths: bigint;
  log5mMillionths: bigint;
};

export type CargoBonuses = {
  distanceBpsPer20km: number;
  speedBps: number;
  steamBps: number;
  sailBps: number;
};

export type CargoLimits = {
  coal: number;
  oil: number;
  cars: number;
  crateHalfUnits: number;
  logHalfUnits: number;
  minDistanceMetres: number;
  maxSpeedHundredths: number;
};

export const DEFAULT_CARGO_RATES: CargoRates = {
  coalMillionths: 3_500n,
  oilMillionths: 200n,
  largeCrateMillionths: 12_000_000n,
  smallCrateMillionths: 5_000_000n,
  carMillionths: 10_000_000n,
  log10mMillionths: 12_000_000n,
  log5mMillionths: 5_000_000n,
};

export const DEFAULT_CARGO_BONUSES: CargoBonuses = {
  distanceBpsPer20km: 500,
  speedBps: 500,
  steamBps: 500,
  sailBps: 3_500,
};

export const DEFAULT_CARGO_LIMITS: CargoLimits = {
  coal: 200_000,
  oil: 2_000_000,
  cars: 30,
  crateHalfUnits: 100,
  logHalfUnits: 50,
  minDistanceMetres: 10_000,
  maxSpeedHundredths: 2_000,
};

export type CargoLineInput = {
  type: CargoType;
  loaded: number | null;
  delivered: number | null;
  lost: number | null;
};

export type CargoPayoutInput = {
  lines: { type: CargoType; delivered: number }[];
  travelledMetres: number;
  maxSpeedHundredths: number;
  propulsion: Propulsion;
  auxiliaryEngine?: boolean;
  assistMostOfTrip?: boolean;
  assistPropulsion?: Propulsion | null;
  assistAuxiliaryEngine?: boolean;
  distanceBonusRemoved?: boolean;
  sailBonusRemoved?: boolean;
  rates?: CargoRates;
  bonuses?: CargoBonuses;
};

export type CargoPayoutResult = {
  baseMillionths: string;
  distanceBps: number;
  speedBps: number;
  propulsionBps: number;
  bonusBps: number;
  exactMillionthsNumerator: string;
  exactMillionthsDenominator: string;
  amount: number;
  payable: boolean;
};

const RATE_BY_TYPE: Record<CargoType, keyof CargoRates> = {
  coal: "coalMillionths",
  oil: "oilMillionths",
  large_crate: "largeCrateMillionths",
  small_crate: "smallCrateMillionths",
  car: "carMillionths",
  log_10m: "log10mMillionths",
  log_5m: "log5mMillionths",
};

export function isClosedState(state: CargoRunState): boolean {
  return (CARGO_CLOSED_STATES as readonly string[]).includes(state);
}

export function canPlayerUploadEvidence(state: string, openRequestStatus?: string | null): boolean {
  if (state === "active" || state === "paused" || state === "ended") return true;
  return state === "submitted" && openRequestStatus === "open";
}

export function isFullLossOutcome(outcome: string | null | undefined): outcome is FullLossOutcome {
  return outcome === "sunk" || outcome === "abandoned" || outcome === "cargo_lost";
}

export function lossOutcomeLabel(outcome: string | null | undefined): string {
  if (outcome === "sunk") return "Vessel sank";
  if (outcome === "abandoned") return "Vessel abandoned";
  if (outcome === "cargo_lost") return "All cargo lost";
  return "Loss recorded";
}

export function voyageArrived(input: {
  state: string;
  outcome?: string | null;
  evidenceCategories: readonly string[];
}): boolean {
  if (input.outcome === "delivered" || input.state === "paid") return true;
  return input.evidenceCategories.some((category) => (ARRIVAL_PHOTO_CATEGORIES as readonly string[]).includes(category));
}

export type DestinationArrival = "confirmed" | "failed" | "unknown";

export function voyageDestinationArrival(input: {
  state: string;
  outcome?: string | null;
  evidenceCategories: readonly string[];
}): DestinationArrival {
  if (voyageArrived(input)) return "confirmed";
  if ((input.state === "submitted" || input.state === "loss_recorded") && (input.outcome === "sunk" || input.outcome === "abandoned")) {
    return "failed";
  }
  return "unknown";
}

export function voyageRouteProgress(input: {
  departure: string;
  state: string;
  outcome?: string | null;
  evidenceCategories: readonly string[];
}): { departure: RouteStopTone; destination: RouteStopTone } {
  const arrival = voyageDestinationArrival(input);
  return {
    departure: input.departure === "yes" ? "confirmed" : "neutral",
    destination: arrival === "confirmed" ? "confirmed" : arrival === "failed" ? "failed" : "neutral",
  };
}

export function routeStopLabel(stop: "departure" | "destination", tone: RouteStopTone): string {
  if (stop === "departure") return tone === "confirmed" ? "Departure confirmed" : "Departure not confirmed";
  if (tone === "confirmed") return "Arrival confirmed";
  if (tone === "failed") return "Destination not reached";
  return "Arrival not confirmed";
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

export function resolveCargoTimeZone(value: string | null | undefined): string {
  const timeZone = (value ?? "").trim() || "UTC";
  if (!isValidTimeZone(timeZone)) throw new Error("invalid time zone");
  return timeZone;
}

export function calendarMonthInTimeZone(iso: string, timeZone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) throw new Error("invalid time");
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit" }).formatToParts(date);
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  if (!year || !month) throw new Error("invalid time");
  return `${year}-${month}`;
}

export function currentCalendarMonth(now: Date, timeZone: string): string {
  return calendarMonthInTimeZone(now.toISOString(), timeZone);
}

export function cargoMonthLabel(yearMonth: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(yearMonth);
  if (!match) return yearMonth;
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1)).toLocaleDateString("en-GB", { month: "long", timeZone: "UTC" });
}

export function voyageHistoryMonth(run: { closedAt?: string | null; submittedAt?: string | null; startedAt: string }, timeZone: string): string {
  return calendarMonthInTimeZone(run.closedAt ?? run.submittedAt ?? run.startedAt, timeZone);
}

export function isUnfinishedState(state: CargoRunState): boolean {
  return state === "active" || state === "paused" || state === "ended" || state === "submitted";
}

export function jsonSafe(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map((item) => jsonSafe(item));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) out[key] = jsonSafe(item);
    return out;
  }
  return value;
}

export function assertNoBigInt(value: unknown, path = "value"): void {
  if (typeof value === "bigint") throw new Error(`BigInt reached JSON at ${path}`);
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoBigInt(item, `${path}[${index}]`));
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) assertNoBigInt(item, `${path}.${key}`);
  }
}

function asBigInt(value: number, label: string): bigint {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${label} must be a whole non-negative number`);
  return BigInt(value);
}

function roundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new Error("denominator");
  if (numerator < 0n) throw new Error("numerator");
  return (numerator + denominator / 2n) / denominator;
}

export function rateFor(type: CargoType, rates: CargoRates = DEFAULT_CARGO_RATES): bigint {
  return rates[RATE_BY_TYPE[type]];
}

export function propulsionForPayout(input: CargoPayoutInput): { propulsion: Propulsion; auxiliaryEngine: boolean } {
  if (input.assistMostOfTrip && input.assistPropulsion) {
    return { propulsion: input.assistPropulsion, auxiliaryEngine: input.assistAuxiliaryEngine === true };
  }
  return { propulsion: input.propulsion, auxiliaryEngine: input.auxiliaryEngine === true };
}

export function calculateCargoPayout(input: CargoPayoutInput): CargoPayoutResult {
  const rates = input.rates ?? DEFAULT_CARGO_RATES;
  const bonuses = input.bonuses ?? DEFAULT_CARGO_BONUSES;
  let base = 0n;
  for (const line of input.lines) {
    base += asBigInt(line.delivered, "delivered") * rateFor(line.type, rates);
  }
  const distanceBps =
    input.distanceBonusRemoved === true
      ? 0
      : Math.floor(Math.max(0, input.travelledMetres) / 20_000) * bonuses.distanceBpsPer20km;
  const speedBps = input.maxSpeedHundredths < 1_500 ? bonuses.speedBps : 0;
  const drive = propulsionForPayout(input);
  let propulsionBps = 0;
  if (drive.propulsion === "steam") propulsionBps = bonuses.steamBps;
  if (drive.propulsion === "sail" && !drive.auxiliaryEngine && input.sailBonusRemoved !== true) propulsionBps = bonuses.sailBps;
  const bonusBps = distanceBps + speedBps + propulsionBps;
  const numerator = base * BigInt(10_000 + bonusBps);
  const denominator = 10_000n * 1_000_000n;
  const amountBig = roundHalfUp(numerator, denominator);
  const amount = Number(amountBig);
  const payable = Number.isSafeInteger(amount) && amount >= 1 && amount <= MAX_MONEY;
  return {
    baseMillionths: base.toString(),
    distanceBps,
    speedBps,
    propulsionBps,
    bonusBps,
    exactMillionthsNumerator: numerator.toString(),
    exactMillionthsDenominator: denominator.toString(),
    amount,
    payable,
  };
}

export function crateHalfUnits(lines: { type: CargoType; loaded: number }[]): number {
  let half = 0;
  for (const line of lines) {
    if (line.type === "large_crate") half += line.loaded * 2;
    if (line.type === "small_crate") half += line.loaded;
  }
  return half;
}

export function logHalfUnits(lines: { type: CargoType; loaded: number }[]): number {
  let half = 0;
  for (const line of lines) {
    if (line.type === "log_10m") half += line.loaded * 2;
    if (line.type === "log_5m") half += line.loaded;
  }
  return half;
}

export function capacityExceeded(
  lines: { type: CargoType; loaded: number }[],
  limits: CargoLimits = DEFAULT_CARGO_LIMITS,
): boolean {
  let coal = 0;
  let oil = 0;
  let cars = 0;
  for (const line of lines) {
    if (line.type === "coal") coal += line.loaded;
    if (line.type === "oil") oil += line.loaded;
    if (line.type === "car") cars += line.loaded;
  }
  return (
    coal > limits.coal ||
    oil > limits.oil ||
    cars > limits.cars ||
    crateHalfUnits(lines) > limits.crateHalfUnits ||
    logHalfUnits(lines) > limits.logHalfUnits
  );
}

export function quantitiesAgree(line: CargoLineInput): boolean {
  if (line.loaded === null || line.delivered === null || line.lost === null) return false;
  if (![line.loaded, line.delivered, line.lost].every((value) => Number.isSafeInteger(value) && value >= 0)) return false;
  return line.loaded === line.delivered + line.lost;
}

export function calendarMonthAfter(iso: string): Date {
  const start = new Date(iso);
  if (Number.isNaN(start.getTime())) throw new Error("invalid time");
  const year = start.getUTCFullYear();
  const month = start.getUTCMonth() + 1;
  const day = start.getUTCDate();
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(
    Date.UTC(year, month, Math.min(day, lastDay), start.getUTCHours(), start.getUTCMinutes(), start.getUTCSeconds(), start.getUTCMilliseconds()),
  );
}

export function olderThanCalendarMonth(startIso: string, submissionIso: string): boolean {
  return new Date(submissionIso).getTime() > calendarMonthAfter(startIso).getTime();
}

export function moreThan30DaysAtSea(startIso: string, endIso: string): boolean {
  return new Date(endIso).getTime() - new Date(startIso).getTime() > 30 * 24 * 60 * 60 * 1000;
}

export function isOverdue(startIso: string, nowIso: string, submitted: boolean): boolean {
  if (submitted) return false;
  return new Date(nowIso).getTime() - new Date(startIso).getTime() >= 30 * 24 * 60 * 60 * 1000;
}

export type DepartureEvidence = {
  categories: readonly string[];
  travelledMetres: number | null;
  outcome?: CargoOutcome | null;
  reviewerDecision?: "yes" | "no" | null;
  cancelled?: boolean;
  startedAt?: string;
  cancelledAt?: string;
};

export function observedDeparture(input: DepartureEvidence): boolean {
  if (input.reviewerDecision === "yes") return true;
  if (input.categories.some((category) => (DEPARTURE_PHOTO_CATEGORIES as readonly string[]).includes(category))) return true;
  if (input.travelledMetres !== null && input.travelledMetres > 0) return true;
  if (input.outcome === "sunk" || input.outcome === "abandoned") return true;
  return false;
}

export function departureStatus(input: DepartureEvidence): DepartureStatus {
  if (input.reviewerDecision === "yes") return "yes";
  if (input.reviewerDecision === "no") return "no";
  if (observedDeparture(input)) return "yes";
  if (
    input.cancelled === true &&
    input.startedAt &&
    input.cancelledAt &&
    new Date(input.cancelledAt).getTime() - new Date(input.startedAt).getTime() <= 10 * 60 * 1000
  ) {
    return "no";
  }
  return "unknown";
}

export type FindingView = {
  ruleId: string;
  class: RuleClass;
  status: FindingStatus;
};

export function findingHoldsPayment(finding: FindingView): boolean {
  if (finding.status === "open") return true;
  if (finding.status === "confirmed" && finding.class === "blocking") return true;
  return false;
}

export function holdsPayment(input: {
  findings: FindingView[];
  failedCheck: boolean;
  outcome: CargoOutcome | null;
  attendanceVerificationRequired: boolean;
  attendanceVerified: boolean;
  calculatorVerificationRequired?: boolean;
  calculatorVerified?: boolean;
}): boolean {
  if (input.findings.some(findingHoldsPayment)) return true;
  if (input.failedCheck) return true;
  if (input.outcome !== null && input.outcome !== "delivered") return true;
  if (input.attendanceVerificationRequired && !input.attendanceVerified) return true;
  if (input.calculatorVerificationRequired && !input.calculatorVerified) return true;
  return false;
}

export type QueueInput = {
  state: CargoRunState;
  openEvidenceRequest: boolean;
  holding: boolean;
  overdue: boolean;
  openOrBlockingConfirmedFinding: boolean;
};

/**
 * Deterministic reviewer placement. Each voyage occupies exactly one queue.
 * Precedence:
 * 1. History (`none`) — paid, denied, cancelled, loss-recorded, reversed
 * 2. Awaiting evidence (`waiting`) — player has not yet replied to an open request
 * 3. Flagged — submitted voyages that hold payment, plus unfinished overdue or finding holds
 * 4. Pending review (`review`) — remaining submitted voyages
 * 5. Underway (`live`) — remaining active, paused, and finishing voyages
 * An answered evidence request is not `openEvidenceRequest`; the voyage returns to 3–5.
 */
export function queueOf(voyage: QueueInput): CargoQueue {
  if (isClosedState(voyage.state)) return "none";
  if (voyage.openEvidenceRequest) return "waiting";
  if (voyage.state === "submitted" && voyage.holding) return "flagged";
  if (voyage.state === "submitted") return "review";
  if (voyage.overdue || voyage.openOrBlockingConfirmedFinding) return "flagged";
  return "live";
}

export function reviewerScopeOf(queue: CargoQueue): ReviewerQueueScope {
  return queue === "none" ? "history" : queue;
}

export function isReviewerQueueScope(value: string | null | undefined): value is ReviewerQueueScope {
  return Boolean(value && (REVIEWER_QUEUE_SCOPES as readonly string[]).includes(value));
}

export function normalizeReviewerScope(value: string | null | undefined): ReviewerQueueScope | null {
  if (value === "underway") return "live";
  return isReviewerQueueScope(value) ? value : null;
}

export function requiredPhotoCategories(types: readonly CargoType[], customCar = false): EvidenceCategory[] {
  const categories: EvidenceCategory[] = [
    "before_loading",
    "during_loading",
    "departure",
    "during_voyage",
    "arrival",
    "distance_calculator",
  ];
  if (types.includes("coal") || types.includes("oil")) categories.push("cargo_amount");
  if (types.some((type) => type === "large_crate" || type === "small_crate" || type === "car" || type === "log_10m" || type === "log_5m")) {
    categories.push("during_unloading", "fully_unloaded");
  }
  if (customCar) categories.push("proof_of_mass");
  return categories;
}

export function optionalPhotoCategories(types: readonly CargoType[], customCar = false): EvidenceCategory[] {
  const required = new Set(requiredPhotoCategories(types, customCar));
  return EVIDENCE_CATEGORIES.filter((category) => !required.has(category));
}

export function voyageRequiredPhotoCategories(
  types: readonly CargoType[],
  customCar: boolean,
  outcome?: string | null,
  state?: string | null,
): EvidenceCategory[] {
  if (isFullLossOutcome(outcome) && (state === "submitted" || state === "loss_recorded")) return [];
  return requiredPhotoCategories(types, customCar);
}

export const PHOTO_CATEGORY_LABELS: Record<EvidenceCategory, string> = {
  before_loading: "Before loading",
  during_loading: "During loading",
  departure: "Departure",
  during_voyage: "During voyage",
  arrival: "Arrival",
  distance_calculator: "Distance calculator",
  cargo_amount: "Cargo amount",
  during_unloading: "During unloading",
  fully_unloaded: "Fully unloaded",
  proof_of_mass: "Proof of mass",
  loss: "Loss",
  other: "Other",
};

export function photoCategoryLabel(category: string): string {
  return PHOTO_CATEGORY_LABELS[category as EvidenceCategory] ?? category.replaceAll("_", " ");
}

export function evidenceCategoryProgress(
  required: readonly EvidenceCategory[],
  photos: readonly { category: string }[],
): { completed: number; required: number; fulfilled: EvidenceCategory[] } {
  const present = new Set(photos.map((photo) => photo.category));
  const fulfilled = required.filter((category) => present.has(category));
  return { completed: fulfilled.length, required: required.length, fulfilled };
}

export function attendanceComplete(activeMs: number, absentMs: number, unknownMs: number): boolean {
  if (activeMs <= 0) return absentMs < 60_000 && unknownMs < 60_000;
  const onePercent = activeMs * 0.01;
  return absentMs < 60_000 && unknownMs < 60_000 && absentMs < onePercent && unknownMs < onePercent;
}

export type AttendanceCoverage = {
  activeMs: number;
  voicePresentMs: number;
  voiceAbsentMs: number;
  voiceUnknownMs: number;
  streamPresentMs: number;
  streamAbsentMs: number;
  streamUnknownMs: number;
  voiceObserved?: boolean;
  streamObserved?: boolean;
};

function presentMs(present: number | undefined, activeMs: number, absentMs: number, unknownMs: number): number {
  if (typeof present === "number" && Number.isFinite(present)) return Math.max(0, present);
  return Math.max(0, activeMs - absentMs - unknownMs);
}

export function attendanceCoverageFromStored(
  stored: (Partial<AttendanceCoverage> & { voiceObserved?: boolean; streamObserved?: boolean }) | null | undefined,
): AttendanceCoverage | null {
  if (!stored) return null;
  const activeMs = Math.max(0, stored.activeMs ?? 0);
  const voiceAbsentMs = Math.max(0, stored.voiceAbsentMs ?? 0);
  const voiceUnknownMs = Math.max(0, stored.voiceUnknownMs ?? 0);
  const streamAbsentMs = Math.max(0, stored.streamAbsentMs ?? 0);
  const streamUnknownMs = Math.max(0, stored.streamUnknownMs ?? 0);
  if (
    activeMs === 0 &&
    voiceAbsentMs === 0 &&
    voiceUnknownMs === 0 &&
    streamAbsentMs === 0 &&
    streamUnknownMs === 0 &&
    stored.voicePresentMs == null &&
    stored.streamPresentMs == null
  ) {
    return null;
  }
  return {
    activeMs,
    voicePresentMs: presentMs(stored.voicePresentMs, activeMs, voiceAbsentMs, voiceUnknownMs),
    voiceAbsentMs,
    voiceUnknownMs,
    streamPresentMs: presentMs(stored.streamPresentMs, activeMs, streamAbsentMs, streamUnknownMs),
    streamAbsentMs,
    streamUnknownMs,
    voiceObserved: stored.voiceObserved,
    streamObserved: stored.streamObserved,
  };
}

function negligibleUnknownWithKnownAbsence(absentMs: number, unknownMs: number, activeMs: number): boolean {
  return absentMs > 0 && unknownMs < 500 && unknownMs < activeMs * 0.005;
}

function channelNeedsAttendanceVerification(
  presentMsValue: number,
  absentMs: number,
  unknownMs: number,
  observedPresent: boolean | undefined,
  activeMs: number,
): boolean {
  if (presentMsValue > 0 || observedPresent === true) return false;
  if (unknownMs > 0) return !negligibleUnknownWithKnownAbsence(absentMs, unknownMs, activeMs);
  if (absentMs > 0) return false;
  return true;
}

/** Unknown or unavailable observation still needs independent verification. Known absence does not. */
export function attendanceVerificationRequired(coverage: AttendanceCoverage | null): boolean {
  if (!coverage) return true;
  return (
    channelNeedsAttendanceVerification(
      coverage.voicePresentMs,
      coverage.voiceAbsentMs,
      coverage.voiceUnknownMs,
      coverage.voiceObserved,
      coverage.activeMs,
    ) ||
    channelNeedsAttendanceVerification(
      coverage.streamPresentMs,
      coverage.streamAbsentMs,
      coverage.streamUnknownMs,
      coverage.streamObserved,
      coverage.activeMs,
    )
  );
}

/**
 * Known absence that previously blocked payment because a channel was never present.
 * Partial absence after some confirmed presence stays on the existing discretionary path.
 */
export function attendanceAbsenceRestriction(coverage: AttendanceCoverage | null): boolean {
  if (!coverage) return false;
  if (coverage.activeMs <= 0) return false;
  const absentMs = coverage.voiceAbsentMs + coverage.streamAbsentMs;
  if (attendanceComplete(coverage.activeMs, absentMs, 0)) return false;
  const voiceKnownAbsence = coverage.voicePresentMs <= 0 && coverage.voiceAbsentMs > 0;
  const streamKnownAbsence = coverage.streamPresentMs <= 0 && coverage.streamAbsentMs > 0;
  return voiceKnownAbsence || streamKnownAbsence;
}

export function attendanceAbsenceResolved(findings: readonly { ruleId: string; status: string }[]): boolean {
  return findings.some((finding) => finding.ruleId === "attendance" && (finding.status === "excepted" || finding.status === "dismissed"));
}

function formatMinutes(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return `${Math.round(ms / 1000)}s`;
  return `${minutes}m`;
}

function share(part: number, whole: number): number {
  if (whole <= 0) return 0;
  return Math.round((part / whole) * 100);
}

export function attendanceRow(input: {
  activeMs: number;
  voiceAbsentMs: number;
  voiceUnknownMs: number;
  streamAbsentMs: number;
  streamUnknownMs: number;
}): { complete: boolean; text: string } {
  const absentMs = input.voiceAbsentMs + input.streamAbsentMs;
  const unknownMs = input.voiceUnknownMs + input.streamUnknownMs;
  if (attendanceComplete(input.activeMs, absentMs, unknownMs)) {
    return { complete: true, text: "Complete" };
  }
  const parts: string[] = [];
  if (input.voiceAbsentMs > 0) parts.push(`Voice absent ${formatMinutes(input.voiceAbsentMs)} · ${share(input.voiceAbsentMs, input.activeMs)}%`);
  if (input.voiceUnknownMs > 0) parts.push(`Voice unknown ${formatMinutes(input.voiceUnknownMs)} · ${share(input.voiceUnknownMs, input.activeMs)}%`);
  if (input.streamAbsentMs > 0) parts.push(`Stream absent ${formatMinutes(input.streamAbsentMs)} · ${share(input.streamAbsentMs, input.activeMs)}%`);
  if (input.streamUnknownMs > 0) parts.push(`Stream unknown ${formatMinutes(input.streamUnknownMs)} · ${share(input.streamUnknownMs, input.activeMs)}%`);
  return { complete: false, text: parts.join(" · ") || "Complete" };
}

export function evaluateChecks(input: {
  travelledMetres: number | null;
  maxSpeedHundredths: number | null;
  lines: CargoLineInput[];
  payoutAmount: number | null;
  limits?: CargoLimits;
}): string[] {
  const limits = input.limits ?? DEFAULT_CARGO_LIMITS;
  const failed: string[] = [];
  if (input.travelledMetres !== null && input.travelledMetres < limits.minDistanceMetres) failed.push("distance_short");
  if (input.maxSpeedHundredths !== null && input.maxSpeedHundredths > limits.maxSpeedHundredths) failed.push("speed_high");
  const delivered = input.lines.reduce((sum, line) => sum + (line.delivered ?? 0), 0);
  if (delivered <= 0 || (input.payoutAmount !== null && input.payoutAmount < 1)) failed.push("nothing_delivered");
  if (input.lines.some((line) => line.loaded !== null && line.delivered !== null && line.lost !== null && !quantitiesAgree(line))) {
    failed.push("quantities");
  }
  return failed;
}

export function allowedFindingAction(ruleClass: RuleClass, action: "confirm" | "except" | "dismiss" | "reopen"): boolean {
  if (action === "dismiss" || action === "reopen") return true;
  if (action === "except") return ruleClass === "discretionary";
  if (action === "confirm") return ruleClass !== "discretionary";
  return false;
}

export const cargoCapabilitySchema = z.object({
  owner: z.boolean(),
  administrator: z.boolean(),
  manageGuild: z.boolean(),
  reviewer: z.boolean(),
});

export function hasCargoReviewerAccess(
  capabilities: { owner?: boolean; administrator?: boolean; reviewer?: boolean } | null | undefined,
): boolean {
  return Boolean(capabilities && (capabilities.reviewer || capabilities.owner || capabilities.administrator));
}

export const cargoMeSchema = z.object({
  capabilities: cargoCapabilitySchema.nullable(),
  unavailable: z.boolean(),
  cargoVisible: z.boolean(),
  moduleEnabled: z.boolean(),
  accessOn: z.boolean(),
  reviewCount: z.number().int().nonnegative(),
  flaggedCount: z.number().int().nonnegative(),
  waitingCount: z.number().int().nonnegative().default(0),
  liveCount: z.number().int().nonnegative().default(0),
  historyCount: z.number().int().nonnegative().default(0),
  consent: z.object({
    accepted: z.boolean(),
    noticeVersion: z.string(),
    readingAvailable: z.boolean(),
  }),
  dashboard: z
    .object({
      earnings: z.number().int(),
      paidRuns: z.number().int().nonnegative(),
      distanceMetres: z.number().int().nonnegative(),
      awaitingReview: z.number().int().nonnegative(),
      currencySymbol: z.string(),
      moneyUnit: z.enum(["usd", "custom"]),
      month: z.string().regex(/^\d{4}-\d{2}$/).optional(),
      timeZone: z.string().optional(),
    })
    .optional(),
});

export const cargoPortSchema = z.object({
  id: cargoPortIdSchema,
  name: z.string(),
  abbreviation: z.string(),
  active: z.boolean(),
  revision: z.number().int().positive(),
});

export const cargoVesselSchema = z.object({
  id: cargoVesselIdSchema,
  name: z.string(),
  propulsion: propulsionSchema,
  auxiliaryEngine: z.boolean(),
  companyId: z.string().nullable(),
  registrationStatus: z.enum(["registered", "pending", "unregistered"]),
  navigationAids: z.boolean(),
  archived: z.boolean(),
  revision: z.number().int().positive(),
});

export const cargoLineSchema = z.object({
  type: cargoTypeSchema,
  loaded: z.number().int().nonnegative().nullable(),
  delivered: z.number().int().nonnegative().nullable(),
  lost: z.number().int().nonnegative().nullable(),
});

export const cargoEvidenceItemSchema = z.object({
  id: cargoEvidenceIdSchema,
  category: evidenceCategorySchema,
  resized: z.boolean(),
  removed: z.boolean(),
  reviewerOnly: z.boolean(),
  createdAt: z.string(),
  readingStatus: z.enum(["none", "pending", "done", "failed", "cancelled"]).nullable(),
  cargoType: cargoTypeSchema.nullable().optional(),
  decodedOk: z.boolean().nullable().optional(),
});

export const cargoFindingSchema = z.object({
  id: cargoFindingIdSchema,
  ruleId: z.string(),
  class: ruleClassSchema,
  status: findingStatusSchema,
  source: z.enum(["automatic", "player", "reviewer"]),
  playerMessage: z.string().nullable(),
  internalNote: z.string().nullable(),
  reason: z.string().nullable(),
});

export const cargoPlayerRunSchema = z.object({
  id: cargoRunIdSchema,
  number: z.number().int().positive(),
  state: cargoRunStateSchema,
  outcome: cargoOutcomeSchema.nullable(),
  departure: departureStatusSchema,
  version: z.number().int().positive(),
  editVersion: z.number().int().positive(),
  vesselName: z.string(),
  fromPort: z.string(),
  toPort: z.string(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  submittedAt: z.string().nullable(),
  closedAt: z.string().nullable(),
  lines: z.array(cargoLineSchema),
  travelledMetres: z.number().int().nullable(),
  directMetres: z.number().int().nullable(),
  maxSpeedHundredths: z.number().int().nullable(),
  estimate: z.number().int().nullable(),
  photosRemoved: z.boolean(),
  evidence: z.array(cargoEvidenceItemSchema),
  messages: z.array(z.object({ at: z.string(), text: z.string() })),
  openRequest: z
    .object({
      id: cargoEvidenceRequestIdSchema,
      status: z.enum(["open", "answered"]),
      question: z.string(),
      createdAt: z.string().optional(),
      createdBy: z.string().optional(),
      createdByName: z.string().optional(),
      createdByUsername: z.string().nullable().optional(),
      createdByAvatar: z.string().nullable().optional(),
      createdByGuildAvatar: z.string().nullable().optional(),
      photoIds: z.array(z.string()).optional(),
    })
    .nullable(),
  propulsion: propulsionSchema.optional(),
  auxiliaryEngine: z.boolean().optional(),
  navigationAids: z.boolean().optional(),
  customCar: z.boolean().optional(),
  declarations: z.array(z.string()).optional(),
  assistMostOfTrip: z.boolean().optional(),
  assistPropulsion: propulsionSchema.nullable().optional(),
  assistAuxiliaryEngine: z.boolean().optional(),
  uncertainFields: z.array(z.string()).optional(),
  queue: cargoQueueSchema.optional(),
  liveAttendance: z
    .object({
      voice: z.string(),
      stream: z.string(),
      streamerUserId: z.string().nullable(),
      streamLink: z.string().nullable(),
      witnesses: z.number().int(),
      channelName: z.string().nullable(),
    })
    .nullable()
    .optional(),
  calculatorEvidenceId: z.string().nullable().optional(),
  playerStatement: z.string().nullable().optional(),
  decisionReason: z.string().nullable().optional(),
  calculatorStatus: z.enum(["missing", "inaccessible", "corrupt", "scan_failed", "verified", "ready"]).optional(),
  calculatorVerification: z
    .object({
      actorUserId: z.string().optional(),
      actorName: z.string().nullable().optional(),
      actorUsername: z.string().nullable().optional(),
      actorAvatar: z.string().nullable().optional(),
      actorGuildAvatar: z.string().nullable().optional(),
      verifiedAt: z.string(),
      evidenceId: z.string(),
    })
    .nullable()
    .optional(),
});

export const cargoReviewerRunSchema = cargoPlayerRunSchema.extend({
  ownerUserId: snowflakeSchema,
  ownerName: z.string(),
  ownerUsername: z.string().nullable().optional(),
  ownerAvatar: z.string().nullable().optional(),
  ownerGuildAvatar: z.string().nullable().optional(),
  findings: z.array(cargoFindingSchema),
  attendanceSummary: z.string().nullable(),
  attendanceVerified: z.boolean().optional(),
  attendanceVerificationRequired: z.boolean().optional(),
  overdue: z.boolean().optional(),
  quoteHash: z.string().nullable(),
  payout: z.number().int().nullable(),
  breakdown: z.record(z.string()).nullable(),
  distanceBonusRemoved: z.boolean().optional(),
  payoutTxId: z.string().nullable().optional(),
  decisionActorUserId: z.string().nullable().optional(),
  decisionActorName: z.string().nullable().optional(),
  decisionActorUsername: z.string().nullable().optional(),
  decisionActorAvatar: z.string().nullable().optional(),
  decisionActorGuildAvatar: z.string().nullable().optional(),
  decisionAt: z.string().nullable().optional(),
  notes: z
    .array(
      z.object({
        id: z.string(),
        body: z.string(),
        createdAt: z.string().optional(),
        authorUserId: z.string().optional(),
        kind: z.string().optional(),
      }),
    )
    .optional(),
  attendanceVerifiedHow: z.string().nullable().optional(),
  readings: z
    .array(
      z.object({
        field: z.string(),
        value: z.string().nullable(),
        source: z.string(),
        actorUserId: z.string().nullable(),
        actorName: z.string().nullable().optional(),
        actorUsername: z.string().nullable().optional(),
        actorAvatar: z.string().nullable().optional(),
        actorGuildAvatar: z.string().nullable().optional(),
        createdAt: z.string(),
        evidenceId: z.string().nullable().optional(),
      }),
    )
    .optional(),
  events: z
    .array(
      z.object({
        actorUserId: z.string().nullable(),
        actorName: z.string().nullable().optional(),
        actorUsername: z.string().nullable().optional(),
        actorAvatar: z.string().nullable().optional(),
        actorGuildAvatar: z.string().nullable().optional(),
        action: z.string(),
        details: z.record(z.unknown()),
        createdAt: z.string(),
      }),
    )
    .optional(),
  requestMessages: z
    .array(
      z.object({
        authorUserId: z.string(),
        role: z.string(),
        body: z.string(),
        createdAt: z.string(),
      }),
    )
    .optional(),
  limits: z
    .object({
      minDistanceMetres: z.number().int().nonnegative(),
      maxSpeedHundredths: z.number().int().nonnegative(),
    })
    .optional(),
});

export const cargoReviewerQueueItemSchema = z.object({
  id: cargoRunIdSchema,
  number: z.number().int().positive(),
  state: cargoRunStateSchema,
  outcome: cargoOutcomeSchema.nullable(),
  ownerName: z.string(),
  ownerUserId: snowflakeSchema.optional(),
  ownerUsername: z.string().nullable().optional(),
  ownerAvatar: z.string().nullable().optional(),
  ownerGuildAvatar: z.string().nullable().optional(),
  vesselName: z.string(),
  fromPort: z.string(),
  toPort: z.string(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  submittedAt: z.string().nullable(),
  closedAt: z.string().nullable(),
  lines: z.array(cargoLineSchema),
  estimate: z.number().int().nullable(),
  payout: z.number().int().nullable(),
  queue: cargoQueueSchema,
  overdue: z.boolean(),
  evidenceReceived: z.boolean(),
  openRequestStatus: z.enum(["open", "answered"]).nullable(),
  issueCount: z.number().int().nonnegative(),
  issueLabel: z.string().nullable(),
});
export type CargoReviewerQueueItem = z.infer<typeof cargoReviewerQueueItemSchema>;

export const cargoAckSchema = z.object({
  runId: cargoRunIdSchema,
  number: z.number().int().positive(),
  action: z.string(),
  state: cargoRunStateSchema,
  amount: z.number().int().nullable(),
  transactionId: z.string().nullable(),
  at: z.string(),
});

export const cargoStartBodySchema = z.object({
  requestId: cargoRequestIdSchema,
  vesselId: cargoVesselIdSchema.optional(),
  vesselName: z.string().trim().min(1).max(64).optional(),
  propulsion: propulsionSchema.optional(),
  auxiliaryEngine: z.boolean().optional(),
  navigationAids: z.boolean().optional(),
  customCar: z.boolean().optional(),
  registrationStatus: z.enum(["registered", "pending", "unregistered"]).optional(),
  fromPortId: cargoPortIdSchema,
  toPortId: cargoPortIdSchema,
  cargo: z.array(cargoTypeSchema).min(1),
  streamerUserId: snowflakeSchema.nullable().optional(),
  streamLink: z.string().trim().max(300).nullable().optional(),
});

export const cargoDraftBodySchema = z.object({
  requestId: cargoRequestIdSchema,
  expectedEditVersion: z.number().int().positive(),
  travelledMetres: z.number().int().nonnegative().nullable().optional(),
  directMetres: z.number().int().nonnegative().nullable().optional(),
  maxSpeedHundredths: z.number().int().nonnegative().nullable().optional(),
  avgSpeedHundredths: z.number().int().nonnegative().nullable().optional(),
  lines: z.array(cargoLineSchema).optional(),
  declarations: z.array(z.string()).optional(),
  lostCargo: z.boolean().optional(),
  customCar: z.boolean().optional(),
  assistMostOfTrip: z.boolean().optional(),
  assistPropulsion: propulsionSchema.nullable().optional(),
  assistAuxiliaryEngine: z.boolean().optional(),
});

export const cargoActionBodySchema = z.object({
  requestId: cargoRequestIdSchema,
  expectedEditVersion: z.number().int().positive(),
});

export const cargoRecategorizeBodySchema = z.object({
  requestId: cargoRequestIdSchema,
  category: evidenceCategorySchema,
  cargoType: cargoTypeSchema.nullable().optional(),
});

export const cargoReviewActionBodySchema = z.object({
  requestId: cargoRequestIdSchema,
  expectedVersion: z.number().int().positive(),
  reason: z.string().trim().max(500).optional(),
  quoteHash: z.string().optional(),
});

export type CargoCapability = z.infer<typeof cargoCapabilitySchema>;
export type CargoMe = z.infer<typeof cargoMeSchema>;
export type CargoPlayerRun = z.infer<typeof cargoPlayerRunSchema>;
export type CargoReviewerRun = z.infer<typeof cargoReviewerRunSchema>;
export type CargoAck = z.infer<typeof cargoAckSchema>;

const CARGO_QUANTITY_UNITS: Record<CargoType, { one: string; many: string }> = {
  coal: { one: "piece", many: "pieces" },
  oil: { one: "litre", many: "litres" },
  large_crate: { one: "large crate", many: "large crates" },
  small_crate: { one: "small crate", many: "small crates" },
  car: { one: "car", many: "cars" },
  log_10m: { one: "10 m log bundle", many: "10 m log bundles" },
  log_5m: { one: "5 m log bundle", many: "5 m log bundles" },
};

const CARGO_TYPE_LABELS: Record<CargoType, string> = {
  coal: "Coal",
  oil: "Oil",
  large_crate: "Large crate",
  small_crate: "Small crate",
  car: "Cars",
  log_10m: "10 m log",
  log_5m: "5 m log",
};

export function cargoTypeLabel(type: string): string {
  return CARGO_TYPE_LABELS[type as CargoType] ?? type.replaceAll("_", " ");
}

export function cargoQuantityUnit(type: string, amount = 2): string {
  const units = CARGO_QUANTITY_UNITS[type as CargoType];
  if (!units) return "";
  return Math.abs(amount) === 1 ? units.one : units.many;
}

export function formatCargoQuantity(type: string, amount: number | null | undefined): string {
  if (amount == null || !Number.isFinite(amount)) return "—";
  const unit = cargoQuantityUnit(type, amount);
  const count = amount.toLocaleString("en-US");
  return unit ? `${count} ${unit}` : count;
}

export function formatCargoKm(metres: number | null | undefined): string {
  if (metres == null) return "—";
  return `${(metres / 1000).toFixed(1)} km`;
}

export function formatCargoKnots(hundredths: number | null | undefined): string {
  if (hundredths == null) return "—";
  return `${(hundredths / 100).toFixed(1)} kn`;
}

export function formatCargoReading(field: string, value: string | null): { label: string; display: string } {
  if (value == null || value === "") {
    return { label: cargoReadingLabel(field), display: "—" };
  }
  if (field === "travelledKm" || field === "directKm") {
    const km = Number(value);
    return { label: cargoReadingLabel(field), display: Number.isFinite(km) ? `${km.toFixed(1)} km` : value };
  }
  if (field === "maxSpeedKn" || field === "avgSpeedKn") {
    const knots = Number(value);
    return { label: cargoReadingLabel(field), display: Number.isFinite(knots) ? `${knots.toFixed(1)} kn` : value };
  }
  if (field === "cargoAmount" || field.startsWith("cargoAmount:")) {
    const type = field.includes(":") ? field.slice(field.indexOf(":") + 1) : "";
    const amount = Number(value);
    return {
      label: type ? `${cargoTypeLabel(type)} delivered` : "Cargo delivered",
      display: Number.isFinite(amount) ? formatCargoQuantity(type, amount) : value,
    };
  }
  return { label: cargoReadingLabel(field), display: value };
}

function cargoReadingLabel(field: string): string {
  if (field === "travelledKm") return "Travelled";
  if (field === "directKm") return "Direct";
  if (field === "maxSpeedKn") return "Max speed";
  if (field === "avgSpeedKn") return "Average speed";
  if (field === "cargoAmount") return "Cargo delivered";
  return field.replaceAll("_", " ");
}
