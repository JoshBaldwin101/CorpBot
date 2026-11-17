import {
  companyDetailSchema,
  companyListSchema,
  overviewSchema,
  parseGuildSettings,
  settingsResponseSchema,
  type CompanyDetail,
  type GuildSettings,
  type Overview,
  type SettingsResponse,
} from "@corpbot/shared";
import { useEffect, useState } from "react";
import { Link, Navigate, useParams } from "react-router";
import { Activity, ChartEmpty, Money, StateMessage } from "../components/ui";
import { apiSend, useGet } from "../lib/api";
import { useShell } from "./shell";

export function GuildIndex() {
  const { guilds, inviteUrl } = useShell();
  const installed = guilds.find((guild) => guild.botInstalled);
  if (installed) return <Navigate to={`/app/${installed.id}`} replace />;
  if (guilds.length === 0) {
    return <StateMessage title="No servers yet.">Discord did not return a server for this account.</StateMessage>;
  }
  return (
    <section>
      <StateMessage title="CorpBot is not in these servers.">Add it to a server you manage, then come back and choose that universe.</StateMessage>
      {inviteUrl ? (
        <a className="pill" href={inviteUrl}>
          Add to Discord
        </a>
      ) : null}
      <div>
        {guilds.map((guild) => (
          <div className="row" key={guild.id}>
            <strong>{guild.name}</strong>
            <span className="muted">Not installed</span>
          </div>
        ))}
      </div>
    </section>
  );
}

export function Overview() {
  const { guildId = "" } = useParams();
  const { guilds, inviteUrl } = useShell();
  const guild = guilds.find((item) => item.id === guildId);
  const state = useGet<Overview>(guild?.botInstalled ? `/api/guilds/${guildId}/overview` : null, 15000);
  if (!guild) return <StateMessage title="That server is not in this session.">Choose another universe, or sign in again.</StateMessage>;
  if (!guild.botInstalled) return <Install name={guild.name} inviteUrl={inviteUrl} />;
  if (state.loading && !state.data) return <div className="skeleton" />;
  if (state.error || !state.data || !overviewSchema.safeParse(state.data).success) {
    return <StateMessage title="The ledger is unreachable.">{state.error} Nothing was changed.</StateMessage>;
  }
  const data = state.data;
  return (
    <section>
      {data.status === "pending_setup" ? <p className="gain note">Defaults are in effect. An admin can change the wage.</p> : null}
      {data.balance === null ? (
        <Install name={data.guildName} inviteUrl={inviteUrl} />
      ) : (
        <>
          <p className="muted">{data.currencyName}</p>
          <Money amount={data.balance} symbol={data.currencySymbol} />
          <ChartEmpty />
          <h2 className="section">Recent activity</h2>
          <Activity items={data.transactions} symbol={data.currencySymbol} />
        </>
      )}
    </section>
  );
}

export function Companies() {
  const { guildId = "" } = useParams();
  const { guilds } = useShell();
  const guild = guilds.find((item) => item.id === guildId);
  const state = useGet<{ companies: { id: string; name: string; treasury: number; isCeo: boolean; memberCount: number }[] }>(
    guild?.botInstalled ? `/api/guilds/${guildId}/companies` : null,
  );
  if (!guild?.botInstalled) return <Install name={guild?.name ?? "This server"} inviteUrl={null} />;
  if (state.loading && !state.data) return <div className="skeleton" />;
  if (state.error || !state.data || !companyListSchema.safeParse(state.data).success) {
    return <StateMessage title="Companies are unavailable.">{state.error}</StateMessage>;
  }
  return (
    <section>
      <h1 className="section">Companies</h1>
      {state.data.companies.length === 0 ? <p className="muted">No companies yet. In Discord, use /company create.</p> : null}
      {state.data.companies.map((company) => (
        <Link className="row" key={company.id} to={`/app/${guildId}/companies/${company.id}`}>
          <div>
            <strong>{company.name}</strong>
            <div className="muted">
              {company.memberCount} {company.memberCount === 1 ? "member" : "members"}
              {company.isCeo ? " · CEO" : ""}
            </div>
          </div>
          <span>{company.treasury}</span>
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
    <section>
      <p className="muted">{company.isCeo ? "Chief executive" : company.joined ? "Employee" : "Company"}</p>
      <h1>{company.name}</h1>
      <Money amount={company.treasury} symbol="treasury" />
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
    <section>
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
    <section>
      <StateMessage title={`${name} does not have CorpBot yet.`}>Install it, then refresh this page. Existing records are kept if it was here before.</StateMessage>
      {inviteUrl ? (
        <a className="pill" href={inviteUrl}>
          Add to Discord
        </a>
      ) : null}
    </section>
  );
}
