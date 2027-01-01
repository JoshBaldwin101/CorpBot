import type { InputHTMLAttributes } from "react";

export function UnitInput({
  unit,
  className,
  wrapClassName,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { unit?: string; wrapClassName?: string }) {
  const suffix = unit?.trim() ?? "";
  if (!suffix) return <input className={className} {...props} />;
  return (
    <span className={["unit-input", wrapClassName].filter(Boolean).join(" ")}>
      <input className={className} {...props} />
      <span className="unit-input-suffix" aria-hidden="true">
        {suffix}
      </span>
    </span>
  );
}
