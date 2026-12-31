import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { MobileNav } from "./MobileNav.js";

function render(path: string, unreadCount = 0) {
  return renderToStaticMarkup(
    createElement(
      MemoryRouter,
      { initialEntries: [path] },
      createElement(MobileNav, { guildId: "100000000000000001", pollUnread: false, unreadCount, cargoVisible: true }),
    ),
  );
}

describe("mobile navigation", () => {
  it("links the three destinations and opens the notifications inbox", () => {
    const html = render("/app/100000000000000001");
    expect(html).toContain('href="/app/100000000000000001"');
    expect(html).toContain('href="/app/100000000000000001/corporations"');
    expect(html).toContain('href="/app/100000000000000001/cargo"');
    expect(html).toContain('href="/app/100000000000000001/notifications"');
    expect(html).toContain("Overview");
    expect(html).toContain("Corporations");
    expect(html).toContain("Notifications");
    expect(html).toContain("tab-glyph");
    expect(html).toContain('aria-label="Sections"');
  });

  it("marks the current destination and keeps notifications active on a detail view", () => {
    const overview = render("/app/100000000000000001");
    expect(overview).toContain('href="/app/100000000000000001"');
    expect(overview).toContain('class="active" href="/app/100000000000000001"');

    const corporations = render("/app/100000000000000001/corporations/c0123456789abcdef01234567");
    expect(corporations).toContain('class="active" href="/app/100000000000000001/corporations"');

    const detail = render("/app/100000000000000001/notifications/n0123456789abcdef01234567");
    expect(detail).toContain('class="active" href="/app/100000000000000001/notifications"');
  });

  it("shows an unread dot only when unread notifications exist", () => {
    expect(render("/app/100000000000000001", 0)).not.toContain("tab-unread");
    const unread = render("/app/100000000000000001", 3);
    expect(unread).toContain("tab-unread");
    expect(unread).toContain('aria-label="Notifications, 3 unread"');
  });
});
