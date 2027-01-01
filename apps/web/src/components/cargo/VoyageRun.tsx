import { isFullLossOutcome, type CargoMe, type CargoPlayerRun } from "@corpbot/shared";
import { Mic, Radio } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { apiSend } from "../../lib/api";
import { cargoRequestId } from "../../lib/cargo-action";
import { elapsedLabel } from "../../lib/cargo-evidence";
import { BatchUpload } from "./BatchUpload";
import { VoyageActions } from "./VoyageActions";
import { VoyageGallery } from "./VoyageGallery";
import { VoyageLossSummary } from "./VoyageLossSummary";

function cargoSummary(run: CargoPlayerRun, label: (type: string) => string): string {
  return run.lines.map((line) => label(line.type)).join(", ");
}

function propulsionLabel(value?: string | null): string {
  if (value === "steam") return "Steam";
  if (value === "sail") return "Sail";
  if (value === "diesel") return "Diesel";
  return "";
}

function stateLabel(state: string): string {
  if (state === "active") return "Underway";
  if (state === "paused") return "Paused";
  if (state === "ended") return "Finishing";
  if (state === "submitted") return "Awaiting review";
  if (state === "paid") return "Paid";
  if (state === "denied") return "Denied";
  if (state === "loss_recorded") return "Loss recorded";
  if (state === "cancelled") return "Cancelled";
  if (state === "reversed") return "Reversed";
  return state;
}

function attentionNotes(run: CargoPlayerRun): string[] {
  const notes: string[] = [];
  if (run.liveAttendance && (run.state === "active" || run.state === "paused")) {
    if (run.liveAttendance.voice === "absent") notes.push("Voice is not connected. Join an allowed voice channel.");
    if (run.liveAttendance.voice === "unknown") notes.push("Voice status is unknown.");
    if (run.liveAttendance.stream === "absent") notes.push("Livestream is not detected.");
    if (run.liveAttendance.stream === "unknown") notes.push("Livestream status is unknown.");
  }
  if ((run.uncertainFields ?? []).length > 0) notes.push("Check this.");
  if (run.openRequest?.status === "open") notes.push(run.openRequest.question);
  return notes;
}

export function VoyageRun({
  guildId,
  run,
  me,
  cargoLabel,
  money,
  finish,
  extra,
  onReload,
  onConsentSaved,
}: {
  guildId: string;
  run: CargoPlayerRun;
  me: CargoMe | undefined;
  cargoLabel: (type: string) => string;
  money: (amount: number) => string;
  finish?: ReactNode;
  extra?: ReactNode;
  onReload: () => void;
  onConsentSaved: () => void;
}) {
  const [adding, setAdding] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  if (adding != null) {
    return (
      <BatchUpload
        guildId={guildId}
        run={run}
        initialCategory={adding}
        onClose={() => setAdding(null)}
        onDone={onReload}
      />
    );
  }
  const notes = attentionNotes(run);
  const voice = run.liveAttendance?.voice;
  const stream = run.liveAttendance?.stream;
  const live = run.liveAttendance && (run.state === "active" || run.state === "paused");
  const fullLoss = isFullLossOutcome(run.outcome);
  return (
    <section className="cargo-page cargo-voyage">
      <p className="cargo-back">
        <Link to={`/app/${guildId}/cargo`}>← Cargo runs</Link>
      </p>
      <div className="cargo-voyage-head">
        <div>
          <p className="cargo-earn">
            Voyage #{run.number} · {run.vesselName}
          </p>
          <h1>
            {run.fromPort} → {run.toPort}
          </h1>
          <p className="muted cargo-voyage-meta">
            {cargoSummary(run, cargoLabel)}
            {run.propulsion ? ` · ${propulsionLabel(run.propulsion)}` : ""}
            {run.state === "active" || run.state === "paused" ? ` · ${elapsedLabel(run.startedAt, now)}` : ""}
          </p>
        </div>
        <div className="cargo-voyage-tools-col">
          <div className="cargo-voyage-tools">
            <span className={`cargo-live ${run.state === "active" ? "on" : ""} ${run.state === "loss_recorded" || run.state === "denied" ? "loss" : ""}`}>
              <span className="dot" />
              {stateLabel(run.state)}
            </span>
            {run.state === "active" ? (
              <>
                <button className="pill ghost" type="button" onClick={() => void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/pause`, "POST", { requestId: cargoRequestId(), expectedEditVersion: run.editVersion }).then(() => onReload())}>
                  Pause
                </button>
                <button className="pill cargo-finish" type="button" onClick={() => void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/finish`, "POST", { requestId: cargoRequestId(), expectedEditVersion: run.editVersion }).then(() => onReload())}>
                  Finish run
                </button>
              </>
            ) : null}
            {run.state === "paused" ? (
              <>
                <button className="pill" type="button" onClick={() => void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/resume`, "POST", { requestId: cargoRequestId(), expectedEditVersion: run.editVersion }).then(() => onReload())}>
                  Resume
                </button>
                <button className="pill ghost" type="button" onClick={() => void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/finish`, "POST", { requestId: cargoRequestId(), expectedEditVersion: run.editVersion }).then(() => onReload())}>
                  Finish run
                </button>
              </>
            ) : null}
            {run.state === "ended" ? (
              <button className="pill ghost" type="button" onClick={() => void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/resume`, "POST", { requestId: cargoRequestId(), expectedEditVersion: run.editVersion }).then(() => onReload())}>
                Resume
              </button>
            ) : null}
            <VoyageActions guildId={guildId} run={run} onDone={onReload} />
          </div>
          {live ? (
            <div className="cargo-live-row">
              <span className={`cargo-live-chip ${voice === "present" ? "ok" : voice === "absent" ? "bad" : "warn"}`}>
                <Mic size={14} aria-hidden="true" />
                {voice === "present" ? run.liveAttendance?.channelName ?? "In voice" : voice === "absent" ? "Not in voice" : "Voice unknown"}
              </span>
              <span className={`cargo-live-chip ${stream === "present" ? "ok" : stream === "absent" ? "bad" : "warn"}`}>
                <Radio size={14} aria-hidden="true" />
                {stream === "present" ? "Streaming" : stream === "absent" ? "Not streaming" : "Stream unknown"}
              </span>
            </div>
          ) : null}
        </div>
      </div>
      <VoyageLossSummary run={run} />
      {notes.length > 0 ? (
        <div className="cargo-attention">
          {notes.map((note) => (
            <p key={note}>{note}</p>
          ))}
        </div>
      ) : null}
      <VoyageGallery
        guildId={guildId}
        run={run}
        reviewer={false}
        readingAvailable={Boolean(me?.consent.readingAvailable)}
        consentAccepted={Boolean(me?.consent.accepted)}
        highlightCategory={null}
        onAdd={(category) => setAdding(category ?? "")}
        onReload={onReload}
        onConsentSaved={() => {
          onConsentSaved();
          for (const photo of run.evidence) {
            if (photo.category === "distance_calculator" || photo.category === "cargo_amount") {
              void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/evidence/${photo.id}/read`, "POST", {});
            }
          }
        }}
      />
      {finish}
      {run.state === "submitted" && !fullLoss ? (
        <div className="cargo-section">
          {run.lines.map((line) => (
            <div className="cargo-kv" key={line.type}>
              <span>{cargoLabel(line.type)} delivered</span>
              <span>{line.delivered ?? "—"}</span>
            </div>
          ))}
          {run.estimate !== null ? (
            <div className="cargo-estimate">
              <span>Estimated payout</span>
              <strong>{money(run.estimate)}</strong>
            </div>
          ) : null}
        </div>
      ) : null}
      {run.state === "paid" && run.estimate !== null ? (
        <div className="cargo-estimate">
          <span>Paid</span>
          <strong className="gain">{money(run.estimate)}</strong>
        </div>
      ) : null}
      {extra}
    </section>
  );
}
