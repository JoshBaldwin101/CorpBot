import { useEffect, useState } from "react";

export function CargoImage({
  guildId,
  runId,
  evidenceId,
  thumb = false,
  current = false,
  alt = "",
  className,
  onReady,
}: {
  guildId: string;
  runId: string;
  evidenceId: string;
  thumb?: boolean;
  current?: boolean;
  alt?: string;
  className?: string;
  onReady?: () => void;
}) {
  const [failed, setFailed] = useState(false);
  const src = `/api/guilds/${guildId}/cargo/runs/${runId}/evidence/${evidenceId}?size=${thumb ? "thumb" : "full"}`;
  useEffect(() => {
    if (failed) onReady?.();
  }, [failed, onReady]);
  useEffect(() => {
    let cancel = false;
    const probe = new Image();
    probe.onload = () => {
      if (!cancel) onReady?.();
    };
    probe.onerror = () => {
      if (!cancel) {
        setFailed(true);
        onReady?.();
      }
    };
    probe.src = src;
    return () => {
      cancel = true;
    };
  }, [src, onReady]);
  if (failed) {
    return (
      <p>
        Image unavailable{" "}
        <button className="pill ghost" type="button" onClick={() => setFailed(false)}>
          Retry
        </button>
      </p>
    );
  }
  return (
    <img
      className={className ?? (thumb ? "cargo-thumb" : "cargo-photo")}
      src={src}
      alt={alt}
      aria-current={current}
      ref={(node) => {
        if (node?.complete && node.naturalWidth > 0) onReady?.();
      }}
      onLoad={() => onReady?.()}
      onError={() => {
        setFailed(true);
        onReady?.();
      }}
    />
  );
}
