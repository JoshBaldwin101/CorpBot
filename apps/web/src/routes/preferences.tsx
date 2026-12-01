import { discordGuildIconUrl } from "@corpbot/shared";
import { ArrowLeft, Check, History, Info } from "lucide-react";
import { useState, type MouseEvent } from "react";
import { useNavigate } from "react-router";
import { RangeTabs } from "../components/RangeTabs";
import { Avatar } from "../components/ui";
import { installedGuilds } from "../lib/guilds";
import { TIME_FORMATS, type ChartStyle, type Preferences } from "../lib/preferences";
import { useShell } from "./shell";

const CHART_OPTIONS: { id: ChartStyle; title: string; caption: string }[] = [
  { id: "linear", title: "Linear", caption: "Connect balance changes with diagonal lines." },
  { id: "stepped", title: "Stepped", caption: "Display balance changes as discrete transactions." },
];

export function Preferences() {
  const navigate = useNavigate();
  const { guilds, preferences, setPreferences } = useShell();
  const installed = installedGuilds(guilds);
  const pinned = installed.some((guild) => guild.id === preferences.defaultGuild);

  function update(patch: Partial<Preferences>) {
    setPreferences({ ...preferences, ...patch });
  }

  return (
    <section className="narrow preferences">
      <div className="pref-title">
        <button type="button" className="pref-back" aria-label="Go back" onClick={() => navigate(-1)}>
          <ArrowLeft size={28} strokeWidth={2.25} aria-hidden="true" />
        </button>
        <h1>Preferences</h1>
      </div>
      <p className="lede">Personal settings for this device. They apply in every server.</p>

      <section className="pref-block">
        <h2>Default server</h2>
        <p className="pref-help muted">The server that opens when you come back.</p>
        <div className="pref-guilds" role="radiogroup" aria-label="Default server">
          <label className="pref-guild">
            <input
              type="radio"
              name="default-guild"
              checked={preferences.defaultGuild === "last"}
              onChange={() => update({ defaultGuild: "last" })}
            />
            <span className="server-icon" aria-hidden="true">
              <History size={14} />
            </span>
            <span className="truncate">Last visited</span>
          </label>
          {installed.map((guild) => (
            <label className="pref-guild" key={guild.id}>
              <input
                type="radio"
                name="default-guild"
                checked={preferences.defaultGuild === guild.id}
                onChange={() => update({ defaultGuild: guild.id })}
              />
              <Avatar className="server-icon" src={discordGuildIconUrl(guild.id, guild.icon)} label={guild.name} />
              <span className="truncate">{guild.name}</span>
            </label>
          ))}
        </div>
        {preferences.defaultGuild !== "last" && !pinned ? (
          <p className="muted">That server isn't available right now. Last visited is used instead.</p>
        ) : null}
      </section>

      <section className="pref-block">
        <h2>Chart style</h2>
        <p className="pref-help muted">How balance changes are drawn.</p>
        <div className="pref-cards" role="radiogroup" aria-label="Chart style">
          {CHART_OPTIONS.map((option) => {
            const selected = preferences.chartStyle === option.id;
            return (
              <label key={option.id} className="pref-card" data-selected={selected ? "true" : "false"}>
                <input
                  type="radio"
                  name="chart-style"
                  className="sr-only"
                  checked={selected}
                  onChange={() => update({ chartStyle: option.id })}
                />
                <span className="pref-card-head">
                  <span className="pref-card-title">
                    {option.title}
                    {option.id === "stepped" ? (
                      <InfoTip label="About stepped charts" text="Technically more accurate, maybe less visually dramatic." />
                    ) : null}
                  </span>
                  <span className="pref-mark" aria-hidden="true">
                    {selected ? <Check size={14} strokeWidth={2.75} /> : null}
                  </span>
                </span>
                <ChartPreview style={option.id} />
                <span className="pref-card-caption">{option.caption}</span>
              </label>
            );
          })}
        </div>
      </section>

      <section className="pref-block">
        <h2>Default chart timeframe</h2>
        <p className="pref-help muted">The period selected when you open a server.</p>
        <RangeTabs
          label="Default chart timeframe"
          value={preferences.defaultRange}
          onChange={(defaultRange) => update({ defaultRange })}
        />
      </section>

      <section className="pref-block">
        <h2>Time format</h2>
        <p className="pref-help muted">How times are shown.</p>
        <div className="ranges" role="group" aria-label="Time format">
          {TIME_FORMATS.map((format) => (
            <button
              key={format}
              type="button"
              aria-pressed={preferences.timeFormat === format}
              onClick={() => update({ timeFormat: format })}
            >
              {format === "12h" ? "12-hour" : "24-hour"}
            </button>
          ))}
        </div>
      </section>
    </section>
  );
}

function InfoTip({ label, text }: { label: string; text: string }) {
  const [open, setOpen] = useState(false);

  function stop(event: MouseEvent) {
    event.preventDefault();
    event.stopPropagation();
  }

  return (
    <span className="info-tip" data-open={open ? "true" : "false"} onClick={stop}>
      <button
        type="button"
        className="info-tip-button"
        aria-label={label}
        aria-describedby="stepped-chart-tip"
        onClick={(event) => {
          stop(event);
          setOpen(true);
        }}
        onBlur={() => setOpen(false)}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          setOpen(false);
          event.currentTarget.blur();
        }}
      >
        <Info size={16} aria-hidden="true" />
      </button>
      <span id="stepped-chart-tip" role="tooltip" className="info-tip-bubble">
        {text}
      </span>
    </span>
  );
}

function ChartPreview({ style }: { style: ChartStyle }) {
  const linear = "M 8 74 L 30 60 L 48 66 L 72 40 L 94 50 L 122 22 L 156 14";
  const stepped = "M 8 74 H 32 V 58 H 54 V 68 H 78 V 36 H 100 V 50 H 124 V 16 H 156";
  return (
    <svg className="pref-chart-preview" viewBox="0 0 164 92" aria-hidden="true">
      {[24, 48, 72].map((y) => (
        <line key={y} x1={0} x2={164} y1={y} y2={y} />
      ))}
      <path d={style === "linear" ? linear : stepped} />
    </svg>
  );
}
