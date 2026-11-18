import { Route, Routes } from "react-router";
import { Landing } from "./routes/Landing";
import { DevOverview } from "./routes/dev-overview";
import { AddServer, Companies, CompanyPage, GuildIndex, Overview, Settings } from "./routes/pages";
import { AppShell } from "./routes/shell";

export function App() {
  return (
    <Routes>
      <Route path="/" element={<Landing />} />
      {import.meta.env.DEV ? <Route path="/dev/overview" element={<DevOverview />} /> : null}
      <Route path="/app" element={<AppShell />}>
        <Route index element={<GuildIndex />} />
        <Route path="add-server" element={<AddServer />} />
        <Route path=":guildId" element={<Overview />} />
        <Route path=":guildId/companies" element={<Companies />} />
        <Route path=":guildId/companies/:companyId" element={<CompanyPage />} />
        <Route path=":guildId/settings" element={<Settings />} />
      </Route>
    </Routes>
  );
}
