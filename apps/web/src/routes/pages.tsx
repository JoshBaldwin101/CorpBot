import {
  companyDetailSchema,
  companyListSchema,
  formatChangePercent,
  formatChartTime,
  formatMoney,
  formatSignedMoney,
  overviewHistorySchema,
  overviewSchema,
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
import { useEffect, useRef, useState } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router";
import { BalanceChart } from "../components/BalanceChart";
import { ChangeBreakdown } from "../components/ChangeBreakdown";
import { CorporationList } from "../components/CorporationList";
import { RangeTabs } from "../components/RangeTabs";
import { Money, StateMessage } from "../components/ui";
import { apiSend, useGet } from "../lib/api";
import { forgetGuild, manageableUninstalled, rememberGuild, selectGuild } from "../lib/guilds";
import { useShell } from "./shell";

export function GuildIndex() {
  const { guilds, inviteUrl, me } = useShell();
  const chosen = selectGuild(guilds, { userId: me.user.id, storage: localStorage });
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
          ? "Discord did not return a server for this account."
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
        <p className="muted">Every server you can manage already has CorpBot, or Discord didn't return one.</p>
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
  const { guilds, inviteUrl, me } = useShell();
  const guild = guilds.find((item) => item.id === guildId);
  const [rangeState, setRangeState] = useState<{ guildId: string; range: OverviewRange }>({ guildId, range: "1D" });
  if (rangeState.guildId !== guildId) setRangeState({ guildId, range: "1D" });
  const range = rangeState.guildId === guildId ? rangeState.range : "1D";
  const overview = useGet<Overview>(guild?.botInstalled ? `/api/guilds/${guildId}/overview` : null, 15000);
  const history = useGet<OverviewHistory>(guild?.botInstalled ? `/api/guilds/${guildId}/overview/history?range=${range}` : null, 15000);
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

  useEffect(() => {
    if (!historyReady || historyReady.coverage === "none" || historyReady.closing === null) return;
    if (overview.data?.balance == null || historyReady.closing === overview.data.balance) return;
    if (syncedBalance.current === overview.data.balance) return;
    syncedBalance.current = overview.data.balance;
    history.reload();
  }, [history, historyReady, overview.data?.balance]);

  if (!guild) {
    return (
      <StateMessage title="That server is not in this session.">
        <Link to="/app">Choose a server</Link>
      </StateMessage>
    );
  }
  if (!guild.botInstalled) return <Install name={guild.name} inviteUrl={inviteUrl} />;
  if (overview.status === 403) return <div className="skeleton" />;
  const parsed = overview.data && overviewSchema.safeParse(overview.data).success ? overview.data : null;
  if (!parsed) {
    if (overview.loading) return <div className="skeleton" />;
    return (
      <StateMessage title="Balance unavailable">
        {overview.error ?? "The balance could not be read."} Nothing was changed.{" "}
        <button type="button" className="linkish" onClick={() => overview.reload()}>
          Retry
        </button>
      </StateMessage>
    );
  }
  if (parsed.balance === null) return <Install name={parsed.guildName} inviteUrl={inviteUrl} />;

  const money = (amount: number) => formatMoney(amount, parsed.moneyUnit, parsed.currencySymbol);
  const signed = (amount: number) => formatSignedMoney(amount, parsed.moneyUnit, parsed.currencySymbol);
  const chartable = Boolean(historyReady && historyReady.coverage !== "none" && historyReady.points.length > 0 && historyReady.change !== null);
  const headline =
    historyReady && historyReady.coverage !== "none" && historyReady.closing !== null ? historyReady.closing : parsed.balance;
  const historyFailed = !history.loading && (!historyReady || historyReady.coverage === "none");
  const change = chartable && historyReady ? historyReady.change : null;
  const changeClass = change === null ? "muted" : change > 0 ? "gain" : change < 0 ? "loss" : "muted";

  return (
    <section className="overview">
      <div className="overview-metric">
        <p className="metric-label">Cash balance</p>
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
      <CorporationList
        guildId={guildId}
        corporations={parsed.corporations}
        companiesEnabled={parsed.features.companiesEnabled}
        onRetry={() => overview.reload()}
      />
      <div className="overview-chart">
        {chartable && historyReady ? (
          <BalanceChart points={historyReady.points} summary={periodSummary(historyReady, signed, money)} formatValue={money} formatTime={formatChartTime} />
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
        <RangeTabs value={range} onChange={(next) => setRangeState({ guildId, range: next })} />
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

function periodSummary(
  history: OverviewHistory,
  signed: (amount: number) => string,
  money: (amount: number) => string,
): string {
  if (history.closing === null || history.change === null) return "History unavailable.";
  const percent = history.changePercent === null ? "" : ` (${formatChangePercent(history.changePercent)})`;
  return `${history.period.label} ${signed(history.change)}${percent}. Balance ${money(history.closing)}. ${history.period.detail}.`;
}

export function Companies() {
  const { guildId = "" } = useParams();
  const { guilds } = useShell();
  const guild = guilds.find((item) => item.id === guildId);
  const state = useGet<{
    moneyUnit: "usd" | "custom";
    currencySymbol: string;
    companies: { id: string; name: string; treasury: number; isCeo: boolean; memberCount: number }[];
  }>(guild?.botInstalled ? `/api/guilds/${guildId}/companies` : null);
  if (!guild?.botInstalled) return <Install name={guild?.name ?? "This server"} inviteUrl={null} />;
  if (state.loading && !state.data) return <div className="skeleton" />;
  if (state.error || !state.data || !companyListSchema.safeParse(state.data).success) {
    return <StateMessage title="Corporations are unavailable.">{state.error}</StateMessage>;
  }
  const listed = state.data;
  return (
    <section className="narrow">
      <h1>Corporations</h1>
      {listed.companies.length === 0 ? <p className="muted">No corporations yet. In Discord, use /company create.</p> : null}
      {listed.companies.map((company) => (
        <Link className="row" key={company.id} to={`/app/${guildId}/companies/${company.id}`}>
          <div>
            <strong>{company.name}</strong>
            <div className="muted">
              {company.memberCount} {company.memberCount === 1 ? "member" : "members"}
              {company.isCeo ? " · CEO" : ""}
            </div>
          </div>
          <span>{formatMoney(company.treasury, listed.moneyUnit, listed.currencySymbol)}</span>
        </Link>
      ))}
    </section>
  );
}

export function CompanyPage() {
  const { guildId = "", companyId = "" } = useParams();
  const state = useGet<CompanyDetail>(`/api/guilds/${guildId}/companies/${companyId}`);
  if (state.loading && !state.data) return <div className="skeleton" />;
  if (state.error || !state.data || !companyDetailSchema.safeParse(state.data).success) {
    return <StateMessage title="That company is not in this server.">{state.error}</StateMessage>;
  }
  const company = state.data;
  return (
    <section className="narrow">
      <p className="muted">{company.isCeo ? "Chief executive" : company.joined ? "Employee" : "Corporation"}</p>
      <h1>{company.name}</h1>
      <Money amount={company.treasury} unit={company.moneyUnit} symbol={company.currencySymbol} />
      <p className="muted">
        CEO {company.ceoName}. Founder holds {company.founderShares} of {company.issuedShares} common shares.
      </p>
      <h2 className="section">Members</h2>
      {company.members.map((member) => (
        <div className="row" key={member.userId}>
          <strong>{member.name}</strong>
          <span className="muted">{member.userId === company.ceoUserId ? "CEO" : "Member"}</span>
        </div>
      ))}
    </section>
  );
}

export function Settings() {
  const { guildId = "" } = useParams();
  const state = useGet<SettingsResponse>(`/api/guilds/${guildId}/settings`);
  const [form, setForm] = useState<GuildSettings | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (state.data) setForm(state.data.settings);
  }, [state.data]);
  if (state.status === 403) return <StateMessage title="An admin has to change the wage.">Manage Server is the office that edits this.</StateMessage>;
  if (state.loading && !state.data) return <div className="skeleton" />;
  if (state.error || !state.data || !settingsResponseSchema.safeParse(state.data).success) {
    return <StateMessage title="Settings are unavailable.">{state.error}</StateMessage>;
  }
  if (!form) return <div className="skeleton" />;
  return (
    <section className="narrow">
      <h1>Wage</h1>
      <p className="lede">These numbers are what /work pays in this server, starting with the next command.</p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const parsed = parseGuildSettings(form);
          if (!parsed.ok) {
            setMessage(parsed.message);
            return;
          }
          setSaving(true);
          setMessage(null);
          void apiSend(`/api/guilds/${guildId}/settings`, "PATCH", parsed.value)
            .then(() => setMessage("Saved. The next /work uses this."))
            .catch((error: unknown) => setMessage(error instanceof Error ? error.message : "Not saved."))
            .finally(() => setSaving(false));
        }}
      >
        <label className="field">
          <span>Minimum</span>
          <input type="number" value={form.workMin} min={0} onChange={(event) => setForm({ ...form, workMin: Number(event.target.value) })} />
        </label>
        <label className="field">
          <span>Maximum</span>
          <input type="number" value={form.workMax} min={0} onChange={(event) => setForm({ ...form, workMax: Number(event.target.value) })} />
        </label>
        <label className="field">
          <span>Cooldown seconds</span>
          <input
            type="number"
            value={form.workCooldownSeconds}
            min={0}
            onChange={(event) => setForm({ ...form, workCooldownSeconds: Number(event.target.value) })}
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
          <span>New companies enabled</span>
        </label>
        {message ? <p className={message.startsWith("Saved") ? "gain" : "loss"}>{message}</p> : null}
        <button className="pill" type="submit" disabled={saving}>
          {saving ? "Saving" : "Save"}
        </button>
      </form>
    </section>
  );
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
