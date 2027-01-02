import { parseCargoNumberInput } from "@corpbot/shared";

export function cargoRequestId(): string {
  return crypto.randomUUID();
}

export function parseCargoNumber(value: string): number | null | undefined {
  const parsed = parseCargoNumberInput(value, "decimal", "Value");
  if (!parsed.ok) return undefined;
  return parsed.value;
}
