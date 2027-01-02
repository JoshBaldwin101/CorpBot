import { CARGO_RULE_BY_ID, photoCategoryLabel, type CargoReviewerRun } from "@corpbot/shared";
import { missingEvidenceLabels } from "./cargo-finding";
import { calculatorNeedsManualVerification, calculatorPhoto, calculatorUnreadable } from "./cargo-review";

export const CALCULATOR_EVIDENCE_REQUEST = "Please upload a clear screenshot of your distance calculator showing the voyage readings.";

export type EvidenceRequestIntent = "calculator" | "general";

export function suggestedEvidenceRequest(
  run: CargoReviewerRun,
  finding?: CargoReviewerRun["findings"][number] | null,
  intent: EvidenceRequestIntent = "general",
): string {
  if (intent === "calculator" || finding?.ruleId === "calculator_missing" || finding?.ruleId === "distance_short" || finding?.ruleId === "speed_high") {
    return CALCULATOR_EVIDENCE_REQUEST;
  }
  if (finding?.ruleId === "missing_photo") {
    const missing = missingEvidenceLabels(run);
    if (missing.length > 0) return `Please provide photos for: ${missing.join(", ")}.`;
  }
  if (finding?.ruleId === "custom_car") return "Please upload proof of mass for the custom car.";
  if (calculatorUnreadable(run) && !calculatorPhoto(run)) return CALCULATOR_EVIDENCE_REQUEST;
  const missing = missingEvidenceLabels(run);
  if (missing.length > 0) return `Please provide photos for: ${missing.join(", ")}.`;
  if (calculatorNeedsManualVerification(run)) return "";
  return "";
}

export function readingSourceLabelForField(run: CargoReviewerRun, field: string): string | null {
  const reading = [...(run.readings ?? [])].reverse().find((item) => item.field === field);
  if (!reading) return null;
  if (reading.source === "ai") return "Image scan";
  if (reading.source === "reviewer") return "Reviewer";
  if (reading.source === "player") return "Player";
  return reading.source;
}

export function associatedReadingPhoto(run: CargoReviewerRun, field: string): { photoId: string; definitive: boolean } | null {
  const reading = [...(run.readings ?? [])].reverse().find((item) => item.field === field && item.evidenceId);
  if (reading?.evidenceId && run.evidence.some((item) => item.id === reading.evidenceId)) {
    return { photoId: reading.evidenceId, definitive: true };
  }
  if (field === "travelledKm" || field === "directKm" || field === "maxSpeedKn" || field === "travelled" || field === "direct" || field === "speed") {
    const calculator = calculatorPhoto(run);
    if (calculator) return { photoId: calculator.id, definitive: false };
  }
  if (field.startsWith("cargoAmount")) {
    const cargo = run.evidence.find((item) => item.category === "cargo_amount" && !item.reviewerOnly && !item.removed);
    if (cargo) return { photoId: cargo.id, definitive: false };
  }
  return null;
}

export function correctionEvidenceNote(run: CargoReviewerRun, field: string): { photoId: string | null; caption: string; provenance: string } {
  const source = readingSourceLabelForField(run, field === "travelled" ? "travelledKm" : field === "direct" ? "directKm" : field === "speed" ? "maxSpeedKn" : field);
  const photo = associatedReadingPhoto(run, field === "travelled" ? "travelledKm" : field === "direct" ? "directKm" : field === "speed" ? "maxSpeedKn" : field);
  const calculator = calculatorPhoto(run);
  const provenance =
    source === "Player"
      ? "Player-entered reading."
      : source === "Reviewer"
        ? "Reviewer-corrected reading."
        : source === "Image scan"
          ? "Reading taken from the image scan."
          : "Current recorded reading.";
  if (photo) {
    return {
      photoId: photo.photoId,
      caption: photo.definitive ? "Photograph associated with this reading" : "Supporting screenshot for inspection",
      provenance,
    };
  }
  if (calculator) {
    return {
      photoId: calculator.id,
      caption: "Supporting calculator screenshot",
      provenance: `${provenance} This reading is not bound to a photograph.`,
    };
  }
  return { photoId: null, caption: "No supporting photograph is attached.", provenance };
}

export function declaredExceptionLabels(run: CargoReviewerRun): string[] {
  return (run.declarations ?? []).map((ruleId) => CARGO_RULE_BY_ID.get(ruleId)?.label ?? ruleId);
}

export function outstandingPhotoCategoryLabel(category: string): string {
  return photoCategoryLabel(category);
}
