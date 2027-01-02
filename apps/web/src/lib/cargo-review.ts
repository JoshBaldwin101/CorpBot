import {
  CARGO_RULE_BY_ID,
  cargoTypeLabel,
  findingHoldsPayment,
  formatCargoKm,
  formatCargoKnots,
  formatCargoQuantity,
  isClosedState,
  isFullLossOutcome,
  lossOutcomeLabel,
  genuineCargoPlayerStatement,
  photoCategoryLabel,
  voyageArrived,
  type CargoReviewerRun,
  type EvidenceCategory,
} from "@corpbot/shared";
import { optionalCategories, photosForCategory, requiredCategories } from "./cargo-evidence";

export type ReviewerMoney = {
  money: (amount: number) => string;
  exact: (millionths: string) => string;
};

export type ReviewerTone = "gain" | "loss" | "muted" | "";

export type ReviewerGallerySlot =
  | { kind: "photo"; id: string; category: string; label: string; photoIndex: number }
  | { kind: "missing"; category: string; label: string; unreadable?: boolean };

export type ReviewerPaymentKind = "estimated" | "eligible" | "paid" | "none";

export type ReviewerFindingItem = {
  id: string;
  title: string;
  detail: string | null;
  tone: "loss" | "muted";
  blocking: boolean;
};

const CLOSED_LABELS: Record<string, string> = {
  paid: "Paid",
  denied: "Denied",
  loss_recorded: "Loss recorded",
  cancelled: "Cancelled",
  reversed: "Reversed",
};

export function reviewerRequiredCategories(run: CargoReviewerRun): EvidenceCategory[] {
  return requiredCategories(run);
}

export function reviewerEvidenceProgress(run: CargoReviewerRun) {
  const required = reviewerRequiredCategories(run);
  const present = new Set(run.evidence.filter((item) => !item.reviewerOnly).map((item) => item.category));
  const fulfilled = required.filter((category) => present.has(category));
  return { completed: fulfilled.length, required: required.length, fulfilled };
}

export function reviewerGallerySlots(run: CargoReviewerRun): ReviewerGallerySlot[] {
  const slots: ReviewerGallerySlot[] = [];
  const shown = new Set<string>();
  const required = reviewerRequiredCategories(run);
  const pushPhotos = (category: string) => {
    const photos = photosForCategory(run, category);
    photos.forEach((photo, index) => {
      const photoIndex = run.evidence.findIndex((item) => item.id === photo.id);
      const base = photoCategoryLabel(category);
      const label = photos.length > 1 ? `${base} ${index + 1}` : base;
      slots.push({ kind: "photo", id: photo.id, category, label, photoIndex });
      shown.add(photo.id);
    });
    return photos.length;
  };

  for (const category of required) {
    const count = pushPhotos(category);
    if (count === 0) {
      slots.push({
        kind: "missing",
        category,
        label: photoCategoryLabel(category),
        unreadable: category === "distance_calculator" && calculatorUnreadable(run),
      });
    }
  }

  for (const category of optionalCategories(run)) {
    pushPhotos(category);
  }

  for (const photo of run.evidence) {
    if (shown.has(photo.id)) continue;
    const photoIndex = run.evidence.findIndex((item) => item.id === photo.id);
    slots.push({
      kind: "photo",
      id: photo.id,
      category: photo.category,
      label: photo.reviewerOnly ? `${photoCategoryLabel(photo.category)} · Reviewer` : photoCategoryLabel(photo.category),
      photoIndex,
    });
  }

  return slots;
}

export function calculatorPhoto(run: CargoReviewerRun | undefined) {
  if (!run) return undefined;
  if (run.calculatorEvidenceId) return run.evidence.find((item) => item.id === run.calculatorEvidenceId);
  return [...run.evidence].reverse().find((item) => item.category === "distance_calculator" && !item.reviewerOnly);
}

export function calculatorStatus(run: CargoReviewerRun): NonNullable<CargoReviewerRun["calculatorStatus"]> {
  if (run.calculatorStatus) return run.calculatorStatus;
  const calculator = calculatorPhoto(run);
  if (!calculator) return "missing";
  if (calculator.decodedOk === false) return "corrupt";
  if (run.calculatorVerification && run.calculatorVerification.evidenceId === calculator.id) return "verified";
  if (calculator.readingStatus === "failed") return "scan_failed";
  return "ready";
}

export function calculatorUnreadable(run: CargoReviewerRun): boolean {
  const status = calculatorStatus(run);
  if (status === "missing" || status === "inaccessible" || status === "corrupt") return true;
  return run.findings.some((finding) => finding.ruleId === "calculator_missing" && (finding.status === "open" || finding.status === "confirmed"));
}

export function calculatorNeedsManualVerification(run: CargoReviewerRun): boolean {
  return calculatorStatus(run) === "scan_failed";
}

export function calculatorScanNote(run: CargoReviewerRun): string | null {
  const status = calculatorStatus(run);
  if (status === "missing") return "No calculator screenshot is attached. A readable calculator is required for payment.";
  if (status === "inaccessible") return "The calculator screenshot cannot be opened. A readable calculator is required for payment.";
  if (status === "corrupt") return "The calculator screenshot could not be opened. A readable calculator is required for payment.";
  if (status === "scan_failed") return "Automatic reading failed. Inspect the screenshot and verify the readings, or request a new calculator screenshot.";
  if (status === "verified") {
    const who = run.calculatorVerification?.actorName?.trim();
    return who ? `Calculator readings verified by ${who}.` : "Calculator readings verified.";
  }
  return null;
}

export function defaultReviewerPhotoId(run: CargoReviewerRun): string | null {
  return calculatorPhoto(run)?.id ?? run.evidence[0]?.id ?? null;
}

export function readingSourceLabel(photo: CargoReviewerRun["evidence"][number] | undefined, run: CargoReviewerRun): string | null {
  if (!photo) return null;
  if (photo.category === "distance_calculator" && run.calculatorVerification?.evidenceId === photo.id) return "Reviewer verified";
  if (photo.readingStatus === "done") return "Image scan";
  if (photo.readingStatus === "failed") return "Scan failed";
  if (photo.readingStatus === "pending") return "Scanning";
  const related = relatedReadingFields(photo.category);
  const sources = (run.readings ?? []).filter((reading) => related.includes(reading.field)).map((reading) => reading.source);
  if (sources.includes("reviewer")) return "Reviewer";
  if (sources.includes("player")) return "Player";
  if (sources.includes("ai")) return "Image scan";
  return null;
}

function relatedReadingFields(category: string): string[] {
  if (category === "distance_calculator") return ["travelledKm", "directKm", "maxSpeedKn", "avgSpeedKn"];
  if (category === "cargo_amount") return ["cargoAmount"];
  return [];
}

export function reviewerStatusLabel(run: CargoReviewerRun): string {
  if (CLOSED_LABELS[run.state]) return CLOSED_LABELS[run.state]!;
  if (run.outcome === "cancel_request") return "Cancellation requested";
  if (isFullLossOutcome(run.outcome) && run.state === "submitted") return lossOutcomeLabel(run.outcome);
  if (run.openRequest?.status === "answered") return "Evidence received";
  if (run.openRequest?.status === "open" || run.queue === "waiting") return "Awaiting evidence";
  if (run.queue === "flagged" || paymentHeld(run)) return "Payment on hold";
  if (run.state === "submitted" && run.queue === "review") return "Ready to pay";
  if (run.state === "submitted") return "Awaiting review";
  if (run.state === "active") return "Underway";
  if (run.state === "paused") return "Paused";
  if (run.state === "ended") return "Finishing";
  return run.state;
}

export function reviewerStatusTone(run: CargoReviewerRun): ReviewerTone {
  const label = reviewerStatusLabel(run);
  if (label === "Paid" || label === "Ready to pay") return "gain";
  if (
    label === "Payment on hold" ||
    label === "Denied" ||
    label === "Loss recorded" ||
    label === "Cancelled" ||
    label === "Cancellation requested" ||
    label === "Vessel abandoned" ||
    label === "Vessel sank" ||
    label === "All cargo lost"
  ) {
    return "loss";
  }
  return "";
}

export function paymentHeld(run: CargoReviewerRun): boolean {
  if (isClosedState(run.state)) return false;
  if (run.outcome && run.outcome !== "delivered") return true;
  if (run.openRequest) return true;
  if (run.findings.some(findingHoldsPayment)) return true;
  if (calculatorNeedsManualVerification(run)) return true;
  if (run.queue === "flagged" || run.queue === "waiting") return true;
  return false;
}

export function paymentBlocked(run: CargoReviewerRun): boolean {
  return run.findings.some((finding) => finding.status === "confirmed" && finding.class === "blocking");
}

export function ordinaryPayableDelivery(run: CargoReviewerRun): boolean {
  if (run.outcome && run.outcome !== "delivered") return false;
  if (run.state === "loss_recorded" || run.state === "cancelled" || run.state === "denied") return false;
  return true;
}

export function reviewerPaymentKind(run: CargoReviewerRun): ReviewerPaymentKind {
  if (run.state === "paid") return "paid";
  if (!ordinaryPayableDelivery(run) || isClosedState(run.state)) return "none";
  if (paymentHeld(run) || paymentBlocked(run) || run.queue !== "review") return "estimated";
  return "eligible";
}

export function reviewerPaymentLabel(kind: ReviewerPaymentKind): string {
  if (kind === "estimated") return "Estimated payment";
  return "Payment";
}

export function reviewerPaymentAmount(run: CargoReviewerRun, money: ReviewerMoney): string | null {
  const kind = reviewerPaymentKind(run);
  if (kind === "none") return null;
  if (run.payout != null) return money.money(run.payout);
  if (run.estimate != null) return money.money(run.estimate);
  return null;
}

export function reviewerBreakdownRows(run: CargoReviewerRun, money: ReviewerMoney) {
  const breakdown = run.breakdown ?? {};
  const rows: Array<{ label: string; value: string }> = [];
  const delivered = run.lines
    .filter((line) => line.delivered != null)
    .map((line) => `${cargoTypeLabel(line.type)} ${formatCargoQuantity(line.type, line.delivered)}`);
  if (breakdown.baseMillionths) {
    rows.push({
      label: delivered.length > 0 ? delivered.join(" · ") : "Cargo",
      value: money.exact(breakdown.baseMillionths),
    });
  } else if (breakdown.base) {
    rows.push({ label: delivered.length > 0 ? delivered.join(" · ") : "Cargo", value: breakdown.base });
  } else if (delivered.length > 0 && ordinaryPayableDelivery(run)) {
    for (const line of run.lines) {
      rows.push({
        label: `${cargoTypeLabel(line.type)} delivered`,
        value: formatCargoQuantity(line.type, line.delivered),
      });
    }
  }
  if (run.distanceBonusRemoved) {
    rows.push({ label: `${formatCargoKm(run.travelledMetres)} · distance`, value: "Removed" });
  } else if (breakdown.distanceBps && breakdown.distanceBps !== "0") {
    rows.push({ label: `${formatCargoKm(run.travelledMetres)} · distance`, value: `+${Number(breakdown.distanceBps) / 100}%` });
  }
  if (breakdown.speedBps && breakdown.speedBps !== "0") {
    rows.push({ label: `${formatCargoKnots(run.maxSpeedHundredths)} · speed`, value: `+${Number(breakdown.speedBps) / 100}%` });
  }
  if (breakdown.propulsionBps && breakdown.propulsionBps !== "0") {
    const propulsion = run.assistMostOfTrip && run.assistPropulsion ? run.assistPropulsion : run.propulsion;
    const label = propulsion === "steam" ? "Steam" : propulsion === "sail" ? "Sail" : propulsion === "diesel" ? "Diesel" : "Propulsion";
    rows.push({ label: `${label} propulsion`, value: `+${Number(breakdown.propulsionBps) / 100}%` });
  }
  if (breakdown.bonus && !breakdown.distanceBps) rows.push({ label: "Bonuses", value: breakdown.bonus });
  return rows;
}

export function outstandingFindings(run: CargoReviewerRun): ReviewerFindingItem[] {
  return run.findings
    .filter((finding) => finding.status === "open")
    .map((finding) => findingItem(finding, "loss"));
}

export function confirmedBlockingFindings(run: CargoReviewerRun): ReviewerFindingItem[] {
  return run.findings
    .filter((finding) => finding.status === "confirmed" && finding.class === "blocking")
    .map((finding) => findingItem(finding, "loss"));
}

function findingItem(
  finding: CargoReviewerRun["findings"][number],
  tone: "loss" | "muted",
): ReviewerFindingItem {
  const title = CARGO_RULE_BY_ID.get(finding.ruleId)?.label ?? finding.ruleId.replaceAll("_", " ");
  const detail = [finding.playerMessage, finding.reason, finding.internalNote]
    .map((value) => value?.trim() || "")
    .find((value) => value && value !== title) ?? null;
  return {
    id: finding.id,
    title,
    detail,
    tone,
    blocking: finding.class === "blocking",
  };
}

export function arrivalMeasurement(run: CargoReviewerRun): { label: string; tone: ReviewerTone } {
  const arrived = voyageArrived({
    state: run.state,
    outcome: run.outcome,
    evidenceCategories: run.evidence.map((item) => item.category),
  });
  if (arrived) return { label: "At destination", tone: "gain" };
  if ((run.state === "submitted" || run.state === "loss_recorded") && (run.outcome === "sunk" || run.outcome === "abandoned")) {
    return { label: "Not reached", tone: "loss" };
  }
  if (run.departure === "no") return { label: "Not departed", tone: "muted" };
  if (run.departure === "unknown") return { label: "Unknown", tone: "muted" };
  return { label: "Unconfirmed", tone: "muted" };
}

export function measurementTone(run: CargoReviewerRun, field: "travelled" | "speed" | "direct"): ReviewerTone {
  const value = field === "travelled" ? run.travelledMetres : field === "speed" ? run.maxSpeedHundredths : run.directMetres;
  if (value == null) return "muted";
  const ruleId = field === "travelled" ? "distance_short" : field === "speed" ? "speed_high" : null;
  if (
    ruleId &&
    run.findings.some((finding) => finding.ruleId === ruleId && (finding.status === "open" || finding.status === "confirmed"))
  ) {
    return "loss";
  }
  return "";
}

export function reviewerLossCopy(run: CargoReviewerRun): { title: string; statement: string | null } | null {
  if (run.outcome === "cancel_request") {
    return { title: "Cancellation requested", statement: genuineCargoPlayerStatement(run.playerStatement) };
  }
  if (isFullLossOutcome(run.outcome) || run.state === "loss_recorded") {
    return { title: lossOutcomeLabel(run.outcome), statement: genuineCargoPlayerStatement(run.playerStatement) };
  }
  return null;
}

