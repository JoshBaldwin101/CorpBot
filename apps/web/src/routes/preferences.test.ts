import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_PREFERENCES } from "../lib/preferences.js";

vi.mock("react-router", () => ({
  useNavigate: () => () => undefined,
}));

vi.mock("./shell", () => ({
  useShell: () => ({
    guilds: [
      { id: "100000000000000003", name: "Zeta", icon: null, botInstalled: true, canManage: false },
      { id: "100000000000000001", name: "Alpha", icon: null, botInstalled: false, canManage: true },
      { id: "100000000000000002", name: "Beta", icon: null, botInstalled: true, canManage: true },
    ],
    preferences: DEFAULT_PREFERENCES,
    setPreferences: () => undefined,
    setFault: () => undefined,
  }),
}));

import { Preferences } from "./preferences.js";

describe("preferences page", () => {
  it("shows personal settings for installed servers", () => {
    const html = renderToStaticMarkup(createElement(Preferences));
    expect(html).toContain('aria-label="Go back"');
    expect(html).toContain("Last visited");
    expect(html).toContain("Beta");
    expect(html).toContain("Zeta");
    expect(html).not.toContain("Alpha");
    expect(html).toContain("Technically more accurate, maybe less visually dramatic.");
    expect(html).toContain("About stepped charts");
    expect(html).toContain("Connect balance changes with diagonal lines.");
    expect(html).toContain("Display balance changes as discrete transactions.");
    expect(html).toContain("12-hour");
    expect(html).toContain("24-hour");
    expect(html).toContain(">1D<");
    expect(html).toContain(">ALL<");
    expect(html).toContain('type="radio"');
    expect(html).toContain('name="chart-style"');
  });
});