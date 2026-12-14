import { useState } from "react";
import { ApiError, apiGet, apiSend, useGet } from "../lib/api.js";
import { parseMemberQuery, staleGovernanceResponse, uncommittedShares, votePercent } from "../lib/governance.js";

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
    candidates: { userId: string; weight: number }[];
    ballots: { voterUserId: string; candidateUserId: string; weight: number }[] | null;
    pendingOffer: { id: string; recipientUserId: string; expiresAt: string } | null;
    history: { roundId: string; closeReason: string | null; winnerUserId: string | null }[];
  };
};

type ShareOffer = {
  id: string;
  shares: number;
  price: number;
  status: string;
  expiresAt: string;
  recipientUserId: string;
  sellerUserId: string;
  outbound: boolean;
};

type MemberHit = { userId: string; username: string | null; globalName: string | null };

export function GovernancePanel(props: { guildId: string; companyId: string; viewerUserId: string; paused: boolean }) {
  const path = `/api/guilds/${props.guildId}/corporations/${props.companyId}/governance`;
  const offersPath = `/api/guilds/${props.guildId}/corporations/${props.companyId}/share-offers`;
  const state = useGet<GovernanceResponse>(path, 15_000);
  const offers = useGet<{ offers: ShareOffer[] }>(offersPath, 15_000);
  const [message, setMessage] = useState<string | null>(null);
  const [candidate, setCandidate] = useState("");
  const [recipient, setRecipient] = useState("");
  const [shares, setShares] = useState("1");
  const [price, setPrice] = useState("0");
  const [hits, setHits] = useState<MemberHit[]>([]);
  const [pick, setPick] = useState<"candidate" | "recipient">("candidate");
  const [confirmResign, setConfirmResign] = useState(false);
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

  async function search(raw: string, target: "candidate" | "recipient", assign: (userId: string) => void) {
    setPick(target);
    assign(raw);
    const parsed = parseMemberQuery(raw);
    if (parsed.userId) {
      assign(parsed.userId);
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

  const pending = (offers.data?.offers ?? []).filter((offer) => offer.outbound && offer.status === "pending");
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
              A CEO offer is pending for {restricted.pendingOffer.recipientUserId} until {restricted.pendingOffer.expiresAt}. Voting is paused until it
              is resolved.
            </p>
          ) : null}
          {restricted.candidates.map((item) => (
            <div className="vote-row" key={item.userId}>
              <span>
                {item.userId}: {item.weight.toLocaleString("en-US")} ({votePercent(item.weight, restricted.outstanding)}%)
              </span>
              <div className="vote-track">
                <span className="vote-fill" style={{ width: `${votePercent(item.weight, restricted.outstanding)}%` }} />
                <span className="vote-mark" style={{ left: `${votePercent(restricted.winningWeight, restricted.outstanding)}%` }} />
              </div>
            </div>
          ))}
          {restricted.ballots ? (
            <>
              <h3>Ballots</h3>
              <ul>
                {restricted.ballots.map((ballot) => (
                  <li key={ballot.voterUserId}>
                    {ballot.voterUserId} committed {ballot.weight.toLocaleString("en-US")} to {ballot.candidateUserId}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {restricted.history.length > 0 ? (
            <>
              <h3>Round history</h3>
              <ul>
                {restricted.history.map((round) => (
                  <li key={round.roundId}>
                    {round.closeReason ?? "closed"}
                    {round.winnerUserId ? ` · ${round.winnerUserId}` : ""}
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
                const chosen = parseMemberQuery(candidate).userId ?? candidate.trim();
                void send(`/api/guilds/${props.guildId}/corporations/${props.companyId}/succession/vote`, {
                  processId: restricted.processId,
                  roundId: restricted.roundId,
                  candidateUserId: chosen,
                });
              }}
            >
              <input
                value={candidate}
                onChange={(event) => void search(event.target.value, "candidate", setCandidate)}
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
              <button
                className="pill"
                type="button"
                onClick={() =>
                  void send(`/api/guilds/${props.guildId}/corporations/${props.companyId}/succession/start`, {
                    basisProcessId: restricted.basisProcessId,
                  })
                }
              >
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
        </>
      ) : null}
      {canMutate && shareholder ? (
        <form
          className="field"
          onSubmit={(event) => {
            event.preventDefault();
            const chosen = parseMemberQuery(recipient).userId ?? recipient.trim();
            void send(`/api/guilds/${props.guildId}/corporations/${props.companyId}/share-offers`, {
              recipientUserId: chosen,
              shares: Number(shares),
              price: Number(price),
            });
          }}
        >
          <h3>Offer shares</h3>
          <p className="governance-note">Pending offers do not reserve shares. Only a settlement backed by your current holding can succeed.</p>
          <input
            value={recipient}
            onChange={(event) => void search(event.target.value, "recipient", setRecipient)}
            placeholder="Recipient name, user ID, or mention"
          />
          <input value={shares} onChange={(event) => setShares(event.target.value)} inputMode="numeric" aria-label="Shares" />
          <input value={price} onChange={(event) => setPrice(event.target.value)} inputMode="numeric" aria-label="Total price" />
          <button className="pill" type="submit">
            {Number(price) === 0 ? "Offer as a gift" : "Offer shares"}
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
                if (pick === "candidate") setCandidate(hit.userId);
                else setRecipient(hit.userId);
                setHits([]);
              }}
            >
              {hit.globalName || hit.username || hit.userId}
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
                {offer.shares.toLocaleString("en-US")} shares to {offer.recipientUserId} for {offer.price === 0 ? "a gift" : offer.price.toLocaleString("en-US")}{" "}
                until {offer.expiresAt}.{" "}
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
