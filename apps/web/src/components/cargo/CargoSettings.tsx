import { currencyInputUnit, moneyUnitFor } from "@corpbot/shared";
import { useMemo, useState } from "react";
import { UnitInput } from "../UnitInput";
import { apiSend, useGet } from "../../lib/api";
import { SearchSelect } from "./SearchSelect";

type CargoSettings = {
  enabled: boolean;
  reviewerRoleId: string | null;
  announcementChannelId: string | null;
  forumChannelId: string | null;
  forumTagIds: string[];
  voiceChannelMode: "all" | "listed";
  voiceChannelIds: string[];
  revision: number;
  rates: Record<string, string> | null;
  bonuses: { distanceBpsPer20km: number; speedBps: number; steamBps: number; sailBps: number } | null;
  limits: { minDistanceMetres: number; maxSpeedHundredths: number } | null;
};

type Channel = { id: string; name: string; type: number; tags?: { id: string; name: string }[] };
type Role = { id: string; name: string };
type Port = { id: string; name: string; abbreviation: string; active: boolean; revision: number };

const RATE_FIELDS = [
  ["coalMillionths", "Coal per piece"],
  ["oilMillionths", "Oil per litre"],
  ["largeCrateMillionths", "Large crate"],
  ["smallCrateMillionths", "Small crate"],
  ["carMillionths", "Cars"],
  ["log10mMillionths", "10 m log bundle"],
  ["log5mMillionths", "5 m log bundle"],
] as const;

function millionthsToUnits(value: string): string {
  try {
    const amount = BigInt(value);
    const whole = amount / 1_000_000n;
    const frac = amount % 1_000_000n;
    if (frac === 0n) return whole.toString();
    return `${whole}.${frac.toString().padStart(6, "0").replace(/0+$/, "")}`;
  } catch {
    return "";
  }
}

function unitsToMillionths(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (!/^[0-9]+(\.[0-9]+)?$/.test(trimmed)) return null;
  const [whole, frac = ""] = trimmed.split(".");
  const padded = `${frac}000000`.slice(0, 6);
  return (BigInt(whole || "0") * 1_000_000n + BigInt(padded || "0")).toString();
}

export function CargoSettings({ guildId }: { guildId: string }) {
  const settings = useGet<CargoSettings>(`/api/guilds/${guildId}/cargo/settings`);
  const channels = useGet<{ channels: Channel[] }>(`/api/guilds/${guildId}/cargo/channels`);
  const roles = useGet<{ roles: Role[] }>(`/api/guilds/${guildId}/cargo/roles`);
  const ports = useGet<{ ports: Port[] }>(`/api/guilds/${guildId}/cargo/ports`);
  const overview = useGet<{ settings: { currencyName: string; currencySymbol: string } }>(`/api/guilds/${guildId}/settings`);
  const [port, setPort] = useState("");
  const [abbr, setAbbr] = useState("");
  const [rates, setRates] = useState<Record<string, string>>({});
  const [voicePick, setVoicePick] = useState("");
  const [bonuses, setBonuses] = useState({ distanceBpsPer20km: 500, speedBps: 500, steamBps: 500, sailBps: 3500 });
  const displayedRates = useMemo(() => {
    const next: Record<string, string> = {};
    for (const [key] of RATE_FIELDS) next[key] = rates[key] ?? millionthsToUnits(settings.data?.rates?.[key] ?? "");
    return next;
  }, [rates, settings.data?.rates]);
  if (settings.error) return null;
  if (!settings.data) return null;
  const symbol = overview.data?.settings.currencySymbol ?? "";
  const currencyUnit = currencyInputUnit(moneyUnitFor(overview.data?.settings.currencyName ?? "", symbol), symbol);
  const textChannels = (channels.data?.channels ?? []).filter((channel) => channel.type === 0 || channel.type === 5);
  const forums = (channels.data?.channels ?? []).filter((channel) => channel.type === 15);
  const voices = (channels.data?.channels ?? []).filter((channel) => channel.type === 2 || channel.type === 13);
  const forum = forums.find((channel) => channel.id === settings.data?.forumChannelId);
  const tags = forum?.tags ?? [];
  const roleOptions = (roles.data?.roles ?? []).map((role) => ({ id: role.id, name: role.name }));
  const patch = (body: Record<string, unknown>) =>
    apiSend(`/api/guilds/${guildId}/cargo/settings`, "PATCH", { expectedRevision: settings.data?.revision, ...body }).then(() => settings.reload());
  return (
    <>
      <h2 className="section">Cargo runs</h2>
      <div className="cargo-section">
        <label className="field check">
          <input type="checkbox" checked={settings.data.enabled} onChange={(event) => void patch({ enabled: event.target.checked })} />
          <span>Cargo runs enabled</span>
        </label>
        <SearchSelect
          label="Reviewer role"
          value={settings.data.reviewerRoleId ?? ""}
          options={roleOptions}
          onChange={(id) => void patch({ reviewerRoleId: id || null })}
          placeholder="Search roles"
        />
        <SearchSelect
          label="Announcement channel"
          value={settings.data.announcementChannelId ?? ""}
          options={textChannels.map((channel) => ({ id: channel.id, name: `#${channel.name}` }))}
          onChange={(id) => void patch({ announcementChannelId: id || null })}
          placeholder="Search channels"
        />
        <SearchSelect
          label="Submission forum"
          value={settings.data.forumChannelId ?? ""}
          options={forums.map((channel) => ({ id: channel.id, name: `#${channel.name}` }))}
          onChange={(id) => void patch({ forumChannelId: id || null, forumTagIds: [] })}
          placeholder="Search forums"
        />
        {tags.length > 0 ? (
          <div className="cargo-field">
            <span>Forum tags</span>
            <div className="cargo-chips">
              {tags.map((tag) => {
                const selected = settings.data?.forumTagIds.includes(tag.id) ?? false;
                return (
                  <button
                    key={tag.id}
                    type="button"
                    className="cargo-chip"
                    aria-pressed={selected}
                    onClick={() => {
                      const next = selected
                        ? (settings.data?.forumTagIds ?? []).filter((id) => id !== tag.id)
                        : [...(settings.data?.forumTagIds ?? []), tag.id];
                      void patch({ forumTagIds: next });
                    }}
                  >
                    {tag.name}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}
        <label className="field check">
          <input
            type="checkbox"
            checked={settings.data.voiceChannelMode === "listed"}
            onChange={(event) => void patch({ voiceChannelMode: event.target.checked ? "listed" : "all" })}
          />
          <span>Only listed voice channels count</span>
        </label>
        {settings.data.voiceChannelMode === "listed" ? (
          <>
            <SearchSelect
              label="Add voice channel"
              value={voicePick}
              options={voices.map((channel) => ({ id: channel.id, name: channel.name }))}
              onChange={(id) => {
                setVoicePick("");
                if (!id || settings.data?.voiceChannelIds.includes(id)) return;
                void patch({ voiceChannelIds: [...(settings.data?.voiceChannelIds ?? []), id] });
              }}
              placeholder="Search voice channels"
            />
            {(settings.data.voiceChannelIds ?? []).map((id) => {
              const channel = voices.find((item) => item.id === id);
              return (
                <div className="cargo-kv" key={id}>
                  <span>{channel?.name ?? id}</span>
                  <button
                    className="linkish"
                    type="button"
                    onClick={() => void patch({ voiceChannelIds: (settings.data?.voiceChannelIds ?? []).filter((item) => item !== id) })}
                  >
                    Remove
                  </button>
                </div>
              );
            })}
          </>
        ) : null}
      </div>

      <h2 className="section">Ports</h2>
      {(ports.data?.ports ?? []).map((item) => (
        <div className="cargo-kv" key={item.id}>
          <span>
            {item.name} · {item.abbreviation}
          </span>
          <span className="muted">{item.active ? "Open" : "Closed"}</span>
          <button
            className="linkish"
            type="button"
            onClick={() => void apiSend(`/api/guilds/${guildId}/cargo/ports/${item.id}`, "PATCH", { expectedRevision: item.revision, active: !item.active }).then(() => ports.reload())}
          >
            {item.active ? "Close" : "Open"}
          </button>
          <button
            className="linkish"
            type="button"
            onClick={() => {
              const name = window.prompt("Port name", item.name)?.trim();
              const abbreviation = window.prompt("Abbreviation", item.abbreviation)?.trim();
              if (!name || !abbreviation) return;
              void apiSend(`/api/guilds/${guildId}/cargo/ports/${item.id}`, "PATCH", { expectedRevision: item.revision, name, abbreviation }).then(() => ports.reload());
            }}
          >
            Rename
          </button>
        </div>
      ))}
      <div className="cargo-pair">
        <label className="cargo-field">
          <span>Port name</span>
          <input value={port} onChange={(event) => setPort(event.target.value)} />
        </label>
        <label className="cargo-field">
          <span>Abbreviation</span>
          <input value={abbr} onChange={(event) => setAbbr(event.target.value)} />
        </label>
      </div>
      <button
        className="pill ghost"
        type="button"
        onClick={() =>
          void apiSend(`/api/guilds/${guildId}/cargo/ports`, "POST", { name: port, abbreviation: abbr }).then(() => {
            setPort("");
            setAbbr("");
            ports.reload();
          })
        }
      >
        Add port
      </button>

      <details className="cargo-section">
        <summary>Rates</summary>
        {RATE_FIELDS.map(([key, label]) => (
          <label className="cargo-field" key={key}>
            <span>{label}</span>
            <UnitInput
              unit={currencyUnit}
              inputMode="decimal"
              value={displayedRates[key] ?? ""}
              onChange={(event) => setRates((current) => ({ ...current, [key]: event.target.value }))}
            />
          </label>
        ))}
        {settings.data.bonuses ? (
          <div className="cargo-section">
            {(
              [
                ["distanceBpsPer20km", "Every 20 km"],
                ["speedBps", "Below 15 knots"],
                ["steamBps", "Steam"],
                ["sailBps", "Sail"],
              ] as const
            ).map(([key, label]) => (
              <label className="cargo-field" key={key}>
                <span>{label}</span>
                <UnitInput
                  unit="%"
                  inputMode="decimal"
                  value={String((bonuses[key] ?? settings.data?.bonuses?.[key] ?? 0) / 100)}
                  onChange={(event) => setBonuses((current) => ({ ...current, [key]: Math.round(Number(event.target.value) * 100) }))}
                />
              </label>
            ))}
          </div>
        ) : null}
        <button
          className="pill"
          type="button"
          onClick={() => {
            const next: Record<string, string> = {};
            for (const [key] of RATE_FIELDS) {
              const converted = unitsToMillionths(displayedRates[key] ?? "");
              if (converted === null) return;
              next[key] = converted;
            }
            void apiSend(`/api/guilds/${guildId}/cargo/rulesets`, "POST", {
              label: "Updated rates",
              rates: next,
              bonuses: settings.data?.bonuses ? { ...settings.data.bonuses, ...bonuses } : bonuses,
            }).then(() => {
              setRates({});
              settings.reload();
            });
          }}
        >
          Save rates
        </button>
      </details>

      <details className="cargo-section">
        <summary>Advanced</summary>
        <p className="cargo-note">Repair recreates the Discord cargo command if it is missing.</p>
        <button className="pill ghost" type="button" onClick={() => void apiSend(`/api/guilds/${guildId}/cargo/settings/repair`, "POST", {}).then(() => settings.reload())}>
          Repair
        </button>
        <CargoDelivery guildId={guildId} />
      </details>
    </>
  );
}

function CargoDelivery({ guildId }: { guildId: string }) {
  const delivery = useGet<{ jobs: { id: string; kind: string; status: string; lastError: string | null; runId: string | null }[] }>(`/api/guilds/${guildId}/cargo/delivery`);
  if (delivery.error) return <p className="cargo-note">Delivery jobs could not be loaded.</p>;
  const jobs = delivery.data?.jobs ?? [];
  return (
    <div className="cargo-section">
      <p className="cargo-note">Failed or waiting Discord posts stay here until they send or you retry them. A failed post does not undo the voyage.</p>
      {jobs.length === 0 ? <p>No waiting delivery jobs.</p> : null}
      {jobs.map((job) => (
        <div className="cargo-kv" key={job.id}>
          <span>
            {job.kind} · {job.status}
            {job.lastError ? ` · ${job.lastError}` : ""}
          </span>
          {job.status === "failed" || job.status === "held" ? (
            <button className="linkish" type="button" onClick={() => void apiSend(`/api/guilds/${guildId}/cargo/delivery/${job.id}/retry`, "POST", {}).then(() => delivery.reload())}>
              Retry
            </button>
          ) : null}
        </div>
      ))}
    </div>
  );
}
