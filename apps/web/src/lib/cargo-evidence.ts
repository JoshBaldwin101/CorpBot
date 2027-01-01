import {
  canPlayerUploadEvidence,
  evidenceCategoryProgress,
  optionalPhotoCategories,
  photoCategoryLabel,
  requiredPhotoCategories,
  voyageRequiredPhotoCategories,
  type CargoPlayerRun,
  type CargoType,
  type EvidenceCategory,
} from "@corpbot/shared";

export const PHOTO_CATEGORIES: Array<[EvidenceCategory, string]> = [
  ["before_loading", "Before loading"],
  ["during_loading", "During loading"],
  ["departure", "Departure"],
  ["during_voyage", "During voyage"],
  ["arrival", "Arrival"],
  ["cargo_amount", "Cargo amount"],
  ["distance_calculator", "Distance calculator"],
  ["during_unloading", "During unloading"],
  ["fully_unloaded", "Fully unloaded"],
  ["proof_of_mass", "Proof of mass"],
  ["loss", "Loss"],
  ["other", "Other"],
];

export function cargoTypes(run: CargoPlayerRun): CargoType[] {
  return run.lines.map((line) => line.type as CargoType);
}

export function requiredCategories(run: CargoPlayerRun): EvidenceCategory[] {
  return voyageRequiredPhotoCategories(cargoTypes(run), Boolean(run.customCar), run.outcome, run.state);
}

export function startRequiredCategories(types: readonly string[], customCar: boolean): EvidenceCategory[] {
  return requiredPhotoCategories(types as CargoType[], customCar);
}

export function optionalCategories(run: CargoPlayerRun): EvidenceCategory[] {
  return optionalPhotoCategories(cargoTypes(run), Boolean(run.customCar));
}

export function selectableCategories(run: CargoPlayerRun): Array<[EvidenceCategory, string]> {
  const types = cargoTypes(run);
  const customCar = Boolean(run.customCar);
  const allowed = new Set<EvidenceCategory>([...requiredPhotoCategories(types, customCar), ...optionalPhotoCategories(types, customCar)]);
  return PHOTO_CATEGORIES.filter(([value]) => allowed.has(value));
}

export function voyageEvidenceProgress(run: CargoPlayerRun) {
  return evidenceCategoryProgress(requiredCategories(run), run.evidence);
}

export function categoryLabel(category: string): string {
  return photoCategoryLabel(category);
}

export function canEditEvidence(run: CargoPlayerRun, reviewer: boolean): boolean {
  if (reviewer) return false;
  return canPlayerUploadEvidence(run.state, run.openRequest?.status);
}

export function canRemoveEvidence(run: CargoPlayerRun, reviewer: boolean): boolean {
  if (reviewer) return false;
  return run.state === "active" || run.state === "paused" || run.state === "ended";
}

export function photosForCategory(run: CargoPlayerRun, category: string) {
  return run.evidence.filter((item) => item.category === category);
}

export function elapsedLabel(startedAt: string, now = Date.now()): string {
  const ms = Math.max(0, now - Date.parse(startedAt));
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "Just started";
  if (minutes === 1) return "1 min elapsed";
  if (minutes < 60) return `${minutes} min elapsed`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 1 && rest === 0) return "1 hr elapsed";
  if (rest === 0) return `${hours} hr elapsed`;
  return `${hours} hr ${rest} min elapsed`;
}

export type PendingPhoto = {
  id: string;
  file: File;
  previewUrl: string;
  category: string;
  cargoType: string;
  requestId: string;
  status: "pending" | "uploading" | "saved" | "failed";
  error: string | null;
  resized: boolean;
};

export function categorizedCount(photos: PendingPhoto[]): number {
  return photos.filter((photo) => photo.status !== "saved" && Boolean(photo.category)).length;
}

export function remainingCount(photos: PendingPhoto[]): number {
  return photos.filter((photo) => photo.status !== "saved").length;
}

export function batchReady(photos: PendingPhoto[]): boolean {
  const remaining = photos.filter((photo) => photo.status !== "saved");
  return remaining.length > 0 && remaining.every((photo) => Boolean(photo.category) && photo.status !== "uploading");
}
