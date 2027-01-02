export type CargoNumberKind = "decimal" | "integer";

export type ParsedCargoNumber = { ok: true; value: number | null } | { ok: false; error: string };

export function cargoNumberKindForField(field: string): CargoNumberKind {
  if (
    field === "travelled" ||
    field === "direct" ||
    field === "speed" ||
    field === "travelledKm" ||
    field === "directKm" ||
    field === "maxSpeedKn"
  ) {
    return "decimal";
  }
  return "integer";
}

export function cargoDecimalPlaces(field: string): number | null {
  if (field === "travelled" || field === "direct" || field === "travelledKm" || field === "directKm") return 3;
  if (field === "speed" || field === "maxSpeedKn") return 2;
  return null;
}

export function normalizeCargoNumberDraft(value: string): string {
  return value.replaceAll(",", "").replaceAll(" ", "");
}

export function sanitizeCargoNumberInput(value: string, kind: CargoNumberKind): string {
  return nextCargoNumberDraft("", value, kind);
}

export function nextCargoNumberDraft(previous: string, raw: string, kind: CargoNumberKind): string {
  const next = normalizeCargoNumberDraft(raw);
  if (next === "") return "";
  if (cargoNumberDraftAllowed(next, kind)) return next;
  return previous;
}

export function cargoNumberDraftAllowed(value: string, kind: CargoNumberKind): boolean {
  if (value === "") return true;
  if (kind === "integer") return /^\d+$/.test(value);
  return /^(?:\d+\.?\d*|\.\d*)$/.test(value);
}

export function parseCargoNumberInput(value: string, kind: CargoNumberKind, label: string): ParsedCargoNumber {
  const trimmed = value.trim().replaceAll(",", "");
  if (!trimmed) return { ok: true, value: null };
  if (kind === "integer") {
    if (!/^\d+$/.test(trimmed)) return { ok: false, error: `${label} must be a whole number.` };
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed) || parsed < 0) return { ok: false, error: `${label} must be a whole number.` };
    return { ok: true, value: parsed };
  }
  if (!/^(?:\d+\.?\d*|\.\d+)$/.test(trimmed) || trimmed === "." || trimmed.endsWith(".")) {
    if (/^\d+\.$/.test(trimmed)) {
      const parsed = Number(trimmed.slice(0, -1));
      if (!Number.isFinite(parsed) || parsed < 0) return { ok: false, error: `${label} must be a number.` };
      return { ok: true, value: parsed };
    }
    return { ok: false, error: `${label} must be a number.` };
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) return { ok: false, error: `${label} must be a number.` };
  return { ok: true, value: parsed };
}

export function parseCargoMeasurement(value: string, field: string, label: string): ParsedCargoNumber {
  const parsed = parseCargoNumberInput(value, cargoNumberKindForField(field), label);
  if (!parsed.ok || parsed.value == null) return parsed;
  const places = cargoDecimalPlaces(field);
  if (places != null) {
    const factor = 10 ** places;
    const scaled = parsed.value * factor;
    if (Math.abs(scaled - Math.round(scaled)) > 1e-8) {
      return { ok: false, error: `${label} can use at most ${places} decimal places.` };
    }
  }
  return parsed;
}
