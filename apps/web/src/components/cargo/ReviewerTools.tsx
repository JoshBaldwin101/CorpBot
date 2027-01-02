import {
  CARGO_RULE_BY_ID,
  cargoQuantityUnit,
  cargoTypeLabel,
  formatCargoKm,
  formatCargoKnots,
  isClosedState,
  isFullLossOutcome,
  parseCargoMeasurement,
  type CargoReviewerRun,
} from "@corpbot/shared";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { ChevronDown } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { MemberIdentity, memberIdentityFrom } from "../MemberIdentity";
import { ApiError, apiGet, apiSend, useGet } from "../../lib/api";
import { cargoRequestId } from "../../lib/cargo-action";
import { attendanceCompactSummary, attendanceFindingExcused, attendanceIntervalLabel, attendanceStatusLines, type AttendanceSummaryView } from "../../lib/cargo-attendance-view";
import {
  applyCorrectionRefresh,
  buildCorrectionPayload,
  correctionFormsEqual,
  initialCorrectionState,
  type CorrectionFormState,
} from "../../lib/cargo-correction";
import { reviewerPrimaryAction, reviewerSecondaryActions } from "../../lib/cargo-decision";
import { formatHistoryWhen, reviewerHistoryItems, reviewerTechnicalHistory } from "../../lib/cargo-history";
import { correctionEvidenceNote, suggestedEvidenceRequest } from "../../lib/cargo-request";
import { calculatorNeedsManualVerification, calculatorPhoto, reviewerBreakdownRows, type ReviewerMoney } from "../../lib/cargo-review";
import { CargoNumberInput } from "./CargoNumberInput";
import { Modal } from "../ui";
import { CargoImage } from "./CargoImage";

export type ReviewerToolDialog =
  | "history"
  | "note"
  | "request"
  | "view-request"
  | "correct"
  | "bonus"
  | "attendance"
  | "verify"
  | "verify-calculator"
  | "flag"
  | "reverse"
  | "deny"
  | "record-loss"
  | "confirm-cancel"
  | "close"
  | null;

export function ReviewerTools({
  guildId,
  run,
  money,
  canReverse,
  dialog,
  correctField,
  requestFinding,
  requestIntent = "general",
  onDialog,
  onCorrectField,
  onReload,
}: {
  guildId: string;
  run: CargoReviewerRun;
  money: ReviewerMoney;
  canReverse: boolean;
  dialog: ReviewerToolDialog;
  correctField: string | null;
  requestFinding: CargoReviewerRun["findings"][number] | null;
  requestIntent?: "calculator" | "general";
  onDialog: (dialog: ReviewerToolDialog) => void;
  onCorrectField: (field: string | null) => void;
  onReload: () => void;
}) {
  const closed = isClosedState(run.state);
  const attendance = useGet<AttendanceSummaryView>(`/api/guilds/${guildId}/cargo/runs/${run.id}/attendance`);
  const primary = reviewerPrimaryAction(run);
  const decisions = reviewerSecondaryActions(run, primary);
  const fullLoss = isFullLossOutcome(run.outcome) || run.state === "loss_recorded";
  const attendanceSummary = attendanceCompactSummary(attendance.data, {
    verified: Boolean(run.attendanceVerified),
    verifiedHow: run.attendanceVerifiedHow,
    fallback: run.attendanceSummary,
    excused: attendanceFindingExcused(run.findings),
    verificationRequired: Boolean(run.attendanceVerificationRequired) && !run.attendanceVerified,
  });

  return (
    <div className="cargo-review-tools">
      <DropdownMenu.Root>
        <DropdownMenu.Trigger className="cargo-review-more" aria-label="More actions">
          More actions
          <ChevronDown size={16} aria-hidden="true" />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="menu" align="end" sideOffset={8}>
            <DropdownMenu.Item onSelect={() => onDialog("history")}>Review history</DropdownMenu.Item>
            {!closed ? <DropdownMenu.Item onSelect={() => onDialog("note")}>Add internal note</DropdownMenu.Item> : null}
            {!closed && run.openRequest ? (
              <DropdownMenu.Item onSelect={() => onDialog("view-request")}>View request</DropdownMenu.Item>
            ) : null}
            {!closed && !run.openRequest ? <DropdownMenu.Item onSelect={() => onDialog("request")}>Request evidence</DropdownMenu.Item> : null}
            {!closed && !fullLoss ? <DropdownMenu.Item onSelect={() => onDialog("correct")}>Correct a reading</DropdownMenu.Item> : null}
            {!closed && calculatorNeedsManualVerification(run) ? (
              <DropdownMenu.Item onSelect={() => onDialog("verify-calculator")}>Verify calculator</DropdownMenu.Item>
            ) : null}
            {!closed && run.state === "submitted" && !fullLoss ? (
              <DropdownMenu.Item onSelect={() => onDialog("bonus")}>{run.distanceBonusRemoved ? "Restore distance bonus" : "Remove distance bonus"}</DropdownMenu.Item>
            ) : null}
            {!closed ? <DropdownMenu.Item onSelect={() => onDialog("verify")}>Verify attendance</DropdownMenu.Item> : null}
            {!closed ? <DropdownMenu.Item onSelect={() => onDialog("flag")}>Flag for review</DropdownMenu.Item> : null}
            {decisions.length > 0 || (canReverse && run.state === "paid") ? <DropdownMenu.Separator className="menu-separator" /> : null}
            {decisions.map((item) => (
              <DropdownMenu.Item
                key={item.kind}
                className={item.kind === "view-request" ? undefined : "menu-danger"}
                onSelect={() => {
                  if (item.kind === "view-request") onDialog("view-request");
                  if (item.kind === "deny") onDialog("deny");
                  if (item.kind === "record-loss") onDialog("record-loss");
                  if (item.kind === "confirm-cancel") onDialog("confirm-cancel");
                  if (item.kind === "close") onDialog("close");
                }}
              >
                {item.label}
              </DropdownMenu.Item>
            ))}
            {canReverse && run.state === "paid" ? (
              <DropdownMenu.Item className="menu-danger" onSelect={() => onDialog("reverse")}>
                Reverse payment
              </DropdownMenu.Item>
            ) : null}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <div className="cargo-review-attendance-summary">
        <p className="cargo-review-attendance-label">Attendance</p>
        <button className={`cargo-review-attendance-value ${attendanceSummary.tone}`} type="button" onClick={() => onDialog("attendance")}>
          {attendanceSummary.text}
        </button>
      </div>
      {(run.notes ?? []).length > 0 ? (
        <details className="cargo-section">
          <summary>Internal notes</summary>
          {(run.notes ?? []).map((note) => (
            <p className="muted" key={note.id}>
              {note.body}
            </p>
          ))}
        </details>
      ) : null}

      <HistoryDialog open={dialog === "history"} run={run} money={money} onClose={() => onDialog(null)} />
      <NoteDialog open={dialog === "note"} guildId={guildId} run={run} onClose={() => onDialog(null)} onReload={onReload} />
      <RequestDialog
        open={dialog === "request"}
        guildId={guildId}
        run={run}
        finding={requestFinding}
        intent={requestIntent}
        onClose={() => onDialog(null)}
        onReload={onReload}
      />
      <VerifyCalculatorDialog
        open={dialog === "verify-calculator"}
        guildId={guildId}
        run={run}
        onClose={() => onDialog(null)}
        onReload={onReload}
      />
      <RequestViewDialog open={dialog === "view-request"} guildId={guildId} run={run} onClose={() => onDialog(null)} onReload={onReload} />
      <CorrectDialog
        open={dialog === "correct"}
        guildId={guildId}
        run={run}
        field={correctField}
        onClose={() => {
          onCorrectField(null);
          onDialog(null);
        }}
        onReload={onReload}
      />
      <BonusDialog open={dialog === "bonus"} guildId={guildId} run={run} money={money} onClose={() => onDialog(null)} onReload={onReload} />
      <AttendanceDialog
        open={dialog === "attendance"}
        run={run}
        data={attendance.data}
        error={attendance.error}
        onClose={() => onDialog(null)}
        onVerify={() => onDialog("verify")}
      />
      <VerifyDialog open={dialog === "verify"} guildId={guildId} run={run} onClose={() => onDialog(null)} onReload={onReload} />
      <FlagDialog open={dialog === "flag"} guildId={guildId} run={run} onClose={() => onDialog(null)} onReload={onReload} />
      <ReverseDialog open={dialog === "reverse"} guildId={guildId} run={run} money={money} onClose={() => onDialog(null)} onReload={onReload} />
    </div>
  );
}

function HistoryDialog({
  open,
  run,
  money,
  onClose,
}: {
  open: boolean;
  run: CargoReviewerRun;
  money: ReviewerMoney;
  onClose: () => void;
}) {
  const items = useMemo(() => reviewerHistoryItems(run, money.money), [money, run]);
  const technical = useMemo(() => reviewerTechnicalHistory(run), [run]);
  return (
    <Modal open={open} title="Review history" onClose={onClose} wide>
      {items.length === 0 ? <p className="muted">No review events yet.</p> : null}
      {items.map((item) => (
        <div className="cargo-review-history-item" key={item.id}>
          <p>{item.title}</p>
          {item.detail ? <p className="muted">{item.detail}</p> : null}
          <p className="muted">{formatHistoryWhen(item.at)}</p>
        </div>
      ))}
      {technical.length > 0 ? (
        <details className="cargo-section">
          <summary>Technical readings</summary>
          {technical.map((item) => (
            <div className="cargo-review-history-item" key={item.id}>
              <p>{item.title}</p>
              {item.detail ? <p className="muted">{item.detail}</p> : null}
              <p className="muted">{formatHistoryWhen(item.at)}</p>
            </div>
          ))}
        </details>
      ) : null}
    </Modal>
  );
}

function NoteDialog({
  open,
  guildId,
  run,
  onClose,
  onReload,
}: {
  open: boolean;
  guildId: string;
  run: CargoReviewerRun;
  onClose: () => void;
  onReload: () => void;
}) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setError(null);
  }, [open]);
  return (
    <Modal open={open} title="Add internal note" onClose={onClose} closeDisabled={busy} backdropDismissDisabled={busy || Boolean(text.trim())}>
      <p>Only reviewers see this note. It does not decide the voyage.</p>
      <label className="cargo-field">
        <span>
          Internal note <span className="muted">· Required</span>
        </span>
        <textarea value={text} maxLength={500} onChange={(event) => setText(event.target.value)} />
      </label>
      {error ? <p className="loss">{error}</p> : null}
      <div className="modal-actions cargo-review-dialog-actions">
        <button className="pill ghost" type="button" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button
          className="cargo-review-primary-action neutral"
          type="button"
          disabled={busy || !text.trim()}
          onClick={() => {
            setBusy(true);
            void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/notes`, "POST", {
              requestId: cargoRequestId(),
              expectedVersion: run.version,
              text: text.trim(),
            })
              .then(() => {
                setText("");
                onClose();
                onReload();
              })
              .catch((caught: unknown) => setError(caught instanceof Error ? `${caught.message} Your note is still here.` : "Could not save. Your note is still here."))
              .finally(() => setBusy(false));
          }}
        >
          Save note
        </button>
      </div>
    </Modal>
  );
}

function RequestDialog({
  open,
  guildId,
  run,
  finding,
  intent,
  onClose,
  onReload,
}: {
  open: boolean;
  guildId: string;
  run: CargoReviewerRun;
  finding: CargoReviewerRun["findings"][number] | null;
  intent: "calculator" | "general";
  onClose: () => void;
  onReload: () => void;
}) {
  const suggested = suggestedEvidenceRequest(run, finding, intent);
  const [question, setQuestion] = useState(suggested);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const runRef = useRef(run);
  const findingRef = useRef(finding);
  runRef.current = run;
  findingRef.current = finding;
  useEffect(() => {
    if (!open) return;
    setQuestion(suggestedEvidenceRequest(runRef.current, findingRef.current, intent));
    setError(null);
  }, [finding?.id, intent, open, run.id]);
  const missing = suggestedEvidenceRequest(run, finding);
  return (
    <Modal open={open} title="Request evidence" onClose={onClose} closeDisabled={busy} backdropDismissDisabled={busy || Boolean(question.trim())}>
      <p>
        {run.ownerName} · Voyage #{run.number}
      </p>
      {missing && finding?.ruleId === "missing_photo" ? <p className="muted">{missing}</p> : null}
      <p className="muted">Payment stays on hold while you wait. The player will see this message.</p>
      <label className="cargo-field">
        <span>
          Message to player <span className="muted">· Required</span>
        </span>
        <textarea value={question} maxLength={500} onChange={(event) => setQuestion(event.target.value)} />
      </label>
      {error ? <p className="loss">{error}</p> : null}
      <div className="modal-actions cargo-review-dialog-actions">
        <button className="pill ghost" type="button" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button
          className="cargo-review-primary-action outline"
          type="button"
          disabled={busy || !question.trim()}
          onClick={() => {
            setBusy(true);
            void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/evidence-requests`, "POST", {
              requestId: cargoRequestId(),
              expectedVersion: run.version,
              question: question.trim(),
            })
              .then(() => {
                onClose();
                onReload();
              })
              .catch((caught: unknown) => setError(caught instanceof Error ? `${caught.message} Your message is still here.` : "Could not save. Your message is still here."))
              .finally(() => setBusy(false));
          }}
        >
          Send request
        </button>
      </div>
    </Modal>
  );
}

function RequestViewDialog({
  open,
  guildId,
  run,
  onClose,
  onReload,
}: {
  open: boolean;
  guildId: string;
  run: CargoReviewerRun;
  onClose: () => void;
  onReload: () => void;
}) {
  const [clarify, setClarify] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const photos = (run.openRequest?.photoIds ?? []).map((id) => run.evidence.find((item) => item.id === id)).filter(Boolean);
  const send = (path: string, body: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    void apiSend(path, "POST", { requestId: cargoRequestId(), expectedVersion: run.version, ...body })
      .then(() => {
        onClose();
        onReload();
      })
      .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "That request could not be updated."))
      .finally(() => setBusy(false));
  };
  return (
    <Modal open={open} title="Evidence request" onClose={onClose} closeDisabled={busy} backdropDismissDisabled={busy || Boolean(clarify.trim())}>
      <p>
        {run.ownerName} · Voyage #{run.number}
      </p>
      <p>{run.openRequest?.question ?? "No open request."}</p>
      {run.openRequest?.createdAt ? <p className="muted">Requested {formatHistoryWhen(run.openRequest.createdAt)}</p> : null}
      {run.openRequest?.createdBy ? (
        <p className="muted cargo-review-request-author">
          Reviewer ·{" "}
          <MemberIdentity
            guildId={guildId}
            person={memberIdentityFrom({
              userId: run.openRequest.createdBy,
              name: run.openRequest.createdByName ?? "Reviewer",
              username: run.openRequest.createdByUsername,
              avatar: run.openRequest.createdByAvatar,
              guildAvatar: run.openRequest.createdByGuildAvatar,
            })}
          />
        </p>
      ) : null}
      <p>{run.openRequest?.status === "answered" ? "Evidence received" : `Waiting for ${run.ownerName}`}</p>
      {(run.requestMessages ?? []).map((message) => (
        <div className="cargo-kv" key={`${message.createdAt}-${message.body}`}>
          <span>{message.body}</span>
          <span className="muted">{message.role === "player" ? "Player" : "Reviewer"}</span>
        </div>
      ))}
      {photos.length > 0 ? (
        <div className="cargo-review-request-photos">
          <p className="muted">Newly supplied photographs</p>
          {photos.map((photo) =>
            photo ? <CargoImage key={photo.id} guildId={guildId} runId={run.id} evidenceId={photo.id} thumb alt="" className="cargo-review-thumb-image" /> : null,
          )}
        </div>
      ) : null}
      <p className="muted">Resolving the request leaves all findings unchanged.</p>
      {run.openRequest ? (
        <label className="cargo-field">
          <span>Still needed</span>
          <input value={clarify} onChange={(event) => setClarify(event.target.value)} />
        </label>
      ) : null}
      {error ? <p className="loss">{error}</p> : null}
      <div className="modal-actions cargo-review-dialog-actions">
        <button className="pill ghost" type="button" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        {run.openRequest ? (
          <>
            <button
              className="pill ghost"
              type="button"
              disabled={busy || !clarify.trim()}
              onClick={() => send(`/api/guilds/${guildId}/cargo/runs/${run.id}/evidence-requests/${run.openRequest?.id}/clarify`, { message: clarify.trim() })}
            >
              Ask again
            </button>
            <button
              className="pill ghost"
              type="button"
              disabled={busy}
              onClick={() => send(`/api/guilds/${guildId}/cargo/runs/${run.id}/evidence-requests/${run.openRequest?.id}/withdraw`, {})}
            >
              Withdraw request
            </button>
            <button
              className="cargo-review-primary-action neutral"
              type="button"
              disabled={busy}
              onClick={() => send(`/api/guilds/${guildId}/cargo/runs/${run.id}/evidence-requests/${run.openRequest?.id}/resolve`, {})}
            >
              Resolve request
            </button>
          </>
        ) : null}
      </div>
    </Modal>
  );
}

function VerifyCalculatorDialog({
  open,
  guildId,
  run,
  onClose,
  onReload,
}: {
  open: boolean;
  guildId: string;
  run: CargoReviewerRun;
  onClose: () => void;
  onReload: () => void;
}) {
  const calculator = calculatorPhoto(run);
  const baseline = useRef(initialCorrectionState(run));
  const [form, setForm] = useState<CorrectionFormState>(baseline.current);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    const incoming = initialCorrectionState(run);
    baseline.current = incoming;
    setForm(incoming);
    setError(null);
  }, [open, run]);
  const confirm = () => {
    if (!calculator) {
      setError("A calculator screenshot is required before verification.");
      return;
    }
    const travelled = parseCargoMeasurement(form.travelled, "travelled", "Travelled distance");
    const direct = parseCargoMeasurement(form.direct, "direct", "Direct distance");
    const speed = parseCargoMeasurement(form.speed, "speed", "Maximum speed");
    if (!travelled.ok) {
      setError(travelled.error);
      return;
    }
    if (!direct.ok) {
      setError(direct.error);
      return;
    }
    if (!speed.ok) {
      setError(speed.error);
      return;
    }
    if (travelled.value == null || speed.value == null) {
      setError("Enter the calculator readings, including 0 if that is correct.");
      return;
    }
    setBusy(true);
    void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/verify-calculator`, "POST", {
      requestId: cargoRequestId(),
      expectedVersion: run.version,
      evidenceId: calculator.id,
      travelledMetres: Math.round(travelled.value * 1000),
      ...(direct.value != null ? { directMetres: Math.round(direct.value * 1000) } : {}),
      maxSpeedHundredths: Math.round(speed.value * 100),
    })
      .then(() => {
        onClose();
        onReload();
      })
      .catch((caught: unknown) => setError(caught instanceof Error ? `${caught.message} Your readings are still here.` : "Could not save. Your readings are still here."))
      .finally(() => setBusy(false));
  };
  return (
    <Modal open={open} title="Verify calculator" onClose={onClose} closeDisabled={busy} backdropDismissDisabled={busy} className="cargo-review-measure-modal">
      <p>
        {run.ownerName} · Voyage #{run.number}
      </p>
      <p className="muted">Inspect the screenshot and confirm that these readings match it. You can correct a reading before confirming.</p>
      <div className="cargo-review-measure-layout">
        {calculator ? (
          <div className="cargo-review-correction-photo">
            <p className="muted">Distance calculator</p>
            <CargoImage guildId={guildId} runId={run.id} evidenceId={calculator.id} alt="Distance calculator" className="cargo-review-measure-image" />
          </div>
        ) : (
          <p className="loss">No calculator screenshot is attached.</p>
        )}
        <div className="cargo-review-measure-fields">
          <label className="cargo-field">
            <span>Travelled · {formatCargoKm(run.travelledMetres)}</span>
            <CargoNumberInput field="travelled" unit="km" value={form.travelled} onValueChange={(travelled) => setForm((current) => ({ ...current, travelled }))} />
          </label>
          <label className="cargo-field">
            <span>Direct · {formatCargoKm(run.directMetres)}</span>
            <CargoNumberInput field="direct" unit="km" value={form.direct} onValueChange={(direct) => setForm((current) => ({ ...current, direct }))} />
          </label>
          <label className="cargo-field">
            <span>Maximum speed · {formatCargoKnots(run.maxSpeedHundredths)}</span>
            <CargoNumberInput field="speed" unit="kn" value={form.speed} onValueChange={(speed) => setForm((current) => ({ ...current, speed }))} />
          </label>
        </div>
      </div>
      {error ? <p className="loss">{error}</p> : null}
      <div className="modal-actions cargo-review-dialog-actions">
        <button className="pill ghost" type="button" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button className="cargo-review-primary-action outline" type="button" disabled={busy || !calculator} onClick={confirm}>
          Confirm readings
        </button>
      </div>
    </Modal>
  );
}

function CorrectDialog({
  open,
  guildId,
  run,
  field,
  onClose,
  onReload,
}: {
  open: boolean;
  guildId: string;
  run: CargoReviewerRun;
  field: string | null;
  onClose: () => void;
  onReload: () => void;
}) {
  const baseline = useRef(initialCorrectionState(run));
  const [form, setForm] = useState<CorrectionFormState>(baseline.current);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const incoming = initialCorrectionState(run);
    setForm((current) => {
      const dirty = !correctionFormsEqual(current, baseline.current);
      if (!dirty) baseline.current = incoming;
      return applyCorrectionRefresh(current, incoming, dirty);
    });
  }, [run]);
  useEffect(() => {
    if (!open) return;
    setError(null);
  }, [open]);
  const dirty = !correctionFormsEqual(form, baseline.current);
  const focusField = field ?? "travelledKm";
  const evidence = correctionEvidenceNote(run, focusField);
  return (
    <Modal open={open} title="Correct a reading" onClose={onClose} closeDisabled={busy} backdropDismissDisabled={busy || dirty} className="cargo-review-measure-modal">
      <p className="muted">Only changed fields are saved. A new payment quote must be checked before payment.</p>
      <p className="muted">{evidence.provenance}</p>
      <div className="cargo-review-measure-layout">
        {evidence.photoId ? (
          <div className="cargo-review-correction-photo">
            <p className="muted">{evidence.caption}</p>
            <CargoImage guildId={guildId} runId={run.id} evidenceId={evidence.photoId} alt="" className="cargo-review-measure-image" />
          </div>
        ) : (
          <p className="muted">{evidence.caption}</p>
        )}
        <div className="cargo-review-measure-fields">
          <label className="cargo-field">
            <span>Travelled · {formatCargoKm(run.travelledMetres)}</span>
            <CargoNumberInput field="travelled" unit="km" value={form.travelled} onValueChange={(travelled) => setForm((current) => ({ ...current, travelled }))} />
          </label>
          <label className="cargo-field">
            <span>Direct · {formatCargoKm(run.directMetres)}</span>
            <CargoNumberInput field="direct" unit="km" value={form.direct} onValueChange={(direct) => setForm((current) => ({ ...current, direct }))} />
          </label>
          <label className="cargo-field">
            <span>Maximum speed · {formatCargoKnots(run.maxSpeedHundredths)}</span>
            <CargoNumberInput field="speed" unit="kn" value={form.speed} onValueChange={(speed) => setForm((current) => ({ ...current, speed }))} />
          </label>
          {run.lines.map((line) => (
            <label className="cargo-field" key={line.type}>
              <span>
                {cargoTypeLabel(line.type)} · {line.delivered ?? "Unavailable"}
              </span>
              <CargoNumberInput
                field="delivered"
                unit={cargoQuantityUnit(line.type)}
                value={form.delivered[line.type] ?? ""}
                onValueChange={(delivered) => setForm((current) => ({ ...current, delivered: { ...current.delivered, [line.type]: delivered } }))}
              />
            </label>
          ))}
        </div>
      </div>
      {error ? <p className="loss">{error}</p> : null}
      <div className="modal-actions cargo-review-dialog-actions">
        <button className="pill ghost" type="button" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button
          className="cargo-review-primary-action neutral"
          type="button"
          disabled={busy}
          onClick={() => {
            const built = buildCorrectionPayload({ run, form, baseline: baseline.current });
            if ("error" in built) {
              setError(built.error);
              return;
            }
            if (Object.keys(built.payload).length === 0) {
              setError("Change a reading before saving.");
              return;
            }
            setBusy(true);
            void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/correct`, "POST", {
              requestId: cargoRequestId(),
              expectedVersion: run.version,
              ...built.payload,
            })
              .then(() => {
                baseline.current = form;
                onClose();
                onReload();
              })
              .catch((caught: unknown) => {
                const message = caught instanceof Error ? caught.message : "That correction could not be saved.";
                setError(`${message} Your edits are still here.`);
                if (caught instanceof ApiError && caught.status === 409) onReload();
              })
              .finally(() => setBusy(false));
          }}
        >
          Save correction
        </button>
      </div>
    </Modal>
  );
}

function BonusDialog({
  open,
  guildId,
  run,
  money,
  onClose,
  onReload,
}: {
  open: boolean;
  guildId: string;
  run: CargoReviewerRun;
  money: ReviewerMoney;
  onClose: () => void;
  onReload: () => void;
}) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const removing = !run.distanceBonusRemoved;
  const bonusRow = reviewerBreakdownRows(run, money).find((row) => row.label.includes("distance"));
  return (
    <Modal open={open} title={removing ? "Remove distance bonus" : "Restore distance bonus"} onClose={onClose} closeDisabled={busy} backdropDismissDisabled={busy || Boolean(reason.trim())}>
      <p>
        {run.ownerName} · Voyage #{run.number}
      </p>
      <div className="cargo-kv">
        <span>Travelled</span>
        <span>{formatCargoKm(run.travelledMetres)}</span>
      </div>
      <div className="cargo-kv">
        <span>Current distance bonus</span>
        <span>{run.distanceBonusRemoved ? "Removed" : (bonusRow?.value ?? "Applied")}</span>
      </div>
      <div className="cargo-kv">
        <span>Current payment</span>
        <span>{run.payout != null ? money.money(run.payout) : "Unavailable"}</span>
      </div>
      <p className="muted">The payment quote will be recalculated after this change. Base compensation stays unchanged.</p>
      <label className="cargo-field">
        <span>
          Reason <span className="muted">· Required</span>
        </span>
        <textarea value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} />
      </label>
      {error ? <p className="loss">{error}</p> : null}
      <div className="modal-actions cargo-review-dialog-actions">
        <button className="pill ghost" type="button" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button
          className="cargo-review-primary-action outline"
          type="button"
          disabled={busy || !reason.trim()}
          onClick={() => {
            setBusy(true);
            void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/distance-bonus`, "POST", {
              requestId: cargoRequestId(),
              expectedVersion: run.version,
              remove: removing,
              reason: reason.trim(),
            })
              .then(() => {
                setReason("");
                onClose();
                onReload();
              })
              .catch((caught: unknown) => setError(caught instanceof Error ? `${caught.message} Your reason is still here.` : "Could not save. Your reason is still here."))
              .finally(() => setBusy(false));
          }}
        >
          {removing ? "Remove distance bonus" : "Restore distance bonus"}
        </button>
      </div>
    </Modal>
  );
}

function AttendanceDialog({
  open,
  run,
  data,
  error,
  onClose,
  onVerify,
}: {
  open: boolean;
  run: CargoReviewerRun;
  data: AttendanceSummaryView | undefined;
  error: string | undefined;
  onClose: () => void;
  onVerify: () => void;
}) {
  return (
    <Modal open={open} title="Attendance" onClose={onClose}>
      {error ? <p className="muted">Attendance records are unavailable.</p> : null}
      {attendanceFindingExcused(run.findings) ? <p>Exception allowed. This absence was excused and is not treated as verified presence.</p> : null}
      {attendanceStatusLines(data, Boolean(run.attendanceVerified), run.attendanceVerifiedHow).map((line) => (
        <p key={line}>{line}</p>
      ))}
      <p className="muted">Go Live shows a stream was on, not what it showed. Missing observation is not treated as confirmed absence.</p>
      {(data?.intervals ?? []).length > 0 ? (
        <ul className="cargo-intervals">
          {(data?.intervals ?? []).map((interval, index) => (
            <li key={interval.id ?? `${interval.kind}-${index}`}>{attendanceIntervalLabel(interval)}</li>
          ))}
        </ul>
      ) : (
        <p className="muted">No detailed attendance intervals are available.</p>
      )}
      {!isClosedState(run.state) ? (
        <button className="cargo-review-primary-action outline" type="button" onClick={onVerify}>
          Verify attendance
        </button>
      ) : null}
    </Modal>
  );
}

function VerifyDialog({
  open,
  guildId,
  run,
  onClose,
  onReload,
}: {
  open: boolean;
  guildId: string;
  run: CargoReviewerRun;
  onClose: () => void;
  onReload: () => void;
}) {
  const [how, setHow] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal open={open} title="Verify attendance" onClose={onClose} closeDisabled={busy} backdropDismissDisabled={busy || Boolean(how.trim())}>
      <p>Use independent evidence when attendance data is unavailable.</p>
      <label className="cargo-field">
        <span>
          How did you verify attendance? <span className="muted">· Required</span>
        </span>
        <textarea value={how} maxLength={500} onChange={(event) => setHow(event.target.value)} />
      </label>
      {error ? <p className="loss">{error}</p> : null}
      <div className="modal-actions cargo-review-dialog-actions">
        <button className="pill ghost" type="button" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button
          className="cargo-review-primary-action outline"
          type="button"
          disabled={busy || !how.trim()}
          onClick={() => {
            setBusy(true);
            void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/verify-attendance`, "POST", {
              requestId: cargoRequestId(),
              expectedVersion: run.version,
              how: how.trim(),
            })
              .then(() => {
                setHow("");
                onClose();
                onReload();
              })
              .catch((caught: unknown) => setError(caught instanceof Error ? `${caught.message} Your note is still here.` : "Could not save. Your note is still here."))
              .finally(() => setBusy(false));
          }}
        >
          Verify attendance
        </button>
      </div>
    </Modal>
  );
}

function FlagDialog({
  open,
  guildId,
  run,
  onClose,
  onReload,
}: {
  open: boolean;
  guildId: string;
  run: CargoReviewerRun;
  onClose: () => void;
  onReload: () => void;
}) {
  const [ruleId, setRuleId] = useState("component_mods");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal open={open} title="Flag for review" onClose={onClose} closeDisabled={busy} backdropDismissDisabled={busy || Boolean(note.trim())}>
      <p>Only reviewers see this flag until a finding is confirmed or a player-facing request is sent.</p>
      <label className="cargo-field">
        <span>Rule</span>
        <select value={ruleId} onChange={(event) => setRuleId(event.target.value)}>
          {[...CARGO_RULE_BY_ID.values()].map((rule) => (
            <option key={rule.id} value={rule.id}>
              {rule.label}
            </option>
          ))}
        </select>
      </label>
      <label className="cargo-field">
        <span>Internal note</span>
        <input value={note} onChange={(event) => setNote(event.target.value)} />
      </label>
      {error ? <p className="loss">{error}</p> : null}
      <div className="modal-actions cargo-review-dialog-actions">
        <button className="pill ghost" type="button" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button
          className="cargo-review-primary-action outline"
          type="button"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void apiSend<{ findings?: Array<{ id: string; ruleId: string }> }>(`/api/guilds/${guildId}/cargo/runs/${run.id}/findings`, "POST", {
              requestId: cargoRequestId(),
              expectedVersion: run.version,
              ruleId,
              note: note.trim() || null,
            })
              .then(() => {
                onClose();
                onReload();
              })
              .catch((caught: unknown) => setError(caught instanceof Error ? `${caught.message} Your note is still here.` : "Could not save. Your note is still here."))
              .finally(() => setBusy(false));
          }}
        >
          Flag for review
        </button>
      </div>
    </Modal>
  );
}

function ReverseDialog({
  open,
  guildId,
  run,
  money,
  onClose,
  onReload,
}: {
  open: boolean;
  guildId: string;
  run: CargoReviewerRun;
  money: ReviewerMoney;
  onClose: () => void;
  onReload: () => void;
}) {
  const preview = useGet<{ amount: number; balance: number; resultingBalance: number }>(open ? `/api/guilds/${guildId}/cargo/runs/${run.id}/reversal` : null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const requestId = useRef(cargoRequestId());
  const snapshot = useRef<number | null>(null);
  useEffect(() => {
    if (!open) return;
    requestId.current = cargoRequestId();
    snapshot.current = preview.data?.balance ?? null;
    setUncertain(false);
  }, [open, preview.data?.balance]);
  const reconcile = async () => {
    setBusy(true);
    try {
      const latest = await apiGet<{ run: CargoReviewerRun }>(`/api/guilds/${guildId}/cargo/runs/${run.id}`);
      onReload();
      if (latest.run.state === "reversed") {
        setUncertain(false);
        onClose();
        return;
      }
      setError("The voyage is still paid. You can confirm the reversal again.");
      setUncertain(false);
    } catch (caught: unknown) {
      setError(caught instanceof Error ? caught.message : "Reversal status could not be checked.");
    } finally {
      setBusy(false);
    }
  };
  if (uncertain) {
    return (
      <Modal open={open} title="Reversal status unknown" onClose={onClose}>
        <p>The response was lost. Check the ledger before attempting another reversal.</p>
        <button className="cargo-review-primary-action neutral" type="button" onClick={() => void reconcile()}>
          Check reversal status
        </button>
      </Modal>
    );
  }
  return (
    <Modal open={open} title="Reverse payment" onClose={onClose} closeDisabled={busy} backdropDismissDisabled={busy || Boolean(reason.trim())}>
      {preview.data ? (
        <>
          <div className="cargo-kv">
            <span>Original payment</span>
            <span>{money.money(preview.data.amount)}</span>
          </div>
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
            <span>Current balance</span>
            <span>{money.money(preview.data.balance)}</span>
          </div>
          <div className="cargo-kv">
            <span>Amount being reversed</span>
            <span>{money.money(preview.data.amount)}</span>
          </div>
          <div className="cargo-kv">
            <span>Resulting balance</span>
            <span>{money.money(preview.data.resultingBalance)}</span>
          </div>
          <p>This takes the original payment back from the player and reopens the financial record.</p>
        </>
      ) : (
        <p className="muted">Loading reversal preview.</p>
      )}
      <label className="cargo-field">
        <span>
          Reason <span className="muted">· Required</span>
        </span>
        <textarea value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} />
      </label>
      {error ? <p className="loss">{error}</p> : null}
      <div className="modal-actions cargo-review-dialog-actions">
        <button className="pill ghost" type="button" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button
          className="cargo-review-primary-action danger"
          type="button"
          disabled={busy || !reason.trim() || !preview.data}
          onClick={() => {
            if (!preview.data) return;
            if (snapshot.current != null && snapshot.current !== preview.data.balance) {
              setError("The balance changed. Check the new numbers.");
              preview.reload();
              snapshot.current = preview.data.balance;
              return;
            }
            setBusy(true);
            void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/reverse`, "POST", {
              requestId: requestId.current,
              expectedVersion: run.version,
              balance: preview.data.balance,
              reason: reason.trim(),
            })
              .then(() => {
                setReason("");
                onClose();
                onReload();
              })
              .catch((caught: unknown) => {
                if (caught instanceof ApiError && (caught.status === 409 || caught.status === 403)) {
                  setError(caught.message);
                  preview.reload();
                  onReload();
                  return;
                }
                if (!(caught instanceof ApiError) || caught.status >= 500) {
                  setUncertain(true);
                  onReload();
                  return;
                }
                setError(`${caught.message} Your reason is still here.`);
              })
              .finally(() => setBusy(false));
          }}
        >
          Reverse payment
        </button>
      </div>
    </Modal>
  );
}
