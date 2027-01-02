import {
  routeStopLabel,
  voyageRouteProgress,
  type CargoReviewerRun,
} from "@corpbot/shared";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { reviewerCargoHomePath } from "../../lib/cargo-queue-session";
import {
  reviewerBreakdownRows,
  reviewerLossCopy,
  reviewerPaymentAmount,
  reviewerPaymentKind,
  reviewerPaymentLabel,
  reviewerStatusLabel,
  reviewerStatusTone,
  type ReviewerMoney,
} from "../../lib/cargo-review";
import { ReviewerDecision } from "./ReviewerDecision";
import { ReviewerFindings } from "./ReviewerFindings";
import { ReviewerGallery } from "./ReviewerGallery";
import { MemberIdentity, memberIdentityFrom } from "../MemberIdentity";
import { ReviewerTools, type ReviewerToolDialog } from "./ReviewerTools";

function propulsionLabel(value?: string | null): string {
  if (value === "steam") return "Steam";
  if (value === "sail") return "Sail";
  if (value === "diesel") return "Diesel";
  return "";
}

export function ReviewerVoyage({
  guildId,
  run,
  money,
  canReverse = false,
  tools,
  onReload,
}: {
  guildId: string;
  run: CargoReviewerRun;
  money: ReviewerMoney;
  canReverse?: boolean;
  tools?: (calculatorReady: boolean) => ReactNode;
  onReload: () => void;
}) {
  const [calculatorReady, setCalculatorReady] = useState(false);
  const [activeFindingId, setActiveFindingId] = useState<string | null>(null);
  const [preferredPhotoId, setPreferredPhotoId] = useState<string | null>(null);
  const [toolDialog, setToolDialog] = useState<ReviewerToolDialog>(null);
  const [correctField, setCorrectField] = useState<string | null>(null);
  const [requestFindingId, setRequestFindingId] = useState<string | null>(null);
  const [requestIntent, setRequestIntent] = useState<"calculator" | "general">("general");
  const markCalculatorReady = useCallback(() => setCalculatorReady(true), []);
  const selectFinding = useCallback((id: string | null) => {
    setActiveFindingId(id);
    if (!id) setPreferredPhotoId(null);
  }, []);
  useEffect(() => {
    setActiveFindingId(null);
    setPreferredPhotoId(null);
  }, [run.id]);
  useEffect(() => {
    setCalculatorReady(false);
  }, [run.id, run.version, run.quoteHash]);
  const progress = voyageRouteProgress({
    departure: run.departure,
    state: run.state,
    outcome: run.outcome,
    evidenceCategories: run.evidence.map((item) => item.category),
  });
  const status = reviewerStatusLabel(run);
  const tone = reviewerStatusTone(run);

  return (
    <section className="cargo-page cargo-review-page">
      <p className="cargo-back">
        <Link to={reviewerCargoHomePath(guildId)}>Cargo runs</Link>
      </p>
      <div className="cargo-review-head">
        <div>
          <p className="cargo-earn">
            #{run.number} · {run.vesselName}
            {run.propulsion ? ` · ${propulsionLabel(run.propulsion)}` : ""}
          </p>
          <div className="cargo-route cargo-review-route">
            <span>{run.fromPort}</span>
            <span className={`dot ${progress.departure}`} aria-hidden="true" />
            <span className="sr-only">{routeStopLabel("departure", progress.departure)}</span>
            <span className="line" />
            <span className={`dot ${progress.destination}`} aria-hidden="true" />
            <span className="sr-only">{routeStopLabel("destination", progress.destination)}</span>
            <span>{run.toPort}</span>
          </div>
        </div>
        <span className={`cargo-status ${tone}`}>{status}</span>
      </div>
      <div className="cargo-review-split">
        <ReviewerGallery
          guildId={guildId}
          run={run}
          onCalculatorReady={markCalculatorReady}
          preferredPhotoId={preferredPhotoId}
          selectionKey={activeFindingId}
          onCorrect={(field) => {
            setCorrectField(field);
            setToolDialog("correct");
          }}
        />
        <aside className="cargo-review-side">
          {activeFindingId ? null : <ReviewerPaymentSummary guildId={guildId} run={run} money={money} />}
          <ReviewerFindings
            guildId={guildId}
            run={run}
            activeFindingId={activeFindingId}
            onActiveFindingId={selectFinding}
            onReload={onReload}
            onPreferredPhoto={setPreferredPhotoId}
            onRequestEvidence={(findingId) => {
              setRequestFindingId(findingId);
              const finding = run.findings.find((item) => item.id === findingId);
              setRequestIntent(finding?.ruleId === "calculator_missing" ? "calculator" : "general");
              setToolDialog(run.openRequest ? "view-request" : "request");
            }}
          />
          <ReviewerDecision
            guildId={guildId}
            run={run}
            money={money}
            calculatorReady={calculatorReady}
            findingActive={Boolean(activeFindingId)}
            requestedDialog={
              toolDialog === "deny" || toolDialog === "record-loss" || toolDialog === "confirm-cancel" || toolDialog === "close" ? toolDialog : null
            }
            onOpenFinding={selectFinding}
            onOpenTool={(dialog) => {
              if (dialog === "request") setRequestIntent("calculator");
              setToolDialog(dialog);
            }}
            onRequestedDialog={() => setToolDialog(null)}
            onReload={onReload}
          />
          <ReviewerTools
            guildId={guildId}
            run={run}
            money={money}
            canReverse={Boolean(canReverse)}
            dialog={toolDialog === "deny" || toolDialog === "record-loss" || toolDialog === "confirm-cancel" || toolDialog === "close" ? null : toolDialog}
            correctField={correctField}
            requestFinding={run.findings.find((finding) => finding.id === requestFindingId) ?? null}
            requestIntent={requestIntent}
            onDialog={(dialog) => {
              if (dialog === "request") setRequestIntent("general");
              if (dialog == null) {
                setRequestIntent("general");
                setRequestFindingId(null);
              }
              setToolDialog(dialog);
            }}
            onCorrectField={setCorrectField}
            onReload={onReload}
          />
          {tools?.(calculatorReady)}
        </aside>
      </div>
    </section>
  );
}

function ReviewerPaymentSummary({ guildId, run, money }: { guildId: string; run: CargoReviewerRun; money: ReviewerMoney }) {
  const kind = reviewerPaymentKind(run);
  const amount = reviewerPaymentAmount(run, money);
  const loss = reviewerLossCopy(run);
  const rows = kind === "none" ? [] : reviewerBreakdownRows(run, money);
  return (
    <div className="cargo-review-pay">
      <p className="muted cargo-review-owner">
        <MemberIdentity
          guildId={guildId}
          person={memberIdentityFrom({
            userId: run.ownerUserId,
            name: run.ownerName,
            username: run.ownerUsername,
            avatar: run.ownerAvatar,
            guildAvatar: run.ownerGuildAvatar,
          })}
        />{" "}
        · #{run.number}
      </p>
      {loss ? (
        <>
          <h2 className="loss cargo-review-loss-title">{loss.title}</h2>
          {run.state === "submitted" ? <p className="muted">Awaiting reviewer decision</p> : null}
          {loss.statement ? <p>{loss.statement}</p> : null}
        </>
      ) : null}
      <div className="cargo-review-pay-total">
        <span>{kind === "none" ? "Payment" : reviewerPaymentLabel(kind)}</span>
        {kind === "none" ? (
          <strong className="muted">No payment issued</strong>
        ) : amount ? (
          <strong className={kind === "eligible" || kind === "paid" ? "gain" : kind === "estimated" ? "muted" : ""}>{amount}</strong>
        ) : (
          <strong className="muted">Unavailable</strong>
        )}
      </div>
      {rows.map((row) => (
        <div className="cargo-kv" key={row.label}>
          <span>{row.label}</span>
          <span>{row.value}</span>
        </div>
      ))}
    </div>
  );
}
