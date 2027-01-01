import {
  CARGO_RULE_BY_ID,
  cargoQuantityUnit,
  cargoTypeLabel,
  formatCargoKm,
  formatCargoKnots,
  formatCargoQuantity,
  formatCargoReading,
  formatExactMoney,
  formatMoney,
  formatSignedMoney,
  hasCargoReviewerAccess,
  cargoMonthLabel,
  currentCalendarMonth,
  moneyUnitFor,
  photoCategoryLabel,
  requiredPhotoCategories,
  resolveCargoTimeZone,
  routeStopLabel,
  voyageHistoryMonth,
  voyageRouteProgress,
  type CargoMe,
  type CargoPlayerRun,
  type CargoReviewerRun,
  type CargoType,
  type PublicConfig,
} from "@corpbot/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { SearchSelect } from "../components/cargo/SearchSelect";
import { VoyageRun } from "../components/cargo/VoyageRun";
import { UnitInput } from "../components/UnitInput";
import { Brand, Modal } from "../components/ui";
import { apiDelete, apiGet, apiSend, apiUpload, useGet } from "../lib/api";
import { useDebouncedValue } from "../lib/debounce";
import { MEMBER_SEARCH_DEBOUNCE_MS, memberSearchMessage, memberSearchQuery } from "../lib/members";
import { cargoRequestId } from "../lib/cargo-action";
import {
  applyCorrectionRefresh,
  buildCorrectionPayload,
  correctionFormsEqual,
  initialCorrectionState,
  type CorrectionFormState,
} from "../lib/cargo-correction";
import { buildDraftPayload, initialDraftState, nextSubmitEditVersion, previewEstimate } from "../lib/cargo-draft";
import { confirmedConsent } from "../lib/cargo-consent";
import { runBoundedUploads } from "../lib/cargo-upload";
import { isGuildId } from "../lib/app-route";
import { usePageFault } from "./shell";

type Port = { id: string; name: string; abbreviation: string; active: boolean };
type Vessel = { id: string; name: string; propulsion: "diesel" | "steam" | "sail"; archived: boolean; revision: number };
type RunList = { runs: Array<CargoPlayerRun | CargoReviewerRun> };
type Member = { id: string; name: string };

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

function knots(hundredths: number | null | undefined): string {
  return formatCargoKnots(hundredths);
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
  const tab = requested === "review" || requested === "flagged" || requested === "history" ? requested : "mine";
  const scope = tab === "mine" || (tab === "history" && !reviewer && !admin) ? "mine" : tab;
  const list = useGet<RunList>(isGuildId(guildId) ? `/api/guilds/${guildId}/cargo/runs?scope=${scope}` : null);
  const vessels = useGet<{ vessels: Vessel[] }>(isGuildId(guildId) ? `/api/guilds/${guildId}/cargo/vessels` : null);
  const [startOpen, setStartOpen] = useState(start);
  const [historyQuery, setHistoryQuery] = useState("");
  const [historyStatus, setHistoryStatus] = useState("");
  const [historyPeriod, setHistoryPeriod] = useState("");
  const money = useMoney(me.data);
  usePageFault(Boolean(me.error || list.error), () => {
    me.reload();
    list.reload();
  });
  if (!me.data) return <p className="muted">Loading</p>;
  if (!me.data.cargoVisible) {
    return <p className="muted">{me.data.accessOn ? "Cargo runs are off in this server." : "Cargo runs are temporarily unavailable."}</p>;
  }
  const mine = (list.data?.runs ?? []) as CargoPlayerRun[];
  const recent = tab === "mine" ? mine.slice(0, 6) : [];
  const historyAll = tab === "history" && !reviewer && !admin ? mine.filter((run) => CLOSED.has(run.state)) : ((list.data?.runs ?? []) as Array<CargoPlayerRun | CargoReviewerRun>);
  const history = historyAll.filter((run) => {
    const haystack = `${run.number} ${run.vesselName} ${run.fromPort} ${run.toPort} ${"ownerName" in run ? run.ownerName : ""} ${run.state}`.toLowerCase();
    if (!haystack.includes(historyQuery.trim().toLowerCase())) return false;
    if (historyStatus && run.state !== historyStatus) return false;
    if (historyPeriod && voyageHistoryMonth(run, timeZone) !== historyPeriod) return false;
    return true;
  });
  const historyPaid = history.filter((run) => run.state === "paid").reduce((sum, run) => sum + (run.estimate ?? 0), 0);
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
      <div className="cargo-tabs" role="tablist" aria-label="Cargo sections">
        <button type="button" role="tab" aria-selected={tab === "mine"} onClick={() => setParams({})}>
          My runs
        </button>
        {reviewer ? (
          <>
            <button type="button" role="tab" aria-selected={tab === "review"} onClick={() => setParams({ scope: "review" })}>
              Review · {me.data.reviewCount}
            </button>
            <button type="button" role="tab" aria-selected={tab === "flagged"} onClick={() => setParams({ scope: "flagged" })}>
              Flagged · {me.data.flaggedCount}
            </button>
          </>
        ) : null}
        <button type="button" role="tab" aria-selected={tab === "history"} onClick={() => setParams({ scope: "history" })}>
          History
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
      {tab === "review" && reviewer ? (
        <ReviewPane
          key={(list.data?.runs[0] as CargoReviewerRun | undefined)?.id ?? "empty"}
          guildId={guildId}
          runs={(list.data?.runs ?? []) as CargoReviewerRun[]}
          money={money}
          remaining={list.data?.runs.length ?? 0}
          onDone={() => {
            list.reload();
            me.reload();
          }}
        />
      ) : null}
      {tab === "flagged" && reviewer ? <RunRows guildId={guildId} runs={list.data?.runs ?? []} money={money} reviewer /> : null}
      {tab === "history" ? (
        <>
          <label className="cargo-field">
            <span>Search history</span>
            <input value={historyQuery} onChange={(event) => setHistoryQuery(event.target.value)} placeholder="Vessel, player or run ID" />
          </label>
          <div className="cargo-pair">
            <label className="cargo-field">
              <span>Status</span>
              <select value={historyStatus} onChange={(event) => setHistoryStatus(event.target.value)}>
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
              <input type="month" value={historyPeriod} onChange={(event) => setHistoryPeriod(event.target.value)} />
            </label>
          </div>
          <p className="muted">
            {history.length} voyages · {money.money(historyPaid)} paid
          </p>
          <RunRows guildId={guildId} runs={history} money={money} reviewer={reviewer || admin} />
        </>
      ) : null}
      {tab === "review" && reviewer ? <LiveRuns guildId={guildId} money={money} /> : null}
      {tab === "flagged" && reviewer ? <WaitingRuns guildId={guildId} money={money} /> : null}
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
                {reviewer && "ownerName" in run ? `${run.ownerName} · ` : ""}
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

function LiveRuns({ guildId, money }: { guildId: string; money: ReturnType<typeof useMoney> }) {
  const live = useGet<RunList>(`/api/guilds/${guildId}/cargo/runs?scope=live`);
  if (!live.data?.runs.length) return null;
  return (
    <>
      <h2 className="section">Live voyages</h2>
      <RunRows guildId={guildId} runs={live.data.runs} money={money} reviewer />
    </>
  );
}

function WaitingRuns({ guildId, money }: { guildId: string; money: ReturnType<typeof useMoney> }) {
  const waiting = useGet<RunList>(`/api/guilds/${guildId}/cargo/runs?scope=waiting`);
  if (!waiting.data?.runs.length) return null;
  return (
    <>
      <h2 className="section">Waiting</h2>
      <RunRows guildId={guildId} runs={waiting.data.runs} money={money} reviewer />
    </>
  );
}

function breakdownRows(run: CargoReviewerRun, money: ReturnType<typeof useMoney>) {
  const breakdown = run.breakdown ?? {};
  const rows: Array<{ label: string; value: string }> = [];
  if (breakdown.baseMillionths) {
    rows.push({
      label: run.lines.map((line) => cargoAmount(line.type, line.delivered)).join(" · "),
      value: money.exact(breakdown.baseMillionths),
    });
  } else if (breakdown.base) {
    rows.push({ label: "Cargo", value: breakdown.base });
  }
  if (breakdown.distanceBps && breakdown.distanceBps !== "0") {
    rows.push({ label: `${km(run.travelledMetres)} · distance`, value: `+${Number(breakdown.distanceBps) / 100}%` });
  }
  if (breakdown.speedBps && breakdown.speedBps !== "0") {
    rows.push({ label: `${knots(run.maxSpeedHundredths)} · speed`, value: `+${Number(breakdown.speedBps) / 100}%` });
  }
  if (breakdown.propulsionBps && breakdown.propulsionBps !== "0") {
    rows.push({
      label: `${propulsionLabel(run.assistMostOfTrip && run.assistPropulsion ? run.assistPropulsion : run.propulsion)} propulsion`,
      value: `+${Number(breakdown.propulsionBps) / 100}%`,
    });
  }
  if (breakdown.bonus && !breakdown.distanceBps) rows.push({ label: "Bonuses", value: breakdown.bonus });
  return rows;
}

function useCargoApprove(guildId: string, run: CargoReviewerRun | undefined, onDone: () => void) {
  const [locked, setLocked] = useState(false);
  const [armed, setArmed] = useState(false);
  const [imageReady, setImageReady] = useState(false);
  const requestId = useRef(cargoRequestId());
  const pressHeld = useRef(false);
  const markImageReady = useCallback(() => setImageReady(true), []);
  useEffect(() => {
    setImageReady(false);
  }, [run?.id, run?.quoteHash]);
  useEffect(() => {
    setLocked(false);
    setArmed(false);
    requestId.current = cargoRequestId();
    let timer = 0;
    const arm = () => {
      window.clearTimeout(timer);
      if (pressHeld.current) return;
      timer = window.setTimeout(() => setArmed(true), 500);
    };
    const release = () => {
      pressHeld.current = false;
      arm();
    };
    window.addEventListener("pointerup", release);
    window.addEventListener("keyup", release);
    arm();
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("keyup", release);
    };
  }, [run?.id, run?.quoteHash]);
  const calculator = calculatorPhoto(run);
  const blocked = locked || !armed || !run?.quoteHash || Boolean(calculator && !imageReady);
  function approve() {
    if (!run || blocked) return;
    setLocked(true);
    void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/approve`, "POST", {
      requestId: requestId.current,
      expectedVersion: run.version,
      quoteHash: run.quoteHash,
    })
      .then(() => onDone())
      .catch(() => {
        setLocked(false);
        onDone();
      });
  }
  return { locked, armed, imageReady, markImageReady, pressHeld, blocked, approve, calculator };
}

function ReviewPane({
  guildId,
  runs,
  money,
  remaining,
  onDone,
}: {
  guildId: string;
  runs: CargoReviewerRun[];
  money: ReturnType<typeof useMoney>;
  remaining: number;
  onDone: () => void;
}) {
  const current = runs[0];
  const detail = useGet<{ view: "player" | "reviewer"; run: CargoReviewerRun }>(current ? `/api/guilds/${guildId}/cargo/runs/${current.id}` : null);
  const run = detail.data?.run ?? current;
  const [photo, setPhoto] = useState<string | null>(null);
  const approval = useCargoApprove(guildId, run, () => {
    detail.reload();
    onDone();
  });
  if (!current || !run) return <p className="muted">Nothing waiting for review.</p>;
  const calculator = approval.calculator;
  const shown = run.evidence.find((item) => item.id === photo) ?? calculator ?? run.evidence[0];
  const categories = new Set(run.evidence.map((item) => item.category));
  return (
    <div className="cargo-review cargo-split">
      <div>
        <div className="cargo-head">
          <div>
            <h2 style={{ margin: 0 }}>{run.vesselName}</h2>
            <p className="muted">
              {run.ownerName} · {run.fromPort} → {run.toPort} · {shortDate(run.submittedAt ?? run.startedAt)}
            </p>
          </div>
          <span className="cargo-status">{run.queue === "flagged" ? "Payment on hold" : "Awaiting review"}</span>
        </div>
        {shown ? <CargoImage guildId={guildId} runId={run.id} evidenceId={shown.id} onReady={calculator && shown.id === calculator.id ? approval.markImageReady : undefined} /> : <p>Image unavailable</p>}
        {calculator && shown?.id !== calculator.id ? (
          <span hidden>
            <CargoImage guildId={guildId} runId={run.id} evidenceId={calculator.id} onReady={approval.markImageReady} />
          </span>
        ) : null}
        <div className="cargo-thumbs">
          {run.evidence.map((item) => (
            <button key={item.id} type="button" className="linkish" onClick={() => setPhoto(item.id)} aria-label={item.category.replaceAll("_", " ")}>
              <CargoImage guildId={guildId} runId={run.id} evidenceId={item.id} thumb current={shown?.id === item.id} />
            </button>
          ))}
        </div>
        <div className="cargo-metrics">
          <div>
            <span>Travelled</span>
            <strong>{km(run.travelledMetres)}</strong>
          </div>
          <div>
            <span>Direct</span>
            <strong>{km(run.directMetres)}</strong>
          </div>
          <div>
            <span>Max speed</span>
            <strong>{knots(run.maxSpeedHundredths)}</strong>
          </div>
          <div>
            <span>Cargo</span>
            <strong>{run.lines.map((line) => `${cargoLabel(line.type)} ${cargoAmount(line.type, line.delivered)}`).join(", ")}</strong>
          </div>
        </div>
      </div>
      <aside>
        <p className="cargo-earn">
          Next submission · #{run.number} · {Math.max(remaining - 1, 0)} remaining
        </p>
        <div className="cargo-kv">
          <span>Arrival</span>
          <span>{run.departure === "yes" ? "At destination" : run.departure === "no" ? "Not departed" : "Unknown"}</span>
        </div>
        {run.lines.map((line) => (
          <div className="cargo-kv" key={line.type}>
            <span>{cargoLabel(line.type)} delivered</span>
            <span>{cargoAmount(line.type, line.delivered)}</span>
          </div>
        ))}
        <div className="cargo-kv">
          <span>Required photos</span>
          <span>
            {requiredCategories(run).filter((category) => categories.has(category)).length} / {requiredCategories(run).length} categories
          </span>
        </div>
        <div className="cargo-kv">
          <span>Attendance</span>
          <span>{run.attendanceSummary ?? "—"}</span>
        </div>
        <h2 className="section">Payment to {run.ownerName}</h2>
        {breakdownRows(run, money).map((row) => (
          <div className="cargo-kv" key={row.label}>
            <span>{row.label}</span>
            <span>{row.value}</span>
          </div>
        ))}
        {run.payout !== null ? (
          <div className="cargo-estimate">
            <span>Rounded payout</span>
            <strong className="gain">{money.money(run.payout)}</strong>
          </div>
        ) : null}
        <div className="cargo-actions">
          <Link className="pill ghost" to={`/app/${guildId}/cargo/${run.id}`}>
            Flag for review
          </Link>
          {run.queue === "review" ? (
          <button
            className="pill"
            type="button"
            disabled={approval.blocked}
            onKeyDown={(event) => {
              if (event.repeat) event.preventDefault();
              else approval.pressHeld.current = true;
            }}
            onPointerDown={() => {
              approval.pressHeld.current = true;
            }}
            onClick={() => approval.approve()}
          >
            Approve & pay
          </button>
          ) : null}
        </div>
        {run.queue && run.queue !== "review" ? <p className="muted">Payment on hold</p> : null}
      </aside>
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
  const members = useGet<{ members: Member[] }>(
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
                    ? memberSearchMessage("empty")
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
  const [calculatorReady, setCalculatorReady] = useState(false);
  usePageFault(Boolean(detail.error), () => detail.reload());
  useEffect(() => {
    setCalculatorReady(false);
  }, [run?.id, run?.version]);
  if (!run) return <p className="muted">Loading</p>;
  const calculator = calculatorPhoto(run);
  const shown = run.evidence.find((item) => item.id === photo) ?? calculator ?? run.evidence[0];
  const finishing = run.state === "ended" && !reviewer;
  const admin = detail.data?.view === "admin";
  const player = detail.data?.view === "player";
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
        extra={run.openRequest ? <ReplyBox guildId={guildId} run={run} onDone={() => detail.reload()} /> : null}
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
      {finishing || reviewer ? (
        <div className="cargo-split">
          <div>
            <h2>Voyage evidence</h2>
            {shown ? <CargoImage guildId={guildId} runId={run.id} evidenceId={shown.id} onReady={calculator && shown.id === calculator.id ? () => setCalculatorReady(true) : undefined} /> : run.photosRemoved ? <p>Photos removed.</p> : <p className="muted">No photos yet.</p>}
            {calculator && shown?.id !== calculator.id ? (
              <span hidden>
                <CargoImage guildId={guildId} runId={run.id} evidenceId={calculator.id} onReady={() => setCalculatorReady(true)} />
              </span>
            ) : null}
            <div className="cargo-thumbs">
              {run.evidence.map((item) => (
                <button key={item.id} type="button" onClick={() => setPhoto(item.id)} aria-label={item.category.replaceAll("_", " ")}>
                  <CargoImage guildId={guildId} runId={run.id} evidenceId={item.id} thumb current={shown?.id === item.id} />
                </button>
              ))}
            </div>
            <EvidenceList run={run} />
            {!reviewer && (run.state === "ended" || run.openRequest?.status === "open") ? (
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
            {finishing ? (
              <>
                <div className="cargo-actions">
                  <button className="pill" type="button" onClick={() => void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/resume`, "POST", { requestId: cargoRequestId(), expectedEditVersion: run.editVersion }).then(() => detail.reload())}>
                    Resume
                  </button>
                </div>
                <FinishForm guildId={guildId} run={run} uploading={uploading} money={money} onDone={() => detail.reload()} />
                <PlayerMore guildId={guildId} run={run} onDone={() => detail.reload()} />
              </>
            ) : null}
            {reviewer ? (
              <ReviewerTools
                guildId={guildId}
                run={run as CargoReviewerRun}
                money={money}
                canReverse={Boolean(me.data?.capabilities?.owner || me.data?.capabilities?.administrator)}
                calculatorReady={calculatorReady || !calculator}
                onDone={() => detail.reload()}
              />
            ) : null}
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
          {run.openRequest && !reviewer ? <ReplyBox guildId={guildId} run={run} onDone={() => detail.reload()} /> : null}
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
            statement: "This voyage followed the cargo rules",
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
          <UnitInput
            unit={cargoQuantityUnit(line.type)}
            inputMode="decimal"
            value={delivered[line.type] ?? ""}
            onChange={(event) => setDelivered((current) => ({ ...current, [line.type]: event.target.value }))}
          />
        </label>
      ))}
      {lostCargo
        ? run.lines.map((line) => (
            <label className="cargo-field" key={`${line.type}-loaded`}>
              <span>{cargoLabel(line.type)} loaded</span>
              <UnitInput
                unit={cargoQuantityUnit(line.type)}
                inputMode="decimal"
                value={loaded[line.type] ?? ""}
                onChange={(event) => setLoaded((current) => ({ ...current, [line.type]: event.target.value }))}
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
        <input inputMode="decimal" value={travelled} onChange={(event) => setTravelled(event.target.value)} />
      </label>
      <label className="cargo-field">
        <span>Maximum speed kn</span>
        <input inputMode="decimal" value={speed} onChange={(event) => setSpeed(event.target.value)} />
      </label>
      <p>This voyage followed the cargo rules.</p>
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
  const members = useGet<{ members: Member[] }>(
    memberSearch.query ? `/api/guilds/${guildId}/cargo/members?query=${encodeURIComponent(memberSearch.query)}` : null,
  );
  const [streamer, setStreamer] = useState("");
  const [streamLink, setStreamLink] = useState("");
  return (
    <details className="cargo-section">
      <summary>More</summary>
      <SearchSelect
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
                  ? memberSearchMessage("empty")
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
  if (!run.openRequest) return null;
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

function RaiseFinding({ guildId, run, onDone }: { guildId: string; run: CargoReviewerRun; onDone: () => void }) {
  const [ruleId, setRuleId] = useState("component_mods");
  const [note, setNote] = useState("");
  return (
    <div>
      <label className="cargo-field">
        <span>Rule</span>
        <select value={ruleId} onChange={(event) => setRuleId(event.target.value)}>
          {[...CARGO_RULE_BY_ID.values()].map((rule) => (
            <option key={rule.id} value={rule.id}>
              {rule.label}
            </option>
          ))}
        </select>
      </label>
      <label className="cargo-field">
        <span>Note</span>
        <input value={note} onChange={(event) => setNote(event.target.value)} />
      </label>
      <button
        className="pill ghost"
        type="button"
        onClick={() =>
          void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/findings`, "POST", {
            requestId: cargoRequestId(),
            expectedVersion: run.version,
            ruleId,
            note: note || null,
          }).then(() => onDone())
        }
      >
        Flag for review
      </button>
    </div>
  );
}

function ReviewerTools({
  guildId,
  run,
  money,
  canReverse,
  calculatorReady,
  onDone,
}: {
  guildId: string;
  run: CargoReviewerRun;
  money: ReturnType<typeof useMoney>;
  canReverse: boolean;
  calculatorReady: boolean;
  onDone: () => void;
}) {
  const [findingReasons, setFindingReasons] = useState<Record<string, string>>({});
  const [distanceBonusReason, setDistanceBonusReason] = useState("");
  const [denyReason, setDenyReason] = useState("");
  const [lossReason, setLossReason] = useState("");
  const [closeReason, setCloseReason] = useState("");
  const correctionBaseline = useRef(initialCorrectionState(run));
  const [correction, setCorrection] = useState<CorrectionFormState>(correctionBaseline.current);
  const [correctionError, setCorrectionError] = useState<string | null>(null);
  const [question, setQuestion] = useState("");
  const [clarify, setClarify] = useState("");
  const [noteText, setNoteText] = useState("");
  const approval = useCargoApprove(guildId, run, onDone);
  useEffect(() => {
    if (calculatorReady) approval.markImageReady();
  }, [calculatorReady, approval.markImageReady]);
  useEffect(() => {
    const incoming = initialCorrectionState(run);
    setCorrection((current) => {
      const dirty = !correctionFormsEqual(current, correctionBaseline.current);
      if (!dirty) correctionBaseline.current = incoming;
      return applyCorrectionRefresh(current, incoming, dirty);
    });
  }, [run]);
  const [how, setHow] = useState("");
  const attendance = useGet<{
    summary: { row: { text: string } };
    intervals: Array<{ id: string; kind: string; status: string; channel_name: string | null; started_at: string; ended_at: string | null }>;
  }>(`/api/guilds/${guildId}/cargo/runs/${run.id}/attendance`);
  const attendanceRows = attendance.data?.intervals ?? [];
  const interruptionCount = attendanceRows.filter((interval) => interval.status === "absent").length;
  const channelCount = new Set(attendanceRows.map((interval) => interval.channel_name).filter((name): name is string => Boolean(name))).size;
  const witnessCount = attendanceRows.filter((interval) => interval.kind === "witness").length;
  const openFindings = run.findings.filter((finding) => finding.status === "open");
  const closed = CLOSED.has(run.state);
  const canDecide = !closed;
  return (
    <div>
      <p className="muted">
        {run.ownerName} · #{run.number}
      </p>
      {run.payout !== null ? (
        <div className="cargo-estimate">
          <span>Payment</span>
          <strong>{money.money(run.payout)}</strong>
        </div>
      ) : null}
      {breakdownRows(run, money).map((row) => (
        <div className="cargo-kv" key={row.label}>
          <span>{row.label}</span>
          <span>{row.value}</span>
        </div>
      ))}
      <div className="cargo-kv">
        <span>Attendance</span>
        <span>{run.attendanceSummary ?? attendance.data?.summary.row.text ?? "—"}</span>
      </div>
      {!closed ? (
        <details className="cargo-section">
          <summary>Flag for review</summary>
          <RaiseFinding guildId={guildId} run={run} onDone={onDone} />
        </details>
      ) : null}
      {openFindings.length > 0 && !closed ? (
        <details className="cargo-section" open>
          <summary>Findings</summary>
          {openFindings.map((finding) => (
            <div className="cargo-kv" key={finding.id}>
              <span>
                {finding.playerMessage || CARGO_RULE_BY_ID.get(finding.ruleId)?.label || finding.ruleId}
              </span>
              <label className="cargo-field">
                <span>Reason</span>
                <input
                  value={findingReasons[finding.id] ?? ""}
                  onChange={(event) => setFindingReasons((current) => ({ ...current, [finding.id]: event.target.value }))}
                />
              </label>
              <span className="cargo-actions">
                <button className="pill ghost" type="button" onClick={() => void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/findings/${finding.id}/confirm`, "POST", { requestId: cargoRequestId(), expectedVersion: run.version, reason: findingReasons[finding.id] ?? "" }).then(() => onDone())}>
                  Confirm
                </button>
                <button className="pill ghost" type="button" onClick={() => void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/findings/${finding.id}/dismiss`, "POST", { requestId: cargoRequestId(), expectedVersion: run.version, reason: findingReasons[finding.id] ?? "" }).then(() => onDone())}>
                  Dismiss
                </button>
                {finding.class === "discretionary" ? (
                  <button className="pill ghost" type="button" onClick={() => void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/findings/${finding.id}/except`, "POST", { requestId: cargoRequestId(), expectedVersion: run.version, reason: findingReasons[finding.id] ?? "" }).then(() => onDone())}>
                    Allow
                  </button>
                ) : null}
              </span>
            </div>
          ))}
        </details>
      ) : null}
      {run.findings.some((finding) => finding.status !== "open") ? (
        <details className="cargo-section">
          <summary>Resolved findings</summary>
          {run.findings
            .filter((finding) => finding.status !== "open")
            .map((finding) => (
              <div className="cargo-kv" key={finding.id}>
                <span>
                  {finding.playerMessage || CARGO_RULE_BY_ID.get(finding.ruleId)?.label || finding.ruleId} · {finding.status}
                </span>
                {!closed ? (
                <>
                <label className="cargo-field">
                  <span>Reason</span>
                  <input
                    value={findingReasons[finding.id] ?? ""}
                    onChange={(event) => setFindingReasons((current) => ({ ...current, [finding.id]: event.target.value }))}
                  />
                </label>
                <button className="pill ghost" type="button" onClick={() => void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/findings/${finding.id}/reopen`, "POST", { requestId: cargoRequestId(), expectedVersion: run.version, reason: findingReasons[finding.id] ?? "" }).then(() => onDone())}>
                  Reopen
                </button>
                </>
                ) : null}
              </div>
            ))}
        </details>
      ) : null}
      {!closed ? (
      <details className="cargo-section">
        <summary>Correct a reading</summary>
        {run.lines.map((line) => (
          <label className="cargo-field" key={line.type}>
            <span>{cargoLabel(line.type)} delivered</span>
            <UnitInput
              unit={cargoQuantityUnit(line.type)}
              value={correction.delivered[line.type] ?? ""}
              onChange={(event) => setCorrection((current) => ({ ...current, delivered: { ...current.delivered, [line.type]: event.target.value } }))}
            />
          </label>
        ))}
        <label className="cargo-field">
          <span>Travelled km</span>
          <input value={correction.travelled} onChange={(event) => setCorrection((current) => ({ ...current, travelled: event.target.value }))} />
        </label>
        <label className="cargo-field">
          <span>Direct km</span>
          <input value={correction.direct} onChange={(event) => setCorrection((current) => ({ ...current, direct: event.target.value }))} />
        </label>
        <label className="cargo-field">
          <span>Maximum speed kn</span>
          <input value={correction.speed} onChange={(event) => setCorrection((current) => ({ ...current, speed: event.target.value }))} />
        </label>
        <label className="cargo-field">
          <span>Outcome</span>
          <select value={correction.outcome} onChange={(event) => setCorrection((current) => ({ ...current, outcome: event.target.value }))}>
            <option value="delivered">Delivered</option>
            <option value="sunk">Sunk</option>
            <option value="abandoned">Abandoned</option>
            <option value="cargo_lost">Cargo lost</option>
            <option value="cancel_request">Cancel request</option>
          </select>
        </label>
        <label className="cargo-field">
          <span>Departure</span>
          <select value={correction.departure} onChange={(event) => setCorrection((current) => ({ ...current, departure: event.target.value as typeof current.departure }))}>
            <option value="yes">Yes</option>
            <option value="no">No</option>
            <option value="unknown">Unknown</option>
          </select>
        </label>
        {correctionError ? <p className="loss">{correctionError}</p> : null}
        <button
          className="pill ghost"
          type="button"
          onClick={() => {
            const built = buildCorrectionPayload({ run, form: correction, baseline: correctionBaseline.current });
            if ("error" in built) {
              setCorrectionError(built.error);
              return;
            }
            if (Object.keys(built.payload).length === 0) {
              setCorrectionError("Change a reading before saving.");
              return;
            }
            setCorrectionError(null);
            void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/correct`, "POST", {
              requestId: cargoRequestId(),
              expectedVersion: run.version,
              ...built.payload,
            })
              .then(() => {
                correctionBaseline.current = correction;
                onDone();
              })
              .catch((error: unknown) => {
                setCorrectionError(error instanceof Error ? error.message : "That correction could not be saved.");
              });
          }}
        >
          Save correction
        </button>
      </details>
      ) : null}
      <details className="cargo-section">
        <summary>Attendance</summary>
        {attendanceRows.length ? (
          <>
            <p className="muted">
              {interruptionCount} {interruptionCount === 1 ? "interruption" : "interruptions"} · {channelCount} {channelCount === 1 ? "channel" : "channels"} · {witnessCount}{" "}
              {witnessCount === 1 ? "witness" : "witnesses"}
            </p>
            <ul className="cargo-intervals">
              {attendanceRows.map((interval) => (
                <li key={interval.id}>
                  {interval.kind} · {interval.status}
                  {interval.channel_name ? ` · ${interval.channel_name}` : ""} · {interval.started_at}
                  {interval.ended_at ? ` – ${interval.ended_at}` : ""}
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="muted">{attendance.data?.summary.row.text ?? "Unknown"}</p>
        )}
        <p className="muted">Go Live shows a stream was on, not what it showed.</p>
        {run.payoutTxId ? (
          <div className="cargo-kv">
            <span>Ledger</span>
            <span>{run.payoutTxId}</span>
          </div>
        ) : null}
        <label className="cargo-field">
          <span>How attendance was verified</span>
          <input value={how} onChange={(event) => setHow(event.target.value)} />
        </label>
        {!closed ? (
        <button className="pill ghost" type="button" onClick={() => void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/verify-attendance`, "POST", { requestId: cargoRequestId(), expectedVersion: run.version, how }).then(() => onDone())}>
          Mark as verified
        </button>
        ) : null}
      </details>
      {!closed ? (
      <details className="cargo-section">
        <summary>Ask for evidence</summary>
        <label className="cargo-field">
          <span>Question</span>
          <input value={question} onChange={(event) => setQuestion(event.target.value)} />
        </label>
        <button className="pill ghost" type="button" onClick={() => void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/evidence-requests`, "POST", { requestId: cargoRequestId(), expectedVersion: run.version, question }).then(() => onDone())}>
          Request evidence
        </button>
        {run.openRequest ? (
          <>
            <label className="cargo-field">
              <span>Still needed</span>
              <input value={clarify} onChange={(event) => setClarify(event.target.value)} />
            </label>
            <div className="cargo-actions">
              <button className="pill ghost" type="button" onClick={() => void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/evidence-requests/${run.openRequest?.id}/clarify`, "POST", { requestId: cargoRequestId(), expectedVersion: run.version, message: clarify }).then(() => onDone())}>
                Ask again
              </button>
              <button className="pill ghost" type="button" onClick={() => void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/evidence-requests/${run.openRequest?.id}/resolve`, "POST", { requestId: cargoRequestId(), expectedVersion: run.version }).then(() => onDone())}>
                Resolve request
              </button>
              <button className="pill ghost" type="button" onClick={() => void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/evidence-requests/${run.openRequest?.id}/withdraw`, "POST", { requestId: cargoRequestId(), expectedVersion: run.version }).then(() => onDone())}>
                Withdraw request
              </button>
            </div>
          </>
        ) : null}
      </details>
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
      {!closed ? (
        <details className="cargo-section">
          <summary>Reviewer note</summary>
          <label className="cargo-field">
            <span>Note</span>
            <input value={noteText} onChange={(event) => setNoteText(event.target.value)} />
          </label>
          <button className="pill ghost" type="button" onClick={() => void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/notes`, "POST", { requestId: cargoRequestId(), expectedVersion: run.version, text: noteText }).then(() => onDone())}>
            Save note
          </button>
          {(run.notes ?? []).map((note) => (
            <p className="muted" key={note.id}>
              {note.body}
            </p>
          ))}
        </details>
      ) : null}
      {!closed && openFindings[0] ? (
        <label className="cargo-field">
          <span>Finding attachment</span>
          <input
            type="file"
            accept="image/*"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              void apiUpload(`/api/guilds/${guildId}/cargo/runs/${run.id}/findings/${openFindings[0]?.id}/attachments?requestId=${cargoRequestId()}`, file).then(() => onDone());
            }}
          />
        </label>
      ) : null}
      {canDecide && run.state === "submitted" ? (
        <details className="cargo-section">
          <summary>Distance bonus</summary>
          <label className="cargo-field">
            <span>Reason</span>
            <input value={distanceBonusReason} onChange={(event) => setDistanceBonusReason(event.target.value)} />
          </label>
          {run.distanceBonusRemoved ? (
            <button className="pill ghost" type="button" onClick={() => void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/distance-bonus`, "POST", { requestId: cargoRequestId(), expectedVersion: run.version, remove: false, reason: distanceBonusReason }).then(() => onDone())}>
              Restore distance bonus
            </button>
          ) : (
            <button className="pill ghost" type="button" onClick={() => void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/distance-bonus`, "POST", { requestId: cargoRequestId(), expectedVersion: run.version, remove: true, reason: distanceBonusReason }).then(() => onDone())}>
              Remove distance bonus
            </button>
          )}
        </details>
      ) : null}
      {run.state === "submitted" && (run as CargoReviewerRun).queue === "review" ? (
        <div className="cargo-actions">
          <button
            className="pill"
            type="button"
            disabled={approval.blocked}
            onKeyDown={(event) => {
              if (event.repeat) event.preventDefault();
              else approval.pressHeld.current = true;
            }}
            onPointerDown={() => {
              approval.pressHeld.current = true;
            }}
            onClick={() => approval.approve()}
          >
            Approve & pay
          </button>
        </div>
      ) : null}
      {canDecide ? (
        <details className="cargo-section">
          <summary>Deny or close</summary>
          <label className="cargo-field">
            <span>Deny reason</span>
            <input value={denyReason} onChange={(event) => setDenyReason(event.target.value)} />
          </label>
          <label className="cargo-field">
            <span>Loss reason</span>
            <input value={lossReason} onChange={(event) => setLossReason(event.target.value)} />
          </label>
          <label className="cargo-field">
            <span>Close reason</span>
            <input value={closeReason} onChange={(event) => setCloseReason(event.target.value)} />
          </label>
          <div className="cargo-actions">
            <button className="pill ghost" type="button" onClick={() => void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/deny`, "POST", { requestId: cargoRequestId(), expectedVersion: run.version, reason: denyReason }).then(() => onDone())}>
              Deny
            </button>
            <button className="pill ghost" type="button" onClick={() => void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/record-loss`, "POST", { requestId: cargoRequestId(), expectedVersion: run.version, reason: lossReason }).then(() => onDone())}>
              Record loss
            </button>
            <button className="pill ghost" type="button" onClick={() => void apiSend(`/api/guilds/${guildId}/cargo/runs/${run.id}/close`, "POST", { requestId: cargoRequestId(), expectedVersion: run.version, reason: closeReason }).then(() => onDone())}>
              Close
            </button>
          </div>
        </details>
      ) : null}
      {canReverse && run.state === "paid" ? <ReversalBox guildId={guildId} run={run} money={money} onDone={onDone} /> : null}
      <HistoryDetails run={run} />
    </div>
  );
}

function HistoryDetails({ run }: { run: CargoReviewerRun }) {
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
            {event.actorUserId ?? "CorpBot"} · {shortDate(event.createdAt)}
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
            {reading.actorUserId ? ` · ${reading.actorUserId}` : ""}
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
      <HistoryDetails run={run} />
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
