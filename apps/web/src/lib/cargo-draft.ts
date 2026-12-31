import { calculateCargoPayout, type CargoType, type Propulsion } from "@corpbot/shared";
import { parseCargoNumber } from "./cargo-action";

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
  const parsed = parseCargoNumber(value);
  if (parsed === undefined) return undefined;
  if (parsed === null) return null;
  return Math.round(parsed * 1000);
}

function hundredthsFromKn(value: string): number | null | undefined {
  const parsed = parseCargoNumber(value);
  if (parsed === undefined) return undefined;
  if (parsed === null) return null;
  return Math.round(parsed * 100);
}

export function buildDraftPayload(input: {
  run: { travelledMetres: number | null; maxSpeedHundredths: number | null; lines: DraftLine[]; editVersion: number };
  form: DraftFormState;
  pinnedEditVersion: number;
  baseline?: DraftFormState;
}): Record<string, unknown> {
  const baseline = input.baseline ?? initialDraftState(input.run);
  const payload: Record<string, unknown> = { expectedEditVersion: input.pinnedEditVersion };
  if (input.form.travelled !== baseline.travelled) payload.travelledMetres = metresFromKm(input.form.travelled) ?? null;
  if (input.form.speed !== baseline.speed) payload.maxSpeedHundredths = hundredthsFromKn(input.form.speed) ?? null;
  if (input.form.lostCargo !== baseline.lostCargo) payload.lostCargo = input.form.lostCargo;
  if (JSON.stringify(input.form.declarations) !== JSON.stringify(baseline.declarations)) payload.declarations = input.form.declarations;
  const lines = input.run.lines.flatMap((line) => {
    const deliveredChanged = (input.form.delivered[line.type] ?? "") !== (baseline.delivered[line.type] ?? "");
    const loadedChanged = (input.form.loaded[line.type] ?? "") !== (baseline.loaded[line.type] ?? "");
    if (!deliveredChanged && !loadedChanged && input.form.lostCargo === baseline.lostCargo) return [];
    const deliveredQty = parseCargoNumber(input.form.delivered[line.type] ?? "");
    if (deliveredQty === undefined) return [];
    const loadedQty = input.form.lostCargo ? parseCargoNumber(input.form.loaded[line.type] ?? "") : deliveredQty;
    if (loadedQty === undefined) return [];
    return [
      {
        type: line.type,
        delivered: deliveredQty,
        loaded: loadedQty,
        lost: input.form.lostCargo && loadedQty != null && deliveredQty != null ? loadedQty - deliveredQty : 0,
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
  const travelledKm = parseCargoNumber(input.travelled);
  const speedKn = parseCargoNumber(input.speed);
  if (travelledKm == null || speedKn == null) return null;
  const lines = input.lines.flatMap((line) => {
    if (line.delivered == null) return [];
    return [{ type: line.type as CargoType, delivered: line.delivered }];
  });
  if (lines.length === 0) return null;
  const propulsion: Propulsion = input.propulsion === "sail" || input.propulsion === "diesel" || input.propulsion === "steam" ? input.propulsion : "steam";
  return calculateCargoPayout({
    lines,
    travelledMetres: Math.round(travelledKm * 1000),
    maxSpeedHundredths: Math.round(speedKn * 100),
    propulsion,
    auxiliaryEngine: input.auxiliaryEngine === true,
    assistMostOfTrip: input.assistMostOfTrip === true,
    assistPropulsion: input.assistPropulsion === "sail" || input.assistPropulsion === "diesel" || input.assistPropulsion === "steam" ? input.assistPropulsion : null,
    assistAuxiliaryEngine: input.assistAuxiliaryEngine === true,
    distanceBonusRemoved: input.navigationAids === true,
  }).amount;
}
