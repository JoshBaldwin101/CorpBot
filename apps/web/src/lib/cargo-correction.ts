import { parseCargoNumber } from "./cargo-action";

export type CorrectionLine = {
  type: string;
  loaded: number | null;
  delivered: number | null;
  lost: number | null;
};

export type CorrectionReading = {
  field: string;
  value: string | null;
  source: string;
};

export type CorrectionRun = {
  travelledMetres: number | null;
  directMetres: number | null;
  maxSpeedHundredths: number | null;
  outcome: string | null;
  departure: "yes" | "no" | "unknown";
  lines: CorrectionLine[];
  readings?: CorrectionReading[];
};

export type CorrectionFormState = {
  travelled: string;
  direct: string;
  speed: string;
  outcome: string;
  departure: "yes" | "no" | "unknown";
  delivered: Record<string, string>;
};

export type CorrectionPayload = {
  travelledMetres?: number;
  directMetres?: number;
  maxSpeedHundredths?: number;
  outcome?: string;
  departure?: "yes" | "no" | "unknown";
  lines?: { type: string; loaded: number | null; delivered: number | null; lost: number | null }[];
};

function latestReading(readings: CorrectionReading[] | undefined, field: string): string | null {
  if (!readings) return null;
  for (let index = readings.length - 1; index >= 0; index -= 1) {
    const reading = readings[index];
    if (reading?.field === field && reading.value != null && reading.value !== "") return reading.value;
  }
  return null;
}

function kmFromMetres(metres: number | null, readings: CorrectionReading[] | undefined, field: string): string {
  if (metres != null) return String(metres / 1000);
  return latestReading(readings, field) ?? "";
}

function knFromHundredths(hundredths: number | null, readings: CorrectionReading[] | undefined): string {
  if (hundredths != null) return String(hundredths / 100);
  return latestReading(readings, "maxSpeedKn") ?? "";
}

function deliveredText(line: CorrectionLine, readings: CorrectionReading[] | undefined): string {
  if (line.delivered != null) return String(line.delivered);
  return latestReading(readings, `cargoAmount:${line.type}`) ?? latestReading(readings, "cargoAmount") ?? "";
}

export function initialCorrectionState(run: CorrectionRun): CorrectionFormState {
  return {
    travelled: kmFromMetres(run.travelledMetres, run.readings, "travelledKm"),
    direct: kmFromMetres(run.directMetres, run.readings, "directKm"),
    speed: knFromHundredths(run.maxSpeedHundredths, run.readings),
    outcome: run.outcome ?? "delivered",
    departure: run.departure,
    delivered: Object.fromEntries(run.lines.map((line) => [line.type, deliveredText(line, run.readings)])),
  };
}

export function correctionFormsEqual(left: CorrectionFormState, right: CorrectionFormState): boolean {
  return (
    left.travelled === right.travelled &&
    left.direct === right.direct &&
    left.speed === right.speed &&
    left.outcome === right.outcome &&
    left.departure === right.departure &&
    JSON.stringify(left.delivered) === JSON.stringify(right.delivered)
  );
}

export function applyCorrectionRefresh(current: CorrectionFormState, incoming: CorrectionFormState, dirty: boolean): CorrectionFormState {
  return dirty ? current : incoming;
}

function parseRequiredNumber(value: string, label: string): { ok: true; value: number } | { ok: false; error: string } {
  const parsed = parseCargoNumber(value);
  if (parsed === null) return { ok: false, error: `${label} cannot be blank. Enter the current value, including 0 if that is correct.` };
  if (parsed === undefined || parsed < 0) return { ok: false, error: `${label} must be a number.` };
  return { ok: true, value: parsed };
}

export function buildCorrectionPayload(input: {
  run: CorrectionRun;
  form: CorrectionFormState;
  baseline: CorrectionFormState;
}): { payload: CorrectionPayload } | { error: string } {
  const payload: CorrectionPayload = {};
  if (input.form.travelled !== input.baseline.travelled) {
    const parsed = parseRequiredNumber(input.form.travelled, "Travelled distance");
    if (!parsed.ok) return { error: parsed.error };
    payload.travelledMetres = Math.round(parsed.value * 1000);
  }
  if (input.form.direct !== input.baseline.direct) {
    const parsed = parseRequiredNumber(input.form.direct, "Direct distance");
    if (!parsed.ok) return { error: parsed.error };
    payload.directMetres = Math.round(parsed.value * 1000);
  }
  if (input.form.speed !== input.baseline.speed) {
    const parsed = parseRequiredNumber(input.form.speed, "Maximum speed");
    if (!parsed.ok) return { error: parsed.error };
    payload.maxSpeedHundredths = Math.round(parsed.value * 100);
  }
  if (input.form.outcome !== input.baseline.outcome) payload.outcome = input.form.outcome;
  if (input.form.departure !== input.baseline.departure) payload.departure = input.form.departure;
  const changedLines: NonNullable<CorrectionPayload["lines"]> = [];
  for (const line of input.run.lines) {
    const next = input.form.delivered[line.type] ?? "";
    const previous = input.baseline.delivered[line.type] ?? "";
    if (next === previous) continue;
    const parsed = parseRequiredNumber(next, `${line.type} delivered`);
    if (!parsed.ok) return { error: parsed.error };
    if (!Number.isInteger(parsed.value)) return { error: `${line.type} delivered must be a whole number.` };
    const lost = line.lost ?? 0;
    changedLines.push({ type: line.type, delivered: parsed.value, lost, loaded: parsed.value + lost });
  }
  if (changedLines.length > 0) payload.lines = changedLines;
  return { payload };
}
