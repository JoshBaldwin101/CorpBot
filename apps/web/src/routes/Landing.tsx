import { Github } from "lucide-react";
import { useSearchParams } from "react-router";
import { MarketBackdrop } from "../components/MarketBackdrop";
import { Taglines } from "../components/Taglines";
import { Brand } from "../components/ui";

const TEST_SERVER_INVITE = "https://discord.gg/GcvTZTfbRN";
const GITHUB_REPO = "https://github.com/JoshBaldwin101/CorpBot";

const errors: Record<string, string> = {
  signin: "Discord did not finish signing you in.",
  upstream: "Sign-in couldn't be completed. Nothing was saved.",
  session: "Sign in again to continue.",
};

export function Landing() {
  const [params] = useSearchParams();
  const error = params.get("error");
  const next = params.get("next");
  const signIn = next ? `/api/auth/discord/start?next=${encodeURIComponent(next)}` : "/api/auth/discord/start";
  return (
    <div className="shell landing">
      <MarketBackdrop />
      <div className="landing-shade" aria-hidden="true" />
      <header className="topbar">
        <Brand />
        <a href={signIn}>Sign in</a>
      </header>
      <main className="hero">
        <p className="brand rise">
          <small>CORP INC.</small>
        </p>
        <h1 className="rise">
          Your server,
          <br />
          incorporated.
        </h1>
        <Taglines />
        {error && errors[error] ? <p className="loss note">{errors[error]}</p> : null}
        <div className="actions">
          <a className="pill" href={signIn}>
            <svg className="discord-mark" viewBox="0 0 127.14 96.36" aria-hidden="true">
              <path
                fill="currentColor"
                d="M107.7,8.07A105.15,105.15,0,0,0,81.47,0a72.06,72.06,0,0,0-3.36,6.83A97.68,97.68,0,0,0,49,6.83,72.37,72.37,0,0,0,45.64,0,105.89,105.89,0,0,0,19.39,8.09C2.79,32.65-1.71,56.6.54,80.21h0A105.73,105.73,0,0,0,32.71,96.36,77.62,77.62,0,0,0,39.6,85.25a68.42,68.42,0,0,1-10.85-5.18c.91-.66,1.8-1.34,2.66-2a75.57,75.57,0,0,0,64.32,0c.87.71,1.76,1.39,2.66,2a68.68,68.68,0,0,1-10.87,5.19,77,77,0,0,0,6.89,11.1A105.25,105.25,0,0,0,126.6,80.22h0C129.24,52.84,122.09,29.11,107.7,8.07ZM42.45,65.69C36.18,65.69,31,60,31,53s5-12.74,11.43-12.74S54,46,53.89,53,48.84,65.69,42.45,65.69Zm42.24,0C78.41,65.69,73.25,60,73.25,53s5-12.74,11.44-12.74S96.23,46,96.12,53,91.08,65.69,84.69,65.69Z"
              />
            </svg>
            Sign in with Discord
          </a>
          <a className="pill test-server" href={TEST_SERVER_INVITE} target="_blank" rel="noopener noreferrer">
            Join the Discord
          </a>
          <span className="info-tip">
            <button className="pill ghost" type="button" disabled aria-describedby="add-discord-soon">
              Add to Discord
            </button>
            <span id="add-discord-soon" role="tooltip" className="info-tip-bubble">
              Coming soon! Join the Discord test server to try it out now.
            </span>
          </span>
        </div>
      </main>
      <div className="landing-foot">
        <a
          className="github-link"
          href={GITHUB_REPO}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="CorpBot on GitHub"
        >
          <Github aria-hidden="true" />
        </a>
        <a className="privacy-link" href="/privacy">
          Privacy
        </a>
      </div>
    </div>
  );
}
