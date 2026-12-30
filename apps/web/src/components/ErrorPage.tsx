import { useEffect } from "react";
import { Link } from "react-router";
import { errorPageCopy, type ErrorPageKind } from "../lib/error-page";
import { ErrorBackdrop } from "./ErrorBackdrop";
import { Brand } from "./ui";

export function ErrorPage({
  kind,
  home,
  onRetry,
}: {
  kind: ErrorPageKind;
  home: string;
  onRetry?: () => void;
}) {
  const copy = errorPageCopy(kind);

  useEffect(() => {
    const previous = document.title;
    document.title = copy.documentTitle;
    return () => {
      document.title = previous;
    };
  }, [copy.documentTitle]);

  return (
    <div className="error-page">
      <ErrorBackdrop />
      <header className="error-brand">
        <Brand to={home} />
      </header>
      <main className="error-main">
        {copy.code ? <p className="error-code">{copy.code}</p> : null}
        <h1>{copy.title}</h1>
        <p className="error-detail">{copy.detail}</p>
        <p className="error-actions">
          {onRetry ? (
            <button type="button" className="pill ghost" onClick={onRetry}>
              Try again
            </button>
          ) : null}
          <Link className="pill" to={home}>
            {copy.action}
          </Link>
        </p>
      </main>
    </div>
  );
}
