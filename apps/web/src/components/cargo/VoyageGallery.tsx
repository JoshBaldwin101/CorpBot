import type { CargoPlayerRun } from "@corpbot/shared";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { MoreHorizontal, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { apiDelete, apiSend } from "../../lib/api";
import { cargoRequestId } from "../../lib/cargo-action";
import {
  canEditEvidence,
  canRemoveEvidence,
  categoryLabel,
  optionalCategories,
  photosForCategory,
  requiredCategories,
  selectableCategories,
  voyageEvidenceProgress,
} from "../../lib/cargo-evidence";
import { Modal } from "../ui";
import { CargoImage } from "./CargoImage";
import { ImageScan } from "./ImageScan";
import { PhotoViewer } from "./PhotoViewer";

export function VoyageGallery({
  guildId,
  run,
  reviewer,
  readingAvailable,
  consentAccepted,
  highlightCategory,
  onAdd,
  onReload,
  onConsentSaved,
}: {
  guildId: string;
  run: CargoPlayerRun;
  reviewer: boolean;
  readingAvailable: boolean;
  consentAccepted: boolean;
  highlightCategory: string | null;
  onAdd: (category?: string) => void;
  onReload: () => void;
  onConsentSaved: () => void;
}) {
  const [viewer, setViewer] = useState<number | null>(null);
  const [removeId, setRemoveId] = useState<string | null>(null);
  const editable = canEditEvidence(run, reviewer);
  const removable = canRemoveEvidence(run, reviewer);
  const categories = selectableCategories(run);
  const gauges = run.lines.filter((line) => line.type === "coal" || line.type === "oil").map((line) => line.type);
  const progress = voyageEvidenceProgress(run);
  const required = requiredCategories(run);
  const optional = optionalCategories(run).filter((category) => photosForCategory(run, category).length > 0);
  const photos = run.evidence;
  const highlighted = useMemo(() => new Set(highlightCategory ? photosForCategory(run, highlightCategory).map((item) => item.id) : []), [highlightCategory, run]);

  const recategorize = (evidenceId: string, category: string, cargoType?: string) => {
    void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/evidence/${evidenceId}`, "PATCH", {
      requestId: cargoRequestId(),
      category,
      cargoType: cargoType || null,
    }).then(() => onReload());
  };

  return (
    <div className="cargo-voyage-body">
      <div>
        <div className="cargo-gallery-head">
          <h2>Voyage photos</h2>
          {editable ? (
            <button className="pill cargo-add" type="button" onClick={() => onAdd()}>
              <Plus size={16} aria-hidden="true" />
              Add photos
            </button>
          ) : null}
        </div>
        {run.photosRemoved ? <p>Photos removed.</p> : null}
        {photos.length === 0 && !run.photosRemoved ? <p className="muted">No photos yet.</p> : null}
        <div className="cargo-gallery">
          {photos.map((item, index) => (
            <article className={`cargo-gallery-card ${highlighted.has(item.id) ? "highlight" : ""}`} key={item.id} id={`photo-${item.id}`}>
              <button className="cargo-gallery-thumb" type="button" onClick={() => setViewer(index)} aria-label={`View ${categoryLabel(item.category)} photo`}>
                <CargoImage guildId={guildId} runId={run.id} evidenceId={item.id} thumb alt="" className="cargo-gallery-image" />
              </button>
              <div className="cargo-gallery-meta">
                {editable ? (
                  <label className="cargo-field cargo-gallery-type">
                    <span className="sr-only">Photo type</span>
                    <select
                      value={item.category}
                      onChange={(event) =>
                        recategorize(
                          item.id,
                          event.target.value,
                          event.target.value === "cargo_amount" ? (item.cargoType ?? gauges[0]) : undefined,
                        )
                      }
                    >
                      {categories.map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <p className="muted">{categoryLabel(item.category)}</p>
                )}
                {editable && item.category === "cargo_amount" && gauges.length > 1 ? (
                  <label className="cargo-field">
                    <span className="sr-only">Cargo line</span>
                    <select value={item.cargoType ?? ""} onChange={(event) => recategorize(item.id, item.category, event.target.value)}>
                      <option value="">Choose cargo</option>
                      {gauges.map((line) => (
                        <option key={line} value={line}>
                          {line === "coal" ? "Coal" : "Oil"}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
                {removable || editable ? (
                  <DropdownMenu.Root>
                    <DropdownMenu.Trigger className="icon-button" aria-label={`Actions for ${categoryLabel(item.category)} photo`}>
                      <MoreHorizontal size={16} aria-hidden="true" />
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Portal>
                      <DropdownMenu.Content className="menu" align="end" sideOffset={6}>
                        <DropdownMenu.Item onSelect={() => setViewer(index)}>View photo</DropdownMenu.Item>
                        {removable ? (
                          <DropdownMenu.Item className="menu-danger" onSelect={() => setRemoveId(item.id)}>
                            Remove photo
                          </DropdownMenu.Item>
                        ) : null}
                      </DropdownMenu.Content>
                    </DropdownMenu.Portal>
                  </DropdownMenu.Root>
                ) : null}
              </div>
            </article>
          ))}
        </div>
      </div>
      <aside className="cargo-evidence-side">
        {required.length > 0 ? (
          <>
            <h2>
              Evidence, {progress.completed} of {progress.required}
            </h2>
            <div className="cargo-progress" role="progressbar" aria-valuemin={0} aria-valuemax={progress.required} aria-valuenow={progress.completed} aria-label="Evidence progress">
              <span style={{ width: `${progress.required === 0 ? 0 : (progress.completed / progress.required) * 100}%` }} />
            </div>
            <ul className="cargo-checklist">
              {required.map((category) => {
                const done = progress.fulfilled.includes(category);
                return (
                  <li key={category}>
                    <button
                      type="button"
                      className={done ? "done" : ""}
                      onClick={() => {
                        if (done) {
                          const first = photosForCategory(run, category)[0];
                          if (first) document.getElementById(`photo-${first.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
                        } else if (editable) {
                          onAdd(category);
                        }
                      }}
                    >
                      <span className={`cargo-check ${done ? "done" : ""}`} aria-hidden="true" />
                      {categoryLabel(category)}
                    </button>
                  </li>
                );
              })}
              {optional.map((category) => (
                <li key={category}>
                  <button
                    type="button"
                    className="optional"
                    onClick={() => {
                      const first = photosForCategory(run, category)[0];
                      if (first) document.getElementById(`photo-${first.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
                    }}
                  >
                    <span className="cargo-check done" aria-hidden="true" />
                    {categoryLabel(category)}
                    <span className="muted">Optional</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {!reviewer ? <ImageScan guildId={guildId} readingAvailable={readingAvailable} accepted={consentAccepted} onSaved={onConsentSaved} /> : null}
      </aside>
      {viewer != null ? <PhotoViewer guildId={guildId} run={run} index={viewer} onClose={() => setViewer(null)} onIndex={setViewer} /> : null}
      <Modal open={Boolean(removeId)} title="Remove photo" onClose={() => setRemoveId(null)}>
        <p>Remove this photo from the voyage? You can add it again later if needed.</p>
        <div className="modal-actions">
          <button className="pill ghost" type="button" onClick={() => setRemoveId(null)}>
            Keep photo
          </button>
          <button
            className="pill"
            type="button"
            onClick={() => {
              if (!removeId) return;
              void apiDelete(`/api/guilds/${guildId}/cargo/runs/${run.id}/evidence/${removeId}`).then(() => {
                setRemoveId(null);
                onReload();
              });
            }}
          >
            Remove photo
          </button>
        </div>
      </Modal>
    </div>
  );
}
