import type { PublicConfig } from "@corpbot/shared";
import { useSearchParams } from "react-router";
import { Brand } from "../components/ui";
import { useGet } from "../lib/api";

const errors: Record<string, string> = {
  signin: "Discord did not finish signing you in.",
  upstream: "The ledger could not open a session. Nothing was saved.",
  session: "Sign in again to continue.",
};

export function Landing() {
  const [params] = useSearchParams();
  const config = useGet<PublicConfig>("/api/config");
  const error = params.get("error");
  return (
    <div className="shell">
      <header className="topbar">
        <Brand />
        <a href="/api/auth/discord/start">Sign in</a>
      </header>
      <main className="hero">
        <p className="brand rise">
          <small>CORP INC.</small>
        </p>
        <h1 className="rise">Your server, incorporated.</h1>
        <p className="lede rise">
          Wages, wallets, and company treasuries for one Discord server. Nothing here spends real money, and nothing crosses into another server.
        </p>
        {error && errors[error] ? <p className="loss note">{errors[error]}</p> : null}
        <div className="actions">
          <a className="pill" href="/api/auth/discord/start">
            Sign in with Discord
          </a>
          {config.data?.inviteUrl ? (
            <a className="pill ghost" href={config.data.inviteUrl}>
              Add to Discord
            </a>
          ) : null}
        </div>
      </main>
    </div>
  );
}
