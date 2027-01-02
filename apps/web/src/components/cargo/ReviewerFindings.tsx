import { CARGO_RULE_BY_ID, isClosedState, type CargoReviewerRun } from "@corpbot/shared";
import { AlertTriangle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ApiError, apiSend, apiUpload, useGet } from "../../lib/api";
import { cargoRequestId } from "../../lib/cargo-action";
import {
  findingActionCopy,
  findingClassLabel,
  findingContext,
  findingTitle,
  nextOutstandingFindingId,
  permittedFindingActions,
  resolvedFindings,
  type FindingAction,
  type FindingAttendance,
} from "../../lib/cargo-finding";
import {
  confirmedBlockingFindings,
  outstandingFindings,
  paymentBlocked,
  reviewerPaymentKind,
} from "../../lib/cargo-review";

export function ReviewerFindings({
  guildId,
  run,
  activeFindingId,
  onActiveFindingId,
  onReload,
  onPreferredPhoto,
  onRequestEvidence,
}: {
  guildId: string;
  run: CargoReviewerRun;
  activeFindingId: string | null;
  onActiveFindingId: (id: string | null) => void;
  onReload: () => void;
  onPreferredPhoto: (photoId: string | null) => void;
  onRequestEvidence?: (findingId: string) => void;
}) {
  const outstanding = outstandingFindings(run);
  const blocked = confirmedBlockingFindings(run);
  const resolved = resolvedFindings(run);
  const closed = isClosedState(run.state);
  const active = run.findings.find((finding) => finding.id === activeFindingId) ?? null;

  useEffect(() => {
    if (activeFindingId && !run.findings.some((finding) => finding.id === activeFindingId)) {
      onActiveFindingId(null);
    }
  }, [activeFindingId, onActiveFindingId, run.findings]);

  if (active) {
    return (
      <FindingDetail
        guildId={guildId}
        run={run}
        finding={active}
        closed={closed}
        onBack={() => onActiveFindingId(null)}
        onOpen={onActiveFindingId}
        onReload={onReload}
        onPreferredPhoto={onPreferredPhoto}
        onRequestEvidence={onRequestEvidence}
      />
    );
  }

  const waiting = run.openRequest;
  const ready = outstanding.length === 0 && blocked.length === 0 && !waiting && !paymentBlocked(run) && reviewerPaymentKind(run) === "eligible";
  if (ready && resolved.length === 0) {
    return (
      <div className="cargo-review-ready">
        <p className="gain">Ready for approval</p>
        <p className="muted">No outstanding holds</p>
      </div>
    );
  }
  if (!ready && outstanding.length === 0 && blocked.length === 0 && resolved.length === 0 && !waiting && !paymentBlocked(run)) {
    return null;
  }

  return (
    <div className="cargo-review-findings">
      {ready ? (
        <div className="cargo-review-ready">
          <p className="gain">Ready for approval</p>
          <p className="muted">No outstanding holds</p>
        </div>
      ) : null}
      {paymentBlocked(run) ? (
        <div className="cargo-review-block">
          <p className="loss">Payment blocked</p>
          <p className="muted">Confirmed finding</p>
          {blocked.map((finding) => (
            <button className="cargo-review-text-button loss" type="button" key={finding.id} onClick={() => onActiveFindingId(finding.id)}>
              {finding.title}
            </button>
          ))}
          {!closed && blocked[0] ? (
            <button className="cargo-review-text-button loss" type="button" onClick={() => onActiveFindingId(blocked[0]!.id)}>
              Review decision
            </button>
          ) : null}
        </div>
      ) : null}
      {waiting ? (
        <div className="cargo-review-wait">
          <p>{waiting.status === "answered" ? "Player replied" : `Waiting for ${run.ownerName}`}</p>
          <p className="muted">{waiting.question}</p>
        </div>
      ) : null}
      {(run.declarations ?? []).length > 0 ? (
        <p className="muted">Declared: {(run.declarations ?? []).map((ruleId) => CARGO_RULE_BY_ID.get(ruleId)?.label ?? ruleId).join(" · ")}</p>
      ) : null}
      {outstanding.length > 0 ? (
        <>
          <h2 className="loss cargo-review-issue-count">
            {outstanding.length} {outstanding.length === 1 ? "issue" : "issues"} to review
          </h2>
          <ul className="cargo-review-issue-list">
            {outstanding.map((finding) => (
              <li key={finding.id}>
                <button className="cargo-review-issue" type="button" onClick={() => onActiveFindingId(finding.id)}>
                  <AlertTriangle className="cargo-review-issue-icon" size={18} aria-hidden="true" />
                  <span>
                    <span>{finding.title}</span>
                    {finding.detail ? <span className="muted">{finding.detail}</span> : null}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {resolved.length > 0 ? (
        <details className="cargo-section">
          <summary>Resolved findings</summary>
          <ul className="cargo-review-issue-list">
            {resolved.map((finding) => (
              <li key={finding.id}>
                <button className="cargo-review-issue" type="button" onClick={() => onActiveFindingId(finding.id)}>
                  <span>
                    <span>{findingTitle(finding)}</span>
                    <span className="muted">{findingClassLabel(finding)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

function FindingDetail({
  guildId,
  run,
  finding,
  closed,
  onBack,
  onOpen,
  onReload,
  onPreferredPhoto,
  onRequestEvidence,
}: {
  guildId: string;
  run: CargoReviewerRun;
  finding: CargoReviewerRun["findings"][number];
  closed: boolean;
  onBack: () => void;
  onOpen: (id: string | null) => void;
  onReload: () => void;
  onPreferredPhoto: (photoId: string | null) => void;
  onRequestEvidence?: (findingId: string) => void;
}) {
  const attendance = useGet<FindingAttendance>(
    finding.ruleId === "attendance" ? `/api/guilds/${guildId}/cargo/runs/${run.id}/attendance` : null,
  );
  const context = findingContext(run, finding, { attendance: attendance.data, limits: run.limits });
  const actions = permittedFindingActions(finding, closed);
  const openCount = run.findings.filter((item) => item.status === "open").length;
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const requestId = useRef(cargoRequestId());
  const noteRef = useRef(note);
  noteRef.current = note;

  useEffect(() => {
    setNote("");
    setError(null);
    setBusy(false);
    requestId.current = cargoRequestId();
  }, [finding.id]);

  useEffect(() => {
    onPreferredPhoto(context.photoId);
  }, [context.photoId, finding.id, onPreferredPhoto]);

  const resolve = (action: FindingAction) => {
    if (busy || closed) return;
    setBusy(true);
    setError(null);
    void apiSend<CargoReviewerRun>(`/api/guilds/${guildId}/cargo/runs/${run.id}/findings/${finding.id}/${action}`, "POST", {
      requestId: requestId.current,
      expectedVersion: run.version,
      reason: noteRef.current.trim(),
    })
      .then((saved) => {
        requestId.current = cargoRequestId();
        onReload();
        const nextRun = saved && Array.isArray(saved.findings) ? saved : null;
        if (!nextRun || action === "confirm" || action === "reopen") {
          onOpen(null);
          return;
        }
        const nextId = nextOutstandingFindingId(nextRun, finding.id);
        onOpen(nextId && nextId !== finding.id ? nextId : null);
      })
      .catch((caught: unknown) => {
        const message = caught instanceof Error ? caught.message : "That decision could not be saved.";
        if (caught instanceof ApiError && caught.status === 409) {
          setError(`${message} Your note is still here.`);
          onReload();
        } else if (caught instanceof ApiError && (caught.status === 403 || caught.status === 401)) {
          setError(message);
        } else {
          setError(`${message} Your note is still here.`);
        }
      })
      .finally(() => setBusy(false));
  };

  const skip = () => {
    const nextId = nextOutstandingFindingId(run, finding.id);
    onOpen(nextId && nextId !== finding.id ? nextId : null);
  };

  return (
    <div className="cargo-review-finding">
      <div className="cargo-review-finding-bar">
        <button className="cargo-review-text-button muted" type="button" onClick={onBack}>
          ‹ All issues
        </button>
        <span className="muted">{openCount} open</span>
      </div>
      <h2>{context.title}</h2>
      <p className={finding.class === "blocking" || finding.status === "confirmed" ? "loss" : "muted"}>{context.classLabel}</p>
      {context.lines.map((line) => (
        <p className="cargo-review-finding-copy" key={line}>
          {line}
        </p>
      ))}
      {context.evidenceNote ? <p className="muted">{context.evidenceNote}</p> : null}
      {attendance.error ? <p className="muted">Attendance records are unavailable.</p> : null}
      {run.openRequest ? <p className="muted">{run.openRequest.question}</p> : null}
      {!closed && onRequestEvidence ? (
        <button className="cargo-review-text-button" type="button" onClick={() => onRequestEvidence(finding.id)}>
          {run.openRequest ? (run.openRequest.status === "answered" ? "Review evidence" : "View request") : "Request evidence"}
        </button>
      ) : null}
      {!closed && finding.status === "open" ? (
        <label className="cargo-field">
          <span>Optional note</span>
          <input value={note} onChange={(event) => setNote(event.target.value)} />
        </label>
      ) : null}
      {!closed && finding.status !== "open" && actions.includes("reopen") ? (
        <label className="cargo-field">
          <span>Optional note</span>
          <input value={note} onChange={(event) => setNote(event.target.value)} />
        </label>
      ) : null}
      {error ? <p className="loss">{error}</p> : null}
      {actions.length > 0 ? (
        <div className="cargo-review-choices">
          <p className="muted">Choose a decision</p>
          {actions.map((action) => {
            const copy = findingActionCopy(action);
            return (
              <button
                key={action}
                className={`cargo-review-choice ${action === "confirm" ? "loss" : ""}`}
                type="button"
                disabled={busy}
                onClick={() => resolve(action)}
              >
                {copy.label}
                <small>{copy.detail}</small>
              </button>
            );
          })}
        </div>
      ) : (
        <p className="muted">{closed ? "This voyage is closed." : "This finding is no longer open for review."}</p>
      )}
      {finding.status === "open" && openCount > 0 ? (
        <button className="cargo-review-text-button muted" type="button" onClick={skip}>
          Skip for now →
        </button>
      ) : null}
      {!closed && finding.status === "open" ? (
        <label className="cargo-field">
          <span>Finding attachment</span>
          <input
            type="file"
            accept="image/*"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              void apiUpload(`/api/guilds/${guildId}/cargo/runs/${run.id}/findings/${finding.id}/attachments?requestId=${cargoRequestId()}`, file)
                .then(() => onReload())
                .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "That attachment could not be saved."));
            }}
          />
        </label>
      ) : null}
    </div>
  );
}
