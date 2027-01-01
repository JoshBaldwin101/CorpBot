import type { CargoPlayerRun } from "@corpbot/shared";
import { ChevronLeft, ChevronRight, X, ZoomIn, ZoomOut } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { categoryLabel } from "../../lib/cargo-evidence";
import { CargoImage } from "./CargoImage";

export function PhotoViewer({
  guildId,
  run,
  index,
  onClose,
  onIndex,
}: {
  guildId: string;
  run: CargoPlayerRun;
  index: number;
  onClose: () => void;
  onIndex: (index: number) => void;
}) {
  const photo = run.evidence[index];
  const [zoom, setZoom] = useState(1);
  const startX = useRef<number | null>(null);
  const stage = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setZoom(1);
  }, [index]);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    stage.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
      if (event.key === "ArrowRight") onIndex(Math.min(run.evidence.length - 1, index + 1));
      if (event.key === "ArrowLeft") onIndex(Math.max(0, index - 1));
      if (event.key === "+" || event.key === "=") setZoom((value) => Math.min(4, value + 0.25));
      if (event.key === "-" || event.key === "_") setZoom((value) => Math.max(1, value - 0.25));
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      previous?.focus();
    };
  }, [index, onClose, onIndex, run.evidence.length]);

  if (!photo) return null;
  return (
    <div className="cargo-viewer" role="dialog" aria-modal="true" aria-label="Voyage photo" tabIndex={-1} ref={stage}>
      <div className="cargo-viewer-bar">
        <p>
          {categoryLabel(photo.category)} · {index + 1} of {run.evidence.length}
        </p>
        <div className="cargo-viewer-tools">
          <button className="icon-button" type="button" aria-label="Zoom out" onClick={() => setZoom((value) => Math.max(1, value - 0.25))}>
            <ZoomOut size={18} aria-hidden="true" />
          </button>
          <button className="icon-button" type="button" aria-label="Zoom in" onClick={() => setZoom((value) => Math.min(4, value + 0.25))}>
            <ZoomIn size={18} aria-hidden="true" />
          </button>
          <button className="icon-button" type="button" aria-label="Close" onClick={onClose}>
            <X size={18} aria-hidden="true" />
          </button>
        </div>
      </div>
      <div
        className="cargo-viewer-stage"
        onWheel={(event) => {
          event.preventDefault();
          setZoom((value) => Math.min(4, Math.max(1, value + (event.deltaY < 0 ? 0.2 : -0.2))));
        }}
        onTouchStart={(event) => {
          startX.current = event.changedTouches[0]?.clientX ?? null;
        }}
        onTouchEnd={(event) => {
          const start = startX.current;
          const end = event.changedTouches[0]?.clientX;
          startX.current = null;
          if (start == null || end == null || zoom > 1) return;
          if (end - start > 50) onIndex(Math.max(0, index - 1));
          if (start - end > 50) onIndex(Math.min(run.evidence.length - 1, index + 1));
        }}
      >
        <button className="icon-button cargo-viewer-nav" type="button" aria-label="Previous photo" disabled={index === 0} onClick={() => onIndex(index - 1)}>
          <ChevronLeft size={22} aria-hidden="true" />
        </button>
        <div className="cargo-viewer-frame" style={{ transform: `scale(${zoom})` }}>
          <CargoImage guildId={guildId} runId={run.id} evidenceId={photo.id} alt={categoryLabel(photo.category)} className="cargo-viewer-image" />
        </div>
        <button
          className="icon-button cargo-viewer-nav"
          type="button"
          aria-label="Next photo"
          disabled={index === run.evidence.length - 1}
          onClick={() => onIndex(index + 1)}
        >
          <ChevronRight size={22} aria-hidden="true" />
        </button>
      </div>
      {photo.resized ? <p className="muted cargo-viewer-note">Resized copy.</p> : null}
    </div>
  );
}
