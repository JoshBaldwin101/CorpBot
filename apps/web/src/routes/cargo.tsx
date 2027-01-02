import {
  CARGO_RULE_BY_ID,
  cargoQuantityUnit,
  cargoTypeLabel,
  formatCargoKm,
  formatCargoQuantity,
  formatCargoReading,
  formatExactMoney,
  formatMoney,
  formatSignedMoney,
  hasCargoReviewerAccess,
  cargoMonthLabel,
  currentCalendarMonth,
  moneyUnitFor,
  normalizeReviewerScope,
  photoCategoryLabel,
  requiredPhotoCategories,
  resolveCargoTimeZone,
  routeStopLabel,
  voyageHistoryMonth,
  voyageRouteProgress,
  type CargoMe,
  type CargoPlayerRun,
  type CargoReviewerQueueItem,
  type CargoReviewerRun,
  type CargoType,
  type PublicConfig,
  type ReviewerQueueScope,
} from "@corpbot/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { MemberIdentity, memberIdentityFrom } from "../components/MemberIdentity";
import { SearchSelect } from "../components/cargo/SearchSelect";
import { ReviewerQueueList } from "../components/cargo/ReviewerQueue";
import { ReviewerVoyage } from "../components/cargo/ReviewerVoyage";
import { VoyageRun } from "../components/cargo/VoyageRun";
import { CargoNumberInput } from "../components/cargo/CargoNumberInput";
import { Brand, Modal } from "../components/ui";
import { apiDelete, apiGet, apiSend, apiUpload, useGet } from "../lib/api";
import { useDebouncedValue } from "../lib/debounce";
import { MEMBER_SEARCH_DEBOUNCE_MS, memberSearchMessage, memberSearchQuery } from "../lib/members";
import { cargoRequestId } from "../lib/cargo-action";
import { buildDraftPayload, initialDraftState, nextSubmitEditVersion, previewEstimate } from "../lib/cargo-draft";
import { confirmedConsent } from "../lib/cargo-consent";
import { runBoundedUploads } from "../lib/cargo-upload";
import { isGuildId } from "../lib/app-route";
import { REVIEWER_QUEUE_TABS, asQueueRow, combineReviewerReviewQueue, isReviewerReviewScope, reviewerReviewTabCount, voyageCountLabel } from "../lib/cargo-queue";
import {
  recalledHistoryFilters,
  recalledReviewerScroll,
  rememberHistoryFilters,
  rememberReviewerScope,
} from "../lib/cargo-queue-session";
import { usePageFault } from "./shell";

type Port = { id: string; name: string; abbreviation: string; active: boolean };
type Vessel = { id: string; name: string; propulsion: "diesel" | "steam" | "sail"; archived: boolean; revision: number };
type RunList = {
  runs: Array<CargoPlayerRun | CargoReviewerRun | CargoReviewerQueueItem>;
  total?: number;
  paidTotal?: number;
  counts?: { review: number; flagged: number; waiting: number; live: number; history: number };
};
const HISTORY_PAGE = 40;
const QUEUE_REFRESH_MS = 8000;
type Member = { id: string; name: string; username?: string | null; avatar?: string | null; guildAvatar?: string | null };

const CARGO_TYPES = [
  ["coal", "Coal"],
  ["oil", "Oil"],
  ["large_crate", "Large crate"],
  ["small_crate", "Small crate"],
  ["car", "Cars"],
  ["log_10m", "10 m log"],
  ["log_5m", "5 m log"],
] as const;

const PHOTO_CATEGORIES = [
  ["before_loading", "Before loading"],
  ["during_loading", "During loading"],
  ["departure", "Departure"],
  ["during_voyage", "During voyage"],
  ["arrival", "Arrival"],
  ["cargo_amount", "Cargo amount"],
  ["distance_calculator", "Distance calculator"],
  ["during_unloading", "During unloading"],
  ["fully_unloaded", "Fully unloaded"],
] as const;

const CLOSED = new Set(["paid", "denied", "loss_recorded", "cancelled", "reversed"]);

function cargoLabel(type: string): string {
  return CARGO_TYPES.find(([value]) => value === type)?.[1] ?? cargoTypeLabel(type);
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

function km(metres: number | null | undefined): string {
  return formatCargoKm(metres);
}

function cargoAmount(type: string, amount: number | null | undefined): string {
  return formatCargoQuantity(type, amount);
}

function shortDate(value: string | null | undefined): string {
  if (!value) return "";
  return new Date(value).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

function browserTimeZone(): string {
  try {
    return resolveCargoTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
  } catch {
    return "UTC";
  }
}

function monthLabel(month?: string): string {
  return cargoMonthLabel(month ?? currentCalendarMonth(new Date(), browserTimeZone()));
}

function useMoney(me: CargoMe | undefined) {
  const symbol = me?.dashboard?.currencySymbol ?? "";
  const unit = me?.dashboard?.moneyUnit ?? moneyUnitFor("", symbol);
  return {
    symbol,
    money: (amount: number) => formatMoney(amount, unit, symbol),
    signed: (amount: number) => formatSignedMoney(amount, unit, symbol),
    unit,
    exact: (millionths: string) => formatExactMoney(Number(millionths) / 1_000_000, unit, symbol),
  };
}

function requiredCategories(run: CargoPlayerRun) {
  return requiredPhotoCategories(run.lines.map((line) => line.type as CargoType), Boolean(run.customCar));
}

function statusClass(state: string): string {
  if (state === "paid") return "gain";
  if (state === "denied" || state === "loss_recorded") return "loss";
  return "";
}

function RouteStops({ run }: { run: CargoPlayerRun | CargoReviewerRun }) {
  const progress = voyageRouteProgress({
    departure: run.departure,
    state: run.state,
    outcome: run.outcome,
    evidenceCategories: run.evidence.map((item) => item.category),
  });
  return (
    <div className="cargo-route">
      <span>{run.fromPort}</span>
      <span className={`dot ${progress.departure}`} aria-hidden="true" />
      <span className="sr-only">{routeStopLabel("departure", progress.departure)}</span>
      <span className="line" />
      <span className={`dot ${progress.destination}`} aria-hidden="true" />
      <span className="sr-only">{routeStopLabel("destination", progress.destination)}</span>
      <span>{run.toPort}</span>
    </div>
  );
}

function cargoSummary(run: CargoPlayerRun): string {
  return run.lines.map((line) => cargoLabel(line.type)).join(", ");
}

export function CargoHome({ start = false }: { start?: boolean }) {
  const { guildId = "" } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const timeZone = browserTimeZone();
  const me = useGet<CargoMe>(isGuildId(guildId) ? `/api/guilds/${guildId}/cargo/me?timeZone=${encodeURIComponent(timeZone)}` : null);
  const reviewer = hasCargoReviewerAccess(me.data?.capabilities);
  const admin = Boolean(me.data?.capabilities?.owner || me.data?.capabilities?.administrator);
  const requested = params.get("scope");
  const reviewerScope = normalizeReviewerScope(requested);
  const tab: "mine" | "history" | ReviewerQueueScope =
    requested === "mine"
      ? "mine"
      : reviewerScope
        ? isReviewerReviewScope(reviewerScope)
          ? "review"
          : reviewerScope
        : requested === "history"
          ? "history"
          : reviewer
            ? "review"
            : "mine";
  const reviewerQueue = reviewer && tab !== "mine" && tab !== "history" ? tab : reviewer && tab === "history" ? "history" : null;
  const reviewTab = reviewer && tab === "review";
  const tabsRef = useRef<HTMLDivElement | null>(null);
  const [startOpen, setStartOpen] = useState(start);
  const savedHistory = guildId ? recalledHistoryFilters(guildId) : { query: "", status: "", month: "", offset: 0 };
  const [historyQuery, setHistoryQuery] = useState(savedHistory.query);
  const [historyStatus, setHistoryStatus] = useState(savedHistory.status);
  const [historyPeriod, setHistoryPeriod] = useState(savedHistory.month);
  const [historyOffset, setHistoryOffset] = useState(savedHistory.offset);
  const historyParams = new URLSearchParams({ scope: "history", timeZone });
  if (reviewer || admin) {
    historyParams.set("limit", String(HISTORY_PAGE));
    historyParams.set("offset", String(historyOffset));
    if (historyQuery.trim()) historyParams.set("q", historyQuery.trim());
    if (historyStatus) historyParams.set("status", historyStatus);
    if (historyPeriod) historyParams.set("month", historyPeriod);
  }
  const scope = tab === "mine" || (tab === "history" && !reviewer && !admin) ? "mine" : tab === "history" ? "history" : tab;
  const listPath = !isGuildId(guildId) || !me.data
    ? null
    : tab === "history" && (reviewer || admin)
      ? `/api/guilds/${guildId}/cargo/runs?${historyParams.toString()}`
      : `/api/guilds/${guildId}/cargo/runs?scope=${scope}`;
  const list = useGet<RunList>(listPath, reviewer && tab !== "mine" ? QUEUE_REFRESH_MS : 0);
  const flaggedList = useGet<RunList>(reviewTab && isGuildId(guildId) ? `/api/guilds/${guildId}/cargo/runs?scope=flagged` : null, reviewTab ? QUEUE_REFRESH_MS : 0);
  const vessels = useGet<{ vessels: Vessel[] }>(isGuildId(guildId) ? `/api/guilds/${guildId}/cargo/vessels` : null);
  const money = useMoney(me.data);
  const reviewQueue = combineReviewerReviewQueue({
    reviewRuns: reviewTab ? list.data?.runs?.map((run) => asQueueRow(run)) : undefined,
    flaggedRuns: reviewTab ? flaggedList.data?.runs?.map((run) => asQueueRow(run)) : undefined,
    reviewError: reviewTab ? list.error : undefined,
    flaggedError: reviewTab ? flaggedList.error : undefined,
    reviewLoading: reviewTab ? list.loading : false,
    flaggedLoading: reviewTab ? flaggedList.loading : false,
  });
  usePageFault(Boolean(me.error || (reviewTab ? reviewQueue.error : list.error)), () => {
    me.reload();
    list.reload();
    flaggedList.reload();
  });
  const restoredScroll = useRef<string | null>(null);
  useEffect(() => {
    if (!guildId || !reviewerQueue || !list.data) return;
    if (reviewTab && !flaggedList.data && !flaggedList.error) return;
    rememberReviewerScope(guildId, reviewerQueue === "flagged" ? "review" : reviewerQueue);
    const key = `${guildId}:${reviewerQueue}`;
    if (restoredScroll.current === key) return;
    restoredScroll.current = key;
    const top = recalledReviewerScroll(guildId, reviewerQueue);
    if (top > 0) window.scrollTo(0, top);
  }, [guildId, reviewerQueue, reviewTab, list.data, flaggedList.data, flaggedList.error]);
  useEffect(() => {
    if (!guildId || tab !== "history" || !(reviewer || admin)) return;
    rememberHistoryFilters(guildId, { query: historyQuery, status: historyStatus, month: historyPeriod, offset: historyOffset });
  }, [guildId, tab, reviewer, admin, historyQuery, historyStatus, historyPeriod, historyOffset]);
  useEffect(() => {
    const tabs = tabsRef.current;
    const selected = tabs?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!tabs || !selected) return;
    const left = selected.offsetLeft - 16;
    const right = selected.offsetLeft + selected.offsetWidth + 16;
    if (left < tabs.scrollLeft) tabs.scrollLeft = Math.max(0, left);
    else if (right > tabs.scrollLeft + tabs.clientWidth) tabs.scrollLeft = right - tabs.clientWidth;
    tabs.classList.toggle("cargo-tabs-overflow", tabs.scrollWidth > tabs.clientWidth + 1);
    tabs.classList.toggle("cargo-tabs-overflow-start", tabs.scrollLeft > 2);
    tabs.classList.toggle("cargo-tabs-overflow-end", tabs.scrollLeft + tabs.clientWidth < tabs.scrollWidth - 2);
  }, [tab, requested, reviewer, me.data]);
  if (!me.data) return <p className="muted">Loading</p>;
  if (!me.data.cargoVisible) {
    return <p className="muted">{me.data.accessOn ? "Cargo runs are off in this server." : "Cargo runs are temporarily unavailable."}</p>;
  }
  const mine = (list.data?.runs ?? []) as CargoPlayerRun[];
  const recent = tab === "mine" ? mine.slice(0, 6) : [];
  const historyAll = tab === "history" && !reviewer && !admin ? mine.filter((run) => CLOSED.has(run.state)) : (list.data?.runs ?? []);
  const history = historyAll.filter((run) => {
    if (reviewer || admin) return true;
    const haystack = `${run.number} ${run.vesselName} ${run.fromPort} ${run.toPort} ${"ownerName" in run ? run.ownerName : ""} ${run.state}`.toLowerCase();
    if (!haystack.includes(historyQuery.trim().toLowerCase())) return false;
    if (historyStatus && run.state !== historyStatus) return false;
    if (historyPeriod && voyageHistoryMonth(run, timeZone) !== historyPeriod) return false;
    return true;
  });
  const historyPaid =
    (reviewer || admin) && typeof list.data?.paidTotal === "number"
      ? list.data.paidTotal
      : history.filter((run) => run.state === "paid").reduce((sum, run) => sum + (("payout" in run && run.payout != null ? run.payout : run.estimate) ?? 0), 0);
  const historyTotal = list.data?.total ?? history.length;
  const queueCounts = {
    reviewCount: list.data?.counts?.review ?? flaggedList.data?.counts?.review ?? me.data.reviewCount,
    flaggedCount: list.data?.counts?.flagged ?? flaggedList.data?.counts?.flagged ?? me.data.flaggedCount,
    waitingCount: list.data?.counts?.waiting ?? flaggedList.data?.counts?.waiting ?? me.data.waitingCount ?? 0,
    liveCount: list.data?.counts?.live ?? flaggedList.data?.counts?.live ?? me.data.liveCount ?? 0,
    historyCount: list.data?.counts?.history ?? flaggedList.data?.counts?.history ?? me.data.historyCount ?? 0,
  };
  const queueEmpty =
    tab === "review"
      ? "No voyages waiting for review."
      : tab === "waiting"
        ? "No voyages waiting for evidence."
        : tab === "live"
          ? "No voyages underway."
          : "No completed voyages.";
  const reviewRuns = reviewQueue.runs;
  const reviewLoading = reviewQueue.loading;
  const reviewError = reviewQueue.error;
  const reviewPartialError = reviewQueue.partialError;
  const reviewTabCount = reviewerReviewTabCount({
    mergedCount: reviewRuns.length,
    bothLoaded: Boolean(reviewTab && list.data && flaggedList.data && !list.error && !flaggedList.error),
    reviewCount: queueCounts.reviewCount,
    flaggedCount: queueCounts.flaggedCount,
  });
  return (
    <section className="cargo-page">
      <div className="cargo-head">
        <h1>Cargo runs</h1>
        {me.data.moduleEnabled && me.data.accessOn ? (
          <button className="pill" type="button" onClick={() => setStartOpen(true)}>
            Start run
          </button>
        ) : null}
      </div>
      <div
        className="cargo-tabs"
        role="tablist"
        aria-label="Cargo sections"
        ref={tabsRef}
        onScroll={(event) => {
          const tabs = event.currentTarget;
          tabs.classList.toggle("cargo-tabs-overflow", tabs.scrollWidth > tabs.clientWidth + 1);
          tabs.classList.toggle("cargo-tabs-overflow-start", tabs.scrollLeft > 2);
          tabs.classList.toggle("cargo-tabs-overflow-end", tabs.scrollLeft + tabs.clientWidth < tabs.scrollWidth - 2);
        }}
      >
        <button type="button" role="tab" aria-selected={tab === "mine"} onClick={() => setParams(reviewer ? { scope: "mine" } : {})}>
          My runs
        </button>
        {reviewer ? (
          <>
            {REVIEWER_QUEUE_TABS.filter((item) => item.scope !== "history").map((item) => (
              <button
                key={item.scope}
                type="button"
                role="tab"
                aria-selected={tab === item.scope}
                className={`cargo-tab-${item.group}`}
                onClick={() => setParams({ scope: item.scope })}
              >
                {item.label} · {item.scope === "review" ? reviewTabCount : queueCounts[item.scope === "waiting" ? "waitingCount" : "liveCount"]}
              </button>
            ))}
          </>
        ) : null}
        <button type="button" role="tab" aria-selected={tab === "history"} onClick={() => setParams({ scope: "history" })}>
          {reviewer ? `History · ${queueCounts.historyCount}` : "History"}
        </button>
      </div>
      {tab === "mine" ? (
        <div className="cargo-dash">
          <div>
            <p className="cargo-earn">{monthLabel(me.data.dashboard?.month)} earnings</p>
            <p className="metric-value">{money.money(me.data.dashboard?.earnings ?? 0)}</p>
            <div className="cargo-stats">
              <div className="cargo-stat">
                <strong>{me.data.dashboard?.paidRuns ?? 0}</strong>
                <span>Paid runs</span>
              </div>
              <div className="cargo-stat">
                <strong>{km(me.data.dashboard?.distanceMetres ?? 0)}</strong>
                <span>Distance sailed</span>
              </div>
              <div className="cargo-stat">
                <strong>{me.data.dashboard?.awaitingReview ?? 0}</strong>
                <span>Awaiting review</span>
              </div>
            </div>
            <div className="cargo-block">
              <h2>Recent runs</h2>
              {recent.length === 0 ? <p className="muted">No voyages yet.</p> : <RunRows guildId={guildId} runs={recent} money={money} />}
            </div>
          </div>
          <aside className="cargo-side">
            <h2>Saved vessels</h2>
            {(vessels.data?.vessels ?? []).filter((vessel) => !vessel.archived).length === 0 ? (
              <p className="muted">Ships you start with are saved here.</p>
            ) : (
              (vessels.data?.vessels ?? [])
                .filter((vessel) => !vessel.archived)
                .map((vessel) => (
                  <div className="cargo-vessel" key={vessel.id}>
                    <span>{vessel.name}</span>
                    <span className="muted">{propulsionLabel(vessel.propulsion)}</span>
                    <button
                      className="linkish"
                      type="button"
                      onClick={() => void apiSend(`/api/guilds/${guildId}/cargo/vessels/${vessel.id}/archive`, "POST", { expectedRevision: vessel.revision }).then(() => vessels.reload())}
                    >
                      Archive
                    </button>
                  </div>
                ))
            )}
          </aside>
        </div>
      ) : null}
      {reviewer && tab === "review" ? (
        <ReviewerQueueList
          guildId={guildId}
          scope="review"
          runs={reviewRuns}
          money={money}
          empty={queueEmpty}
          loading={reviewLoading}
          error={reviewError}
          partialError={reviewPartialError}
        />
      ) : null}
      {reviewer && (tab === "waiting" || tab === "live") ? (
        <ReviewerQueueList
          guildId={guildId}
          scope={tab}
          runs={(list.data?.runs ?? []).map((run) => asQueueRow(run))}
          money={money}
          empty={queueEmpty}
          loading={list.loading}
          error={list.error}
        />
      ) : null}
      {tab === "history" ? (
        <>
          <label className="cargo-field">
            <span>Search history</span>
            <input
              value={historyQuery}
              onChange={(event) => {
                setHistoryQuery(event.target.value);
                setHistoryOffset(0);
              }}
              placeholder="Vessel, player or run ID"
            />
          </label>
          <div className="cargo-pair">
            <label className="cargo-field">
              <span>Status</span>
              <select
                value={historyStatus}
                onChange={(event) => {
                  setHistoryStatus(event.target.value);
                  setHistoryOffset(0);
                }}
              >
                <option value="">All</option>
                <option value="paid">Paid</option>
                <option value="denied">Denied</option>
                <option value="loss_recorded">Loss recorded</option>
                <option value="cancelled">Cancelled</option>
                <option value="reversed">Reversed</option>
              </select>
            </label>
            <label className="cargo-field">
              <span>Month</span>
              <input
                type="month"
                value={historyPeriod}
                onChange={(event) => {
                  setHistoryPeriod(event.target.value);
                  setHistoryOffset(0);
                }}
              />
            </label>
          </div>
          <p className="muted">
            {voyageCountLabel(historyTotal)} · {money.money(historyPaid)} paid
          </p>
          {reviewer || admin ? (
            <ReviewerQueueList
              guildId={guildId}
              scope="history"
              runs={history.map((run) => asQueueRow(run))}
              money={money}
              empty="No completed voyages."
              loading={list.loading}
              error={list.error}
            />
          ) : (
            <RunRows guildId={guildId} runs={history as CargoPlayerRun[]} money={money} />
          )}
          {(reviewer || admin) && historyTotal > HISTORY_PAGE ? (
            <div className="cargo-queue-pages">
              <button className="pill ghost" type="button" disabled={historyOffset <= 0} onClick={() => setHistoryOffset(Math.max(0, historyOffset - HISTORY_PAGE))}>
                Previous
              </button>
              <button
                className="pill ghost"
                type="button"
                disabled={historyOffset + HISTORY_PAGE >= historyTotal}
                onClick={() => setHistoryOffset(historyOffset + HISTORY_PAGE)}
              >
                Next
              </button>
            </div>
          ) : null}
        </>
      ) : null}
      <StartDialog
        guildId={guildId}
        open={startOpen}
        onClose={() => {
          setStartOpen(false);
          if (start) navigate(`/app/${guildId}/cargo`);
        }}
      />
    </section>
  );
}

function RunRows({
  guildId,
  runs,
  money,
  reviewer = false,
}: {
  guildId: string;
  runs: Array<CargoPlayerRun | CargoReviewerRun>;
  money: ReturnType<typeof useMoney>;
  reviewer?: boolean;
}) {
  if (runs.length === 0) return <p className="muted">No voyages here.</p>;
  return (
    <div>
      {runs.map((run) => {
        const paid = run.state === "paid" && run.estimate != null;
        return (
          <Link className="cargo-run" key={run.id} to={`/app/${guildId}/cargo/${run.id}`}>
            <div>
              <strong>
                {run.fromPort} → {run.toPort}
              </strong>
              <div className="muted">
                {reviewer && "ownerUserId" in run && run.ownerUserId ? (
                  <>
                    <MemberIdentity
                      guildId={guildId}
                      interactive={false}
                      person={memberIdentityFrom({
                        userId: run.ownerUserId,
                        name: run.ownerName,
                        username: run.ownerUsername,
                        avatar: run.ownerAvatar,
                        guildAvatar: run.ownerGuildAvatar,
                      })}
                    />
                    {" · "}
                  </>
                ) : reviewer && "ownerName" in run ? (
                  `${run.ownerName} · `
                ) : null}
                {run.vesselName} · {shortDate(run.startedAt)} · {cargoSummary(run)}
              </div>
            </div>
            {paid ? (
              <span className="cargo-pay gain">{money.signed(run.estimate ?? 0)}</span>
            ) : (
              <span className={`cargo-status ${statusClass(run.state)}`}>
                {reviewer && "queue" in run && run.queue === "flagged" ? "Flagged" : stateLabel(run.state)}
              </span>
            )}
          </Link>
        );
      })}
    </div>
  );
}

export function CargoStart() {
  return <CargoHome start />;
}

function StartDialog({ guildId, open, onClose }: { guildId: string; open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const ports = useGet<{ ports: Port[] }>(open && isGuildId(guildId) ? `/api/guilds/${guildId}/cargo/ports` : null);
  const vessels = useGet<{ vessels: Vessel[] }>(open && isGuildId(guildId) ? `/api/guilds/${guildId}/cargo/vessels` : null);
  const [memberQuery, setMemberQuery] = useState("");
  const debouncedMemberQuery = useDebouncedValue(memberQuery, MEMBER_SEARCH_DEBOUNCE_MS);
  const memberSearch = memberSearchQuery(debouncedMemberQuery);
  const members = useGet<{ members: Member[]; notice?: string | null }>(
    open && isGuildId(guildId) && memberSearch.query
      ? `/api/guilds/${guildId}/cargo/members?query=${encodeURIComponent(memberSearch.query)}`
      : null,
  );
  const ready = useGet<{ voiceChannel: string | null; streaming: boolean | null }>(open && isGuildId(guildId) ? `/api/guilds/${guildId}/cargo/ready` : null);
  const me = useGet<{ user: { id: string; globalName: string | null; username: string } }>(open ? "/api/me" : null);
  const [vesselChoice, setVesselChoice] = useState<string | null>(null);
  const [vesselName, setVessel] = useState("");
  const [fromPortId, setFrom] = useState("");
  const [toPortId, setTo] = useState("");
  const [propulsion, setPropulsion] = useState<"diesel" | "steam" | "sail">("steam");
  const [registrationStatus, setRegistrationStatus] = useState<"registered" | "pending" | "unregistered">("registered");
  const [auxiliaryEngine, setAuxiliaryEngine] = useState(false);
  const [navigationAids, setNavigationAids] = useState(false);
  const [customCar, setCustomCar] = useState(false);
  const [cargo, setCargo] = useState<string[]>(["coal"]);
  const [streamerUserId, setStreamer] = useState("");
  const [declared, setDeclared] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const activePorts = (ports.data?.ports ?? []).filter((port) => port.active);
  const vesselsReady = !vessels.loading;
  const portsReady = !ports.loading;
  const formReady = vesselsReady && portsReady;
  const saved = vesselsReady ? (vessels.data?.vessels ?? []).filter((vessel) => !vessel.archived) : [];
  const selectedVesselId = vesselChoice ?? saved[0]?.id ?? "";
  const selectedSaved = saved.find((vessel) => vessel.id === selectedVesselId);
  const selfName = me.data?.user.globalName || me.data?.user.username || "Me";
  const startEvidence = requiredPhotoCategories(cargo as CargoType[], customCar && cargo.includes("car"));
  useEffect(() => {
    if (!open) setVesselChoice(null);
  }, [open]);
  return (
    <Modal open={open} title="Start cargo run" onClose={onClose} className="cargo-start">
      <form
        className="modal-form"
        data-ready={formReady ? "true" : "false"}
        aria-busy={!formReady}
        onSubmit={(event) => {
          event.preventDefault();
          if (!formReady) return;
          if (cargo.length === 0) {
            setError("Choose at least one cargo type.");
            return;
          }
          if (!declared) {
            setError("Confirm the voyage settings.");
            return;
          }
          const selected = selectedSaved;
          void apiSend<{ run: { id: string } }>(`/api/guilds/${guildId}/cargo/runs`, "POST", {
            requestId: cargoRequestId(),
            vesselId: selected?.id,
            vesselName: selected ? undefined : vesselName,
            propulsion: selected ? undefined : propulsion,
            registrationStatus,
            auxiliaryEngine,
            navigationAids,
            customCar,
            fromPortId,
            toPortId,
            cargo,
            streamerUserId: streamerUserId || me.data?.user.id || null,
            streamLink: null,
          })
            .then((result) => navigate(`/app/${guildId}/cargo/${result.run.id}`))
            .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "Could not start."));
        }}
      >
        {!vesselsReady ? <p className="muted">Loading vessels.</p> : null}
        {vesselsReady && saved.length > 0 ? (
          <label className="cargo-field">
            <span>Vessel</span>
            <select
              value={selectedVesselId}
              onChange={(event) => {
                const next = event.target.value;
                setVesselChoice(next);
                const vessel = saved.find((item) => item.id === next);
                if (vessel) {
                  setVessel(vessel.name);
                  setPropulsion(vessel.propulsion);
                }
              }}
            >
              <option value="">New vessel</option>
              {saved.map((vessel) => (
                <option key={vessel.id} value={vessel.id}>
                  {vessel.name} · {propulsionLabel(vessel.propulsion)}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {vesselsReady && !selectedSaved ? (
          <>
            <label className="cargo-field">
              <span>Ship name</span>
              <input value={vesselName} onChange={(event) => setVessel(event.target.value)} required />
            </label>
            <label className="cargo-field">
              <span>Propulsion</span>
              <select value={propulsion} onChange={(event) => setPropulsion(event.target.value as "diesel" | "steam" | "sail")}>
                <option value="diesel">Diesel</option>
                <option value="steam">Steam</option>
                <option value="sail">Sail</option>
              </select>
            </label>
            <label className="cargo-field">
              <span>Registration</span>
              <select value={registrationStatus} onChange={(event) => setRegistrationStatus(event.target.value as typeof registrationStatus)}>
                <option value="registered">Registered</option>
                <option value="pending">Pending</option>
                <option value="unregistered">Unregistered</option>
              </select>
            </label>
            <label className="cargo-field">
              <input type="checkbox" checked={auxiliaryEngine} onChange={(event) => setAuxiliaryEngine(event.target.checked)} />
              <span>Auxiliary engine</span>
            </label>
            <label className="cargo-field">
              <input type="checkbox" checked={navigationAids} onChange={(event) => setNavigationAids(event.target.checked)} />
              <span>Radio direction finding or inertial navigation</span>
            </label>
          </>
        ) : null}
        {cargo.includes("car") ? (
          <label className="cargo-field">
            <input type="checkbox" checked={customCar} onChange={(event) => setCustomCar(event.target.checked)} />
            <span>Custom car</span>
          </label>
        ) : null}
        <div className="cargo-pair">
          <label className="cargo-field">
            <span>Departure</span>
            <select value={fromPortId} onChange={(event) => setFrom(event.target.value)} required>
              <option value="">Choose a port</option>
              {activePorts.map((port) => (
                <option key={port.id} value={port.id}>
                  {port.name}
                </option>
              ))}
            </select>
          </label>
          <label className="cargo-field">
            <span>Destination</span>
            <select value={toPortId} onChange={(event) => setTo(event.target.value)} required>
              <option value="">Choose a port</option>
              {activePorts.map((port) => (
                <option key={port.id} value={port.id}>
                  {port.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="cargo-field">
          <span>Cargo</span>
          <div className="cargo-chips">
            {CARGO_TYPES.map(([value, label]) => (
              <button
                key={value}
                type="button"
                className="cargo-chip"
                aria-pressed={cargo.includes(value)}
                onClick={() => setCargo((current) => (current.includes(value) ? current.filter((item) => item !== value) : [...current, value]))}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        {startEvidence.length > 0 ? (
          <details className="cargo-evidence-preview">
            <summary>
              {startEvidence.length} required photo {startEvidence.length === 1 ? "type" : "types"}
            </summary>
            <ul>
              {startEvidence.map((category) => (
                <li key={category}>{photoCategoryLabel(category)}</li>
              ))}
            </ul>
          </details>
        ) : null}
        <SearchSelect
          guildId={guildId}
          label="Streaming the voyage"
          value={streamerUserId || me.data?.user.id || ""}
          options={[{ id: me.data?.user.id ?? "me", name: `Me · ${selfName}` }, ...(members.data?.members ?? []).filter((member) => member.id !== me.data?.user.id)]}
          onChange={(id) => setStreamer(id === me.data?.user.id ? "" : id)}
          onQueryChange={setMemberQuery}
          placeholder="Search members"
          empty={`Me · ${selfName}`}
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
        <div className="cargo-ready">
          <span>Voice channel</span>
          <span className={ready.data?.voiceChannel ? "ok" : "muted"}>{ready.data?.voiceChannel ?? "Not in voice"}</span>
        </div>
        <div className="cargo-ready">
          <span>Livestream</span>
          <span className={ready.data?.streaming ? "ok" : "muted"}>{ready.data?.streaming ? "Detected" : ready.data?.streaming === false ? "Not detected" : "Checked in Discord"}</span>
        </div>
        <label className="field check cargo-declare">
          <input type="checkbox" checked={declared} onChange={(event) => setDeclared(event.target.checked)} />
          <span>Seed 8066, component mods off, multiplayer hosted by me.</span>
        </label>
        {error ? <p className="loss">{error}</p> : null}
        <div className="modal-actions">
          <button className="pill ghost" type="button" onClick={onClose}>
            Back
          </button>
          <button className="pill" type="submit" disabled={!formReady}>
            Start & announce
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function CargoRunPage() {
  const { guildId = "", runId = "" } = useParams();
  return <CargoRunDetail guildId={guildId} runId={runId} />;
}

function CargoRunDetail({ guildId, runId }: { guildId: string; runId: string }) {
  const detail = useGet<{ view: "player" | "reviewer" | "admin"; run: CargoPlayerRun | CargoReviewerRun }>(
    isGuildId(guildId) ? `/api/guilds/${guildId}/cargo/runs/${runId}` : null,
    2000,
  );
  const me = useGet<CargoMe>(isGuildId(guildId) ? `/api/guilds/${guildId}/cargo/me` : null);
  const money = useMoney(me.data);
  const run = detail.data?.run;
  const reviewer = detail.data?.view === "reviewer";
  const [uploading, setUploading] = useState(0);
  const [consent, setConsent] = useState(false);
  const [photo, setPhoto] = useState<string | null>(null);
  usePageFault(Boolean(detail.error), () => detail.reload());
  if (!run) return <p className="muted">Loading</p>;
  const calculator = calculatorPhoto(run);
  const shown = run.evidence.find((item) => item.id === photo) ?? calculator ?? run.evidence[0];
  const finishing = run.state === "ended" && !reviewer;
  const admin = detail.data?.view === "admin";
  const player = detail.data?.view === "player";
  if (reviewer) {
    return (
      <ReviewerVoyage
        guildId={guildId}
        run={run as CargoReviewerRun}
        money={money}
        canReverse={Boolean(me.data?.capabilities?.owner || me.data?.capabilities?.administrator)}
        onReload={() => detail.reload()}
      />
    );
  }
  if (player) {
    return (
      <VoyageRun
        guildId={guildId}
        run={run}
        me={me.data}
        cargoLabel={cargoLabel}
        money={money.money}
        onReload={() => detail.reload()}
        onConsentSaved={() => me.reload()}
        finish={
          finishing ? (
            <FinishForm guildId={guildId} run={run} uploading={uploading} money={money} onDone={() => detail.reload()} />
          ) : null
        }
        extra={run.openRequest?.status === "open" ? <ReplyBox guildId={guildId} run={run} onDone={() => detail.reload()} /> : null}
      />
    );
  }
  return (
    <section className="cargo-page">
      <p>
        <Link to={`/app/${guildId}/cargo`}>Cargo runs</Link>
      </p>
      <div className="cargo-head">
        <div>
          <p className="cargo-earn">
            #{run.number} · {run.vesselName}
            {run.propulsion ? ` · ${propulsionLabel(run.propulsion)}` : ""}
          </p>
          <RouteStops run={run} />
        </div>
        <span className={`cargo-status ${statusClass(run.state)}`}>
          {reviewer && (run as CargoReviewerRun).queue === "flagged" ? "Payment on hold" : stateLabel(run.state)}
        </span>
      </div>
      {finishing ? (
        <div className="cargo-split">
          <div>
            <h2>Voyage evidence</h2>
            {shown ? <CargoImage guildId={guildId} runId={run.id} evidenceId={shown.id} /> : run.photosRemoved ? <p>Photos removed.</p> : <p className="muted">No photos yet.</p>}
            <div className="cargo-thumbs">
              {run.evidence.map((item) => (
                <button key={item.id} type="button" onClick={() => setPhoto(item.id)} aria-label={item.category.replaceAll("_", " ")}>
                  <CargoImage guildId={guildId} runId={run.id} evidenceId={item.id} thumb current={shown?.id === item.id} />
                </button>
              ))}
            </div>
            <EvidenceList run={run} />
            {run.state === "ended" || run.openRequest?.status === "open" ? (
              <PhotoAdder
                guildId={guildId}
                runId={run.id}
                consentAvailable={Boolean(me.data?.consent.readingAvailable)}
                consent={confirmedConsent(me.data?.consent, consent)}
                onConsent={setConsent}
                lines={run.lines.map((line) => line.type)}
                uncertainFields={run.uncertainFields ?? []}
                onConsentSaved={() => me.reload()}
                onBusy={setUploading}
                onDone={() => detail.reload()}
              />
            ) : null}
          </div>
          <div>
            <div className="cargo-actions">
              <button className="pill" type="button" onClick={() => void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/resume`, "POST", { requestId: cargoRequestId(), expectedEditVersion: run.editVersion }).then(() => detail.reload())}>
                Resume
              </button>
            </div>
            <FinishForm guildId={guildId} run={run} uploading={uploading} money={money} onDone={() => detail.reload()} />
            <PlayerMore guildId={guildId} run={run} onDone={() => detail.reload()} />
          </div>
        </div>
      ) : (
        <>
          <div className="cargo-metrics">
            <div>
              <span>Cargo</span>
              <strong>{cargoSummary(run)}</strong>
            </div>
            <div>
              <span>Propulsion</span>
              <strong>{propulsionLabel(run.propulsion) || "—"}</strong>
            </div>
            <div>
              <span>Travelled</span>
              <strong>{km(run.travelledMetres)}</strong>
            </div>
            <div>
              <span>Started</span>
              <strong>{shortDate(run.startedAt)}</strong>
            </div>
          </div>
          {run.liveAttendance && (run.state === "active" || run.state === "paused") ? (
            <div className="cargo-ready">
              <span>Voice</span>
              <span>{run.liveAttendance.voice === "present" ? run.liveAttendance.channelName ?? "In voice" : run.liveAttendance.voice === "absent" ? "Not in voice" : "Unknown"}</span>
            </div>
          ) : null}
          {run.liveAttendance && (run.state === "active" || run.state === "paused") ? (
            <div className="cargo-ready">
              <span>Livestream</span>
              <span>{run.liveAttendance.stream === "present" ? "Detected" : run.liveAttendance.stream === "absent" ? "Not detected" : "Unknown"}</span>
            </div>
          ) : null}
          {run.state === "active" && !reviewer ? (
            <div className="cargo-actions">
              <button className="pill" type="button" onClick={() => void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/finish`, "POST", { requestId: cargoRequestId(), expectedEditVersion: run.editVersion }).then(() => detail.reload())}>
                Finish run
              </button>
              <button className="pill ghost" type="button" onClick={() => void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/pause`, "POST", { requestId: cargoRequestId(), expectedEditVersion: run.editVersion }).then(() => detail.reload())}>
                Pause
              </button>
            </div>
          ) : null}
          {run.state === "paused" && !reviewer ? (
            <div className="cargo-actions">
              <button className="pill" type="button" onClick={() => void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/resume`, "POST", { requestId: cargoRequestId(), expectedEditVersion: run.editVersion }).then(() => detail.reload())}>
                Resume
              </button>
              <button className="pill ghost" type="button" onClick={() => void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/finish`, "POST", { requestId: cargoRequestId(), expectedEditVersion: run.editVersion }).then(() => detail.reload())}>
                Finish run
              </button>
            </div>
          ) : null}
          {run.state === "ended" && !reviewer ? (
            <div className="cargo-actions">
              <button className="pill" type="button" onClick={() => void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/resume`, "POST", { requestId: cargoRequestId(), expectedEditVersion: run.editVersion }).then(() => detail.reload())}>
                Resume
              </button>
            </div>
          ) : null}
          {shown ? <CargoImage guildId={guildId} runId={run.id} evidenceId={shown.id} /> : null}
          {!reviewer && shown && (run.state === "active" || run.state === "paused" || run.state === "ended") ? (
            <button className="pill ghost" type="button" onClick={() => void apiDelete(`/api/guilds/${guildId}/cargo/runs/${run.id}/evidence/${shown.id}`).then(() => detail.reload())}>
              Remove photo
            </button>
          ) : null}
          <EvidenceList run={run} />
          {!reviewer && (run.state === "active" || run.state === "paused" || run.openRequest?.status === "open") ? (
            <PhotoAdder
              guildId={guildId}
              runId={run.id}
              consentAvailable={Boolean(me.data?.consent.readingAvailable)}
              consent={confirmedConsent(me.data?.consent, consent)}
              onConsent={setConsent}
              lines={run.lines.map((line) => line.type)}
              uncertainFields={run.uncertainFields ?? []}
              onConsentSaved={() => me.reload()}
              onBusy={setUploading}
              onDone={() => detail.reload()}
            />
          ) : null}
          {!reviewer && (run.state === "active" || run.state === "paused" || run.state === "ended") ? <PlayerMore guildId={guildId} run={run} onDone={() => detail.reload()} /> : null}
          {run.openRequest?.status === "open" && !reviewer ? <ReplyBox guildId={guildId} run={run} onDone={() => detail.reload()} /> : null}
          {run.state === "submitted" && !reviewer ? (
            <div className="cargo-section">
              {run.lines.map((line) => (
                <div className="cargo-kv" key={line.type}>
                  <span>{cargoLabel(line.type)} delivered</span>
                  <span>{cargoAmount(line.type, line.delivered)}</span>
                </div>
              ))}
              {(run.uncertainFields ?? []).length > 0 ? <p>Check this.</p> : null}
              {run.estimate !== null ? (
                <div className="cargo-estimate">
                  <span>Estimated payout</span>
                  <strong>{money.money(run.estimate)}</strong>
                </div>
              ) : null}
            </div>
          ) : null}
          {run.state === "paid" && !reviewer && run.estimate !== null ? (
            <div className="cargo-estimate">
              <span>Paid</span>
              <strong className="gain">{money.money(run.estimate)}</strong>
            </div>
          ) : null}
        </>
      )}
      {admin ? <AdminHistory guildId={guildId} run={run as CargoReviewerRun} money={money} onDone={() => detail.reload()} /> : null}
    </section>
  );
}

function calculatorPhoto(run: CargoPlayerRun | CargoReviewerRun | undefined) {
  if (!run) return undefined;
  if (run.calculatorEvidenceId) return run.evidence.find((item) => item.id === run.calculatorEvidenceId);
  return [...run.evidence]
    .reverse()
    .find((item) => item.category === "distance_calculator" && !item.reviewerOnly);
}

function EvidenceList({ run }: { run: CargoPlayerRun }) {
  const counts = new Map<string, number>();
  for (const item of run.evidence) counts.set(item.category, (counts.get(item.category) ?? 0) + 1);
  return (
    <div className="cargo-section">
      {requiredCategories(run).map((category) => {
        const count = counts.get(category) ?? 0;
        const label = PHOTO_CATEGORIES.find(([value]) => value === category)?.[1] ?? category.replaceAll("_", " ");
        return (
          <div className="cargo-kv" key={category}>
            <span>{label}</span>
            <span className={count > 0 ? "gain" : "muted"}>{count > 0 ? (count === 1 ? "Added" : `${count} photos`) : "Needed"}</span>
          </div>
        );
      })}
    </div>
  );
}

function CargoImage({
  guildId,
  runId,
  evidenceId,
  thumb = false,
  current = false,
  onReady,
}: {
  guildId: string;
  runId: string;
  evidenceId: string;
  thumb?: boolean;
  current?: boolean;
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
      className={thumb ? "cargo-thumb" : "cargo-photo"}
      src={src}
      alt=""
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

const DASHBOARD_PHOTO_MAX_BYTES = 25 * 1024 * 1024;
const DASHBOARD_PHOTO_MAX_PIXELS = 40_000_000;
const DASHBOARD_UPLOAD_MAX_BYTES = 4_100_000;

async function shrinkIfNeeded(file: File): Promise<Blob> {
  if (file.size > DASHBOARD_PHOTO_MAX_BYTES) {
    throw new Error("That photo is too large to process. Keep it under 25 MB.");
  }
  if (file.size <= 4_000_000) return file;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("That photo could not be resized in the browser. Send a PNG or JPEG, or upload a smaller HEIC.");
  }
  try {
    if (bitmap.width * bitmap.height > DASHBOARD_PHOTO_MAX_PIXELS) {
      throw new Error("That photo is too large to process. Keep it under 40 megapixels.");
    }
    let scale = 1;
    let quality = 0.92;
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d");
      context?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
      if (blob && blob.size <= 4_000_000) return blob;
      if (quality > 0.6) quality -= 0.08;
      else scale *= 0.85;
    }
    throw new Error("That photo is too large to upload from the Dashboard. Try a smaller copy.");
  } finally {
    bitmap.close();
  }
}

function PhotoAdder({
  guildId,
  runId,
  consentAvailable,
  consent,
  onConsent,
  onConsentSaved,
  lines,
  uncertainFields,
  onBusy,
  onDone,
}: {
  guildId: string;
  runId: string;
  consentAvailable: boolean;
  consent: boolean;
  onConsent: (value: boolean) => void;
  onConsentSaved: () => void;
  lines: string[];
  uncertainFields: string[];
  onBusy: (count: number) => void;
  onDone: () => void;
}) {
  const [category, setCategory] = useState("distance_calculator");
  const gauges = lines.filter((line) => line === "coal" || line === "oil");
  const [cargoType, setCargoType] = useState(gauges[0] ?? "");
  const [dragging, setDragging] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const upload = (files: File[]) => {
    setUploadError(null);
    void runBoundedUploads(
      files,
      2,
      async (file, requestId) => {
        const body = await shrinkIfNeeded(file);
        if (body.size > DASHBOARD_UPLOAD_MAX_BYTES) throw new Error("That photo is too large to upload from the Dashboard. Try a smaller copy.");
        const gauge = category === "cargo_amount" && cargoType ? `&cargoType=${cargoType}` : "";
        await apiUpload(`/api/guilds/${guildId}/cargo/runs/${runId}/evidence?category=${category}&requestId=${requestId}${gauge}${body === file ? "" : "&resized=1"}`, body);
      },
      onBusy,
    )
      .then(() => onDone())
      .catch((error: unknown) => {
        setUploadError(error instanceof Error ? error.message : "That photo could not be added.");
        onDone();
      });
  };
  return (
    <div className="cargo-section">
      {uncertainFields.length > 0 ? <p>Check this.</p> : null}
      {uploadError ? <p className="muted">{uploadError}</p> : null}
      {consentAvailable ? (
        <label className="field check">
          <input
            type="checkbox"
            checked={consent}
            onChange={(event) => {
              const next = event.target.checked;
              onConsent(next);
              const request = next ? apiSend(`/api/guilds/${guildId}/cargo/consent`, "POST", {}) : apiDelete(`/api/guilds/${guildId}/cargo/consent`);
              void request.then(() => onConsentSaved()).catch(() => onConsentSaved());
            }}
          />
          <span>
            Fill in values automatically. Sends calculator and gauge screenshots, including anything visible in them, to OpenAI. I'm 18 or have a parent or guardian's permission.{" "}
            <a href="/privacy">Privacy</a>
          </span>
        </label>
      ) : null}
      <label className="cargo-field">
        <span>Photo type</span>
        <select value={category} onChange={(event) => setCategory(event.target.value)}>
          {PHOTO_CATEGORIES.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {category === "cargo_amount" && gauges.length > 1 ? (
        <label className="cargo-field">
          <span>Cargo line</span>
          <select value={cargoType} onChange={(event) => setCargoType(event.target.value)}>
            {gauges.map((line) => (
              <option key={line} value={line}>
                {cargoLabel(line)}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <label
        className="cargo-drop"
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          upload([...event.dataTransfer.files]);
        }}
      >
        <strong>{dragging ? "Drop photos" : "Add voyage photos"}</strong>
        <span className="muted">PNG, JPEG or WebP</span>
        <input
          type="file"
          accept="image/*"
          multiple
          onChange={(event) => {
            upload([...(event.target.files ?? [])]);
          }}
        />
      </label>
    </div>
  );
}

function FinishForm({
  guildId,
  run,
  uploading,
  money,
  onDone,
}: {
  guildId: string;
  run: CargoPlayerRun;
  uploading: number;
  money: ReturnType<typeof useMoney>;
  onDone: () => void;
}) {
  const [delivered, setDelivered] = useState<Record<string, string>>(Object.fromEntries(run.lines.map((line) => [line.type, line.delivered != null ? String(line.delivered) : ""])));
  const [loaded, setLoaded] = useState<Record<string, string>>(Object.fromEntries(run.lines.map((line) => [line.type, line.loaded != null ? String(line.loaded) : ""])));
  const baseline = useRef(initialDraftState(run));
  const pinnedEditVersion = useRef(run.editVersion);
  const [lostCargo, setLostCargo] = useState(baseline.current.lostCargo);
  const [declarations, setDeclarations] = useState<string[]>(run.declarations ?? []);
  const [travelled, setTravelled] = useState(baseline.current.travelled);
  const [speed, setSpeed] = useState(baseline.current.speed);
  const [savedEditVersion, setSavedEditVersion] = useState(run.editVersion);
  const [assistMostOfTrip, setAssistMostOfTrip] = useState(Boolean(run.assistMostOfTrip));
  const [assistPropulsion, setAssistPropulsion] = useState<"diesel" | "steam" | "sail">(run.assistPropulsion ?? "steam");
  const [assistAuxiliaryEngine, setAssistAuxiliaryEngine] = useState(Boolean(run.assistAuxiliaryEngine));
  const form = { travelled, speed, delivered, loaded, lostCargo, declarations };
  const saveDraft = () => {
    try {
      const payload = buildDraftPayload({ run, form, pinnedEditVersion: pinnedEditVersion.current, baseline: baseline.current });
      return apiSend<{ editVersion: number }>(`/api/guilds/${guildId}/cargo/runs/${run.id}/draft`, "PATCH", {
        requestId: cargoRequestId(),
        ...payload,
        assistMostOfTrip: assistMostOfTrip,
        assistPropulsion: assistMostOfTrip ? assistPropulsion : null,
        assistAuxiliaryEngine: assistAuxiliaryEngine,
      }).then((saved) => {
        pinnedEditVersion.current = saved.editVersion;
        setSavedEditVersion(saved.editVersion);
        baseline.current = { ...form };
        return saved;
      });
    } catch (caught) {
      return Promise.reject(caught);
    }
  };
  const visibleEstimate = previewEstimate({
    lines: run.lines.map((line) => ({
      type: line.type,
      loaded: lostCargo ? Number(loaded[line.type] || line.loaded) : Number(delivered[line.type] || line.delivered),
      delivered: delivered[line.type] === "" ? line.delivered : Number(delivered[line.type]),
      lost: line.lost,
    })),
    travelled,
    speed,
    propulsion: run.propulsion,
    auxiliaryEngine: run.auxiliaryEngine,
    navigationAids: run.navigationAids,
    assistMostOfTrip: run.assistMostOfTrip,
    assistPropulsion: run.assistPropulsion,
    assistAuxiliaryEngine: run.assistAuxiliaryEngine,
  });
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void saveDraft().then((saved) =>
          apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/submit`, "POST", {
            requestId: cargoRequestId(),
            expectedEditVersion: nextSubmitEditVersion(savedEditVersion, saved.editVersion),
            statement: "",
            declarations,
          }).then(() => onDone()),
        );
      }}
    >
      <h2>Confirm details</h2>
      <p className="muted">
        {run.vesselName}
        {run.propulsion ? ` · ${propulsionLabel(run.propulsion)}` : ""}
      </p>
      {run.lines.map((line) => (
        <label className="cargo-field" key={line.type}>
          <span>{cargoLabel(line.type)} delivered</span>
          <CargoNumberInput
            field="delivered"
            unit={cargoQuantityUnit(line.type)}
            value={delivered[line.type] ?? ""}
            onValueChange={(value) => setDelivered((current) => ({ ...current, [line.type]: value }))}
          />
        </label>
      ))}
      {lostCargo
        ? run.lines.map((line) => (
            <label className="cargo-field" key={`${line.type}-loaded`}>
              <span>{cargoLabel(line.type)} loaded</span>
              <CargoNumberInput
                field="loaded"
                unit={cargoQuantityUnit(line.type)}
                value={loaded[line.type] ?? ""}
                onValueChange={(value) => setLoaded((current) => ({ ...current, [line.type]: value }))}
              />
            </label>
          ))
        : null}
      {lostCargo ? null : (
        <p>
          <button className="linkish" type="button" onClick={() => setLostCargo(true)}>
            Some cargo was lost
          </button>
        </p>
      )}
      <label className="cargo-field">
        <input type="checkbox" checked={assistMostOfTrip} onChange={(event) => setAssistMostOfTrip(event.target.checked)} />
        <span>Assist ship used for most of the trip</span>
      </label>
      {assistMostOfTrip ? (
        <>
          <label className="cargo-field">
            <span>Assist ship propulsion</span>
            <select value={assistPropulsion} onChange={(event) => setAssistPropulsion(event.target.value as typeof assistPropulsion)}>
              <option value="diesel">Diesel</option>
              <option value="steam">Steam</option>
              <option value="sail">Sail</option>
            </select>
          </label>
          <label className="cargo-field">
            <input type="checkbox" checked={assistAuxiliaryEngine} onChange={(event) => setAssistAuxiliaryEngine(event.target.checked)} />
            <span>Assist ship auxiliary engine</span>
          </label>
        </>
      ) : null}
      <label className="cargo-field">
        <span>Travelled km</span>
        <CargoNumberInput field="travelled" value={travelled} onValueChange={setTravelled} />
      </label>
      <label className="cargo-field">
        <span>Maximum speed kn</span>
        <CargoNumberInput field="speed" value={speed} onValueChange={setSpeed} />
      </label>
      <details className="cargo-section">
        <summary>Something to declare</summary>
        {[...CARGO_RULE_BY_ID.values()]
          .filter((rule) => rule.class === "blocking" || rule.class === "adjusting" || rule.class === "discretionary")
          .map((rule) => (
            <label className="field check" key={rule.id}>
              <input
                type="checkbox"
                checked={declarations.includes(rule.id)}
                onChange={(event) => setDeclarations((current) => (event.target.checked ? [...current, rule.id] : current.filter((id) => id !== rule.id)))}
              />
              <span>{rule.label}</span>
            </label>
          ))}
      </details>
      {(run.uncertainFields ?? []).length > 0 ? <p>Check this.</p> : null}
      {visibleEstimate !== null || run.estimate !== null ? (
        <div className="cargo-estimate">
          <span>Estimated payout</span>
          <strong>{money.money(visibleEstimate ?? run.estimate ?? 0)}</strong>
        </div>
      ) : null}
      <div className="cargo-actions">
        <button className="pill ghost" type="button" onClick={() => void saveDraft().then(() => onDone())}>
          Save draft
        </button>
        <button className="pill ghost" type="button" onClick={() => void saveDraft().then(() => onDone())}>
          Update estimate
        </button>
        <button className="pill" type="submit" disabled={uploading > 0}>
          Submit
        </button>
      </div>
    </form>
  );
}

function PlayerMore({ guildId, run, onDone }: { guildId: string; run: CargoPlayerRun; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [neverLeft, setNeverLeft] = useState(false);
  const [outcome, setOutcome] = useState<"sunk" | "abandoned" | "cargo_lost">("sunk");
  const [memberQuery, setMemberQuery] = useState("");
  const debouncedMemberQuery = useDebouncedValue(memberQuery, MEMBER_SEARCH_DEBOUNCE_MS);
  const memberSearch = memberSearchQuery(debouncedMemberQuery);
  const members = useGet<{ members: Member[]; notice?: string | null }>(
    memberSearch.query ? `/api/guilds/${guildId}/cargo/members?query=${encodeURIComponent(memberSearch.query)}` : null,
  );
  const [streamer, setStreamer] = useState("");
  const [streamLink, setStreamLink] = useState("");
  return (
    <details className="cargo-section">
      <summary>More</summary>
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
      <label className="cargo-field">
        <span>External stream link</span>
        <input value={streamLink} onChange={(event) => setStreamLink(event.target.value)} />
      </label>
      <button
        className="pill ghost"
        type="button"
        onClick={() =>
          void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/streamer`, "POST", {
            requestId: cargoRequestId(),
            expectedEditVersion: run.editVersion,
            streamerUserId: streamLink.trim() ? null : streamer || null,
            streamLink: streamLink.trim() || null,
          }).then(() => onDone())
        }
      >
        Change streamer
      </button>
      <label className="cargo-field">
        <span>Loss outcome</span>
        <select value={outcome} onChange={(event) => setOutcome(event.target.value as typeof outcome)}>
          <option value="sunk">Sank</option>
          <option value="abandoned">Abandoned</option>
          <option value="cargo_lost">All cargo lost</option>
        </select>
      </label>
      <label className="cargo-field">
        <span>Reason</span>
        <input value={reason} onChange={(event) => setReason(event.target.value)} />
      </label>
      <label className="cargo-field">
        <input type="checkbox" checked={neverLeft} onChange={(event) => setNeverLeft(event.target.checked)} />
        <span>The ship never left port and no cargo was lost.</span>
      </label>
      <div className="cargo-actions">
        <button
          className="pill ghost"
          type="button"
          onClick={() =>
            void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/loss`, "POST", {
              requestId: cargoRequestId(),
              expectedEditVersion: run.editVersion,
              outcome,
            }).then(() => onDone())
          }
        >
          Report loss
        </button>
        <button
          className="pill ghost"
          type="button"
          disabled={!reason.trim() || !neverLeft}
          onClick={() =>
            void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/cancel`, "POST", {
              requestId: cargoRequestId(),
              expectedEditVersion: run.editVersion,
              reason: reason.trim(),
              statement: "The ship never left port and no cargo was lost.",
            }).then(() => onDone())
          }
        >
          Cancel
        </button>
      </div>
    </details>
  );
}

function ReplyBox({ guildId, run, onDone }: { guildId: string; run: CargoPlayerRun; onDone: () => void }) {
  const [message, setMessage] = useState("");
  if (run.openRequest?.status !== "open") return null;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/evidence-requests/${run.openRequest?.id}/reply`, "POST", {
          requestId: cargoRequestId(),
          message,
        }).then(() => onDone());
      }}
    >
      <p>{run.openRequest.question}</p>
      <label className="cargo-field">
        <span>Reply</span>
        <input value={message} onChange={(event) => setMessage(event.target.value)} />
      </label>
      <button className="pill" type="submit">
        Send reply
      </button>
    </form>
  );
}

function HistoryDetails({ guildId, run }: { guildId: string; run: CargoReviewerRun }) {
  const events = run.events ?? [];
  const readings = run.readings ?? [];
  if (events.length === 0 && readings.length === 0 && run.messages.length === 0) return null;
  return (
    <details className="cargo-section">
      <summary>History</summary>
      {events.map((event) => (
        <div className="cargo-kv" key={`${event.createdAt}-${event.action}`}>
          <span>
            {event.action}
            {typeof event.details.reason === "string" ? ` · ${event.details.reason}` : ""}
            {typeof event.details.text === "string" ? ` · ${event.details.text}` : ""}
          </span>
          <span className="muted">
            {event.actorUserId ? (
              <MemberIdentity
                guildId={guildId}
                person={memberIdentityFrom({
                  userId: event.actorUserId,
                  name: event.actorName ?? "Member",
                  username: event.actorUsername,
                  avatar: event.actorAvatar,
                  guildAvatar: event.actorGuildAvatar,
                })}
              />
            ) : (
              "CorpBot"
            )}{" "}
            · {shortDate(event.createdAt)}
          </span>
        </div>
      ))}
      {events.length === 0
        ? run.messages.map((message) => (
            <div className="cargo-kv" key={`${message.at}-${message.text}`}>
              <span>{message.text}</span>
              <span className="muted">{shortDate(message.at)}</span>
            </div>
          ))
        : null}
      {readings.map((reading) => {
        const formatted = formatCargoReading(reading.field, reading.value);
        return (
        <div className="cargo-kv" key={`${reading.createdAt}-${reading.field}`}>
          <span>
            {formatted.label} · {formatted.display}
          </span>
          <span className="muted">
            {reading.source}
            {reading.actorUserId ? (
              <>
                {" · "}
                <MemberIdentity
                  guildId={guildId}
                  person={memberIdentityFrom({
                    userId: reading.actorUserId,
                    name: reading.actorName ?? "Member",
                    username: reading.actorUsername,
                    avatar: reading.actorAvatar,
                    guildAvatar: reading.actorGuildAvatar,
                  })}
                />
              </>
            ) : null}
          </span>
        </div>
        );
      })}
    </details>
  );
}

function AdminHistory({
  guildId,
  run,
  money,
  onDone,
}: {
  guildId: string;
  run: CargoReviewerRun;
  money: ReturnType<typeof useMoney>;
  onDone: () => void;
}) {
  return (
    <div className="cargo-section">
      {run.payoutTxId ? (
        <div className="cargo-kv">
          <span>Ledger</span>
          <span>{run.payoutTxId}</span>
        </div>
      ) : null}
      {(run.requestMessages ?? []).length > 0 ? (
        <details className="cargo-section">
          <summary>Request conversation</summary>
          {(run.requestMessages ?? []).map((message) => (
            <div className="cargo-kv" key={`${message.createdAt}-${message.body}`}>
              <span>{message.body}</span>
              <span className="muted">{message.role}</span>
            </div>
          ))}
        </details>
      ) : null}
      <HistoryDetails guildId={guildId} run={run} />
      {run.state === "paid" ? <ReversalBox guildId={guildId} run={run} money={money} onDone={onDone} /> : null}
    </div>
  );
}

function ReversalBox({
  guildId,
  run,
  money,
  onDone,
}: {
  guildId: string;
  run: CargoReviewerRun;
  money: ReturnType<typeof useMoney>;
  onDone: () => void;
}) {
  const preview = useGet<{ amount: number; balance: number; resultingBalance: number }>(`/api/guilds/${guildId}/cargo/runs/${run.id}/reversal`);
  const [reason, setReason] = useState("");
  const [open, setOpen] = useState(false);
  if (!preview.data) return null;
  return (
    <>
      <button className="pill ghost" type="button" onClick={() => setOpen(true)}>
        Reverse payment
      </button>
      <Modal open={open} title="Reverse payment" onClose={() => setOpen(false)}>
        <p>
          Reverse {money.money(preview.data.amount)} paid to {run.ownerName}. Balance {money.money(preview.data.balance)} becomes {money.money(preview.data.resultingBalance)}.
        </p>
        <label className="cargo-field">
          <span>Reason</span>
          <input value={reason} onChange={(event) => setReason(event.target.value)} />
        </label>
        <button
          className="pill"
          type="button"
          onClick={() =>
            void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/reverse`, "POST", {
              requestId: cargoRequestId(),
              expectedVersion: run.version,
              balance: preview.data?.balance,
              reason,
            })
              .then(() => {
                setOpen(false);
                onDone();
              })
              .catch(() => preview.reload())
          }
        >
          Reverse payment
        </button>
      </Modal>
    </>
  );
}

export function PrivacyPage() {
  const [contact, setContact] = useState<string | null>(null);
  useEffect(() => {
    void apiGet<PublicConfig>("/api/config")
      .then((config) => setContact(config.privacyContact ?? null))
      .catch(() => setContact(null));
  }, []);
  const contactHref = useMemo(() => {
    if (!contact) return null;
    if (contact.includes("@")) return `mailto:${contact}`;
    if (contact.startsWith("http")) return contact;
    return null;
  }, [contact]);
  return (
    <div className="shell">
      <header className="topbar">
        <Brand />
        <Link to="/">Home</Link>
      </header>
      <section className="privacy-page">
        <h1>Privacy</h1>
        <p>CorpBot stores cargo voyage records, payout decisions, review decisions and ledger entries as the financial record for a Discord server.</p>
        <p>CorpBot stores the Discord username, display name, server nickname, avatar hashes, bot flag and membership-screening status of current members of a server where CorpBot is installed. This lets people find members for offers and other server actions without those members using CorpBot first. Discovery records are not wallets or employment records.</p>
        <p>CorpBot deletes a member's discovery record when they leave the server. If CorpBot was offline when they left, the record is deleted after the next complete member-list reconciliation. If CorpBot is removed from the server, it deletes that server's discovery records. Financial records, corporation history and other retained records stay as described on this page.</p>
        <p>Voyage photos and private attendance details, including channels, witnesses, stream links and verification notes, are deleted on the earliest applicable deadline. A closed voyage is deleted 90 days after it closes. A voyage that is never submitted is deleted 120 days after it starts. If cargo access is switched off while a voyage is unfinished, including a submitted voyage that is still open, those details are deleted 90 days after that switch-off unless access is restored first. A submitted voyage that stays open is otherwise kept until the voyage closes.</p>
        <p>CorpBot uses GoatCounter for aggregate website usage on corpbot.app and sends general page labels without server or corporation IDs.</p>
        <p>After that deletion, CorpBot keeps attendance totals and percentages, without names, channels or times, together with the route, ship, cargo, final values, findings, decisions, reasons, payout breakdown and ledger rows.</p>
        <p>CorpBot does not record voice audio or stream video. It records whether the player was in an allowed voice channel and whether Discord showed Go Live.</p>
        <p>If you turn on automatic reading, calculator and gauge screenshots, including anything visible in them, are sent to OpenAI. CorpBot does not add names, IDs or server details. OpenAI may keep abuse logs for up to 30 days.</p>
        <p>You can ask for your photos and private attendance details to be deleted. Amounts, decisions, review reasons and ledger rows stay because they are the financial record.</p>
        {contact ? (
          <p>
            Privacy contact: {contactHref ? <a href={contactHref}>{contact}</a> : contact}
          </p>
        ) : null}
      </section>
    </div>
  );
}
