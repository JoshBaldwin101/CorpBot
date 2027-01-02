import {
  CARGO_RULE_BY_ID,
  DEFAULT_CARGO_LIMITS,
  allowedFindingAction,
  formatCargoKm,
  formatCargoKnots,
  photoCategoryLabel,
  type CargoLimits,
  type CargoReviewerRun,
  type RuleClass,
} from "@corpbot/shared";
import { formatAttendanceDuration, attendanceShare } from "./cargo-attendance-view";
import { requiredCategories } from "./cargo-evidence";
import { calculatorPhoto } from "./cargo-review";

export type FindingAction = "dismiss" | "confirm" | "except" | "reopen";

export type FindingAttendance = {
  summary?: { row?: { text?: string }; totals?: AttendanceTotals; verificationRequired?: boolean };
  intervals?: Array<{ kind: string; status: string }>;
};

export type AttendanceTotals = {
  activeMs: number;
  voiceAbsentMs: number;
  voiceUnknownMs: number;
  streamAbsentMs: number;
  streamUnknownMs: number;
};

export type FindingContext = {
  title: string;
  ruleClass: RuleClass;
  classLabel: string;
  lines: string[];
  evidenceNote: string | null;
  photoId: string | null;
};

const ACTION_COPY: Record<FindingAction, { label: string; detail: string }> = {
  dismiss: { label: "False alarm", detail: "The finding is incorrect. Remove this hold." },
  confirm: { label: "Confirm violation", detail: "The violation occurred. Payment remains blocked where applicable." },
  except: { label: "Allow exception", detail: "The issue occurred but is permitted for this voyage." },
  reopen: { label: "Reopen finding", detail: "Return a previously resolved finding to review." },
};

export function findingTitle(finding: CargoReviewerRun["findings"][number], run?: CargoReviewerRun): string {
  if (finding.ruleId === "missing_photo" && run) {
    const missing = missingEvidenceLabels(run);
    if (missing.length > 0) return missingPhotoTitle(missing.length);
  }
  return CARGO_RULE_BY_ID.get(finding.ruleId)?.label ?? finding.ruleId.replaceAll("_", " ");
}

export function findingClassLabel(finding: CargoReviewerRun["findings"][number]): string {
  if (finding.status !== "open") {
    if (finding.status === "confirmed") return "Confirmed violation";
    if (finding.status === "excepted") return "Exception allowed";
    if (finding.status === "dismissed") return "False alarm";
    if (finding.status === "superseded") return "Superseded";
    return finding.status;
  }
  if (finding.class === "blocking") return "Blocking if confirmed";
  if (finding.class === "discretionary") return "Exception permitted";
  if (finding.class === "adjusting") return "Affects compensation";
  if (finding.class === "check") return "Check";
  return "Information";
}

export function findingOrigin(finding: CargoReviewerRun["findings"][number]): string {
  if (finding.source === "player") return "Declared by the player.";
  if (finding.source === "reviewer") return "Raised by a reviewer.";
  return "Raised automatically from voyage evidence.";
}

export function missingPhotoTitle(count: number): string {
  if (count <= 0) return "Missing photo";
  return count === 1 ? "1 missing photo" : `${count} missing photos`;
}

export function resolvedFindingTone(finding: CargoReviewerRun["findings"][number]): "gain" | "loss" | "muted" {
  if (finding.status === "confirmed") return "loss";
  if (finding.status === "dismissed" || finding.status === "excepted") return "gain";
  return "muted";
}

export function declarationsResolved(run: CargoReviewerRun): boolean {
  const declarations = run.declarations ?? [];
  if (declarations.length === 0) return true;
  const related = run.findings.filter((finding) => finding.ruleId === "declared_exception" || declarations.includes(finding.ruleId));
  if (related.some((finding) => finding.status === "open" || finding.status === "confirmed")) return false;
  return related.length > 0 || run.queue === "review" || run.state === "paid";
}

export function permittedFindingActions(finding: CargoReviewerRun["findings"][number], closed: boolean): FindingAction[] {
  if (closed) return [];
  if (finding.status === "open") {
    return (["dismiss", "confirm", "except"] as const).filter((action) => allowedFindingAction(finding.class, action));
  }
  if (finding.status === "confirmed" || finding.status === "excepted" || finding.status === "dismissed") {
    return allowedFindingAction(finding.class, "reopen") ? ["reopen"] : [];
  }
  return [];
}

export function findingActionCopy(action: FindingAction) {
  return ACTION_COPY[action];
}

export function missingEvidenceLabels(run: CargoReviewerRun): string[] {
  const missingPhoto = run.findings.find((finding) => finding.ruleId === "missing_photo");
  if (missingPhoto && (missingPhoto.status === "excepted" || missingPhoto.status === "dismissed")) return [];
  const present = new Set(run.evidence.filter((item) => !item.reviewerOnly && !item.removed).map((item) => item.category));
  return requiredCategories(run)
    .filter((category) => !present.has(category))
    .map((category) => photoCategoryLabel(category));
}

export function associatedFindingPhoto(
  run: CargoReviewerRun,
  finding: CargoReviewerRun["findings"][number],
): { photoId: string | null; note: string | null } {
  const calculator = calculatorPhoto(run);
  if (finding.ruleId === "calculator_missing") {
    if (!calculator) return { photoId: null, note: "No calculator photo is attached." };
    if (calculator.decodedOk === false) return { photoId: calculator.id, note: "The attached calculator screenshot could not be opened." };
    if (calculator.readingStatus === "failed") return { photoId: calculator.id, note: "Automatic reading failed. Inspect the screenshot and verify the readings if they are visible." };
    return { photoId: calculator.id, note: "Calculator photo attached for this finding." };
  }
  if (finding.ruleId === "speed_high" || finding.ruleId === "distance_short" || finding.ruleId === "noclip_teleport" || finding.ruleId === "detour") {
    if (!calculator) return { photoId: null, note: "No calculator photo is attached." };
    const corrected = (run.readings ?? []).some((reading) => reading.source === "reviewer" && (reading.field === "travelledKm" || reading.field === "maxSpeedKn" || reading.field === "directKm"));
    if (corrected) {
      return {
        photoId: calculator.id,
        note: "Calculator photo is available for inspection. Recorded measurements include a reviewer correction.",
      };
    }
    if (calculator.readingStatus === "done") {
      return { photoId: calculator.id, note: "Calculator photo is available for inspection." };
    }
    return { photoId: calculator.id, note: "Calculator photo is available for inspection. No completed image scan is recorded." };
  }
  const inspect = inspectCategories(finding.ruleId);
  if (inspect.length > 0) {
    const photo = inspect.map((category) => run.evidence.find((item) => item.category === category && !item.reviewerOnly)).find(Boolean);
    if (!photo) return { photoId: null, note: "No related voyage photo is attached." };
    return { photoId: photo.id, note: "Voyage photo available for inspection. It is not treated as a measurement source." };
  }
  if (finding.ruleId === "missing_photo" || finding.ruleId === "custom_car") {
    const missing = missingEvidenceLabels(run);
    if (finding.ruleId === "custom_car" && !run.evidence.some((item) => item.category === "proof_of_mass" && !item.reviewerOnly)) {
      return { photoId: null, note: "Proof of mass is missing." };
    }
    return { photoId: null, note: missing.length > 0 ? null : "Required categories currently have photographs." };
  }
  const reviewerPhoto = run.evidence.find((item) => item.reviewerOnly);
  if (reviewerPhoto) return { photoId: reviewerPhoto.id, note: "Reviewer attachment available." };
  return { photoId: null, note: null };
}

function inspectCategories(ruleId: string): string[] {
  if (ruleId === "forbidden_equipment" || ruleId === "component_mods" || ruleId === "dock_limit" || ruleId === "map_aids") {
    return ["during_loading", "before_loading", "during_voyage"];
  }
  if (ruleId === "cargo_handling") return ["during_unloading", "fully_unloaded", "cargo_amount"];
  if (ruleId === "custom_car") return ["proof_of_mass"];
  return [];
}

export function findingContext(
  run: CargoReviewerRun,
  finding: CargoReviewerRun["findings"][number],
  extras: { attendance?: FindingAttendance | null; limits?: Pick<CargoLimits, "minDistanceMetres" | "maxSpeedHundredths"> } = {},
): FindingContext {
  const lines: string[] = [];
  const association = associatedFindingPhoto(run, finding);
  lines.push(findingOrigin(finding));
  if (finding.ruleId === "declared_exception") {
    const statement = run.playerStatement?.trim();
    if (statement) lines.push(statement);
    const declared = (run.declarations ?? []).map((ruleId) => CARGO_RULE_BY_ID.get(ruleId)?.label ?? ruleId);
    if (declared.length > 0) lines.push(`Declared: ${declared.join(" · ")}`);
    else if (!statement) lines.push("The player declared an exception that is not mapped to a specific rule.");
  } else if (finding.ruleId === "missing_photo") {
    const missing = missingEvidenceLabels(run);
    if (missing.length > 0) {
      lines.push(missingPhotoTitle(missing.length));
      lines.push(missing.join(" · "));
    } else {
      lines.push("Required categories currently have photographs.");
    }
  } else if (finding.ruleId === "speed_high") {
    const limit = extras.limits?.maxSpeedHundredths ?? run.limits?.maxSpeedHundredths ?? DEFAULT_CARGO_LIMITS.maxSpeedHundredths;
    lines.push(
      run.maxSpeedHundredths == null
        ? "Maximum speed is unavailable."
        : `Recorded ${formatCargoKnots(run.maxSpeedHundredths)}. Permitted limit ${formatCargoKnots(limit)}.`,
    );
  } else if (finding.ruleId === "distance_short") {
    const limit = extras.limits?.minDistanceMetres ?? run.limits?.minDistanceMetres ?? DEFAULT_CARGO_LIMITS.minDistanceMetres;
    lines.push(
      run.travelledMetres == null
        ? "Travelled distance is unavailable."
        : `Recorded ${formatCargoKm(run.travelledMetres)}. Minimum ${formatCargoKm(limit)}.`,
    );
  } else if (finding.ruleId === "attendance") {
    const attendanceLines = attendanceContext(run, extras.attendance);
    lines.push(...attendanceLines);
  } else if (finding.ruleId === "calculator_missing") {
    lines.push(association.note ?? "A readable calculator screenshot is required for payment.");
  } else if (finding.ruleId === "nav_assist" || finding.ruleId === "auxiliary_engine") {
    lines.push(
      finding.ruleId === "nav_assist"
        ? "Confirming this finding removes the distance bonus. A false alarm restores it when the vessel no longer qualifies."
        : "Confirming this finding removes the sail bonus. A false alarm restores it when the vessel no longer qualifies.",
    );
  }

  if (finding.playerMessage?.trim() && finding.playerMessage.trim() !== findingTitle(finding)) lines.push(finding.playerMessage.trim());
  if (finding.internalNote?.trim()) lines.push(`Reviewer note: ${finding.internalNote.trim()}`);
  if (finding.reason?.trim() && finding.status !== "open") lines.push(finding.reason.trim());

  return {
    title: findingTitle(finding, run),
    ruleClass: finding.class,
    classLabel: findingClassLabel(finding),
    lines,
    evidenceNote: association.note,
    photoId: association.photoId,
  };
}

function attendanceContext(run: CargoReviewerRun, attendance?: FindingAttendance | null): string[] {
  const totals = attendance?.summary?.totals;
  if (totals && totals.activeMs >= 0) {
    return [attendanceFindingLine("Voice", totals.voiceAbsentMs, totals.voiceUnknownMs, totals.activeMs), attendanceFindingLine("Stream", totals.streamAbsentMs, totals.streamUnknownMs, totals.activeMs)];
  }
  if (run.attendanceSummary?.trim()) return [run.attendanceSummary.trim()];
  return ["Attendance records are unavailable."];
}

function attendanceFindingLine(label: string, absentMs: number, unknownMs: number, activeMs: number): string {
  const parts: string[] = [];
  if (absentMs >= 1000) parts.push(`absent ${formatAttendanceDuration(absentMs)} (${attendanceShare(absentMs, activeMs)})`);
  if (unknownMs >= 1000 && attendanceShare(unknownMs, activeMs) !== "0%") parts.push(`unknown ${formatAttendanceDuration(unknownMs)}`);
  if (parts.length === 0) return `${label} attendance recorded.`;
  return `${label} ${parts.join(" · ")}`;
}

export function nextOutstandingFindingId(run: CargoReviewerRun, currentId: string): string | null {
  const open = run.findings.filter((finding) => finding.status === "open");
  if (open.length === 0) return null;
  const index = open.findIndex((finding) => finding.id === currentId);
  if (index === -1) return open[0]?.id ?? null;
  return open[(index + 1) % open.length]?.id ?? null;
}

export function resolvedFindings(run: CargoReviewerRun) {
  return run.findings.filter((finding) => finding.status !== "open");
}
