import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_PREFERENCES } from "../lib/preferences.js";
import { SERVER_INSTALLATION_ENABLED } from "../lib/features.js";

const shellState = {
  guilds: [] as Array<{
    id: string;
    name: string;
    icon: null;
    canManage: boolean;
    canEditSettings: boolean;
    botInstalled: boolean;
    status: string;
    cargoVisible: boolean;
  }>,
  inviteUrl: "https://discord.com/oauth2/authorize?client_id=1" as string | null,
};

vi.mock("./shell", () => ({
  useShell: () => ({
    guilds: shellState.guilds,
    inviteUrl: shellState.inviteUrl,
    me: { user: { id: "200000000000000001", username: "ada", globalName: "Ada", avatar: null } },
    preferences: DEFAULT_PREFERENCES,
    setFault: () => undefined,
  }),
  usePageFault: () => undefined,
}));

vi.mock("../lib/api", () => ({
  useGet: () => ({
    loading: false,
    data: undefined,
    error: undefined,
    status: undefined,
    revision: 1,
    reload: () => undefined,
  }),
}));

vi.mock("react-router", async () => {
  const actual = await vi.importActual<typeof import("react-router")>("react-router");
  return {
    ...actual,
    useParams: () => ({ guildId: "100000000000000001" }),
  };
});

import { Landing } from "./Landing.js";
import { Companies } from "./corporations.js";
import { AddServer, GuildIndex, Overview } from "./pages.js";

function memoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key) {
      return store.get(key) ?? null;
    },
    key(index) {
      return [...store.keys()][index] ?? null;
    },
    removeItem(key) {
      store.delete(key);
    },
    setItem(key, value) {
      store.set(key, value);
    },
  };
}

vi.stubGlobal("localStorage", memoryStorage());

function render(node: ReturnType<typeof createElement>, path = "/app") {
  return renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: [path] }, node));
}

const uninstalled = {
  id: "100000000000000001",
  name: "Alpha",
  icon: null,
  canManage: true,
  canEditSettings: true,
  botInstalled: false,
  status: "not_installed",
  cargoVisible: false,
};

describe("dashboard installation restriction", () => {
  it("keeps the public landing Add to Discord button disabled", () => {
    const html = render(createElement(Landing), "/");
    expect(html).toContain("Join the Discord");
    expect(html).toContain("https://discord.gg/GcvTZTfbRN");
    expect(html).toContain("Sign in with Discord");
    expect(html).toContain("Add to Discord");
    expect(html).toContain("disabled");
    expect(html).toContain("Coming soon! Join the Discord test server to try it out now.");
  });

  it("shows an empty Dashboard state without installation instructions", () => {
    expect(SERVER_INSTALLATION_ENABLED).toBe(false);
    shellState.guilds = [];
    const empty = render(createElement(GuildIndex));
    expect(empty).toContain("No servers available.");
    expect(empty).toContain("This account doesn&#x27;t have a CorpBot server to open.");
    expect(empty).not.toContain("Add server");
    expect(empty).not.toContain("install");
    expect(empty).not.toContain("/app/add-server");

    shellState.guilds = [uninstalled];
    const manageable = render(createElement(GuildIndex));
    expect(manageable).toContain("No servers available.");
    expect(manageable).not.toContain("Add it to a server you manage");
    expect(manageable).not.toContain("A server admin can install CorpBot.");
    expect(manageable).not.toContain("Add server");
  });

  it("does not open the installation screen from the add-server route", () => {
    const html = render(createElement(AddServer), "/app/add-server");
    expect(html).not.toContain("Add server");
    expect(html).not.toContain("Check again");
    expect(html).not.toContain("Don't see your server?");
  });

  it("does not offer installation on an uninstalled server overview or registry", () => {
    shellState.guilds = [uninstalled];
    const overview = render(createElement(Overview), "/app/100000000000000001");
    expect(overview).toContain("Alpha is unavailable.");
    expect(overview).toContain("CorpBot isn&#x27;t available on this server.");
    expect(overview).not.toContain("Add to Discord");
    expect(overview).not.toContain("Install it");

    const registry = render(createElement(Companies), "/app/100000000000000001/corporations");
    expect(registry).toContain("Alpha is unavailable.");
    expect(registry).not.toContain("Install it");
    expect(registry).not.toContain("Add to Discord");
  });
});
