import * as AlertDialog from "@radix-ui/react-alert-dialog";
import { useState } from "react";
import { ApiError, apiGet, apiSend, useGet } from "../lib/api.js";
import { displayPerson, parseMemberQuery, staleGovernanceResponse, uncommittedShares, votePercent } from "../lib/governance.js";

type GovernanceResponse = {
  state: "dark" | "active" | "paused";
  canMutate: boolean;
  ceoUserId: string | null;
  inProgress: boolean;
  publicOutcome: string | null;
  restricted: null | {
    phase: "voting" | "offer" | null;
    processId: string | null;
    roundId: string | null;
    deadlineAt: string | null;
    leadershipVersion: number;
    basisProcessId: string | null;
    outstanding: number;
    winningWeight: number;
    initiationThreshold: number;
    viewerShares: number;
    committed: number;
    candidates: { userId: string; name?: string; weight: number }[];
    ballots: { voterUserId: string; voterName?: string; candidateUserId: string; candidateName?: string; weight: number }[] | null;
    pendingOffer: { id: string; recipientUserId: string; recipientName?: string; expiresAt: string } | null;
    history: { roundId: string; closeReason: string | null; winnerUserId: string | null; winnerName?: string | null }[];
  };
};

type ShareOffer = {
  id: string;
  shares: number;
  price: number;
  status: string;
  expiresAt: string;
  recipientUserId: string;
  recipientName?: string;
  sellerUserId: string;
  outbound: boolean;
};

type MemberHit = { userId: string; username: string | null; globalName: string | null };

function hitLabel(hit: MemberHit): string {
  return displayPerson(hit.globalName || hit.username);
}

export function GovernancePanel(props: { guildId: string; companyId: string; viewerUserId: string; paused: boolean }) {
  const path = `/api/guilds/${props.guildId}/corporations/${props.companyId}/governance`;
  const offersPath = `/api/guilds/${props.guildId}/corporations/${props.companyId}/share-offers`;
  const state = useGet<GovernanceResponse>(path, 15_000);
  const offers = useGet<{ offers: ShareOffer[] }>(offersPath, 15_000);
  const [message, setMessage] = useState<string | null>(null);
  const [candidate, setCandidate] = useState("");
  const [candidateId, setCandidateId] = useState<string | null>(null);
  const [recipient, setRecipient] = useState("");
  const [recipientId, setRecipientId] = useState<string | null>(null);
  const [shares, setShares] = useState("1");
  const [price, setPrice] = useState("0");
  const [hits, setHits] = useState<MemberHit[]>([]);
  const [pick, setPick] = useState<"candidate" | "recipient">("candidate");
  const [confirmResign, setConfirmResign] = useState(false);
  const [confirmStart, setConfirmStart] = useState(false);
  const view = state.data;
  if (!view || view.state === "dark") return null;
  const restricted = view.restricted;
  const canMutate = view.canMutate && !props.paused;
  const shareholder = (restricted?.viewerShares ?? 0) > 0;
  const isCeo = view.ceoUserId === props.viewerUserId;

  async function send(url: string, payload: Record<string, unknown>) {
    setMessage(null);
    try {
      await apiSend(url, "POST", { requestId: crypto.randomUUID(), ...payload });
      setMessage("Saved.");
      state.reload();
      offers.reload();
    } catch (error) {
      if (error instanceof ApiError && staleGovernanceResponse(error.status)) {
        state.reload();
        offers.reload();
      }
      setMessage(error instanceof Error ? error.message : "That did not go through.");
    }
  }

  async function search(raw: string, target: "candidate" | "recipient") {
    setPick(target);
    const parsed = parseMemberQuery(raw);
    if (target === "candidate") {
      setCandidate(raw);
      setCandidateId(parsed.userId);
    } else {
      setRecipient(raw);
      setRecipientId(parsed.userId);
    }
    if (parsed.userId) {
      setHits([]);
      return;
    }
    if (!parsed.search || !canMutate) {
      setHits([]);
      return;
    }
    try {
      const found = await apiGet<{ members: MemberHit[] }>(
        `/api/guilds/${props.guildId}/corporations/${props.companyId}/member-search?q=${encodeURIComponent(parsed.search)}`,
      );
      setHits(found.members);
    } catch {
      setHits([]);
    }
  }

  function chosenUser(id: string | null, raw: string): string {
    return id ?? parseMemberQuery(raw).userId ?? raw.trim();
  }

  const pending = (offers.data?.offers ?? []).filter((offer) => offer.outbound && offer.status === "pending");
  const offerPrice = price.trim() === "" ? null : Number(price);
  return (
    <section className="governance-panel">
      <h2 className="section">Governance</h2>
      {props.paused || view.state === "paused" ? <p>Governance actions are temporarily unavailable due to an operational pause.</p> : null}
      <p>
        {view.ceoUserId ? "A chief executive is in office." : "Chief executive: Vacant."}{" "}
        {view.inProgress ? "Succession is in progress." : "No succession is in progress."}
        {view.publicOutcome ? ` Last public outcome: ${view.publicOutcome}.` : ""}
      </p>
      {restricted ? (
        <>
          <p>
            You hold {restricted.viewerShares.toLocaleString("en-US")} shares. {restricted.committed.toLocaleString("en-US")} are committed.{" "}
            {uncommittedShares(restricted.viewerShares, restricted.committed).toLocaleString("en-US")} are uncommitted. A majority is{" "}
            {restricted.winningWeight.toLocaleString("en-US")} of {restricted.outstanding.toLocaleString("en-US")}.
          </p>
          {restricted.deadlineAt ? <p>Voting deadline: {restricted.deadlineAt}.</p> : null}
          {restricted.phase === "offer" && restricted.pendingOffer ? (
            <p>
              A CEO offer is pending for {displayPerson(restricted.pendingOffer.recipientName)} until {restricted.pendingOffer.expiresAt}. Voting is
              paused until it is resolved.
            </p>
          ) : null}
          {restricted.candidates.length > 0 ? (
            restricted.candidates.map((item) => (
              <div className="vote-row" key={item.userId}>
                <span>
                  {displayPerson(item.name)}: {item.weight.toLocaleString("en-US")} ({votePercent(item.weight, restricted.outstanding)}%)
                </span>
                <div className="vote-track">
                  <span className="vote-fill" style={{ width: `${votePercent(item.weight, restricted.outstanding)}%` }} />
                  <span className="vote-mark" style={{ left: `${votePercent(restricted.winningWeight, restricted.outstanding)}%` }} />
                </div>
              </div>
            ))
          ) : restricted.phase === "voting" ? (
            <p>No candidates have votes yet.</p>
          ) : null}
          {restricted.ballots ? (
            <>
              <h3>Ballots</h3>
              {restricted.ballots.length > 0 ? (
                <ul>
                  {restricted.ballots.map((ballot) => (
                    <li key={ballot.voterUserId}>
                      {displayPerson(ballot.voterName)} committed {ballot.weight.toLocaleString("en-US")} to {displayPerson(ballot.candidateName)}
                    </li>
                  ))}
                </ul>
              ) : (
                <p>No ballots have been cast yet.</p>
              )}
            </>
          ) : null}
          {restricted.history.length > 0 ? (
            <>
              <h3>Round history</h3>
              <ul>
                {restricted.history.map((round) => (
                  <li key={round.roundId}>
                    {round.closeReason ?? "closed"}
                    {round.winnerUserId ? ` · ${displayPerson(round.winnerName)}` : ""}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {canMutate && shareholder && restricted.phase === "voting" && restricted.processId && restricted.roundId ? (
            <form
              className="field"
              onSubmit={(event) => {
                event.preventDefault();
                void send(`/api/guilds/${props.guildId}/corporations/${props.companyId}/succession/vote`, {
                  processId: restricted.processId,
                  roundId: restricted.roundId,
                  candidateUserId: chosenUser(candidateId, candidate),
                });
              }}
            >
              <input
                value={candidate}
                onChange={(event) => void search(event.target.value, "candidate")}
                placeholder="Candidate name, user ID, or mention"
              />
              <div className="governance-actions">
                <button className="pill" type="submit">
                  Vote
                </button>
                {restricted.committed > 0 ? (
                  <button
                    className="pill ghost"
                    type="button"
                    onClick={() =>
                      void send(`/api/guilds/${props.guildId}/corporations/${props.companyId}/succession/vote`, {
                        processId: restricted.processId,
                        roundId: restricted.roundId,
                        clear: true,
                      })
                    }
                  >
                    Clear ballot
                  </button>
                ) : null}
              </div>
            </form>
          ) : null}
          <div className="governance-actions">
            {canMutate && shareholder && !view.inProgress && restricted.viewerShares >= restricted.initiationThreshold ? (
              <button className="pill" type="button" onClick={() => setConfirmStart(true)}>
                Start succession
              </button>
            ) : null}
            {canMutate && isCeo && !confirmResign ? (
              <button className="pill ghost" type="button" onClick={() => setConfirmResign(true)}>
                Resign
              </button>
            ) : null}
          </div>
          {confirmResign && canMutate && isCeo ? (
            <div className="governance-actions">
              <p>Resign immediately? This removes executive authority and sets your wage to zero. Shareholders keep their shares.</p>
              <button
                className="pill"
                type="button"
                onClick={() => {
                  setConfirmResign(false);
                  void send(`/api/guilds/${props.guildId}/corporations/${props.companyId}/resign`, {
                    leadershipVersion: restricted.leadershipVersion,
                  });
                }}
              >
                Confirm resignation
              </button>
              <button className="pill ghost" type="button" onClick={() => setConfirmResign(false)}>
                Cancel
              </button>
            </div>
          ) : null}
          <AlertDialog.Root open={confirmStart} onOpenChange={setConfirmStart}>
            <AlertDialog.Portal>
              <AlertDialog.Overlay className="modal-overlay" />
              <AlertDialog.Content className="modal">
                <AlertDialog.Title>Start a succession election?</AlertDialog.Title>
                <AlertDialog.Description>
                  Shareholders can vote for a candidate. The current chief executive stays in office until a successor accepts.
                </AlertDialog.Description>
                <div className="modal-actions">
                  <button
                    className="pill"
                    type="button"
                    onClick={() => {
                      setConfirmStart(false);
                      void send(`/api/guilds/${props.guildId}/corporations/${props.companyId}/succession/start`, {
                        basisProcessId: restricted.basisProcessId,
                      });
                    }}
                  >
                    Start succession
                  </button>
                  <AlertDialog.Cancel className="pill ghost">Cancel</AlertDialog.Cancel>
                </div>
              </AlertDialog.Content>
            </AlertDialog.Portal>
          </AlertDialog.Root>
        </>
      ) : null}
      {canMutate && shareholder ? (
        <form
          className="field"
          onSubmit={(event) => {
            event.preventDefault();
            const nextShares = shares.trim();
            const nextPrice = price.trim();
            if (!/^\d+$/.test(nextShares) || Number(nextShares) < 1) {
              setMessage("Enter a whole number of shares.");
              return;
            }
            if (!/^\d+$/.test(nextPrice)) {
              setMessage("Enter a whole total price. Zero is a gift.");
              return;
            }
            void send(`/api/guilds/${props.guildId}/corporations/${props.companyId}/share-offers`, {
              recipientUserId: chosenUser(recipientId, recipient),
              shares: Number(nextShares),
              price: Number(nextPrice),
            });
          }}
        >
          <h3>Offer shares</h3>
          <p className="governance-note">Pending offers do not reserve shares. Only a settlement backed by your current holding can succeed.</p>
          <input
            value={recipient}
            onChange={(event) => void search(event.target.value, "recipient")}
            placeholder="Recipient name, user ID, or mention"
          />
          <input value={shares} onChange={(event) => setShares(event.target.value)} inputMode="numeric" aria-label="Shares" />
          <input value={price} onChange={(event) => setPrice(event.target.value)} inputMode="numeric" aria-label="Total price" />
          <button className="pill" type="submit">
            {offerPrice === 0 ? "Offer as a gift" : "Offer shares"}
          </button>
        </form>
      ) : null}
      {hits.length > 0 && canMutate ? (
        <div className="member-results">
          {hits.map((hit) => (
            <button
              className="pill ghost"
              type="button"
              key={hit.userId}
              onClick={() => {
                const label = hitLabel(hit);
                if (pick === "candidate") {
                  setCandidate(label);
                  setCandidateId(hit.userId);
                } else {
                  setRecipient(label);
                  setRecipientId(hit.userId);
                }
                setHits([]);
              }}
            >
              {hitLabel(hit)}
            </button>
          ))}
        </div>
      ) : null}
      {shareholder && pending.length > 0 ? (
        <>
          <h3>Your pending offers</h3>
          <ul>
            {pending.map((offer) => (
              <li key={offer.id}>
                {offer.shares.toLocaleString("en-US")} shares to {displayPerson(offer.recipientName)} for{" "}
                {offer.price === 0 ? "a gift" : offer.price.toLocaleString("en-US")} until {offer.expiresAt}.{" "}
                {canMutate ? (
                  <button className="pill ghost" type="button" onClick={() => void send(`${offersPath}/${offer.id}/rescind`, {})}>
                    Rescind
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {message ? <p>{message}</p> : null}
    </section>
  );
}
