import { Link } from "react-router";
import { Brand, StateMessage } from "../components/ui";

export function NotFound({ inApp = false }: { inApp?: boolean }) {
  const home = inApp ? "/app" : "/";
  const body = (
    <>
      <StateMessage title="This page is not here.">The address does not match a CorpBot screen.</StateMessage>
      <p className="actions">
        <Link className="pill" to={home}>
          {inApp ? "Return to the application" : "Return to CorpBot"}
        </Link>
      </p>
    </>
  );
  if (inApp) return body;
  return (
    <div className="shell not-found">
      <header className="topbar">
        <Brand />
        <Link to="/app">Open the application</Link>
      </header>
      <main className="not-found-main">{body}</main>
    </div>
  );
}
