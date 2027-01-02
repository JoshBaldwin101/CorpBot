import { CARGO_RULE_BY_ID, isClosedState, type CargoReviewerRun } from "@corpbot/shared";
import { AlertTriangle, Check, ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ApiError, apiSend, apiUpload, useGet } from "../../lib/api";
import { cargoRequestId } from "../../lib/cargo-action";
import {
  declarationsResolved,
  findingActionCopy,
  findingClassLabel,
  findingContext,
  findingTitle,
  nextOutstandingFindingId,
  permittedFindingActions,
  resolvedFindingTone,
  resolvedFindings,
  type FindingAction,
  type FindingAttendance,
} from "../../lib/cargo-finding";
import {
  confirmedBlockingFindings,
  outstandingFindings,
  paymentBlocked,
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
  const declarations = (run.declarations ?? []).map((ruleId) => CARGO_RULE_BY_ID.get(ruleId)?.label ?? ruleId);
  const unresolvedDeclarations = declarations.length > 0 && !declarationsResolved(run);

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
  if (outstanding.length === 0 && blocked.length === 0 && resolved.length === 0 && !waiting && !paymentBlocked(run) && !unresolvedDeclarations) {
    return declarations.length > 0 ? (
      <details className="cargo-section cargo-review-resolved">
        <summary>Resolved declarations · {declarations.length}</summary>
        <p className="muted">{declarations.join(" · ")}</p>
      </details>
    ) : null;
  }

  return (
    <div className="cargo-review-findings">
      {paymentBlocked(run) ? (
        <div className="cargo-review-block">
          <p className="loss">Payment blocked</p>
          {blocked.map((finding) => {
            const source = run.findings.find((item) => item.id === finding.id);
            return (
              <FindingRow
                key={finding.id}
                title={source ? findingTitle(source, run) : finding.title}
                detail="Confirmed violation"
                tone="loss"
                onOpen={() => onActiveFindingId(finding.id)}
              />
            );
          })}
        </div>
      ) : null}
      {waiting ? (
        <div className="cargo-review-wait">
          <p>{waiting.status === "answered" ? "Player replied" : `Waiting for ${run.ownerName}`}</p>
          <p className="muted">{waiting.question}</p>
        </div>
      ) : null}
      {unresolvedDeclarations ? <p className="loss cargo-review-declarations">Declared: {declarations.join(" · ")}</p> : null}
      {outstanding.length > 0 ? (
        <>
          <h2 className="loss cargo-review-issue-count">
            {outstanding.length} {outstanding.length === 1 ? "issue" : "issues"} to review
          </h2>
          <ul className="cargo-review-issue-list">
            {outstanding.map((finding) => {
              const source = run.findings.find((item) => item.id === finding.id);
              return (
                <li key={finding.id}>
                  <FindingRow
                    title={source ? findingTitle(source, run) : finding.title}
                    detail={finding.detail}
                    tone="loss"
                    icon
                    onOpen={() => onActiveFindingId(finding.id)}
                  />
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
      {resolved.length > 0 || (declarations.length > 0 && !unresolvedDeclarations) ? (
        <details className="cargo-section cargo-review-resolved">
          <summary>Resolved findings · {resolved.length}</summary>
          {declarations.length > 0 && !unresolvedDeclarations ? <p className="muted cargo-review-resolved-declarations">Declared: {declarations.join(" · ")}</p> : null}
          <ul className="cargo-review-issue-list">
            {resolved.map((finding) => (
              <li key={finding.id}>
                <FindingRow
                  title={findingTitle(finding, run)}
                  detail={findingClassLabel(finding)}
                  tone={resolvedFindingTone(finding)}
                  resolved={finding.status === "dismissed" || finding.status === "excepted"}
                  confirmed={finding.status === "confirmed"}
                  onOpen={() => onActiveFindingId(finding.id)}
                />
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

function FindingRow({
  title,
  detail,
  tone,
  icon = false,
  resolved = false,
  confirmed = false,
  onOpen,
}: {
  title: string;
  detail?: string | null;
  tone: "loss" | "gain" | "muted";
  icon?: boolean;
  resolved?: boolean;
  confirmed?: boolean;
  onOpen: () => void;
}) {
  return (
    <button className={`cargo-review-issue ${tone}`} type="button" onClick={onOpen}>
      {icon ? <AlertTriangle className="cargo-review-issue-icon" size={18} aria-hidden="true" /> : null}
      {resolved ? <Check className="cargo-review-issue-check" size={16} aria-hidden="true" /> : null}
      {confirmed ? <AlertTriangle className="cargo-review-issue-icon" size={16} aria-hidden="true" /> : null}
      <span className="cargo-review-issue-copy">
        <span>{title}</span>
        {detail ? <span className="muted">{detail}</span> : null}
      </span>
      <ChevronRight className="cargo-review-issue-chevron" size={16} aria-hidden="true" />
    </button>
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
  const fileRef = useRef<HTMLInputElement | null>(null);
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
        <button className="cargo-review-back" type="button" onClick={onBack}>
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
        <button className="cargo-review-secondary-action" type="button" onClick={() => onRequestEvidence(finding.id)}>
          {run.openRequest ? (run.openRequest.status === "answered" ? "Review evidence" : "View request") : "Request evidence"}
        </button>
      ) : null}
      {!closed && (finding.status === "open" || actions.includes("reopen")) ? (
        <label className="cargo-field">
          <span>Optional note · Reviewers only</span>
          <input value={note} onChange={(event) => setNote(event.target.value)} />
        </label>
      ) : null}
      {error ? <p className="loss">{error}</p> : null}
      {actions.length > 0 ? (
        <div className="cargo-review-choices">
          {actions.length > 1 ? <p className="muted">Choose a decision</p> : null}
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
        <button className="cargo-review-back" type="button" onClick={skip}>
          Skip for now →
        </button>
      ) : null}
      {!closed && finding.status === "open" ? (
        <div className="cargo-review-attach">
          <input
            ref={fileRef}
            className="sr-only"
            type="file"
            accept="image/*"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              void apiUpload(`/api/guilds/${guildId}/cargo/runs/${run.id}/findings/${finding.id}/attachments?requestId=${cargoRequestId()}`, file)
                .then(() => onReload())
                .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "That attachment could not be saved."));
              event.target.value = "";
            }}
          />
          <button className="cargo-review-secondary-action" type="button" onClick={() => fileRef.current?.click()}>
            Attach photo
          </button>
        </div>
      ) : null}
    </div>
  );
}
