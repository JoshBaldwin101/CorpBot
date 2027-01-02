import { cargoTypeLabel, formatCargoKm, formatCargoKnots, formatCargoQuantity, type CargoReviewerRun } from "@corpbot/shared";
import { useEffect, useMemo, useState } from "react";
import { categoryLabel } from "../../lib/cargo-evidence";
import {
  arrivalMeasurement,
  calculatorPhoto,
  calculatorScanNote,
  calculatorUnreadable,
  defaultReviewerPhotoId,
  measurementTone,
  readingSourceLabel,
  reviewerEvidenceProgress,
  reviewerGallerySlots,
  reviewerLossCopy,
} from "../../lib/cargo-review";
import { MemberIdentity, memberIdentityFrom } from "../MemberIdentity";
import { CargoImage } from "./CargoImage";
import { PhotoViewer } from "./PhotoViewer";

export function ReviewerGallery({
  guildId,
  run,
  onCalculatorReady,
  preferredPhotoId = null,
  selectionKey = null,
  onCorrect,
}: {
  guildId: string;
  run: CargoReviewerRun;
  onCalculatorReady: () => void;
  preferredPhotoId?: string | null;
  selectionKey?: string | null;
  onCorrect?: (field: string) => void;
}) {
  const slots = useMemo(() => reviewerGallerySlots(run), [run]);
  const progress = reviewerEvidenceProgress(run);
  const calculator = calculatorPhoto(run);
  const [selectedId, setSelectedId] = useState<string | null>(defaultReviewerPhotoId(run));
  const [viewer, setViewer] = useState<number | null>(null);
  const selected = run.evidence.find((item) => item.id === selectedId) ?? calculator ?? run.evidence[0];
  const source = readingSourceLabel(selected, run);
  const loss = reviewerLossCopy(run);

  useEffect(() => {
    setSelectedId(defaultReviewerPhotoId(run));
    setViewer(null);
  }, [run.id]);

  useEffect(() => {
    if (!selectionKey) return;
    if (preferredPhotoId && run.evidence.some((item) => item.id === preferredPhotoId)) {
      setSelectedId(preferredPhotoId);
    }
  }, [preferredPhotoId, selectionKey]);

  useEffect(() => {
    if (!calculator) onCalculatorReady();
  }, [calculator, onCalculatorReady]);

  useEffect(() => {
    if (selectedId && !run.evidence.some((item) => item.id === selectedId)) {
      setSelectedId(defaultReviewerPhotoId(run));
    }
  }, [run, selectedId]);

  const openViewer = (photoId: string) => {
    const index = run.evidence.findIndex((item) => item.id === photoId);
    if (index >= 0) setViewer(index);
  };

  return (
    <div className="cargo-review-evidence">
      <div className="cargo-review-evidence-head">
        <h2>Voyage evidence</h2>
        {progress.required > 0 ? (
          <span className="muted">
            {progress.completed} of {progress.required}
          </span>
        ) : run.evidence.length > 0 ? (
          <span className="muted">
            {run.evidence.length} {run.evidence.length === 1 ? "photo" : "photos"}
          </span>
        ) : null}
      </div>
      {run.photosRemoved ? <p>Photos removed.</p> : null}
      {calculatorScanNote(run) && run.outcome !== "sunk" && run.outcome !== "abandoned" && run.outcome !== "cargo_lost" && run.state !== "loss_recorded" ? (
        <p className={calculatorUnreadable(run) ? "loss cargo-review-scan-note" : "muted cargo-review-scan-note"}>
          {calculatorScanNote(run)}
          {run.calculatorStatus === "verified" && run.calculatorVerification?.actorUserId ? (
            <>
              {" "}
              <MemberIdentity
                guildId={guildId}
                person={memberIdentityFrom({
                  userId: run.calculatorVerification.actorUserId,
                  name: run.calculatorVerification.actorName?.trim() || "Reviewer",
                  username: run.calculatorVerification.actorUsername,
                  avatar: run.calculatorVerification.actorAvatar,
                  guildAvatar: run.calculatorVerification.actorGuildAvatar,
                })}
              />
            </>
          ) : null}
        </p>
      ) : null}
      {selected ? (
        <button
          className="cargo-review-primary"
          type="button"
          onClick={() => openViewer(selected.id)}
          aria-label={`Enlarge ${categoryLabel(selected.category)} photo`}
        >
          <CargoImage
            guildId={guildId}
            runId={run.id}
            evidenceId={selected.id}
            alt={categoryLabel(selected.category)}
            className="cargo-review-primary-image"
            onReady={calculator && selected.id === calculator.id ? onCalculatorReady : undefined}
          />
        </button>
      ) : run.photosRemoved ? null : (
        <p className="muted">{loss ? "No photos attached." : "No photos yet."}</p>
      )}
      {calculator && selected?.id !== calculator.id ? (
        <span hidden>
          <CargoImage guildId={guildId} runId={run.id} evidenceId={calculator.id} onReady={onCalculatorReady} />
        </span>
      ) : null}
      {selected ? (
        <div className="cargo-review-caption">
          <span>{categoryLabel(selected.category)}</span>
          {source ? <span className="muted">{source}</span> : null}
        </div>
      ) : null}
      {slots.length > 0 && !run.photosRemoved ? (
        <div className="cargo-review-thumbs" role="list">
          {slots.map((slot) =>
            slot.kind === "missing" ? (
              <div className="cargo-review-slot" role="listitem" key={`missing-${slot.category}`}>
                <div className="cargo-review-missing" aria-label={`${slot.label} missing`}>
                  {slot.unreadable ? "Missing" : "—"}
                </div>
                <span className="muted">{slot.label}</span>
              </div>
            ) : (
              <div className="cargo-review-slot" role="listitem" key={slot.id}>
                <button
                  type="button"
                  className={`cargo-review-thumb ${selected?.id === slot.id ? "selected" : ""}`}
                  aria-label={slot.label}
                  aria-current={selected?.id === slot.id}
                  onClick={() => setSelectedId(slot.id)}
                >
                  <CargoImage guildId={guildId} runId={run.id} evidenceId={slot.id} thumb alt="" className="cargo-review-thumb-image" />
                </button>
                <span className={selected?.id === slot.id ? "" : "muted"}>{slot.label}</span>
              </div>
            ),
          )}
        </div>
      ) : null}
      <ReviewerMeasurements run={run} onCorrect={onCorrect} />
      {viewer != null ? <PhotoViewer guildId={guildId} run={run} index={viewer} onClose={() => setViewer(null)} onIndex={setViewer} /> : null}
    </div>
  );
}

function ReviewerMeasurements({ run, onCorrect }: { run: CargoReviewerRun; onCorrect?: (field: string) => void }) {
  const arrival = arrivalMeasurement(run);
  const fullLoss = run.outcome === "sunk" || run.outcome === "abandoned" || run.outcome === "cargo_lost" || run.state === "loss_recorded";
  const closed = run.state === "paid" || run.state === "denied" || run.state === "loss_recorded" || run.state === "cancelled" || run.state === "reversed";
  const measure = (field: string, label: string, value: string, tone: string) => (
    <div>
      <span>{label}</span>
      {!closed && onCorrect && !fullLoss ? (
        <button className="cargo-review-text-button" type="button" onClick={() => onCorrect(field)}>
          <strong className={toneClass(tone)}>{value}</strong>
        </button>
      ) : (
        <strong className={toneClass(tone)}>{value}</strong>
      )}
    </div>
  );
  if (fullLoss) {
    return (
      <div className="cargo-review-stats">
        {run.travelledMetres != null ? measure("travelledKm", "Travelled", formatCargoKm(run.travelledMetres), measurementTone(run, "travelled")) : null}
        <div>
          <span>Arrival</span>
          <strong className={toneClass(arrival.tone)}>{arrival.label}</strong>
        </div>
      </div>
    );
  }
  return (
    <div className="cargo-review-stats">
      {measure("travelledKm", "Travelled", formatCargoKm(run.travelledMetres), measurementTone(run, "travelled"))}
      {measure("directKm", "Direct", formatCargoKm(run.directMetres), measurementTone(run, "direct"))}
      {measure("maxSpeedKn", "Max speed", formatCargoKnots(run.maxSpeedHundredths), measurementTone(run, "speed"))}
      <div>
        <span>Arrival</span>
        <strong className={toneClass(arrival.tone)}>{arrival.label}</strong>
      </div>
      {run.lines.map((line) => (
        <div key={line.type}>
          <span>{cargoTypeLabel(line.type)}</span>
          {!closed && onCorrect ? (
            <button className="cargo-review-text-button" type="button" onClick={() => onCorrect(`cargoAmount:${line.type}`)}>
              <strong className={line.delivered == null ? "muted" : ""}>{formatCargoQuantity(line.type, line.delivered)}</strong>
            </button>
          ) : (
            <strong className={line.delivered == null ? "muted" : ""}>{formatCargoQuantity(line.type, line.delivered)}</strong>
          )}
        </div>
      ))}
    </div>
  );
}

function toneClass(tone: string): string {
  if (tone === "gain") return "gain";
  if (tone === "loss") return "loss";
  if (tone === "muted") return "muted";
  return "";
}
