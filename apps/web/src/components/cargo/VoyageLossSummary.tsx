import { isFullLossOutcome, lossOutcomeLabel, type CargoPlayerRun } from "@corpbot/shared";

function formatWhen(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function showsLossSummary(run: CargoPlayerRun): boolean {
  return isFullLossOutcome(run.outcome) || run.state === "loss_recorded";
}

export function VoyageLossSummary({ run }: { run: CargoPlayerRun }) {
  if (!showsLossSummary(run)) return null;
  if (run.state !== "submitted" && run.state !== "loss_recorded") return null;
  const recorded = run.state === "loss_recorded";
  const outcome = isFullLossOutcome(run.outcome) ? lossOutcomeLabel(run.outcome) : "Loss recorded";
  const submitted = formatWhen(run.submittedAt);
  const resolved = formatWhen(run.closedAt);
  const unpaid = recorded && (run.estimate == null || run.estimate === 0);
  return (
    <section className={`cargo-loss-summary ${recorded ? "recorded" : "pending"}`} aria-label={recorded ? "Loss recorded" : "Loss report awaiting review"}>
      <p className="cargo-loss-kicker">{recorded ? "Loss recorded" : "Loss report"}</p>
      <h2>{outcome}</h2>
      {run.playerStatement ? (
        <p className="cargo-loss-copy">
          <span>Your report</span>
          {run.playerStatement}
        </p>
      ) : null}
      {submitted ? <p className="muted">Submitted {submitted}</p> : null}
      {recorded ? (
        <>
          {run.decisionReason ? (
            <p className="cargo-loss-copy">
              <span>Reviewer decision</span>
              {run.decisionReason}
            </p>
          ) : null}
          {resolved ? <p className="muted">Resolved {resolved}</p> : null}
          {unpaid ? <p className="cargo-loss-unpaid">No payment was issued.</p> : null}
        </>
      ) : (
        <p className="cargo-loss-pending">Awaiting reviewer approval.</p>
      )}
    </section>
  );
}
