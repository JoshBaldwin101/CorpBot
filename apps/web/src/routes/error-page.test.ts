import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { ErrorPage } from "../components/ErrorPage.js";

function render(kind: "not-found" | "unavailable" | "failed", home: string, onRetry?: () => void) {
  return renderToStaticMarkup(
    createElement(MemoryRouter, null, createElement(ErrorPage, { kind, home, onRetry })),
  );
}

describe("standalone error page", () => {
  it("shows the branded 404 layout without application chrome", () => {
    const html = render("not-found", "/");
    expect(html).toContain("CORP INC.");
    expect(html).toContain("CorpBot");
    expect(html).toContain("404");
    expect(html).toContain("Page not found");
    expect(html).toContain("The page you&#x27;re looking for doesn&#x27;t exist.");
    expect(html).toContain("Return to CorpBot");
    expect(html).toContain('href="/"');
    expect(html).toContain("error-graph");
    expect(html).not.toContain("Overview");
    expect(html).not.toContain("Current server");
    expect(html).not.toContain("Account menu");
    expect(html).not.toContain("Open the application");
  });

  it("reuses the same layout for unavailable servers and load failures", () => {
    const unavailable = render("unavailable", "/app");
    expect(unavailable).toContain("Server unavailable");
    expect(unavailable).toContain('href="/app"');
    expect(unavailable).not.toContain("404");
    const failed = render("failed", "/app", () => undefined);
    expect(failed).toContain("Something went wrong");
    expect(failed).toContain("Try again");
    expect(failed).toContain("Return to CorpBot");
  });
});
