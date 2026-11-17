import { Route, Routes } from "react-router";
import { Landing } from "./routes/Landing";
import { Companies, CompanyPage, GuildIndex, Overview, Settings } from "./routes/pages";
import { AppShell } from "./routes/shell";

export function App() {
  return (
    <Routes>
      <Route path="/" element={<Landing />} />
      <Route path="/app" element={<AppShell />}>
        <Route index element={<GuildIndex />} />
        <Route path=":guildId" element={<Overview />} />
        <Route path=":guildId/companies" element={<Companies />} />
        <Route path=":guildId/companies/:companyId" element={<CompanyPage />} />
        <Route path=":guildId/settings" element={<Settings />} />
      </Route>
    </Routes>
  );
}
