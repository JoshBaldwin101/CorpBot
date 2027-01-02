import type { CargoPlayerRun } from "@corpbot/shared";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { MoreHorizontal } from "lucide-react";
import { useCallback, useState } from "react";
import { apiSend, useGet } from "../../lib/api";
import { cargoRequestId } from "../../lib/cargo-action";
import { useDebouncedValue } from "../../lib/debounce";
import { MEMBER_SEARCH_DEBOUNCE_MS, memberSearchMessage, memberSearchQuery } from "../../lib/members";
import { SearchSelect } from "./SearchSelect";
import { Modal } from "../ui";

type Member = { id: string; name: string; username?: string | null; avatar?: string | null; guildAvatar?: string | null };

export function VoyageActions({ guildId, run, onDone }: { guildId: string; run: CargoPlayerRun; onDone: () => void }) {
  const [lossOpen, setLossOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [streamerOpen, setStreamerOpen] = useState(false);
  const [outcome, setOutcome] = useState<"" | "sunk" | "abandoned" | "cargo_lost">("");
  const [lossReason, setLossReason] = useState("");
  const [cancelReason, setCancelReason] = useState("");
  const [neverLeft, setNeverLeft] = useState(false);
  const [memberQuery, setMemberQuery] = useState("");
  const [streamer, setStreamer] = useState(run.liveAttendance?.streamerUserId ?? "");
  const [error, setError] = useState<string | null>(null);
  const debouncedMemberQuery = useDebouncedValue(memberQuery, MEMBER_SEARCH_DEBOUNCE_MS);
  const memberSearch = memberSearchQuery(debouncedMemberQuery);
  const members = useGet<{ members: Member[]; notice?: string | null }>(
    streamerOpen && memberSearch.query ? `/api/guilds/${guildId}/cargo/members?query=${encodeURIComponent(memberSearch.query)}` : null,
  );
  const closeLoss = useCallback(() => setLossOpen(false), []);
  const closeCancel = useCallback(() => setCancelOpen(false), []);
  const closeStreamer = useCallback(() => setStreamerOpen(false), []);
  const open = run.state === "active" || run.state === "paused" || run.state === "ended";
  if (!open) return null;
  return (
    <>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger className="icon-button cargo-more" aria-label="Voyage actions">
          <MoreHorizontal size={18} aria-hidden="true" />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="menu" align="end" sideOffset={8}>
            <DropdownMenu.Item
              onSelect={() => {
                setStreamer(run.liveAttendance?.streamerUserId ?? "");
                setError(null);
                setStreamerOpen(true);
              }}
            >
              Change streamer
            </DropdownMenu.Item>
            <DropdownMenu.Item
              className="menu-danger"
              onSelect={() => {
                setOutcome("");
                setLossReason("");
                setError(null);
                setLossOpen(true);
              }}
            >
              Report loss
            </DropdownMenu.Item>
            <DropdownMenu.Item
              className="menu-danger"
              onSelect={() => {
                setCancelReason("");
                setNeverLeft(false);
                setError(null);
                setCancelOpen(true);
              }}
            >
              Cancel voyage
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <Modal
        open={lossOpen}
        title="Report loss"
        onClose={closeLoss}
      >
        <p>Choose what happened. Your report will be submitted for review.</p>
        <fieldset className="cargo-choice">
          <legend>Outcome</legend>
          <label className="field check">
            <input type="radio" name="loss-outcome" checked={outcome === "sunk"} onChange={() => setOutcome("sunk")} />
            <span>The ship sank</span>
          </label>
          <label className="field check">
            <input type="radio" name="loss-outcome" checked={outcome === "abandoned"} onChange={() => setOutcome("abandoned")} />
            <span>The ship was abandoned</span>
          </label>
          <label className="field check">
            <input type="radio" name="loss-outcome" checked={outcome === "cargo_lost"} onChange={() => setOutcome("cargo_lost")} />
            <span>All cargo was lost</span>
          </label>
        </fieldset>
        <label className="cargo-field">
          <span>Reason</span>
          <input value={lossReason} onChange={(event) => setLossReason(event.target.value)} />
        </label>
        {error ? <p className="loss">{error}</p> : null}
        <div className="modal-actions">
          <button className="pill ghost" type="button" onClick={() => setLossOpen(false)}>
            Back
          </button>
          <button
            className="pill"
            type="button"
            disabled={!outcome || !lossReason.trim()}
            onClick={() =>
              void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/loss`, "POST", {
                requestId: cargoRequestId(),
                expectedEditVersion: run.editVersion,
                outcome,
                reason: lossReason.trim(),
              })
                .then(() => {
                  setLossOpen(false);
                  onDone();
                })
                .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "That loss could not be reported."))
            }
          >
            Report loss
          </button>
        </div>
      </Modal>
      <Modal open={cancelOpen} title="Cancel voyage" onClose={closeCancel}>
        <p>Cancel this voyage only if the ship never left port and no cargo was lost. If the ship may have sailed, a reviewer needs to close it.</p>
        <label className="cargo-field">
          <span>Reason</span>
          <input value={cancelReason} onChange={(event) => setCancelReason(event.target.value)} />
        </label>
        <label className="field check cargo-declare">
          <input type="checkbox" checked={neverLeft} onChange={(event) => setNeverLeft(event.target.checked)} />
          <span>The ship never left port and no cargo was lost.</span>
        </label>
        {error ? <p className="loss">{error}</p> : null}
        <div className="modal-actions">
          <button className="pill ghost" type="button" onClick={() => setCancelOpen(false)}>
            Back
          </button>
          <button
            className="pill"
            type="button"
            disabled={!cancelReason.trim() || !neverLeft}
            onClick={() =>
              void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/cancel`, "POST", {
                requestId: cargoRequestId(),
                expectedEditVersion: run.editVersion,
                reason: cancelReason.trim(),
                statement: "The ship never left port and no cargo was lost.",
              })
                .then(() => {
                  setCancelOpen(false);
                  onDone();
                })
                .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "That voyage could not be cancelled."))
            }
          >
            Cancel voyage
          </button>
        </div>
      </Modal>
      <Modal open={streamerOpen} title="Change streamer" onClose={closeStreamer}>
        <SearchSelect
          guildId={guildId}
          label="Streamer"
          value={streamer}
          options={members.data?.members ?? []}
          onChange={setStreamer}
          onQueryChange={setMemberQuery}
          placeholder="Search members"
          remote
          status={
            memberQuery.trim() && !memberSearch.query
              ? "Type at least two characters."
              : members.loading
                ? memberSearchMessage("loading")
                : members.error
                  ? memberSearchMessage("error", members.error)
                  : memberSearch.query && (members.data?.members.length ?? 0) === 0
                    ? memberSearchMessage("empty", null, members.data?.notice)
                    : null
          }
        />
        {error ? <p className="loss">{error}</p> : null}
        <div className="modal-actions">
          <button className="pill ghost" type="button" onClick={() => setStreamerOpen(false)}>
            Back
          </button>
          <button
            className="pill"
            type="button"
            disabled={!streamer}
            onClick={() =>
              void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/streamer`, "POST", {
                requestId: cargoRequestId(),
                expectedEditVersion: run.editVersion,
                streamerUserId: streamer,
                streamLink: null,
              })
                .then(() => {
                  setStreamerOpen(false);
                  onDone();
                })
                .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "The streamer could not be changed."))
            }
          >
            Save streamer
          </button>
        </div>
      </Modal>
    </>
  );
}
