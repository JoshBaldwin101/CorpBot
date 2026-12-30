import { discordAvatarUrl } from "@corpbot/shared";
import * as AlertDialog from "@radix-ui/react-alert-dialog";
import { Info, Search, X } from "lucide-react";
import { useRef, useState } from "react";
import { Link } from "react-router";
import { Avatar } from "../components/ui.js";
import { ApiError, apiGet, apiSend } from "../lib/api.js";
import { displayPerson, parseMemberQuery, staleGovernanceResponse, uncommittedShares, votePercent } from "../lib/governance.js";
import { shareCountLabel } from "../lib/company-format.js";
import {
  memberHitDisplayName,
  memberHitUsername,
  parseWholePrice,
  parseWholeShares,
  shareOfferConfirmMessage,
  shareOfferRecipientLabel,
  type MemberHit,
} from "../lib/share-offers.js";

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

function MemberIdentity({ hit, fallback }: { hit: MemberHit | null; fallback: string }) {
  const name = hit ? memberHitDisplayName(hit) : displayPerson(fallback);
  const username = hit ? memberHitUsername(hit) : null;
  return (
    <>
      <Avatar className="avatar offer-avatar" src={hit ? discordAvatarUrl(hit.userId, hit.avatar ?? null) : null} label={name} />
      <span className="offer-person-copy">
        <strong className="offer-person-name">{name}</strong>
        {username ? <span className="offer-person-username">{username}</span> : null}
      </span>
    </>
  );
}

export function ShareOffersPanel(props: {
  guildId: string;
  companyId: string;
  canOffer: boolean;
  canMutate: boolean;
  offers: ShareOffer[];
  money: (amount: number) => string;
  currencySymbol: string;
  onReload: () => void;
}) {
  const offersPath = `/api/guilds/${props.guildId}/corporations/${props.companyId}/share-offers`;
  const searchSeq = useRef(0);
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [recipient, setRecipient] = useState("");
  const [recipientId, setRecipientId] = useState<string | null>(null);
  const [selected, setSelected] = useState<MemberHit | null>(null);
  const [shares, setShares] = useState("1");
  const [price, setPrice] = useState("0");
  const [hits, setHits] = useState<MemberHit[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [pendingOffer, setPendingOffer] = useState<{ recipientUserId: string; recipient: string; shares: number; price: number } | null>(
    null,
  );
  const [submitting, setSubmitting] = useState(false);
  const pending = props.offers.filter((offer) => offer.status === "pending" && Date.parse(offer.expiresAt) > Date.now());
  const outbound = pending.filter((offer) => offer.outbound);
  const inbound = pending.filter((offer) => !offer.outbound);
  const currencySuffix = props.currencySymbol.trim();

  function resetOfferForm() {
    searchSeq.current += 1;
    setRecipient("");
    setRecipientId(null);
    setSelected(null);
    setShares("1");
    setPrice("0");
    setHits([]);
    setConfirming(false);
    setPendingOffer(null);
    setSubmitting(false);
  }

  async function send(url: string, payload: Record<string, unknown>, closeOffer = false) {
    setMessage(null);
    try {
      await apiSend(url, "POST", { requestId: crypto.randomUUID(), ...payload });
      props.onReload();
      if (closeOffer) {
        resetOfferForm();
        setOpen(false);
      }
    } catch (error) {
      if (error instanceof ApiError && staleGovernanceResponse(error.status)) props.onReload();
      setMessage(error instanceof Error ? error.message : "That did not go through.");
    }
  }

  function chooseHit(hit: MemberHit) {
    searchSeq.current += 1;
    setSelected(hit);
    setRecipient(memberHitDisplayName(hit));
    setRecipientId(hit.userId);
    setHits([]);
  }

  function clearRecipient() {
    searchSeq.current += 1;
    setRecipient("");
    setRecipientId(null);
    setSelected(null);
    setHits([]);
  }

  async function search(raw: string) {
    const parsed = parseMemberQuery(raw);
    const seq = ++searchSeq.current;
    setRecipient(raw);
    setRecipientId(parsed.userId);
    setSelected(null);
    const query = parsed.userId ?? parsed.search;
    if (!query || !props.canMutate) {
      setHits([]);
      return;
    }
    try {
      const found = await apiGet<{ members: MemberHit[] }>(
        `/api/guilds/${props.guildId}/corporations/${props.companyId}/member-search?q=${encodeURIComponent(query)}`,
      );
      if (seq !== searchSeq.current) return;
      if (parsed.userId) {
        const match = found.members.find((hit) => hit.userId === parsed.userId) ?? null;
        if (match) {
          chooseHit(match);
          return;
        }
      }
      setHits(found.members);
    } catch {
      if (seq !== searchSeq.current) return;
      setHits([]);
    }
  }

  function chosenUser(id: string | null, raw: string): string {
    return id ?? parseMemberQuery(raw).userId ?? raw.trim();
  }

  function reviewOffer() {
    const nextShares = parseWholeShares(shares);
    const nextPrice = parseWholePrice(price);
    if (nextShares === null) {
      setMessage("Enter a whole number of shares.");
      return;
    }
    if (nextPrice === null) {
      setMessage("Enter a whole total price. Zero is a gift.");
      return;
    }
    setMessage(null);
    setPendingOffer({
      recipientUserId: chosenUser(recipientId, recipient),
      recipient: shareOfferRecipientLabel(selected, recipient, recipientId),
      shares: nextShares,
      price: nextPrice,
    });
    setConfirming(true);
  }

  async function submitOffer() {
    if (!pendingOffer || submitting) return;
    setSubmitting(true);
    await send(
      `/api/guilds/${props.guildId}/corporations/${props.companyId}/share-offers`,
      {
        recipientUserId: pendingOffer.recipientUserId,
        shares: pendingOffer.shares,
        price: pendingOffer.price,
      },
      true,
    );
    setSubmitting(false);
  }

  return (
    <div className="share-offers">
      {props.canOffer ? (
        <div className="corp-tab-toolbar">
          <button
            className="pill"
            type="button"
            onClick={() => {
              setMessage(null);
              setConfirming(false);
              setPendingOffer(null);
              setOpen(true);
            }}
          >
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
        <AlertDialog.Root
          open={open}
          onOpenChange={(next) => {
            if (submitting) return;
            setOpen(next);
            if (!next) {
              setConfirming(false);
              setPendingOffer(null);
              setMessage(null);
            }
          }}
        >
          <AlertDialog.Portal>
            <AlertDialog.Overlay className="modal-overlay" />
            <AlertDialog.Content
              className="modal offer-modal"
              onOpenAutoFocus={(event) => {
                if (confirming) return;
                const input = document.querySelector<HTMLInputElement>(".offer-modal .offer-search input");
                if (!input) return;
                event.preventDefault();
                input.focus();
              }}
            >
              {confirming && pendingOffer ? (
                <>
                  <AlertDialog.Title>{pendingOffer.price === 0 ? "Confirm gift" : "Confirm offer"}</AlertDialog.Title>
                  <AlertDialog.Description>
                    {shareOfferConfirmMessage({
                      recipient: pendingOffer.recipient,
                      shares: pendingOffer.shares,
                      price: pendingOffer.price,
                      priceLabel: props.money(pendingOffer.price),
                    })}
                  </AlertDialog.Description>
                  {message ? <p className="loss">{message}</p> : null}
                  <div className="modal-actions">
                    <button className="pill" type="button" disabled={submitting} onClick={() => void submitOffer()}>
                      Offer shares
                    </button>
                    <button
                      className="pill ghost"
                      type="button"
                      disabled={submitting}
                      onClick={() => {
                        setConfirming(false);
                        setPendingOffer(null);
                        setMessage(null);
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <AlertDialog.Title>Offer shares</AlertDialog.Title>
                  <AlertDialog.Description className="sr-only">
                    Choose a recipient, share count, and total price. Pending offers do not reserve shares.
                  </AlertDialog.Description>
                  <form
                    className="modal-form offer-form"
                    onSubmit={(event) => {
                      event.preventDefault();
                      reviewOffer();
                    }}
                  >
                    <div className="offer-field">
                      <span id="offer-recipient-label">Recipient</span>
                      {selected ? (
                        <div className="offer-selected">
                          <MemberIdentity hit={selected} fallback={recipient || recipientId || "Member"} />
                          <button className="offer-clear" type="button" aria-label="Clear recipient" onClick={clearRecipient}>
                            <X size={16} aria-hidden="true" />
                          </button>
                        </div>
                      ) : (
                        <>
                          <div className="offer-search">
                            <Search size={16} aria-hidden="true" />
                            <input
                              value={recipient}
                              onChange={(event) => void search(event.target.value)}
                              placeholder="Name or user ID"
                              aria-labelledby="offer-recipient-label"
                              autoComplete="off"
                            />
                            {recipient ? (
                              <button className="offer-clear" type="button" aria-label="Clear search" onClick={clearRecipient}>
                                <X size={16} aria-hidden="true" />
                              </button>
                            ) : null}
                          </div>
                          {hits.length > 0 ? (
                            <div className="offer-results" role="listbox" aria-label="Recipient search results">
                              {hits.map((hit) => (
                                <button
                                  className="offer-result"
                                  type="button"
                                  role="option"
                                  aria-selected="false"
                                  key={hit.userId}
                                  onClick={() => chooseHit(hit)}
                                >
                                  <MemberIdentity hit={hit} fallback={memberHitDisplayName(hit)} />
                                </button>
                              ))}
                            </div>
                          ) : null}
                        </>
                      )}
                    </div>
                    <div className="offer-fields">
                      <label className="offer-field">
                        <span>Shares</span>
                        <input
                          className="offer-input"
                          value={shares}
                          onChange={(event) => setShares(event.target.value)}
                          inputMode="numeric"
                        />
                      </label>
                      <label className="offer-field">
                        <span>Total price</span>
                        <span className="offer-price">
                          <input
                            value={price}
                            onChange={(event) => setPrice(event.target.value)}
                            inputMode="numeric"
                            aria-label="Total price"
                          />
                          {currencySuffix ? <span className="offer-price-suffix">{currencySuffix}</span> : null}
                        </span>
                      </label>
                    </div>
                    <p className="offer-note">
                      <Info size={16} aria-hidden="true" />
                      <span>Pending offers do not reserve shares.</span>
                    </p>
                    {message ? <p className="loss">{message}</p> : null}
                    <div className="modal-actions">
                      <button className="pill" type="submit">
                        Offer shares
                      </button>
                      <AlertDialog.Cancel className="pill ghost">Cancel</AlertDialog.Cancel>
                    </div>
                  </form>
                </>
              )}
            </AlertDialog.Content>
          </AlertDialog.Portal>
        </AlertDialog.Root>
      ) : null}
      {message && !open ? <p className="loss">{message}</p> : null}
    </div>
  );
}
