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

export function findingTitle(finding: CargoReviewerRun["findings"][number]): string {
  return CARGO_RULE_BY_ID.get(finding.ruleId)?.label ?? finding.ruleId.replaceAll("_", " ");
}

export function findingClassLabel(finding: CargoReviewerRun["findings"][number]): string {
  if (finding.status !== "open") {
    if (finding.status === "confirmed") return "Confirmed";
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
  if (finding.ruleId === "declared_exception") {
    const statement = run.playerStatement?.trim();
    if (statement) lines.push(statement);
    const declared = (run.declarations ?? []).map((ruleId) => CARGO_RULE_BY_ID.get(ruleId)?.label ?? ruleId);
    if (declared.length > 0) lines.push(`Declared: ${declared.join(" · ")}`);
    else if (!statement) lines.push("The player declared an exception that is not mapped to a specific rule.");
  } else if (finding.ruleId === "missing_photo") {
    const missing = missingEvidenceLabels(run);
    lines.push(missing.length > 0 ? missing.join(" · ") : "No required categories are currently empty.");
    if (missing.length > 0) lines.push("One finding covers every missing required category.");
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
  if (lines.length === 0) lines.push("No additional finding details are available.");

  return {
    title: findingTitle(finding),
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
    return [
      `Voice absent ${formatDuration(totals.voiceAbsentMs)} (${share(totals.voiceAbsentMs, totals.activeMs)}%) · Unknown ${formatDuration(totals.voiceUnknownMs)}`,
      `Stream absent ${formatDuration(totals.streamAbsentMs)} (${share(totals.streamAbsentMs, totals.activeMs)}%) · Unknown ${formatDuration(totals.streamUnknownMs)}`,
    ];
  }
  if (run.attendanceSummary?.trim()) return [run.attendanceSummary.trim()];
  return ["Attendance records are unavailable."];
}

function formatDuration(ms: number): string {
  if (ms < 60_000) return `${Math.round(ms / 1000)} s`;
  const minutes = Math.round(ms / 60_000);
  return `${minutes} min`;
}

function share(part: number, whole: number): number {
  if (whole <= 0) return 0;
  return Math.round((part / whole) * 100);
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
