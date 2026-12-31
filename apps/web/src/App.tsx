import { Navigate, Route, Routes, useParams } from "react-router";
import { Landing } from "./routes/Landing";
import { DevCorporation } from "./routes/dev-corporation";
import { DevOverview } from "./routes/dev-overview";
import { Companies } from "./routes/corporations";
import { CompanyPage } from "./routes/company";
import { AddServer, GuildIndex, Overview, Settings } from "./routes/pages";
import { NotificationsPage } from "./routes/notifications";
import { NotFound } from "./routes/not-found";
import { Preferences } from "./routes/preferences";
import { AppShell } from "./routes/shell";
import { CargoHome, CargoRunPage, CargoStart, PrivacyPage } from "./routes/cargo";

function LegacyCompanies() {
  const { guildId = "" } = useParams();
  return <Navigate to={`/app/${guildId}/corporations`} replace />;
}

function LegacyCompany() {
  const { guildId = "", companyId = "" } = useParams();
  return <Navigate to={`/app/${guildId}/corporations/${companyId}`} replace />;
}

export function App() {
  return (
    <Routes>
      <Route path="/" element={<Landing />} />
      <Route path="/privacy" element={<PrivacyPage />} />
      {import.meta.env.DEV ? <Route path="/dev/overview" element={<DevOverview />} /> : null}
      {import.meta.env.DEV ? <Route path="/dev/corporation" element={<DevCorporation />} /> : null}
      <Route path="/app" element={<AppShell />}>
        <Route index element={<GuildIndex />} />
        <Route path="preferences" element={<Preferences />} />
        <Route path="add-server" element={<AddServer />} />
        <Route path=":guildId" element={<Overview />} />
        <Route path=":guildId/corporations" element={<Companies />} />
        <Route path=":guildId/corporations/:companyId" element={<CompanyPage />} />
        <Route path=":guildId/companies" element={<LegacyCompanies />} />
        <Route path=":guildId/companies/:companyId" element={<LegacyCompany />} />
        <Route path=":guildId/notifications" element={<NotificationsPage />} />
        <Route path=":guildId/notifications/:notificationId" element={<NotificationsPage />} />
        <Route path=":guildId/settings" element={<Settings />} />
        <Route path=":guildId/cargo" element={<CargoHome />} />
        <Route path=":guildId/cargo/start" element={<CargoStart />} />
        <Route path=":guildId/cargo/:runId" element={<CargoRunPage />} />
        <Route path="*" element={<NotFound home="/app" />} />
      </Route>
      <Route path="*" element={<NotFound home="/" />} />
    </Routes>
  );
}
