import * as AlertDialog from "@radix-ui/react-alert-dialog";
import { useState } from "react";
import { Link } from "react-router";
import { ApiError, apiGet, apiSend } from "../lib/api.js";
import { displayPerson, parseMemberQuery, staleGovernanceResponse, uncommittedShares, votePercent } from "../lib/governance.js";
import { shareCountLabel } from "../lib/company-format.js";

export type GovernanceResponse = {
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

export type ShareOffer = {
  id: string;
  shares: number;
  price: number;
  status: string;
  expiresAt: string;
  recipientUserId: string;
  recipientName?: string;
  sellerUserId: string;
  sellerName?: string;
  outbound: boolean;
};

type MemberHit = { userId: string; username: string | null; globalName: string | null };

function hitLabel(hit: MemberHit): string {
  return displayPerson(hit.globalName || hit.username);
}

function isGovernanceView(value: unknown): value is GovernanceResponse {
  if (!value || typeof value !== "object") return false;
  const view = value as GovernanceResponse;
  return view.state === "dark" || view.state === "active" || view.state === "paused";
}

export function GovernanceTab(props: {
  guildId: string;
  companyId: string;
  paused: boolean;
  view: GovernanceResponse | null;
  loading: boolean;
  error?: string;
  onReload: () => void;
}) {
  const [message, setMessage] = useState<string | null>(null);
  const [candidate, setCandidate] = useState("");
  const [candidateId, setCandidateId] = useState<string | null>(null);
  const [hits, setHits] = useState<MemberHit[]>([]);
  const [confirmStart, setConfirmStart] = useState(false);
  const view = props.view && isGovernanceView(props.view) ? props.view : null;
  if (props.loading && !view) return <p className="muted corp-tab-empty">Loading governance.</p>;
  if (props.error && !view) {
    return (
      <p className="muted corp-tab-empty">
        Governance unavailable.{" "}
        <button type="button" className="linkish" onClick={props.onReload}>
          Retry
        </button>
      </p>
    );
  }
  if (!view || view.state === "dark") return <p className="muted corp-tab-empty">Governance is not available for this corporation.</p>;

  const restricted = view.restricted;
  const canMutate = view.canMutate && !props.paused;
  const shareholder = (restricted?.viewerShares ?? 0) > 0;
  const electionOpen = Boolean(view.inProgress || restricted?.phase);

  async function send(url: string, payload: Record<string, unknown>) {
    setMessage(null);
    try {
      await apiSend(url, "POST", { requestId: crypto.randomUUID(), ...payload });
      setMessage("Saved.");
      props.onReload();
    } catch (error) {
      if (error instanceof ApiError && staleGovernanceResponse(error.status)) props.onReload();
      setMessage(error instanceof Error ? error.message : "That did not go through.");
    }
  }

  async function search(raw: string) {
    const parsed = parseMemberQuery(raw);
    setCandidate(raw);
    setCandidateId(parsed.userId);
    if (parsed.userId || !parsed.search || !canMutate) {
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

  return (
    <section className="governance-panel">
      {props.paused || view.state === "paused" ? <p>Governance actions are temporarily unavailable due to an operational pause.</p> : null}
      {!view.ceoUserId ? <p>Chief executive: Vacant.</p> : null}
      {view.inProgress ? <p>Succession is in progress.</p> : null}
      {view.publicOutcome && !electionOpen ? <p>Last public outcome: {view.publicOutcome}.</p> : null}
      {restricted && electionOpen ? (
        <>
          <dl className="gov-stats">
            <div>
              <dt>Your shares</dt>
              <dd>{restricted.viewerShares.toLocaleString("en-US")}</dd>
            </div>
            <div>
              <dt>Committed</dt>
              <dd>{restricted.committed.toLocaleString("en-US")}</dd>
            </div>
            <div>
              <dt>Available</dt>
              <dd>{uncommittedShares(restricted.viewerShares, restricted.committed).toLocaleString("en-US")}</dd>
            </div>
            <div>
              <dt>Majority</dt>
              <dd>
                {restricted.winningWeight.toLocaleString("en-US")} of {restricted.outstanding.toLocaleString("en-US")}
              </dd>
            </div>
          </dl>
          {restricted.deadlineAt ? <p>Voting deadline: {new Date(restricted.deadlineAt).toLocaleString()}.</p> : null}
          {restricted.phase === "offer" && restricted.pendingOffer ? (
            <p>
              A CEO offer is pending for {displayPerson(restricted.pendingOffer.recipientName)} until{" "}
              {new Date(restricted.pendingOffer.expiresAt).toLocaleString()}. Voting is paused until it is resolved.
            </p>
          ) : null}
          {restricted.candidates.length > 0
            ? restricted.candidates.map((item) => (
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
            : null}
          {restricted.ballots && restricted.ballots.length > 0 ? (
            <>
              <h3>Ballots</h3>
              <ul className="gov-list">
                {restricted.ballots.map((ballot) => (
                  <li key={ballot.voterUserId}>
                    {displayPerson(ballot.voterName)} committed {ballot.weight.toLocaleString("en-US")} to {displayPerson(ballot.candidateName)}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {restricted.history.length > 0 ? (
            <>
              <h3>Round history</h3>
              <ul className="gov-list">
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
                onChange={(event) => void search(event.target.value)}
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
        </>
      ) : restricted && restricted.history.length > 0 && !electionOpen ? (
        <>
          <h3>Round history</h3>
          <ul className="gov-list">
            {restricted.history.map((round) => (
              <li key={round.roundId}>
                {round.closeReason ?? "closed"}
                {round.winnerUserId ? ` · ${displayPerson(round.winnerName)}` : ""}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {canMutate && shareholder && !view.inProgress && restricted && restricted.viewerShares >= restricted.initiationThreshold ? (
        <div className="governance-actions">
          <button className="pill" type="button" onClick={() => setConfirmStart(true)}>
            Start succession
          </button>
        </div>
      ) : null}
      {restricted ? (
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
      ) : null}
      {hits.length > 0 && canMutate ? (
        <div className="member-results">
          {hits.map((hit) => (
            <button
              className="pill ghost"
              type="button"
              key={hit.userId}
              onClick={() => {
                setCandidate(hitLabel(hit));
                setCandidateId(hit.userId);
                setHits([]);
              }}
            >
              {hitLabel(hit)}
            </button>
          ))}
        </div>
      ) : null}
      {message ? <p>{message}</p> : null}
    </section>
  );
}

export function ShareOffersPanel(props: {
  guildId: string;
  companyId: string;
  canOffer: boolean;
  canMutate: boolean;
  offers: ShareOffer[];
  money: (amount: number) => string;
  onReload: () => void;
}) {
  const offersPath = `/api/guilds/${props.guildId}/corporations/${props.companyId}/share-offers`;
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [recipient, setRecipient] = useState("");
  const [recipientId, setRecipientId] = useState<string | null>(null);
  const [shares, setShares] = useState("1");
  const [price, setPrice] = useState("0");
  const [hits, setHits] = useState<MemberHit[]>([]);
  const pending = props.offers.filter((offer) => offer.status === "pending" && Date.parse(offer.expiresAt) > Date.now());
  const outbound = pending.filter((offer) => offer.outbound);
  const inbound = pending.filter((offer) => !offer.outbound);
  const offerPrice = price.trim() === "" ? null : Number(price);

  async function send(url: string, payload: Record<string, unknown>) {
    setMessage(null);
    try {
      await apiSend(url, "POST", { requestId: crypto.randomUUID(), ...payload });
      setMessage("Saved.");
      props.onReload();
      setOpen(false);
    } catch (error) {
      if (error instanceof ApiError && staleGovernanceResponse(error.status)) props.onReload();
      setMessage(error instanceof Error ? error.message : "That did not go through.");
    }
  }

  async function search(raw: string) {
    const parsed = parseMemberQuery(raw);
    setRecipient(raw);
    setRecipientId(parsed.userId);
    if (parsed.userId || !parsed.search || !props.canMutate) {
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

  return (
    <div className="share-offers">
      {props.canOffer ? (
        <div className="corp-tab-toolbar">
          <button className="pill" type="button" onClick={() => setOpen(true)}>
            Offer shares
          </button>
        </div>
      ) : null}
      {outbound.length > 0 ? (
        <>
          <h3 className="corp-subhead">Your pending offers</h3>
          <ul className="member-list">
            {outbound.map((offer) => (
              <li className="member-row" key={offer.id}>
                <div className="member-main">
                  <div className="member-copy">
                    <strong className="member-name">{displayPerson(offer.recipientName)}</strong>
                    <div className="member-sub">
                      <span>
                        {shareCountLabel(offer.shares)} · {offer.price === 0 ? "Gift" : props.money(offer.price)}
                      </span>
                    </div>
                  </div>
                </div>
                {props.canMutate ? (
                  <button className="pill ghost" type="button" onClick={() => void send(`${offersPath}/${offer.id}/rescind`, {})}>
                    Rescind
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {inbound.length > 0 ? (
        <>
          <h3 className="corp-subhead">Offers to you</h3>
          <ul className="member-list">
            {inbound.map((offer) => (
              <li className="member-row" key={offer.id}>
                <div className="member-main">
                  <div className="member-copy">
                    <strong className="member-name">{displayPerson(offer.sellerName)}</strong>
                    <div className="member-sub">
                      <span>
                        {shareCountLabel(offer.shares)} · {offer.price === 0 ? "Gift" : props.money(offer.price)}
                      </span>
                    </div>
                  </div>
                </div>
                <Link className="pill ghost" to={`/app/${props.guildId}/notifications`}>
                  Review
                </Link>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {open ? (
        <AlertDialog.Root open={open} onOpenChange={setOpen}>
          <AlertDialog.Portal>
            <AlertDialog.Overlay className="modal-overlay" />
            <AlertDialog.Content className="modal">
              <AlertDialog.Title>Offer shares</AlertDialog.Title>
              <AlertDialog.Description>Pending offers do not reserve shares. Only a settlement backed by your current holding can succeed.</AlertDialog.Description>
              <form
                className="modal-form"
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
                <label className="field">
                  <span>Recipient</span>
                  <input
                    value={recipient}
                    onChange={(event) => void search(event.target.value)}
                    placeholder="Name, user ID, or mention"
                  />
                </label>
                {hits.length > 0 ? (
                  <div className="member-results">
                    {hits.map((hit) => (
                      <button
                        className="pill ghost"
                        type="button"
                        key={hit.userId}
                        onClick={() => {
                          setRecipient(hitLabel(hit));
                          setRecipientId(hit.userId);
                          setHits([]);
                        }}
                      >
                        {hitLabel(hit)}
                      </button>
                    ))}
                  </div>
                ) : null}
                <label className="field">
                  <span>Shares</span>
                  <input value={shares} onChange={(event) => setShares(event.target.value)} inputMode="numeric" />
                </label>
                <label className="field">
                  <span>Total price</span>
                  <input value={price} onChange={(event) => setPrice(event.target.value)} inputMode="numeric" />
                </label>
                {message ? <p className="loss">{message}</p> : null}
                <div className="modal-actions">
                  <button className="pill" type="submit">
                    {offerPrice === 0 ? "Offer as a gift" : "Offer shares"}
                  </button>
                  <AlertDialog.Cancel className="pill ghost">Cancel</AlertDialog.Cancel>
                </div>
              </form>
            </AlertDialog.Content>
          </AlertDialog.Portal>
        </AlertDialog.Root>
      ) : null}
      {message && !open ? <p className="muted">{message}</p> : null}
    </div>
  );
}
