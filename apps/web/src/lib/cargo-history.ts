import {
  CARGO_RULE_BY_ID,
  formatCargoReading,
  formatMoney,
  type CargoReviewerRun,
} from "@corpbot/shared";
import { formatReviewerWhen } from "./cargo-decision";

export type ReviewerHistoryItem = {
  id: string;
  at: string;
  title: string;
  detail: string | null;
  actor: string | null;
  technical: boolean;
};

const ACTION_TITLES: Record<string, string> = {
  start: "Voyage started",
  pause: "Voyage paused",
  resume: "Voyage resumed",
  finish: "Voyage finished",
  submit: "Voyage submitted",
  upload: "Evidence added",
  ask: "Evidence requested",
  reply: "Player replied",
  clarify: "More evidence requested",
  resolve: "Evidence request resolved",
  withdraw: "Evidence request withdrawn",
  correct: "Measurement corrected",
  confirm: "Finding confirmed",
  dismiss: "Finding dismissed",
  except: "Exception allowed",
  reopen: "Finding reopened",
  finding: "Voyage flagged for review",
  "verify-attendance": "Attendance verified",
  "verify-calculator": "Calculator readings verified",
  note: "Internal note added",
  distance_bonus_removed: "Distance bonus removed",
  distance_bonus_restored: "Distance bonus restored",
  approve: "Payment approved",
  deny: "Payment denied",
  "record-loss": "Loss recorded",
  close: "Voyage closed without payment",
  cancel: "Voyage cancelled",
  reverse: "Payment reversed",
  loss: "Loss reported",
};

export function reviewerHistoryItems(
  run: CargoReviewerRun,
  money: (amount: number) => string = (amount) => formatMoney(amount, "custom", "$MH"),
): ReviewerHistoryItem[] {
  const events = [...(run.events ?? [])].sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.action.localeCompare(right.action));
  const items: ReviewerHistoryItem[] = events.map((event, index) => ({
    id: `${event.createdAt}-${event.action}-${index}`,
    at: event.createdAt,
    title: ACTION_TITLES[event.action] ?? humanizeAction(event.action),
    detail: eventDetail(event, money),
    actor: event.actorUserId ? event.actorUserId : "CorpBot",
    technical: false,
  }));

  const grouped = groupReadings(run);
  for (const group of grouped) {
    items.push(group);
  }

  return items.sort((left, right) => left.at.localeCompare(right.at) || left.title.localeCompare(right.title));
}

export function reviewerTechnicalHistory(run: CargoReviewerRun): ReviewerHistoryItem[] {
  return (run.readings ?? [])
    .filter((reading) => reading.value != null && reading.value !== "")
    .map((reading, index) => {
      const formatted = formatCargoReading(reading.field, reading.value);
      return {
        id: `reading-${reading.createdAt}-${reading.field}-${index}`,
        at: reading.createdAt,
        title: `${formatted.label} · ${formatted.display}`,
        detail: [sourceLabel(reading.source), reading.evidenceId ? "Photograph associated" : null].filter(Boolean).join(" · ") || null,
        actor: reading.actorUserId,
        technical: true,
      };
    });
}

export function formatHistoryWhen(value: string): string {
  return formatReviewerWhen(value);
}

function eventDetail(
  event: NonNullable<CargoReviewerRun["events"]>[number],
  money: (amount: number) => string,
): string | null {
  const details = event.details ?? {};
  if (typeof details.reason === "string" && details.reason.trim()) return details.reason.trim();
  if (event.action === "approve" && typeof details.amount !== "undefined") return null;
  if (event.action === "correct") {
    const parts: string[] = [];
    if (typeof details.travelledMetres === "number") parts.push(`Travelled ${formatCargoReading("travelledKm", String(details.travelledMetres / 1000)).display}`);
    if (typeof details.directMetres === "number") parts.push(`Direct ${formatCargoReading("directKm", String(details.directMetres / 1000)).display}`);
    if (typeof details.maxSpeedHundredths === "number") parts.push(`Max speed ${formatCargoReading("maxSpeedKn", String(details.maxSpeedHundredths / 100)).display}`);
    if (typeof details.outcome === "string") parts.push(`Outcome ${details.outcome.replaceAll("_", " ")}`);
    return parts.join(" · ") || "Readings updated. Payment will be recalculated.";
  }
  if (typeof details.ruleId === "string") return CARGO_RULE_BY_ID.get(details.ruleId)?.label ?? null;
  if (typeof details.findingId === "string" && typeof details.reason !== "string") return null;
  if (typeof details.text === "string" && details.text !== event.action && !ACTION_TITLES[details.text]) return details.text;
  if (event.action === "approve") return "The voyage was paid and closed.";
  if (event.action === "reverse") return "The original payment was reversed.";
  void money;
  return null;
}

function groupReadings(run: CargoReviewerRun): ReviewerHistoryItem[] {
  const readings = (run.readings ?? []).filter((reading) => reading.source === "ai" && reading.value);
  if (readings.length === 0) return [];
  const byStamp = new Map<string, typeof readings>();
  for (const reading of readings) {
    const key = `${reading.createdAt.slice(0, 16)}-${reading.evidenceId ?? "none"}`;
    const list = byStamp.get(key) ?? [];
    list.push(reading);
    byStamp.set(key, list);
  }
  return [...byStamp.entries()].map(([key, group]) => {
    const first = group[0]!;
    const detail = group
      .map((reading) => {
        const formatted = formatCargoReading(reading.field, reading.value);
        return `${formatted.label} ${formatted.display}`;
      })
      .join(" · ");
    return {
      id: `scan-${key}`,
      at: first.createdAt,
      title: "Image scan",
      detail,
      actor: "CorpBot",
      technical: false,
    };
  });
}

function sourceLabel(source: string): string {
  if (source === "ai") return "Image scan";
  if (source === "reviewer") return "Reviewer";
  if (source === "player") return "Player";
  return source;
}

function humanizeAction(action: string): string {
  return action.replaceAll("_", " ").replaceAll("-", " ");
}
