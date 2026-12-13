import { discordAvatarUrl, type GuildSummary, type Me, type PublicConfig } from "@corpbot/shared";
import { createContext, useContext, useEffect, useState } from "react";
import { NavLink, Navigate, Outlet, useLocation, useNavigate, useParams } from "react-router";
import { NotificationBell } from "../components/NotificationBell";
import { Brand, ProfileMenu, ServerMenu, StateMessage } from "../components/ui";
import { apiSend, useGet } from "../lib/api";
import { forgetGuild, rememberGuild } from "../lib/guilds";
import { DEFAULT_PREFERENCES, loadPreferences, savePreferences, type Preferences } from "../lib/preferences";
import type { Accent } from "../lib/trend";

type ShellValue = {
  me: Me;
  guilds: GuildSummary[];
  inviteUrl: string | null;
  preferences: Preferences;
  setPreferences: (next: Preferences) => void;
  setOverviewAccent: (accent: Accent) => void;
};

const ShellContext = createContext<ShellValue | null>(null);

export function useShell(): ShellValue {
  const value = useContext(ShellContext);
  if (!value) throw new Error("Missing app shell");
  return value;
}

export function AppShell() {
  const me = useGet<Me>("/api/me");
  const guilds = useGet<{ guilds: GuildSummary[] }>("/api/guilds");
  const config = useGet<PublicConfig>("/api/config");
  const [overviewAccent, setOverviewAccent] = useState<Accent>("gain");
  const navigate = useNavigate();
  const location = useLocation();
  const { guildId } = useParams();
  const knownGuilds = guilds.data?.guilds;
  const userId = me.data?.user.id;
  const [preferenceState, setPreferenceState] = useState<{ userId: string; preferences: Preferences } | null>(null);
  const preferences =
    userId == null
      ? DEFAULT_PREFERENCES
      : preferenceState?.userId === userId
        ? preferenceState.preferences
        : loadPreferences(userId, localStorage);
  if (userId && preferenceState?.userId !== userId) {
    setPreferenceState({ userId, preferences });
  }
  const current = knownGuilds?.find((guild) => guild.id === guildId);

  function setPreferences(next: Preferences) {
    if (!userId) return;
    savePreferences(userId, next, localStorage);
    setPreferenceState({ userId, preferences: loadPreferences(userId, localStorage) });
  }

  useEffect(() => {
    if (!guildId || !userId || !knownGuilds) return;
    if (!current) {
      forgetGuild(userId, localStorage);
      return;
    }
    if (current.botInstalled) rememberGuild(userId, guildId, localStorage);
  }, [current, guildId, knownGuilds, userId]);

  if (me.status === 401 || guilds.status === 401) {
    const next = encodeURIComponent(location.pathname);
    return <Navigate to={`/?error=session&next=${next}`} replace />;
  }
  if (me.loading || guilds.loading || !me.data || !guilds.data) {
    return (
      <div className="app">
        <div className="app-bar">
          <Brand to="/app" />
        </div>
        <main className="app-main">
          <div className="skeleton" />
        </main>
      </div>
    );
  }
  if (me.error || guilds.error) {
    return (
      <div className="app">
        <div className="app-bar">
          <Brand to="/app" />
        </div>
        <main className="app-main">
          <StateMessage title="The ledger is unreachable.">{me.error ?? guilds.error} Nothing was changed.</StateMessage>
        </main>
      </div>
    );
  }

  const value: ShellValue = {
    me: me.data,
    guilds: guilds.data.guilds,
    inviteUrl: config.data?.inviteUrl ?? null,
    preferences,
    setPreferences,
    setOverviewAccent,
  };
  const signedInId = me.data.user.id;
  const displayName = me.data.user.globalName?.trim() || me.data.user.username;

  return (
    <ShellContext.Provider value={value}>
      <div className="app" data-section={location.pathname.includes("/notifications") ? "notifications" : undefined}>
        <header className="app-bar">
          <div className="nav-cluster">
            <Brand to="/app" />
            <nav className="nav-row desktop-nav" aria-label="Sections">
              {guildId ? (
                <>
                  <NavLink to={`/app/${guildId}`} end data-accent={overviewAccent} className={({ isActive }) => (isActive ? "active" : "")}>
                    Overview
                  </NavLink>
                  <NavLink to={`/app/${guildId}/corporations`} className={({ isActive }) => (isActive ? "active" : "")}>
                    Corporations
                  </NavLink>
                  <NavLink to={`/app/${guildId}/notifications`} className={({ isActive }) => (isActive ? "active" : "")}>
                    Notifications
                  </NavLink>
                </>
              ) : null}
            </nav>
          </div>
          <div className="nav-row">
            {location.pathname === "/app/preferences" ? null : (
              <ServerMenu guilds={value.guilds} currentId={guildId} canAdd={Boolean(value.inviteUrl)} />
            )}
            {guildId && current?.botInstalled ? <NotificationBell guildId={guildId} /> : null}
            <ProfileMenu
              name={displayName}
              username={me.data.user.username}
              avatarUrl={discordAvatarUrl(signedInId, me.data.user.avatar)}
              onPreferences={() => navigate("/app/preferences")}
              onLogout={() => {
                forgetGuild(signedInId, localStorage);
                void apiSend("/api/auth/logout", "POST").finally(() => navigate("/"));
              }}
            />
          </div>
        </header>
        <main className="app-main">
          <Outlet />
        </main>
        {guildId ? (
          <nav className="tabs" aria-label="Sections">
            <NavLink to={`/app/${guildId}`} end data-accent={overviewAccent} className={({ isActive }) => (isActive ? "active" : "")}>
              Overview
            </NavLink>
            <NavLink to={`/app/${guildId}/corporations`} className={({ isActive }) => (isActive ? "active" : "")}>
              Corporations
            </NavLink>
          </nav>
        ) : null}
      </div>
    </ShellContext.Provider>
  );
}
