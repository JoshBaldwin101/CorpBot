import type { GuildSummary, Me, PublicConfig } from "@corpbot/shared";
import { createContext, useContext } from "react";
import { NavLink, Navigate, Outlet, useNavigate, useParams } from "react-router";
import { Brand, ProfileMenu, StateMessage, UniversePicker } from "../components/ui";
import { apiSend, useGet } from "../lib/api";

type ShellValue = {
  me: Me;
  guilds: GuildSummary[];
  inviteUrl: string | null;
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
  const navigate = useNavigate();
  const { guildId } = useParams();

  if (me.status === 401 || guilds.status === 401) return <Navigate to="/?error=session" replace />;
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

  const value: ShellValue = { me: me.data, guilds: guilds.data.guilds, inviteUrl: config.data?.inviteUrl ?? null };
  const name = me.data.user.globalName || me.data.user.username;

  return (
    <ShellContext.Provider value={value}>
      <div className="app">
        <header className="app-bar">
          <Brand to="/app" />
          <nav className="nav-row desktop-nav" aria-label="Sections">
            {guildId ? (
              <>
                <NavLink to={`/app/${guildId}`} end className={({ isActive }) => (isActive ? "active" : "")}>
                  Overview
                </NavLink>
                <NavLink to={`/app/${guildId}/companies`} className={({ isActive }) => (isActive ? "active" : "")}>
                  Companies
                </NavLink>
                <NavLink to={`/app/${guildId}/settings`} className={({ isActive }) => (isActive ? "active" : "")}>
                  Wage
                </NavLink>
              </>
            ) : null}
          </nav>
          <div className="nav-row">
            <UniversePicker guilds={value.guilds} currentId={guildId} />
            <ProfileMenu
              name={name}
              onLogout={() => {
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
            <NavLink to={`/app/${guildId}`} end className={({ isActive }) => (isActive ? "active" : "")}>
              Overview
            </NavLink>
            <NavLink to={`/app/${guildId}/companies`} className={({ isActive }) => (isActive ? "active" : "")}>
              Companies
            </NavLink>
            <NavLink to={`/app/${guildId}/settings`} className={({ isActive }) => (isActive ? "active" : "")}>
              Wage
            </NavLink>
          </nav>
        ) : null}
      </div>
    </ShellContext.Provider>
  );
}
