import type { CargoReviewerRun } from "@corpbot/shared";
import { missingEvidenceLabels } from "./cargo-finding";

export function suggestedEvidenceRequest(run: CargoReviewerRun, finding?: CargoReviewerRun["findings"][number] | null): string {
  if (finding?.ruleId === "missing_photo") {
    const missing = missingEvidenceLabels(run);
    if (missing.length > 0) return `Please provide photos for: ${missing.join(", ")}.`;
  }
  if (finding?.ruleId === "calculator_missing" || finding?.ruleId === "distance_short" || finding?.ruleId === "speed_high") {
    return "Please upload a readable distance calculator screenshot.";
  }
  if (finding?.ruleId === "custom_car") return "Please upload proof of mass for the custom car.";
  const missing = missingEvidenceLabels(run);
  if (missing.length > 0) return `Please provide photos for: ${missing.join(", ")}.`;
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
  if (!reading?.evidenceId) return null;
  if (!run.evidence.some((item) => item.id === reading.evidenceId)) return null;
  return { photoId: reading.evidenceId, definitive: true };
}
