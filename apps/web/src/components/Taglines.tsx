import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";

// Add phrases here. They rotate in order. A "\n" forces a line break.
const PHRASES = [
  "Because friendship should have a board of directors.",
  "Hotdogs, Horseshoes, & Hostile takeovers.",
  "John Corp founded Corp Inc. in 1999 when he realized Discords could be profitable.",
  "Your friends. Your employees. Your competitors. All in one place.",
  "John Corp had a dream to help large businesses grow.",
  "We proudly thank Satan as our first angel investor.",
  "\"Have the quarterly report in my DMs by Friday or you're banned.\"",
  "Practice makes profit.",
  "Too big to fail, too small to regulate.",
  "Founded on the principles of profit, prosperity, and more profit.",
  "\"We're pleased to announce the acquisition of #general.\"",
  "While they're out partying...\nwe're doing layoffs.",
  "Your Discord server is now a publicly traded liability.",
  "\"I don't think we have it in the budget for an @everyone ping.\"",
  "Acquire your friends before the competition does.",
  "We're pivoting from hanging out to a more scalable social model.",
  "\"Does this mean I'm employed now?\"",
  "The CFO is addicted to gambling.",
  "\"I banned the SEC to buy us time, start deleting.\"",
  "And they say a relationship shouldn't be transactional...",
  "Every friendship is a startup. Most fail.",
  "\"We're exploring a merger with the other Discord.\"",
  "Nitro subscription is not a deductible business expense.",
  "The board has authorized a strategic acquisition of your e-girl.",
  "I used the corporate card to buy a new profile decoration.",
  "The average age of the board is 17, we're cooked.",
  "This meeting could have been a ping.",
  "Voting for the server admins compensation packages starts tomorrow.",
  "Your shitpost has been recorded by management.",
  "Following alleged financial crimes, John Corp has fled the server.",
  "The shareholders voted unanimously. It was one guy with six alts.",
  "Please stop referring to shareholder meetings as 'the boys getting on'.",
  "Your employment contract is a pinned message in #general.",
  "Labor laws don't exist on Discord.",
  "We're a family here. A family owned by an off-server holding corporation.",
];

const HOLD_MS = 5000;
const SWIPE_MS = 350;

function phraseAt(i: number): string {
  const phrase = PHRASES[i];
  if (phrase !== undefined) return phrase;
  const fallback = PHRASES[0];
  if (fallback === undefined) throw new Error("PHRASES must not be empty");
  return fallback;
}

function renderPhrase(text: string): ReactNode {
  return text.split("\n").map((line, i) => (
    <Fragment key={i}>
      {i > 0 ? <br /> : null}
      {line.trim()}
    </Fragment>
  ));
}

export function Taglines() {
  const [index, setIndex] = useState(0);
  const [prev, setPrev] = useState<number | null>(null);
  const indexRef = useRef(0);

  useEffect(() => {
    let timer = 0;
    const stop = () => window.clearInterval(timer);
    const tick = () => {
      const current = indexRef.current;
      const next = (current + 1) % PHRASES.length;
      indexRef.current = next;
      if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) setPrev(current);
      setIndex(next);
    };
    const start = () => {
      stop();
      if (document.hidden) return;
      timer = window.setInterval(tick, HOLD_MS);
    };
    const onVisibility = () => {
      if (document.hidden) stop();
      else start();
    };
    start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  useEffect(() => {
    if (prev === null) return;
    const timer = window.setTimeout(() => setPrev(null), SWIPE_MS);
    return () => window.clearTimeout(timer);
  }, [prev]);

  return (
    <div className="tagline" aria-live="off">
      <div className="tagline-track">
        <div className="tagline-sizer" aria-hidden="true">
          {PHRASES.map((phrase) => (
            <p key={phrase} className="tagline-line">
              {renderPhrase(phrase)}
            </p>
          ))}
        </div>
        {prev !== null ? (
          <p key={`out-${prev}`} className="tagline-line out" aria-hidden="true">
            {renderPhrase(phraseAt(prev))}
          </p>
        ) : null}
        <p key={index} className="tagline-line in">
          {renderPhrase(phraseAt(index))}
        </p>
      </div>
    </div>
  );
}
