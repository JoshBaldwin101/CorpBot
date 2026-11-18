export function ChangeBreakdown({
  rows,
  formatAmount,
}: {
  rows: { key: string; label: string; amount: number }[];
  formatAmount: (amount: number) => string;
}) {
  if (rows.length === 0) return null;
  return (
    <div className="breakdown">
      {rows.map((row) => (
        <div className="line-row" key={row.key}>
          <span>{row.label}</span>
          <span className={row.amount > 0 ? "gain" : row.amount < 0 ? "loss" : "muted"}>{formatAmount(row.amount)}</span>
        </div>
      ))}
    </div>
  );
}
