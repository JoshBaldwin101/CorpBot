import { calculateCargoPayout, parseCargoMeasurement, type CargoType, type Propulsion } from "@corpbot/shared";

export type DraftLine = { type: string; loaded: number | null; delivered: number | null; lost: number | null };

export type DraftFormState = {
  travelled: string;
  speed: string;
  delivered: Record<string, string>;
  loaded: Record<string, string>;
  lostCargo: boolean;
  declarations: string[];
};

export function initialDraftState(run: {
  travelledMetres: number | null;
  maxSpeedHundredths: number | null;
  lines: DraftLine[];
  declarations?: string[];
}): DraftFormState {
  return {
    travelled: run.travelledMetres != null ? String(run.travelledMetres / 1000) : "",
    speed: run.maxSpeedHundredths != null ? String(run.maxSpeedHundredths / 100) : "",
    delivered: Object.fromEntries(run.lines.map((line) => [line.type, line.delivered != null ? String(line.delivered) : ""])),
    loaded: Object.fromEntries(run.lines.map((line) => [line.type, line.loaded != null ? String(line.loaded) : ""])),
    lostCargo: run.lines.some((line) => (line.lost ?? 0) > 0),
    declarations: run.declarations ?? [],
  };
}

function metresFromKm(value: string): number | null | undefined {
  const parsed = parseCargoMeasurement(value, "travelled", "Travelled distance");
  if (!parsed.ok) return undefined;
  if (parsed.value === null) return null;
  return Math.round(parsed.value * 1000);
}

function hundredthsFromKn(value: string): number | null | undefined {
  const parsed = parseCargoMeasurement(value, "speed", "Maximum speed");
  if (!parsed.ok) return undefined;
  if (parsed.value === null) return null;
  return Math.round(parsed.value * 100);
}

export function buildDraftPayload(input: {
  run: { travelledMetres: number | null; maxSpeedHundredths: number | null; lines: DraftLine[]; editVersion: number };
  form: DraftFormState;
  pinnedEditVersion: number;
  baseline?: DraftFormState;
}): Record<string, unknown> {
  const baseline = input.baseline ?? initialDraftState(input.run);
  const payload: Record<string, unknown> = { expectedEditVersion: input.pinnedEditVersion };
  if (input.form.travelled !== baseline.travelled) {
    const travelled = metresFromKm(input.form.travelled);
    if (travelled === undefined) throw new Error("Travelled distance must be a number.");
    payload.travelledMetres = travelled;
  }
  if (input.form.speed !== baseline.speed) {
    const speed = hundredthsFromKn(input.form.speed);
    if (speed === undefined) throw new Error("Maximum speed must be a number.");
    payload.maxSpeedHundredths = speed;
  }
  if (input.form.lostCargo !== baseline.lostCargo) payload.lostCargo = input.form.lostCargo;
  if (JSON.stringify(input.form.declarations) !== JSON.stringify(baseline.declarations)) payload.declarations = input.form.declarations;
  const lines = input.run.lines.flatMap((line) => {
    const deliveredChanged = (input.form.delivered[line.type] ?? "") !== (baseline.delivered[line.type] ?? "");
    const loadedChanged = (input.form.loaded[line.type] ?? "") !== (baseline.loaded[line.type] ?? "");
    if (!deliveredChanged && !loadedChanged && input.form.lostCargo === baseline.lostCargo) return [];
    const deliveredQty = parseCargoMeasurement(input.form.delivered[line.type] ?? "", "delivered", `${line.type} delivered`);
    if (!deliveredQty.ok) throw new Error(deliveredQty.error);
    const loadedQty = input.form.lostCargo ? parseCargoMeasurement(input.form.loaded[line.type] ?? "", "loaded", `${line.type} loaded`) : deliveredQty;
    if (!loadedQty.ok) throw new Error(loadedQty.error);
    return [
      {
        type: line.type,
        delivered: deliveredQty.value,
        loaded: loadedQty.value,
        lost: input.form.lostCargo && loadedQty.value != null && deliveredQty.value != null ? loadedQty.value - deliveredQty.value : 0,
      },
    ];
  });
  if (lines.length > 0) payload.lines = lines;
  return payload;
}

export function nextSubmitEditVersion(_currentEditVersion: number, returnedEditVersion: number): number {
  return returnedEditVersion;
}

export function previewEstimate(input: {
  lines: DraftLine[];
  travelled: string;
  speed: string;
  propulsion?: string | null;
  auxiliaryEngine?: boolean;
  navigationAids?: boolean;
  assistMostOfTrip?: boolean;
  assistPropulsion?: string | null;
  assistAuxiliaryEngine?: boolean;
}): number | null {
  const travelledKm = parseCargoMeasurement(input.travelled, "travelled", "Travelled distance");
  const speedKn = parseCargoMeasurement(input.speed, "speed", "Maximum speed");
  if (!travelledKm.ok || !speedKn.ok || travelledKm.value == null || speedKn.value == null) return null;
  const lines = input.lines.flatMap((line) => {
    if (line.delivered == null) return [];
    return [{ type: line.type as CargoType, delivered: line.delivered }];
  });
  if (lines.length === 0) return null;
  const propulsion: Propulsion = input.propulsion === "sail" || input.propulsion === "diesel" || input.propulsion === "steam" ? input.propulsion : "steam";
  return calculateCargoPayout({
    lines,
    travelledMetres: Math.round(travelledKm.value * 1000),
    maxSpeedHundredths: Math.round(speedKn.value * 100),
    propulsion,
    auxiliaryEngine: input.auxiliaryEngine === true,
    assistMostOfTrip: input.assistMostOfTrip === true,
    assistPropulsion: input.assistPropulsion === "sail" || input.assistPropulsion === "diesel" || input.assistPropulsion === "steam" ? input.assistPropulsion : null,
    assistAuxiliaryEngine: input.assistAuxiliaryEngine === true,
    distanceBonusRemoved: input.navigationAids === true,
  }).amount;
}
