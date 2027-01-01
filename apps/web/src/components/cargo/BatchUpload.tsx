import type { CargoPlayerRun } from "@corpbot/shared";
import { Plus, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { apiUpload } from "../../lib/api";
import { cargoRequestId } from "../../lib/cargo-action";
import {
  batchReady,
  categorizedCount,
  remainingCount,
  selectableCategories,
  type PendingPhoto,
} from "../../lib/cargo-evidence";
import { DASHBOARD_UPLOAD_MAX_BYTES, shrinkIfNeeded } from "../../lib/cargo-photo";
import { runBoundedUploadJobs } from "../../lib/cargo-upload";

function newPending(file: File, category = ""): PendingPhoto {
  return {
    id: `${file.name}-${file.size}-${file.lastModified}-${Math.random().toString(16).slice(2)}`,
    file,
    previewUrl: URL.createObjectURL(file),
    category,
    cargoType: "",
    requestId: cargoRequestId(),
    status: "pending",
    error: null,
    resized: false,
  };
}

export function BatchUpload({
  guildId,
  run,
  initialCategory = "",
  onClose,
  onDone,
}: {
  guildId: string;
  run: CargoPlayerRun;
  initialCategory?: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [photos, setPhotos] = useState<PendingPhoto[]>([]);
  const [dragging, setDragging] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const addMore = useRef<HTMLInputElement | null>(null);
  const categories = selectableCategories(run);
  const gauges = run.lines.filter((line) => line.type === "coal" || line.type === "oil").map((line) => line.type);
  const remaining = remainingCount(photos);
  const categorized = categorizedCount(photos);
  const ready = batchReady(photos);

  useEffect(() => {
    return () => {
      for (const photo of photos) URL.revokeObjectURL(photo.previewUrl);
    };
  }, [photos]);

  const addFiles = (files: File[]) => {
    const images = files.filter((file) => file.type.startsWith("image/") || /\.(png|jpe?g|webp|heic|heif)$/i.test(file.name));
    if (images.length === 0) return;
    setPhotos((current) => [...current, ...images.map((file) => newPending(file, initialCategory))]);
    setMessage(null);
  };

  const save = async () => {
    const jobs = photos.filter((photo) => photo.status !== "saved");
    if (!batchReady(photos)) return;
    setSaving(true);
    setMessage(`Saving ${jobs.length} photo${jobs.length === 1 ? "" : "s"}…`);
    setPhotos((current) => current.map((photo) => (photo.status === "saved" ? photo : { ...photo, status: "uploading", error: null })));
    const prepared = new Map<string, { body: Blob; resized: boolean }>();
    const results = await runBoundedUploadJobs(
      jobs.map((photo) => ({ item: photo, requestId: photo.requestId })),
      2,
      async (photo, requestId) => {
        const body = await shrinkIfNeeded(photo.file);
        if (body.size > DASHBOARD_UPLOAD_MAX_BYTES) throw new Error("That photo is too large to upload from the Dashboard. Try a smaller copy.");
        prepared.set(photo.id, { body, resized: body !== photo.file });
        const gauge = photo.category === "cargo_amount" && photo.cargoType ? `&cargoType=${photo.cargoType}` : "";
        await apiUpload(
          `/api/guilds/${guildId}/cargo/runs/${run.id}/evidence?category=${photo.category}&requestId=${requestId}${gauge}${body === photo.file ? "" : "&resized=1"}`,
          body,
        );
      },
      () => undefined,
    );
    const failed = results.filter((result) => !result.ok);
    const saved = results.filter((result) => result.ok);
    setPhotos((current) =>
      current.map((photo) => {
        const result = results.find((item) => item.item.id === photo.id);
        if (!result) return photo;
        if (result.ok) return { ...photo, status: "saved", error: null, resized: prepared.get(photo.id)?.resized ?? photo.resized };
        return {
          ...photo,
          status: "failed",
          error: result.error instanceof Error ? result.error.message : "That photo could not be added.",
        };
      }),
    );
    setSaving(false);
    if (failed.length === 0) {
      setMessage(`Saved ${saved.length} photo${saved.length === 1 ? "" : "s"}.`);
      onDone();
      onClose();
      return;
    }
    if (saved.length > 0) onDone();
    setMessage(
      saved.length > 0
        ? `Saved ${saved.length} photo${saved.length === 1 ? "" : "s"}. ${failed.length} could not be saved.`
        : "Those photos could not be saved.",
    );
  };

  const titleCount = remaining;
  const saveLabel = useMemo(() => {
    if (saving) return "Saving…";
    const failed = photos.filter((photo) => photo.status === "failed").length;
    if (failed > 0 && photos.some((photo) => photo.status === "saved")) return `Retry ${failed} photo${failed === 1 ? "" : "s"}`;
    return `Save ${titleCount} photo${titleCount === 1 ? "" : "s"}`;
  }, [photos, saving, titleCount]);

  return (
    <section
      className="cargo-batch"
      onDragOver={(event) => {
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        addFiles([...event.dataTransfer.files]);
      }}
    >
      <p className="cargo-back">
        <button className="linkish" type="button" onClick={onClose}>
          ← Voyage
        </button>
      </p>
      <p className="cargo-earn">
        Voyage #{run.number} · {run.vesselName}
      </p>
      <div className="cargo-batch-head">
        <div>
          <h1>Add voyage photos</h1>
          <p className="muted">Choose a type for each photo before saving.</p>
        </div>
        <p className="muted cargo-batch-route">
          {run.fromPort} → {run.toPort}
        </p>
      </div>
      <div className="cargo-batch-toolbar">
        <button className="pill ghost cargo-add-more" type="button" onClick={() => (photos.length === 0 ? input : addMore).current?.click()}>
          <Plus size={16} aria-hidden="true" />
          Add more
        </button>
        <input
          ref={input}
          className="sr-only"
          type="file"
          accept="image/*"
          multiple
          onChange={(event) => {
            addFiles([...(event.target.files ?? [])]);
            event.target.value = "";
          }}
        />
        <input
          ref={addMore}
          className="sr-only"
          type="file"
          accept="image/*"
          multiple
          onChange={(event) => {
            addFiles([...(event.target.files ?? [])]);
            event.target.value = "";
          }}
        />
      </div>
      {photos.length === 0 ? (
        <button className={`cargo-drop ${dragging ? "dragging" : ""}`} type="button" onClick={() => input.current?.click()}>
          <strong>{dragging ? "Drop photos" : "Select photos"}</strong>
          <span className="muted">PNG, JPEG, WebP or HEIC. You can also drop files here.</span>
        </button>
      ) : (
        <div className="cargo-batch-grid">
          {photos.map((photo) => (
            <article className="cargo-batch-card" key={photo.id}>
              <div className="cargo-batch-preview">
                <img src={photo.previewUrl} alt="" />
                {photo.status !== "saved" ? (
                  <button
                    className="cargo-batch-remove"
                    type="button"
                    aria-label="Remove photo"
                    onClick={() => {
                      URL.revokeObjectURL(photo.previewUrl);
                      setPhotos((current) => current.filter((item) => item.id !== photo.id));
                    }}
                  >
                    <X size={14} aria-hidden="true" />
                  </button>
                ) : null}
              </div>
              <label className="cargo-field cargo-batch-type">
                <span className="sr-only">Photo type</span>
                <select
                  value={photo.category}
                  disabled={photo.status === "saved" || saving}
                  onChange={(event) =>
                    setPhotos((current) => current.map((item) => (item.id === photo.id ? { ...item, category: event.target.value, cargoType: event.target.value === "cargo_amount" && gauges.length === 1 ? gauges[0] ?? "" : item.cargoType } : item)))
                  }
                >
                  <option value="">Choose photo type</option>
                  {categories.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              {photo.category === "cargo_amount" && gauges.length > 1 ? (
                <label className="cargo-field">
                  <span>Cargo line</span>
                  <select
                    value={photo.cargoType}
                    disabled={photo.status === "saved" || saving}
                    onChange={(event) => setPhotos((current) => current.map((item) => (item.id === photo.id ? { ...item, cargoType: event.target.value } : item)))}
                  >
                    <option value="">Choose cargo</option>
                    {gauges.map((line) => (
                      <option key={line} value={line}>
                        {line === "coal" ? "Coal" : "Oil"}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              {photo.status === "saved" ? <p className="gain">Saved</p> : null}
              {photo.error ? <p className="loss">{photo.error}</p> : null}
            </article>
          ))}
        </div>
      )}
      {message ? <p className={photos.some((photo) => photo.status === "failed") ? "loss" : "muted"}>{message}</p> : null}
      <div className="cargo-batch-foot">
        <p className="muted">
          {categorized} of {remaining} categorized
        </p>
        <div className="cargo-actions">
          <button className="pill ghost" type="button" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button className="pill cargo-save" type="button" disabled={!ready || saving || (gauges.length > 1 && photos.some((photo) => photo.status !== "saved" && photo.category === "cargo_amount" && !photo.cargoType))} onClick={() => void save()}>
            {saveLabel}
          </button>
        </div>
      </div>
    </section>
  );
}
