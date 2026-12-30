import {
  companyDetailSchema,
  discordAvatarUrl,
  forumListSchema,
  formatChangePercent,
  formatChartTime,
  formatCorporateEfficiency,
  formatMoney,
  formatOwnership,
  formatSignedMoney,
  publicationListSchema,
  overviewHistorySchema,
  overviewSchema,
  ownershipPercent,
  parseGuildSettings,
  settingsResponseSchema,
  showAvailableCash,
  withGuildInvite,
  type CompanyDetail,
  type GuildSettings,
  type GuildSummary,
  type Overview,
  type OverviewHistory,
  type OverviewRange,
  type SettingsResponse,
} from "@corpbot/shared";
import { Pencil } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router";
import { BalanceChart } from "../components/BalanceChart";
import { ChangeBreakdown } from "../components/ChangeBreakdown";
import { CorporationList } from "../components/CorporationList";
import { RangeTabs } from "../components/RangeTabs";
import { Avatar, MemberMenu, OfferMenu, StateMessage } from "../components/ui";
import { apiSend, useGet } from "../lib/api";
import { isCompanyId, isGuildId } from "../lib/app-route";
import { companyLoadFailure } from "../lib/company-load";
import { formatTimeRemaining } from "../lib/offers";
import { parsePercentSetting, parseWholeSetting } from "../lib/settings-form";
import { forgetGuild, manageableUninstalled, rememberGuild, selectGuild } from "../lib/guilds";
import { resolveOverviewAccent, type Accent } from "../lib/trend";
import { GovernancePanel } from "./governance";
import { usePageFault, useShell } from "./shell";

export function GuildIndex() {
  const { guilds, inviteUrl, me, preferences } = useShell();
  const chosen = selectGuild(guilds, { userId: me.user.id, storage: localStorage, defaultGuild: preferences.defaultGuild });
  if (chosen) return <Navigate to={`/app/${chosen.id}`} replace />;
  const canAdd = Boolean(inviteUrl) && guilds.some((guild) => guild.canManage && !guild.botInstalled);
  if (canAdd) {
    return (
      <section className="narrow">
        <StateMessage title="CorpBot needs an installed server.">
          Add it to a server you manage. Your balance shows up after it's installed.
        </StateMessage>
        <Link className="pill" to="/app/add-server">
          Add server
        </Link>
      </section>
    );
  }
  return (
    <section className="narrow">
      <StateMessage title={guilds.length === 0 ? "No servers yet." : "A server admin can install CorpBot."}>
        {guilds.length === 0
          ? "This account isn't in any servers."
          : "You can open an overview here after CorpBot is in a server you belong to."}
      </StateMessage>
    </section>
  );
}

export function AddServer() {
  const { inviteUrl, me } = useShell();
  const live = useGet<{ guilds: GuildSummary[] }>("/api/guilds", 4000);
  const navigate = useNavigate();
  const seen = useRef<Set<string> | null>(null);
  const guilds = live.data?.guilds ?? [];

  useEffect(() => {
    if (!live.data) return;
    const installed = new Set(live.data.guilds.filter((guild) => guild.botInstalled).map((guild) => guild.id));
    if (seen.current === null) {
      seen.current = installed;
      return;
    }
    const fresh = live.data.guilds.find((guild) => guild.botInstalled && !seen.current?.has(guild.id));
    if (!fresh) return;
    rememberGuild(me.user.id, fresh.id, localStorage);
    navigate(`/app/${fresh.id}`, { replace: true });
  }, [live.data, me.user.id, navigate]);

  if (live.loading && !live.data) return <div className="skeleton" />;
  const pending = manageableUninstalled(guilds);
  return (
    <section className="narrow">
      <h1>Add server</h1>
      {!inviteUrl ? (
        <StateMessage title="The install link isn't available.">A server admin can add CorpBot from Discord.</StateMessage>
      ) : pending.length === 0 ? (
        <p className="muted">Every server you can manage already has CorpBot.</p>
      ) : (
        pending.map((guild) => (
          <a key={guild.id} className="row" href={withGuildInvite(inviteUrl, guild.id)} target="_blank" rel="noopener noreferrer">
            <strong className="truncate">{guild.name}</strong>
            <span>Add</span>
          </a>
        ))
      )}
      <p className="actions">
        <button type="button" className="pill ghost" onClick={() => live.reload()}>
          Check again
        </button>
        <a href="/api/auth/discord/start">Don't see your server? Sign in again</a>
      </p>
    </section>
  );
}

export function Overview() {
  const { guildId = "" } = useParams();
  const navigate = useNavigate();
  const { guilds, inviteUrl, me, preferences, setOverviewAccent } = useShell();
  const guild = guilds.find((item) => item.id === guildId);
  const [rangeState, setRangeState] = useState<{ guildId: string; range: OverviewRange }>({
    guildId,
    range: preferences.defaultRange,
  });
  if (rangeState.guildId !== guildId) setRangeState({ guildId, range: preferences.defaultRange });
  const range = rangeState.guildId === guildId ? rangeState.range : preferences.defaultRange;
  const guildReady = Boolean(guild?.botInstalled && isGuildId(guildId));
  const overview = useGet<Overview>(guildReady ? `/api/guilds/${guildId}/overview` : null, 15000);
  const history = useGet<OverviewHistory>(guildReady ? `/api/guilds/${guildId}/overview/history?range=${range}` : null, 15000);
  const syncedBalance = useRef<number | null>(null);

  const syncedGuild = useRef(guildId);
  if (syncedGuild.current !== guildId) {
    syncedGuild.current = guildId;
    syncedBalance.current = null;
  }

  useEffect(() => {
    if (overview.status !== 403 && history.status !== 403) return;
    forgetGuild(me.user.id, localStorage);
    navigate("/app", { replace: true });
  }, [history.status, me.user.id, navigate, overview.status]);

  const historyReady =
    history.data && history.data.guildId === guildId && history.data.range === range && overviewHistorySchema.safeParse(history.data).success
      ? history.data
      : null;
  const chartable = Boolean(historyReady && historyReady.coverage !== "none" && historyReady.points.length > 0 && historyReady.change !== null);
  const heldAccent = useRef<{ guildId: string; accent: Accent }>({ guildId, accent: "gain" });
  const accent = resolveOverviewAccent(guildId, historyReady?.change ?? null, chartable, history.loading, heldAccent.current);
  if (chartable || !history.loading) heldAccent.current = { guildId, accent };

  useEffect(() => {
    setOverviewAccent(accent);
  }, [accent, setOverviewAccent]);

  useEffect(() => {
    return () => setOverviewAccent("gain");
  }, [setOverviewAccent]);

  useEffect(() => {
    if (!historyReady || historyReady.coverage === "none" || historyReady.closing === null) return;
    if (overview.data?.balance == null || historyReady.closing === overview.data.balance) return;
    if (syncedBalance.current === overview.data.balance) return;
    syncedBalance.current = overview.data.balance;
    history.reload();
  }, [history, historyReady, overview.data?.balance]);

  const parsed = overview.data && overviewSchema.safeParse(overview.data).success ? overview.data : null;
  const overviewFailed = Boolean(guild?.botInstalled && overview.status !== 403 && !parsed && !overview.loading);
  usePageFault(overviewFailed, overview.reload);
  if (!guild) return null;
  if (!guild.botInstalled) return <Install name={guild.name} inviteUrl={inviteUrl} />;
  if (overview.status === 403) return <div className="skeleton" />;
  if (!parsed) {
    if (overview.loading) return <div className="skeleton" />;
    return null;
  }
  if (parsed.balance === null) return <Install name={parsed.guildName} inviteUrl={inviteUrl} />;

  const money = (amount: number) => formatMoney(amount, parsed.moneyUnit, parsed.currencySymbol);
  const signed = (amount: number) => formatSignedMoney(amount, parsed.moneyUnit, parsed.currencySymbol);
  const headline =
    historyReady && historyReady.coverage !== "none" && historyReady.closing !== null ? historyReady.closing : parsed.balance;
  const historyFailed = !history.loading && (!historyReady || historyReady.coverage === "none");
  const change = chartable && historyReady ? historyReady.change : null;
  const changeClass = change === null ? "muted" : change > 0 ? "gain" : change < 0 ? "loss" : "muted";

  return (
    <section className="overview">
      <div className="overview-metric">
        <p className="metric-label">Cash balance · {parsed.currencyName}</p>
        <h1 className="metric-value">{money(headline)}</h1>
        {change !== null && historyReady ? (
          <p className={`metric-change ${changeClass}`}>
            {signed(change)}
            {historyReady.changePercent !== null ? ` (${formatChangePercent(historyReady.changePercent)})` : ""}
            <span className="period">{historyReady.period.label}</span>
          </p>
        ) : history.loading ? (
          <p className="metric-change muted">Loading this period.</p>
        ) : null}
      </div>
      <CorporationList guildId={guildId} corporations={parsed.corporations} onRetry={() => overview.reload()} />
      <div className="overview-chart">
        {chartable && historyReady && historyReady.change !== null ? (
          <BalanceChart
            points={historyReady.points}
            change={historyReady.change}
            formatValue={money}
            formatTime={(iso) => formatChartTime(iso, preferences.timeFormat)}
            interpolation={preferences.chartStyle}
          />
        ) : history.loading ? (
          <div className="skeleton-block" />
        ) : null}
        {historyReady?.coverage === "partial" ? <p className="muted">Earlier history isn't available for this period.</p> : null}
        {historyFailed ? (
          <p className="muted">
            History unavailable.{" "}
            <button type="button" className="linkish" onClick={() => history.reload()}>
              Retry
            </button>
          </p>
        ) : null}
      </div>
      <div className="overview-ranges">
        <RangeTabs value={range} accent={accent} onChange={(next) => setRangeState({ guildId, range: next })} />
      </div>
      {parsed.availableCash !== null && showAvailableCash(parsed.basis, parsed.availableCash) ? (
        <div className="overview-cash line-row">
          <span>Available cash</span>
          <span>{money(parsed.availableCash)}</span>
        </div>
      ) : null}
      <div className="overview-breakdown">
        {chartable && historyReady ? <ChangeBreakdown rows={historyReady.breakdown} formatAmount={signed} /> : null}
      </div>
    </section>
  );
}

export function CompanyPage() {
  const { guildId = "", companyId = "" } = useParams();
  const { me } = useShell();
  const now = useNow();
  const idsReady = isGuildId(guildId) && isCompanyId(companyId);
  const state = useGet<CompanyDetail>(idsReady ? `/api/guilds/${guildId}/corporations/${companyId}` : null, 15_000);
  const parsedCompany = state.data ? companyDetailSchema.safeParse(state.data) : null;
  const failure = state.error || !parsedCompany?.success ? companyLoadFailure(state.status) : null;
  const companyFailed = Boolean(idsReady && !state.loading && failure && !failure.missing);
  usePageFault(companyFailed, state.reload);
  if (!idsReady) return null;
  if (state.loading && !state.data) return <div className="skeleton" />;
  if (failure?.missing) {
    return (
      <StateMessage title={failure.title}>
        <Link to={`/app/${guildId}/corporations`}>Back to the registry</Link>
      </StateMessage>
    );
  }
  if (failure || !parsedCompany?.success) return null;
  const company = parsedCompany.data;
  const pendingOffers = company.isCeo ? company.pendingOffers.filter((offer) => Date.parse(offer.expiresAt) > now) : [];
  const slogan = company.intro.trim();
  const status = company.listingStatus === "public" ? "Publicly listed" : "Privately held";
  const memberTotal = company.members.length > 0 ? company.members.length : company.memberCount;
  const sharesByUser = new Map<string, number>();
  for (const holding of company.holdings) {
    if (holding.holderType === "user") sharesByUser.set(holding.holderId, holding.shares);
  }
  return (
    <section className="narrow corp-page">
      <header className="corp-header">
        <div className="corp-identity">
          <Logo guildId={guildId} companyId={company.id} name={company.name} version={company.logoVersion} large />
          <div className="corp-identity-text">
            <div className="corp-name-row">
              <h1>{company.name}</h1>
              <span className="corp-status">{status}</span>
            </div>
            {slogan ? <p className="corp-slogan">{slogan}</p> : null}
          </div>
        </div>
        {company.threadUrl ? (
          <a className="pill ghost corp-discord" href={company.threadUrl} target="_blank" rel="noopener noreferrer">
            View on Discord
          </a>
        ) : null}
      </header>
      <dl className="corp-summary">
        <div className="corp-stat">
          <dt>Treasury</dt>
          <dd>{formatMoney(company.treasury, company.moneyUnit, company.currencySymbol)}</dd>
        </div>
        <div className="corp-stat">
          <dt>Shares outstanding</dt>
          <dd>{company.issuedShares.toLocaleString("en-US")}</dd>
        </div>
        <div className="corp-stat">
          <dt>Members</dt>
          <dd>{memberTotal.toLocaleString("en-US")}</dd>
        </div>
        <div className="corp-stat">
          <dt>Corporate efficiency</dt>
          <dd>{formatCorporateEfficiency(company.corporateEfficiency)}</dd>
        </div>
        <div className="corp-stat">
          <dt>Chief executive</dt>
          <dd>{company.ceoUserId ? company.ceoName : "Vacant"}</dd>
        </div>
      </dl>
      {company.capabilities && company.capabilities.governance.state !== "dark" ? (
        <GovernancePanel
          guildId={guildId}
          companyId={company.id}
          viewerUserId={me.user.id}
          paused={!company.capabilities.governance.canMutate}
        />
      ) : null}
      <h2 className="section">Members</h2>
      {company.members.length > 0 ? (
        <ul className="member-list">
          {company.members.map((member) => {
            const labels = [
              member.userId === company.ceoUserId ? "Chief executive" : null,
              member.userId === company.founderUserId ? "Founder" : null,
            ].filter((label): label is string => label !== null);
            const shares = sharesByUser.get(member.userId);
            return (
              <li className="member-row" key={member.userId}>
                <div className="member-main">
                  <Avatar
                    className="avatar"
                    src={discordAvatarUrl(member.userId, member.avatar ?? (member.userId === me.user.id ? me.user.avatar : null))}
                    label={member.name}
                  />
                  <div className="member-copy">
                    <strong className="member-name">{member.name}</strong>
                    <MemberSubtitle name={member.name} title={null} labels={labels} />
                  </div>
                </div>
                {shares !== undefined ? <span className="member-shares">{shareCountLabel(shares)}</span> : null}
                {company.isCeo && member.wage !== null ? (
                  <MemberWage
                    guildId={guildId}
                    companyId={company.id}
                    userId={member.userId}
                    name={member.name}
                    wage={member.wage}
                    moneyUnit={company.moneyUnit}
                    currencySymbol={company.currencySymbol}
                    onSaved={state.reload}
                  />
                ) : null}
                <MemberMenu
                  userId={member.userId}
                  name={member.name}
                  onFire={
                    company.isCeo && member.userId !== company.ceoUserId
                      ? () =>
                          apiSend(`/api/guilds/${guildId}/corporations/${company.id}/members/${member.userId}/fire`, "POST", {}).then(() => {
                            state.reload();
                          })
                      : undefined
                  }
                  onLeave={
                    !company.isCeo && member.userId === me.user.id
                      ? () =>
                          apiSend(`/api/guilds/${guildId}/corporations/${company.id}/members/${member.userId}/leave`, "POST", {}).then(() => {
                            state.reload();
                          })
                      : undefined
                  }
                />
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="muted">No members.</p>
      )}
      <h2 className="section">Shareholders</h2>
      {company.holdings.length > 0 ? (
        <ul className="member-list">
          {company.holdings.map((holding) => {
            const percent = ownershipPercent(holding.shares, company.issuedShares);
            return (
              <li className="member-row" key={`${holding.holderType}:${holding.holderId}`}>
                <div className="member-main">
                  <div className="member-copy">
                    <strong className="member-name">{holding.holderName}</strong>
                    <div className="member-sub">
                      <span>{holding.holderType === "company" ? "Corporation" : "Shareholder"}</span>
                    </div>
                  </div>
                </div>
                <span className="member-shares">
                  {shareCountLabel(holding.shares)}
                  {percent !== null ? ` · ${formatOwnership(percent)}` : ""}
                </span>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="muted">No shareholders.</p>
      )}
      {pendingOffers.length > 0 ? (
        <>
          <h2 className="section">Pending job offers</h2>
          <ul className="member-list">
            {pendingOffers.map((offer) => (
              <li className="member-row" key={offer.id}>
                <div className="member-main">
                  <Avatar
                    className="avatar"
                    src={discordAvatarUrl(offer.recipientUserId, offer.avatar ?? (offer.recipientUserId === me.user.id ? me.user.avatar : null))}
                    label={offer.name}
                  />
                  <div className="member-copy">
                    <strong className="member-name">{offer.name}</strong>
                    <div className="member-sub">
                      <span>{formatTimeRemaining(offer.expiresAt, now)}</span>
                    </div>
                  </div>
                </div>
                <div className="member-wage">
                  <span className="member-wage-label">Daily wage</span>
                  <span className="member-shares">{formatMoney(offer.wage, company.moneyUnit, company.currencySymbol)}</span>
                </div>
                <OfferMenu
                  userId={offer.recipientUserId}
                  name={offer.name}
                  onRescind={() =>
                    apiSend(`/api/guilds/${guildId}/corporations/${company.id}/offers/${offer.id}/rescind`, "POST", {}).then(() => {
                      state.reload();
                    })
                  }
                />
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}

function useNow(intervalMs = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

function MemberSubtitle({
  name,
  title,
  labels,
  canEditTitle = false,
}: {
  name: string;
  title: string | null;
  labels: string[];
  canEditTitle?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [current, setCurrent] = useState(title ?? "");
  const [draft, setDraft] = useState(title ?? "");
  const shown = current.trim();
  if (!canEditTitle && !shown && labels.length === 0) return null;
  return (
    <div className="member-sub">
      {editing ? (
        <form
          className="member-title-edit"
          onSubmit={(event) => {
            event.preventDefault();
            setCurrent(draft.trim());
            setEditing(false);
          }}
        >
          <input
            aria-label={`Company title for ${name}`}
            value={draft}
            maxLength={80}
            autoFocus
            onChange={(event) => setDraft(event.target.value)}
          />
          <button className="pill" type="submit">
            Save
          </button>
          <button
            className="pill ghost"
            type="button"
            onClick={() => {
              setDraft(current);
              setEditing(false);
            }}
          >
            Cancel
          </button>
        </form>
      ) : (
        <>
          {shown ? <span className="member-title">{shown}</span> : null}
          {canEditTitle ? (
            <button
              type="button"
              className="icon-button"
              aria-label={`Edit title for ${name}`}
              onClick={() => {
                setDraft(current);
                setEditing(true);
              }}
            >
              <Pencil size={14} aria-hidden="true" />
            </button>
          ) : null}
        </>
      )}
      {labels.length > 0 ? <span>{labels.join(" · ")}</span> : null}
    </div>
  );
}

function shareCountLabel(shares: number): string {
  return `${shares.toLocaleString("en-US")} ${shares === 1 ? "share" : "shares"}`;
}

function MemberWage({
  guildId,
  companyId,
  userId,
  name,
  wage,
  moneyUnit,
  currencySymbol,
  onSaved,
}: {
  guildId: string;
  companyId: string;
  userId: string;
  name: string;
  wage: number;
  moneyUnit: CompanyDetail["moneyUnit"];
  currencySymbol: string;
  onSaved: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(String(wage));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const amount = formatMoney(wage, moneyUnit, currencySymbol);
  if (!editing) {
    return (
      <div className="member-wage">
        <span className="member-wage-label">Wage</span>
        <span className="member-shares">{amount}</span>
        <button
          type="button"
          className="icon-button"
          aria-label={`Edit wage for ${name}`}
          onClick={() => {
            setDraft(String(wage));
            setError(null);
            setEditing(true);
          }}
        >
          <Pencil size={14} aria-hidden="true" />
        </button>
      </div>
    );
  }
  return (
    <form
      className="member-wage-edit"
      onSubmit={(event) => {
        event.preventDefault();
        const trimmed = draft.trim();
        if (!/^\d+$/.test(trimmed)) {
          setError("Enter a whole amount.");
          return;
        }
        const next = Number(trimmed);
        if (!Number.isSafeInteger(next)) {
          setError("Enter a whole amount.");
          return;
        }
        setSaving(true);
        setError(null);
        void apiSend(`/api/guilds/${guildId}/corporations/${companyId}/members/${userId}/wage`, "PATCH", { wage: next })
          .then(() => {
            setEditing(false);
            onSaved();
          })
          .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "Not saved."))
          .finally(() => setSaving(false));
      }}
    >
      <label className="member-wage-label" htmlFor={`wage-${userId}`}>
        Wage
      </label>
      <input
        id={`wage-${userId}`}
        aria-label={`Wage for ${name}`}
        inputMode="numeric"
        value={draft}
        autoFocus
        onChange={(event) => setDraft(event.target.value)}
      />
      <button className="pill" type="submit" disabled={saving}>
        {saving ? "Saving" : "Save"}
      </button>
      <button
        className="pill ghost"
        type="button"
        disabled={saving}
        onClick={() => {
          setDraft(String(wage));
          setError(null);
          setEditing(false);
        }}
      >
        Cancel
      </button>
      {error ? <span className="loss">{error}</span> : null}
    </form>
  );
}

type NumericDrafts = {
  workMin: string;
  workMax: string;
  workCooldownSeconds: string;
  filingFee: string;
  minStartingCapital: string;
  corporationCap: string;
  memberCap: string;
};

function numericDraftsFrom(settings: GuildSettings): NumericDrafts {
  return {
    workMin: String(settings.workMin),
    workMax: String(settings.workMax),
    workCooldownSeconds: String(settings.workCooldownSeconds),
    filingFee: String(settings.filingFee),
    minStartingCapital: String(settings.minStartingCapital),
    corporationCap: String(settings.corporationCap),
    memberCap: String(settings.memberCap),
  };
}

export function Settings() {
  const { guildId = "" } = useParams();
  const state = useGet<SettingsResponse>(isGuildId(guildId) ? `/api/guilds/${guildId}/settings` : null);
  const [form, setForm] = useState<GuildSettings | null>(null);
  const [numbers, setNumbers] = useState<NumericDrafts | null>(null);
  const [rateText, setRateText] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!state.data) return;
    setForm(state.data.settings);
    setNumbers(numericDraftsFrom(state.data.settings));
    setRateText(String(state.data.settings.corporateRevenueRateBps / 100));
  }, [state.data]);
  const settingsFailed = Boolean(
    isGuildId(guildId) && state.status !== 403 && !state.loading && (state.error || !state.data || !settingsResponseSchema.safeParse(state.data).success),
  );
  usePageFault(settingsFailed, state.reload);
  if (!isGuildId(guildId)) return null;
  if (state.status === 403) return <StateMessage title="An admin has to change the wage.">Manage Server is the office that edits this.</StateMessage>;
  if (state.loading && !state.data) return <div className="skeleton" />;
  if (state.error || !state.data || !settingsResponseSchema.safeParse(state.data).success) {
    return null;
  }
  if (!form || !numbers) return <div className="skeleton" />;
  return (
    <section className="narrow">
      <h1>Settings</h1>
      <p className="lede">These numbers are what /work pays in this server, starting with the next command.</p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const workMin = parseWholeSetting(numbers.workMin);
          const workMax = parseWholeSetting(numbers.workMax);
          const workCooldownSeconds = parseWholeSetting(numbers.workCooldownSeconds);
          const filingFee = parseWholeSetting(numbers.filingFee);
          const minStartingCapital = parseWholeSetting(numbers.minStartingCapital);
          const corporationCap = parseWholeSetting(numbers.corporationCap);
          const memberCap = parseWholeSetting(numbers.memberCap);
          const corporateRevenueRateBps = parsePercentSetting(rateText);
          if (
            workMin === null ||
            workMax === null ||
            workCooldownSeconds === null ||
            filingFee === null ||
            minStartingCapital === null ||
            corporationCap === null ||
            memberCap === null
          ) {
            setMessage("Enter a whole number for each numeric setting.");
            return;
          }
          if (corporateRevenueRateBps === null) {
            setMessage("Enter a corporate revenue rate.");
            return;
          }
          const parsed = parseGuildSettings({
            ...form,
            workMin,
            workMax,
            workCooldownSeconds,
            filingFee,
            minStartingCapital,
            corporationCap,
            memberCap,
            corporateRevenueRateBps,
          });
          if (!parsed.ok) {
            setMessage(parsed.message);
            return;
          }
          setSaving(true);
          setMessage(null);
          void apiSend(`/api/guilds/${guildId}/settings`, "PATCH", parsed.value)
            .then(() => setMessage("Saved."))
            .catch((error: unknown) => setMessage(error instanceof Error ? error.message : "Not saved."))
            .finally(() => setSaving(false));
        }}
      >
        <label className="field">
          <span>Minimum</span>
          <input type="number" value={numbers.workMin} min={0} onChange={(event) => setNumbers({ ...numbers, workMin: event.target.value })} />
        </label>
        <label className="field">
          <span>Maximum</span>
          <input type="number" value={numbers.workMax} min={0} onChange={(event) => setNumbers({ ...numbers, workMax: event.target.value })} />
        </label>
        <label className="field">
          <span>Cooldown seconds</span>
          <input
            type="number"
            value={numbers.workCooldownSeconds}
            min={0}
            onChange={(event) => setNumbers({ ...numbers, workCooldownSeconds: event.target.value })}
          />
        </label>
        <label className="field">
          <span>Currency name</span>
          <input type="text" value={form.currencyName} maxLength={32} onChange={(event) => setForm({ ...form, currencyName: event.target.value })} />
        </label>
        <label className="field">
          <span>Symbol</span>
          <input type="text" value={form.currencySymbol} maxLength={8} onChange={(event) => setForm({ ...form, currencySymbol: event.target.value })} />
        </label>
        <h2 className="section">Incorporation</h2>
        <p className="lede">Filing fee and opening capital are whole units of this server's currency. Zero is allowed. A new corporation is not posted to Discord until a forum is set.</p>
        <label className="field">
          <span>Filing fee</span>
          <input type="number" value={numbers.filingFee} min={0} onChange={(event) => setNumbers({ ...numbers, filingFee: event.target.value })} />
        </label>
        <label className="field">
          <span>Minimum starting capital</span>
          <input
            type="number"
            value={numbers.minStartingCapital}
            min={0}
            onChange={(event) => setNumbers({ ...numbers, minStartingCapital: event.target.value })}
          />
        </label>
        <label className="field">
          <span>Corporation cap</span>
          <input
            type="number"
            value={numbers.corporationCap}
            min={0}
            max={1_000_000}
            onChange={(event) => setNumbers({ ...numbers, corporationCap: event.target.value })}
          />
          <span>New corporations stop once this many exist. Lowering the cap leaves the ones already open until the total falls under it.</span>
        </label>
        <label className="field">
          <span>Member cap</span>
          <input
            type="number"
            value={numbers.memberCap}
            min={1}
            max={1_000_000}
            onChange={(event) => setNumbers({ ...numbers, memberCap: event.target.value })}
          />
          <span>The chief executive counts. Lowering the cap leaves current members until the roster falls under it.</span>
        </label>
        <label className="field">
          <span>Corporate revenue rate</span>
          <input
            type="number"
            value={rateText}
            min={0}
            max={100}
            step={0.01}
            onChange={(event) => setRateText(event.target.value)}
          />
          <span>
            Percent of a member's wage the corporation earns when that member works for it. 10 is 10%. The member keeps their full wage. Corporate
            efficiency lowers this once the roster is past about a quarter of the member cap. Zero earns the corporation nothing.
          </span>
        </label>
        <ForumField guildId={guildId} value={form.forumChannelId} onChange={(forumChannelId) => setForm({ ...form, forumChannelId })} />
        <h2 className="section">Payroll</h2>
        <p className="lede">
          Each active member is paid their current wage from that corporation&apos;s treasury. If the treasury is short, the cash on hand is split in
          proportion to wages and the rest is forfeited.
        </p>
        <label className="field">
          <span>Pay cycle</span>
          <select value={form.payCycle} onChange={(event) => setForm({ ...form, payCycle: event.target.value as GuildSettings["payCycle"] })}>
            <option value="daily">Daily, 00:00 UTC</option>
          </select>
          <span>Payroll runs at the start of the cycle and uses the wages saved at that moment.</span>
        </label>
        <h2 className="section">Names</h2>
        <p className="lede">How members are named on corporation pages in this server.</p>
        <label className="field">
          <span>Member name</span>
          <select
            value={form.memberName}
            onChange={(event) => setForm({ ...form, memberName: event.target.value as GuildSettings["memberName"] })}
          >
            <option value="display_name">Display name</option>
            <option value="nickname">Server nickname</option>
            <option value="username">Username</option>
          </select>
          <span>{memberNameHint(form.memberName)}</span>
        </label>
        <label className="field check">
          <input type="checkbox" checked={form.workEnabled} onChange={(event) => setForm({ ...form, workEnabled: event.target.checked })} />
          <span>Work enabled</span>
        </label>
        <label className="field check">
          <input type="checkbox" checked={form.transfersEnabled} onChange={(event) => setForm({ ...form, transfersEnabled: event.target.checked })} />
          <span>Transfers enabled</span>
        </label>
        <label className="field check">
          <input type="checkbox" checked={form.companiesEnabled} onChange={(event) => setForm({ ...form, companiesEnabled: event.target.checked })} />
          <span>New corporations enabled</span>
        </label>
        {message ? <p className={message.startsWith("Saved") ? "gain" : "loss"}>{message}</p> : null}
        <button className="pill" type="submit" disabled={saving}>
          {saving ? "Saving" : "Save"}
        </button>
      </form>
      <Publications guildId={guildId} />
    </section>
  );
}

function memberNameHint(style: GuildSettings["memberName"]): string {
  if (style === "nickname") {
    return "The nickname set in this server. Someone without one is shown by their display name.";
  }
  if (style === "username") return "The unique account username. It is the same in every server.";
  return "Discord's display name, the name on their account. The username is used when they have not set one.";
}

function ForumField({ guildId, value, onChange }: { guildId: string; value: string | null; onChange: (value: string | null) => void }) {
  const forums = useGet<{ forums: { id: string; name: string; suitable: boolean; reason: string | null }[] }>(
    isGuildId(guildId) ? `/api/guilds/${guildId}/forums` : null,
  );
  const [awaiting, setAwaiting] = useState<number | null>(null);
  const refreshing = forums.loading || (awaiting !== null && forums.revision <= awaiting);
  const parsed = forums.data && forumListSchema.safeParse(forums.data).success ? forums.data : null;
  const selectId = `discord-forum-${guildId}`;
  return (
    <div className="field">
      <div className="field-head">
        <label htmlFor={selectId}>Discord forum</label>
        <button
          type="button"
          className="linkish"
          disabled={refreshing}
          onClick={() => {
            setAwaiting(forums.revision);
            forums.reload();
          }}
        >
          {refreshing ? "Refreshing" : "Refresh"}
        </button>
      </div>
      <select id={selectId} value={value ?? ""} onChange={(event) => onChange(event.target.value || null)}>
        <option value="">Publication off</option>
        {(parsed?.forums ?? []).map((forum) => (
          <option key={forum.id} value={forum.id} disabled={!forum.suitable && forum.id !== value}>
            {forum.name}
            {forum.suitable ? "" : " (unavailable)"}
          </option>
        ))}
      </select>
      {value ? (
        <span>Use Gallery View on that forum so a logo shows on the card.</span>
      ) : (
        <span>Discord publication is off. New corporations stay on the website until you choose a forum.</span>
      )}
      {parsed?.forums.find((forum) => forum.id === value && !forum.suitable)?.reason ? (
        <span>{parsed.forums.find((forum) => forum.id === value)?.reason}</span>
      ) : null}
      {parsed && parsed.forums.length === 0 ? <span>No Discord forums are available.</span> : null}
      {forums.error ? <p className="loss">{forums.error}</p> : null}
    </div>
  );
}

function Publications({ guildId }: { guildId: string }) {
  const state = useGet<{ publications: { companyId: string; name: string; state: string; threadUrl: string | null; errorMessage: string | null }[] }>(
    isGuildId(guildId) ? `/api/guilds/${guildId}/publications` : null,
  );
  const [note, setNote] = useState<string | null>(null);
  const [link, setLink] = useState<{ companyId: string; threadId: string; messageId: string } | null>(null);
  const parsed = state.data && publicationListSchema.safeParse(state.data).success ? state.data : null;
  if (!parsed) return null;
  return (
    <div>
      <h2 className="section">Forum listings</h2>
      <p className="muted">Changing the forum applies to future posts. A deleted or locked thread has to be retried or linked.</p>
      {parsed.publications.length === 0 ? <p className="muted">No forum listings.</p> : null}
      {parsed.publications.map((item) => (
        <div className="row" key={item.companyId}>
          <div>
            <strong>{item.name}</strong>
            <div className="muted">
              {publicationLabel(item.state)}
              {item.errorMessage ? ` — ${item.errorMessage}` : ""}
            </div>
          </div>
          <span className="actions">
            {item.threadUrl ? <a href={item.threadUrl}>Open</a> : null}
            <button
              type="button"
              className="linkish"
              onClick={() => {
                void apiSend(`/api/guilds/${guildId}/corporations/${item.companyId}/publication`, "POST", {
                  action: item.state === "not_published" ? "publish" : "retry",
                })
                  .then(() => {
                    setNote(`${item.name} will be posted.`);
                    state.reload();
                  })
                  .catch((error: unknown) => setNote(error instanceof Error ? error.message : "That wasn't posted."));
              }}
            >
              {item.state === "not_published" ? "Publish" : "Retry"}
            </button>
            <button
              type="button"
              className="linkish"
              onClick={() => setLink({ companyId: item.companyId, threadId: "", messageId: "" })}
            >
              Link post
            </button>
          </span>
        </div>
      ))}
      {link ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void apiSend(`/api/guilds/${guildId}/corporations/${link.companyId}/publication`, "POST", {
              action: "link",
              threadId: link.threadId,
              messageId: link.messageId,
            })
              .then(() => {
                setNote("Linked the existing post.");
                setLink(null);
                state.reload();
              })
              .catch((error: unknown) => setNote(error instanceof Error ? error.message : "Not linked."));
          }}
        >
          <label className="field">
            <span>Thread id</span>
            <input value={link.threadId} onChange={(event) => setLink({ ...link, threadId: event.target.value })} />
          </label>
          <label className="field">
            <span>Starter message id</span>
            <input value={link.messageId} onChange={(event) => setLink({ ...link, messageId: event.target.value })} />
          </label>
          <button className="pill" type="submit">
            Link
          </button>
        </form>
      ) : null}
      {note ? <p className="muted">{note}</p> : null}
    </div>
  );
}

function Logo({ guildId, companyId, name, version, large = false }: { guildId: string; companyId: string; name: string; version: string | null; large?: boolean }) {
  if (!version) {
    return (
      <span className={large ? "corp-logo large" : "corp-logo"} aria-hidden="true">
        {initials(name)}
      </span>
    );
  }
  return <img className={large ? "corp-logo large" : "corp-logo"} src={`/api/guilds/${guildId}/corporations/${companyId}/logo?v=${version}`} alt="" />;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).slice(0, 2);
  const letters = parts.map((part) => part[0] ?? "").join("");
  return letters.toUpperCase() || "C";
}

function publicationLabel(state: string | null): string {
  if (state === "published") return "Posted in the server forum.";
  if (state === "pending" || state === "publishing") return "The forum post is on its way.";
  if (state === "reconciling") return "Still posting to the forum.";
  if (state === "repair_required") return "The forum listing needs an admin to retry or link the existing post.";
  return "Discord publication is off.";
}

function Install({ name, inviteUrl }: { name: string; inviteUrl: string | null }) {
  return (
    <section className="narrow">
      <StateMessage title={`${name} does not have CorpBot yet.`}>Install it, then refresh this page. Existing records are kept if it was here before.</StateMessage>
      {inviteUrl ? (
        <a className="pill" href={inviteUrl}>
          Add to Discord
        </a>
      ) : null}
    </section>
  );
}
