import { isClosedState, type CargoAck, type CargoReviewerRun } from "@corpbot/shared";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ApiError, apiGet, apiSend } from "../../lib/api";
import { cargoRequestId } from "../../lib/cargo-action";
import {
  formatReviewerWhen,
  reviewerCancelPresentation,
  reviewerDecisionSummary,
  reviewerLossPresentation,
  reviewerPrimaryAction,
  type ReviewerPrimaryAction,
} from "../../lib/cargo-decision";
import { confirmedBlockingFindings, outstandingFindings, type ReviewerMoney } from "../../lib/cargo-review";
import { MemberIdentity, memberIdentityFrom } from "../MemberIdentity";
import { Modal } from "../ui";

type DialogKind =
  | "pay"
  | "deny"
  | "record-loss"
  | "confirm-cancel"
  | "close"
  | "verify-attendance"
  | "request-calculator"
  | "view-request"
  | "quote-changed"
  | null;

export function ReviewerDecision({
  guildId,
  run,
  money,
  calculatorReady,
  findingActive,
  requestedDialog = null,
  onOpenFinding,
  onOpenTool,
  onRequestedDialog,
  onReload,
}: {
  guildId: string;
  run: CargoReviewerRun;
  money: ReviewerMoney;
  calculatorReady: boolean;
  findingActive: boolean;
  requestedDialog?: "deny" | "record-loss" | "confirm-cancel" | "close" | null;
  onOpenFinding: (id: string) => void;
  onOpenTool?: (dialog: "request" | "view-request" | "verify" | "verify-calculator") => void;
  onRequestedDialog?: () => void;
  onReload: () => void;
}) {
  const [dialog, setDialog] = useState<DialogKind>(null);
  const [reason, setReason] = useState("");
  const [how, setHow] = useState("");
  const [question, setQuestion] = useState("Please upload a readable distance calculator screenshot.");
  const [clarify, setClarify] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [armed, setArmed] = useState(false);
  const requestId = useRef(cargoRequestId());
  const paySnapshot = useRef<{ version: number; quoteHash: string | null; payout: number | null } | null>(null);
  const pressHeld = useRef(false);

  const primary = reviewerPrimaryAction(run, { paymentUncertain: uncertain });
  const closed = isClosedState(run.state);
  const summary = reviewerDecisionSummary(run, money.money);
  const loss = reviewerLossPresentation(run);
  const cancel = reviewerCancelPresentation(run);

  useEffect(() => {
    setDialog(null);
    setReason("");
    setHow("");
    setError(null);
    setBusy(false);
    setUncertain(false);
    requestId.current = cargoRequestId();
    paySnapshot.current = null;
  }, [run.id]);

  useEffect(() => {
    setArmed(false);
    let timer = 0;
    const arm = () => {
      window.clearTimeout(timer);
      if (pressHeld.current) return;
      timer = window.setTimeout(() => setArmed(true), 500);
    };
    const release = () => {
      pressHeld.current = false;
      arm();
    };
    window.addEventListener("pointerup", release);
    window.addEventListener("keyup", release);
    arm();
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("keyup", release);
    };
  }, [run.id, run.quoteHash]);

  useEffect(() => {
    if (dialog !== "pay" || !paySnapshot.current) return;
    const snapshot = paySnapshot.current;
    if (snapshot.version !== run.version || snapshot.quoteHash !== run.quoteHash || snapshot.payout !== run.payout) {
      setDialog("quote-changed");
      setError(null);
    }
  }, [dialog, run.payout, run.quoteHash, run.version]);

  const closeDialog = useCallback(() => {
    if (busy) return;
    setDialog(null);
    setError(null);
  }, [busy]);

  const openDialog = (kind: DialogKind, presetQuestion?: string) => {
    setError(null);
    requestId.current = cargoRequestId();
    if (kind === "pay") {
      paySnapshot.current = { version: run.version, quoteHash: run.quoteHash, payout: run.payout };
    }
    if (presetQuestion) setQuestion(presetQuestion);
    setDialog(kind);
  };
  useEffect(() => {
    if (!requestedDialog) return;
    openDialog(requestedDialog);
    onRequestedDialog?.();
  }, [onRequestedDialog, requestedDialog]);

  const reconcilePayment = async () => {
    setBusy(true);
    setError(null);
    try {
      const latest = await apiGet<{ view: string; run: CargoReviewerRun }>(`/api/guilds/${guildId}/cargo/runs/${run.id}`);
      onReload();
      if (latest.run.state === "paid" || latest.run.state === "reversed") {
        setUncertain(false);
        setDialog(null);
        return;
      }
      if (latest.run.state !== "submitted") {
        setUncertain(false);
        setDialog(null);
        return;
      }
      setUncertain(false);
      setError("The voyage is still awaiting payment. You can confirm again.");
    } catch (caught: unknown) {
      setError(caught instanceof Error ? caught.message : "Payment status could not be checked.");
    } finally {
      setBusy(false);
    }
  };

  const handleFailure = (caught: unknown, paying: boolean) => {
    if (caught instanceof ApiError) {
      if (caught.status === 403 || caught.status === 401) {
        setError(caught.message);
        onReload();
        return;
      }
      if (caught.status === 409) {
        onReload();
        if (paying) {
          setDialog("quote-changed");
          setError(null);
          return;
        }
        setError(`${caught.message} Your reason is still here.`);
        return;
      }
      if (paying && caught.status >= 500) {
        setUncertain(true);
        setDialog(null);
        setError(null);
        onReload();
        return;
      }
      setError(`${caught.message}${reason.trim() || how.trim() ? " Your input is still here." : ""}`);
      return;
    }
    if (paying) {
      setUncertain(true);
      setDialog(null);
      setError(null);
      onReload();
      return;
    }
    setError("Could not save. Your input is still here. Try again.");
  };

  const submitDecision = (path: string, body: Record<string, unknown>, paying = false) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    void apiSend<CargoAck>(path, "POST", { requestId: requestId.current, expectedVersion: run.version, ...body })
      .then(() => {
        requestId.current = cargoRequestId();
        setDialog(null);
        setReason("");
        setHow("");
        setUncertain(false);
        onReload();
      })
      .catch((caught: unknown) => handleFailure(caught, paying))
      .finally(() => setBusy(false));
  };

  const runPrimary = (action: ReviewerPrimaryAction) => {
    if (action.kind === "approve") {
      if (!armed || !calculatorReady || !run.quoteHash) return;
      openDialog("pay");
      return;
    }
    if (action.kind === "review-issues") {
      const first = outstandingFindings(run)[0];
      if (first) onOpenFinding(first.id);
      return;
    }
    if (action.kind === "deny") openDialog("deny");
    if (action.kind === "record-loss") openDialog("record-loss");
    if (action.kind === "confirm-cancel") openDialog("confirm-cancel");
    if (action.kind === "close") openDialog("close");
    if (action.kind === "request-calculator") onOpenTool?.("request");
    if (action.kind === "verify-calculator") onOpenTool?.("verify-calculator");
    if (action.kind === "review-evidence" || action.kind === "view-request") onOpenTool?.("view-request");
    if (action.kind === "verify-attendance") onOpenTool?.("verify");
    if (action.kind === "check-payment") void reconcilePayment();
  };

  if (findingActive) return null;

  return (
    <div className="cargo-review-decision">
      {uncertain ? (
        <div className="cargo-review-uncertain">
          <h2>Payment status unknown</h2>
          <p className="muted">The response was lost. Check the ledger before attempting another payment.</p>
        </div>
      ) : null}
      {!closed && !uncertain && loss && run.state === "submitted" ? (
        <div className="cargo-review-loss-panel">
          {loss.submittedAt ? <p className="muted">Submitted {formatReviewerWhen(loss.submittedAt)}</p> : null}
          <p className="muted">{loss.consequence}</p>
        </div>
      ) : null}
      {!closed && !uncertain && cancel && run.outcome === "cancel_request" ? (
        <div className="cargo-review-loss-panel">
          {cancel.declarations.length > 0 ? <p className="muted">Declared: {cancel.declarations.join(" · ")}</p> : null}
          {cancel.submittedAt ? <p className="muted">Submitted {formatReviewerWhen(cancel.submittedAt)}</p> : null}
          <p className="muted">{cancel.consequence}</p>
        </div>
      ) : null}
      {summary ? (
        <div className="cargo-review-receipt">
          {run.state === "paid" || run.state === "loss_recorded" ? null : <h2 className={summary.tone}>{summary.outcome}</h2>}
          {run.state === "paid" || summary.paymentValue === "No payment issued" ? null : (
            <div className="cargo-kv">
              <span>{summary.paymentLabel}</span>
              <span>{summary.paymentValue ?? "Unavailable"}</span>
            </div>
          )}
          {summary.playerStatement && run.state !== "loss_recorded" && run.outcome !== "cancel_request" ? (
            <div className="cargo-review-receipt-copy">
              <p className="muted">Player statement</p>
              <p>{summary.playerStatement}</p>
            </div>
          ) : null}
          {summary.decisionReason ? (
            <div className="cargo-review-receipt-copy">
              <p className="muted">Reason shown to player</p>
              <p>{summary.decisionReason}</p>
            </div>
          ) : null}
          {summary.reviewerName ? (
            <div className="cargo-kv">
              <span>Reviewer</span>
              {run.decisionActorUserId ? (
                <MemberIdentity
                  guildId={guildId}
                  person={memberIdentityFrom({
                    userId: run.decisionActorUserId,
                    name: summary.reviewerName ?? run.decisionActorName ?? "Reviewer",
                    username: run.decisionActorUsername,
                    avatar: run.decisionActorAvatar,
                    guildAvatar: run.decisionActorGuildAvatar,
                  })}
                />
              ) : (
                <span>{summary.reviewerName}</span>
              )}
            </div>
          ) : null}
          {summary.decidedAt ? <p className="muted">Resolved {formatReviewerWhen(summary.decidedAt)}</p> : null}
        </div>
      ) : null}
      {primary ? (
        <button
          className={`cargo-review-primary-action ${primary.tone}`}
          type="button"
          disabled={busy || (primary.kind === "approve" && (!armed || !calculatorReady || !run.quoteHash))}
          onKeyDown={(event) => {
            if (event.repeat) event.preventDefault();
            else pressHeld.current = true;
          }}
          onPointerDown={() => {
            pressHeld.current = true;
          }}
          onClick={() => runPrimary(primary)}
        >
          {primary.label}
        </button>
      ) : null}

      <Modal open={dialog === "pay"} title="Confirm payment" onClose={closeDialog} closeDisabled={busy} backdropDismissDisabled={busy}>
        <p>
          {run.vesselName} · Voyage #{run.number}
        </p>
        <div className="cargo-kv">
          <span>Recipient</span>
          <MemberIdentity
            guildId={guildId}
            person={memberIdentityFrom({
              userId: run.ownerUserId,
              name: run.ownerName,
              username: run.ownerUsername,
              avatar: run.ownerAvatar,
              guildAvatar: run.ownerGuildAvatar,
            })}
          />
        </div>
        <div className="cargo-kv">
          <span>Total</span>
          <span>{run.payout != null ? money.money(run.payout) : "Unavailable"}</span>
        </div>
        <p>This credits the player and closes the voyage.</p>
        {error ? <p className="loss">{error}</p> : null}
        <div className="modal-actions cargo-review-dialog-actions">
          <button className="pill ghost" type="button" onClick={closeDialog} disabled={busy}>
            Cancel
          </button>
          <button
            className="cargo-review-primary-action pay"
            type="button"
            disabled={busy || run.payout == null}
            onClick={() => {
              const snapshot = paySnapshot.current;
              if (!snapshot || snapshot.quoteHash !== run.quoteHash || snapshot.payout !== run.payout || snapshot.version !== run.version) {
                setDialog("quote-changed");
                return;
              }
              submitDecision(
                `/api/guilds/${guildId}/cargo/runs/${run.id}/approve`,
                { quoteHash: snapshot.quoteHash, expectedVersion: snapshot.version },
                true,
              );
            }}
          >
            Pay {run.payout != null ? money.money(run.payout) : ""}
          </button>
        </div>
      </Modal>

      <ReasonDialog
        open={dialog === "deny"}
        title="Deny payment"
        confirmLabel="Deny payment"
        busy={busy}
        reason={reason}
        error={error}
        onReason={setReason}
        onClose={closeDialog}
        onConfirm={() => submitDecision(`/api/guilds/${guildId}/cargo/runs/${run.id}/deny`, { reason: reason.trim() })}
      >
        <p>
          Voyage #{run.number} · {run.ownerName}
        </p>
        {confirmedBlockingFindings(run).map((finding) => (
          <p className="loss" key={finding.id}>
            Confirmed · {finding.title}
            {finding.detail ? ` · ${finding.detail}` : ""}
          </p>
        ))}
        {run.openRequest ? <p className="muted">An evidence request is still open.</p> : null}
        <p>This closes the voyage without payment. The player will see your reason.</p>
      </ReasonDialog>

      <ReasonDialog
        open={dialog === "record-loss"}
        title="Record loss"
        confirmLabel="Record loss"
        busy={busy}
        reason={reason}
        error={error}
        onReason={setReason}
        onClose={closeDialog}
        onConfirm={() => submitDecision(`/api/guilds/${guildId}/cargo/runs/${run.id}/record-loss`, { reason: reason.trim() })}
      >
        <p>
          Voyage #{run.number} · {run.ownerName}
        </p>
        <p className="loss">{loss?.title ?? "Loss recorded"}</p>
        {loss?.statement ? <p>{loss.statement}</p> : null}
        <p>This closes the voyage without payment. The player will see your reason.</p>
      </ReasonDialog>

      <ReasonDialog
        open={dialog === "confirm-cancel"}
        title="Confirm cancellation"
        confirmLabel="Confirm cancellation"
        busy={busy}
        reason={reason}
        error={error}
        onReason={setReason}
        onClose={closeDialog}
        onConfirm={() => submitDecision(`/api/guilds/${guildId}/cargo/runs/${run.id}/close`, { reason: reason.trim() })}
      >
        <p>
          Voyage #{run.number} · {run.ownerName}
        </p>
        {cancel?.statement ? <p>{cancel.statement}</p> : null}
        {cancel && cancel.declarations.length > 0 ? <p className="muted">Declared: {cancel.declarations.join(" · ")}</p> : null}
        <p>This closes the voyage without payment. The player will see your reason.</p>
      </ReasonDialog>

      <ReasonDialog
        open={dialog === "close"}
        title="Close without payment"
        confirmLabel="Close without payment"
        busy={busy}
        reason={reason}
        error={error}
        onReason={setReason}
        onClose={closeDialog}
        onConfirm={() => submitDecision(`/api/guilds/${guildId}/cargo/runs/${run.id}/close`, { reason: reason.trim() })}
      >
        <p>
          Voyage #{run.number} · {run.ownerName}
        </p>
        <p>This closes the voyage without payment. The player will see your reason.</p>
      </ReasonDialog>

      <Modal open={dialog === "verify-attendance"} title="Verify attendance" onClose={closeDialog} closeDisabled={busy}>
        <p>Use independent evidence when attendance data is unavailable.</p>
        <label className="cargo-field">
          <span>
            How did you verify attendance? <span className="muted">· Required</span>
          </span>
          <textarea value={how} maxLength={500} onChange={(event) => setHow(event.target.value)} />
        </label>
        {error ? <p className="loss">{error}</p> : null}
        <div className="modal-actions cargo-review-dialog-actions">
          <button className="pill ghost" type="button" onClick={closeDialog} disabled={busy}>
            Cancel
          </button>
          <button
            className="cargo-review-primary-action outline"
            type="button"
            disabled={busy || !how.trim()}
            onClick={() => submitDecision(`/api/guilds/${guildId}/cargo/runs/${run.id}/verify-attendance`, { how: how.trim() })}
          >
            Verify attendance
          </button>
        </div>
      </Modal>

      <Modal open={dialog === "request-calculator"} title="Request calculator" onClose={closeDialog} closeDisabled={busy}>
        <p>
          {run.ownerName} · Voyage #{run.number}
        </p>
        <p className="muted">Payment stays on hold while you wait.</p>
        <label className="cargo-field">
          <span>
            Message to player <span className="muted">· Required</span>
          </span>
          <textarea value={question} maxLength={500} onChange={(event) => setQuestion(event.target.value)} />
        </label>
        {error ? <p className="loss">{error}</p> : null}
        <div className="modal-actions cargo-review-dialog-actions">
          <button className="pill ghost" type="button" onClick={closeDialog} disabled={busy}>
            Cancel
          </button>
          <button
            className="cargo-review-primary-action outline"
            type="button"
            disabled={busy || !question.trim()}
            onClick={() => submitDecision(`/api/guilds/${guildId}/cargo/runs/${run.id}/evidence-requests`, { question: question.trim() })}
          >
            Send request
          </button>
        </div>
      </Modal>

      <Modal open={dialog === "view-request"} title="Evidence request" onClose={closeDialog} closeDisabled={busy}>
        <p>{run.openRequest?.question ?? "No open request."}</p>
        {(run.requestMessages ?? []).map((message) => (
          <div className="cargo-kv" key={`${message.createdAt}-${message.body}`}>
            <span>{message.body}</span>
            <span className="muted">{message.role}</span>
          </div>
        ))}
        {run.openRequest?.status === "answered" ? <p>Resolving the request leaves all findings unchanged.</p> : <p className="muted">Waiting for {run.ownerName}</p>}
        {run.openRequest ? (
          <label className="cargo-field">
            <span>Still needed</span>
            <input value={clarify} onChange={(event) => setClarify(event.target.value)} />
          </label>
        ) : null}
        {error ? <p className="loss">{error}</p> : null}
        <div className="modal-actions cargo-review-dialog-actions">
          <button className="pill ghost" type="button" onClick={closeDialog} disabled={busy}>
            Cancel
          </button>
          {run.openRequest ? (
            <>
              <button
                className="pill ghost"
                type="button"
                disabled={busy || !clarify.trim()}
                onClick={() =>
                  submitDecision(`/api/guilds/${guildId}/cargo/runs/${run.id}/evidence-requests/${run.openRequest?.id}/clarify`, { message: clarify.trim() })
                }
              >
                Ask again
              </button>
              <button
                className="pill ghost"
                type="button"
                disabled={busy}
                onClick={() => submitDecision(`/api/guilds/${guildId}/cargo/runs/${run.id}/evidence-requests/${run.openRequest?.id}/withdraw`, {})}
              >
                Withdraw request
              </button>
              <button
                className="cargo-review-primary-action neutral"
                type="button"
                disabled={busy}
                onClick={() => submitDecision(`/api/guilds/${guildId}/cargo/runs/${run.id}/evidence-requests/${run.openRequest?.id}/resolve`, {})}
              >
                Resolve request
              </button>
            </>
          ) : null}
        </div>
      </Modal>

      <Modal open={dialog === "quote-changed"} title="Voyage changed" onClose={closeDialog}>
        <p>This voyage changed. The previous confirmation is no longer valid. Review the latest amount before paying.</p>
        {run.payout != null ? (
          <div className="cargo-kv">
            <span>Updated payment</span>
            <span>{money.money(run.payout)}</span>
          </div>
        ) : null}
        <button
          className="cargo-review-primary-action neutral"
          type="button"
          onClick={() => {
            setDialog(null);
            onReload();
          }}
        >
          Load latest
        </button>
      </Modal>
    </div>
  );
}

function ReasonDialog({
  open,
  title,
  confirmLabel,
  busy,
  reason,
  error,
  onReason,
  onClose,
  onConfirm,
  children,
}: {
  open: boolean;
  title: string;
  confirmLabel: string;
  busy: boolean;
  reason: string;
  error: string | null;
  onReason: (value: string) => void;
  onClose: () => void;
  onConfirm: () => void;
  children: ReactNode;
}) {
  return (
    <Modal open={open} title={title} onClose={onClose} closeDisabled={busy} backdropDismissDisabled={busy}>
      {children}
      <label className="cargo-field">
        <span>
          Reason shown to player <span className="muted">· Required</span>
        </span>
        <textarea value={reason} maxLength={500} onChange={(event) => onReason(event.target.value)} />
      </label>
      {error ? <p className="loss">{error}</p> : null}
      <div className="modal-actions cargo-review-dialog-actions">
        <button className="pill ghost" type="button" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button className="cargo-review-primary-action danger" type="button" disabled={busy || !reason.trim()} onClick={onConfirm}>
          {confirmLabel}
        </button>
      </div>
    </Modal>
  );
}
