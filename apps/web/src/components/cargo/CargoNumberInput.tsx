import { cargoNumberKindForField, nextCargoNumberDraft, type CargoNumberKind } from "@corpbot/shared";
import type { InputHTMLAttributes } from "react";
import { UnitInput } from "../UnitInput";

export function CargoNumberInput({
  field,
  kind,
  unit,
  value,
  onValueChange,
  error,
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange"> & {
  field?: string;
  kind?: CargoNumberKind;
  unit?: string;
  value: string;
  error?: string | null;
  onValueChange: (value: string) => void;
}) {
  const resolvedKind = kind ?? cargoNumberKindForField(field ?? "");
  const apply = (raw: string) => {
    onValueChange(nextCargoNumberDraft(value, raw, resolvedKind));
  };
  return (
    <>
      <UnitInput
        unit={unit}
        inputMode={resolvedKind === "integer" ? "numeric" : "decimal"}
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(event) => apply(event.target.value)}
        onPaste={(event) => {
          event.preventDefault();
          apply(event.clipboardData.getData("text"));
        }}
        {...props}
      />
      {error ? <span className="loss">{error}</span> : null}
    </>
  );
}
