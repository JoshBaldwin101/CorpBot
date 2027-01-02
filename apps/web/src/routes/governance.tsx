import * as AlertDialog from "@radix-ui/react-alert-dialog";
import { Info } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { MemberIdentity, memberIdentityFrom } from "../components/MemberIdentity.js";
import { memberIdentityPopoverBlocksDismiss } from "../lib/member-identity-overlay.js";
import { MemberPicker, useMemberPicker } from "../components/MemberPicker.js";
import { ApiError, apiSend } from "../lib/api.js";
import { displayPerson, staleGovernanceResponse, uncommittedShares, votePercent } from "../lib/governance.js";
import { shareCountLabel } from "../lib/company-format.js";
import { reviewShareOffer, shareOfferConfirmMessage } from "../lib/share-offers.js";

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
    candidates: { userId: string; name?: string; username?: string | null; avatar?: string | null; guildAvatar?: string | null; weight: number }[];
    ballots: {
      voterUserId: string;
      voterName?: string;
      voterUsername?: string | null;
      voterAvatar?: string | null;
      voterGuildAvatar?: string | null;
      candidateUserId: string;
      candidateName?: string;
      candidateUsername?: string | null;
      candidateAvatar?: string | null;
      candidateGuildAvatar?: string | null;
      weight: number;
    }[] | null;
    pendingOffer: {
      id: string;
      recipientUserId: string;
      recipientName?: string;
      recipientUsername?: string | null;
      recipientAvatar?: string | null;
      recipientGuildAvatar?: string | null;
      expiresAt: string;
    } | null;
    history: {
      roundId: string;
      closeReason: string | null;
      winnerUserId: string | null;
      winnerName?: string | null;
      winnerUsername?: string | null;
      winnerAvatar?: string | null;
      winnerGuildAvatar?: string | null;
    }[];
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
  recipientUsername?: string | null;
  recipientAvatar?: string | null;
  recipientGuildAvatar?: string | null;
  sellerUserId: string;
  sellerName?: string;
  sellerUsername?: string | null;
  sellerAvatar?: string | null;
  sellerGuildAvatar?: string | null;
  outbound: boolean;
};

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
  const [confirmStart, setConfirmStart] = useState(false);
  const view = props.view && isGovernanceView(props.view) ? props.view : null;
  const picker = useMemberPicker(
    view && view.state !== "dark" && view.canMutate && !props.paused
      ? `/api/guilds/${props.guildId}/corporations/${props.companyId}/member-search`
      : null,
  );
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
              <dd>{shareCountLabel(restricted.viewerShares)}</dd>
            </div>
            <div>
              <dt>Committed</dt>
              <dd>{shareCountLabel(restricted.committed)}</dd>
            </div>
            <div>
              <dt>Available</dt>
              <dd>{shareCountLabel(uncommittedShares(restricted.viewerShares, restricted.committed))}</dd>
            </div>
            <div>
              <dt>Majority</dt>
              <dd>
                {shareCountLabel(restricted.winningWeight)} of {shareCountLabel(restricted.outstanding)}
              </dd>
            </div>
          </dl>
          {restricted.deadlineAt ? <p>Voting deadline: {new Date(restricted.deadlineAt).toLocaleString()}.</p> : null}
          {restricted.phase === "offer" && restricted.pendingOffer ? (
            <p>
              A CEO offer is pending for{" "}
              <MemberIdentity
                guildId={props.guildId}
                person={memberIdentityFrom({
                  userId: restricted.pendingOffer.recipientUserId,
                  name: displayPerson(restricted.pendingOffer.recipientName),
                  username: restricted.pendingOffer.recipientUsername,
                  avatar: restricted.pendingOffer.recipientAvatar,
                  guildAvatar: restricted.pendingOffer.recipientGuildAvatar,
                })}
              />{" "}
              until{" "}
              {new Date(restricted.pendingOffer.expiresAt).toLocaleString()}. Voting is paused until it is resolved.
            </p>
          ) : null}
          {restricted.candidates.length > 0
            ? restricted.candidates.map((item) => (
                <div className="vote-row" key={item.userId}>
                  <span>
                    <MemberIdentity
                      guildId={props.guildId}
                      person={memberIdentityFrom({
                        userId: item.userId,
                        name: displayPerson(item.name),
                        username: item.username,
                        avatar: item.avatar,
                        guildAvatar: item.guildAvatar,
                      })}
                    />
                    : {shareCountLabel(item.weight)} ({votePercent(item.weight, restricted.outstanding)}%)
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
                    <MemberIdentity
                      guildId={props.guildId}
                      person={memberIdentityFrom({
                        userId: ballot.voterUserId,
                        name: displayPerson(ballot.voterName),
                        username: ballot.voterUsername,
                        avatar: ballot.voterAvatar,
                        guildAvatar: ballot.voterGuildAvatar,
                      })}
                    />{" "}
                    committed {shareCountLabel(ballot.weight)} to{" "}
                    <MemberIdentity
                      guildId={props.guildId}
                      person={memberIdentityFrom({
                        userId: ballot.candidateUserId,
                        name: displayPerson(ballot.candidateName),
                        username: ballot.candidateUsername,
                        avatar: ballot.candidateAvatar,
                        guildAvatar: ballot.candidateGuildAvatar,
                      })}
                    />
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
                    {round.winnerUserId ? (
                      <>
                        {" · "}
                        <MemberIdentity
                          guildId={props.guildId}
                          person={memberIdentityFrom({
                            userId: round.winnerUserId,
                            name: displayPerson(round.winnerName),
                            username: round.winnerUsername,
                            avatar: round.winnerAvatar,
                            guildAvatar: round.winnerGuildAvatar,
                          })}
                        />
                      </>
                    ) : null}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {canMutate && shareholder && restricted.phase === "voting" && restricted.processId && restricted.roundId ? (
            <form
              className="governance-vote"
              onSubmit={(event) => {
                event.preventDefault();
                if (!picker.selected) {
                  setMessage("Choose a candidate.");
                  return;
                }
                void send(`/api/guilds/${props.guildId}/corporations/${props.companyId}/succession/vote`, {
                  processId: restricted.processId,
                  roundId: restricted.roundId,
                  candidateUserId: picker.selected.userId,
                });
              }}
            >
              <MemberPicker
                guildId={props.guildId}
                label="Candidate"
                labelId="vote-candidate-label"
                query={picker.query}
                selected={picker.selected}
                hits={picker.hits}
                status={picker.status}
                error={picker.error}
                notice={picker.notice}
                resultsLabel="Candidate search results"
                onQueryChange={(value) => void picker.search(value)}
                onChoose={picker.choose}
                onClear={picker.clear}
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
                {round.winnerUserId ? (
                  <>
                    {" · "}
                    <MemberIdentity
                      guildId={props.guildId}
                      person={memberIdentityFrom({
                        userId: round.winnerUserId,
                        name: displayPerson(round.winnerName),
                        username: round.winnerUsername,
                        avatar: round.winnerAvatar,
                        guildAvatar: round.winnerGuildAvatar,
                      })}
                    />
                  </>
                ) : null}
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
  currencySymbol: string;
  onReload: () => void;
}) {
  const offersPath = `/api/guilds/${props.guildId}/corporations/${props.companyId}/share-offers`;
  const picker = useMemberPicker(
    props.canMutate ? `/api/guilds/${props.guildId}/corporations/${props.companyId}/member-search` : null,
  );
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [shares, setShares] = useState("1");
  const [price, setPrice] = useState("0");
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
    picker.reset();
    setShares("1");
    setPrice("0");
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

  function reviewOffer() {
    const reviewed = reviewShareOffer({ recipient: picker.selected, shares, price });
    if (!reviewed.ok) {
      setMessage(reviewed.message);
      return;
    }
    setMessage(null);
    setPendingOffer({
      recipientUserId: reviewed.recipientUserId,
      recipient: reviewed.recipient,
      shares: reviewed.shares,
      price: reviewed.price,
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
                    <MemberIdentity
                      guildId={props.guildId}
                      person={memberIdentityFrom({
                        userId: offer.recipientUserId,
                        name: displayPerson(offer.recipientName),
                        username: offer.recipientUsername,
                        avatar: offer.recipientAvatar,
                        guildAvatar: offer.recipientGuildAvatar,
                      })}
                    />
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
                    <MemberIdentity
                      guildId={props.guildId}
                      person={memberIdentityFrom({
                        userId: offer.sellerUserId,
                        name: displayPerson(offer.sellerName),
                        username: offer.sellerUsername,
                        avatar: offer.sellerAvatar,
                        guildAvatar: offer.sellerGuildAvatar,
                      })}
                    />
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
              onEscapeKeyDown={(event) => {
                if (memberIdentityPopoverBlocksDismiss()) event.preventDefault();
              }}
              onFocusOutside={(event) => {
                if ((event.target as HTMLElement | null)?.closest("[data-member-identity-popover]")) event.preventDefault();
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
                    <MemberPicker
                      guildId={props.guildId}
                      label="Recipient"
                      labelId="offer-recipient-label"
                      query={picker.query}
                      selected={picker.selected}
                      hits={picker.hits}
                      status={picker.status}
                      error={picker.error}
                      notice={picker.notice}
                      resultsLabel="Recipient search results"
                      onQueryChange={(value) => void picker.search(value)}
                      onChoose={picker.choose}
                      onClear={picker.clear}
                    />
                    <div className="offer-fields">
                      <label className="offer-field">
                        <span>Shares</span>
                        <span className="offer-price">
                          <input
                            className="offer-input"
                            value={shares}
                            onChange={(event) => setShares(event.target.value)}
                            inputMode="numeric"
                            aria-label="Shares"
                          />
                          <span className="offer-price-suffix">shares</span>
                        </span>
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
