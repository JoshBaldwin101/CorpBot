import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const company = {
  id: "c0123456789abcdef01234567",
  name: "Harbor",
  ceoUserId: "200000000000000001",
  ceoName: "Ada",
  treasury: 40,
  memberCount: 1,
  joined: true,
  isCeo: true,
  founderShares: 700,
  intro: "",
  logoVersion: null,
  threadUrl: null,
  publicationState: null,
  publicationError: null,
  listingStatus: "private",
  founderUserId: "200000000000000001",
  founderName: "Ada",
  issuedShares: 1000,
  corporateEfficiency: 1,
  members: [
    {
      userId: "200000000000000001",
      name: "Ada",
      joinedAt: "2026-01-01T00:00:00.000Z",
      avatar: null,
      wage: 12,
    },
  ],
  pendingOffers: [],
  holdings: [
    { holderType: "user", holderId: "200000000000000001", holderName: "Ada", avatar: null, shares: 700 },
    { holderType: "user", holderId: "200000000000000002", holderName: "Bea", avatar: "c1b2c3d4e5f6789012345678abcdef01", shares: 200 },
    { holderType: "company", holderId: "c0123456789abcdef01234568", holderName: "Westwind", avatar: null, shares: 100 },
  ],
  moneyUnit: "custom",
  currencySymbol: "CR",
  capabilities: { governance: { state: "dark", canMutate: false } },
};

const getState = {
  loading: false,
  data: company as unknown,
  error: undefined as string | undefined,
  status: undefined as number | undefined,
  revision: 1,
  reload: () => undefined,
};

vi.mock("react-router", () => ({
  Link: ({ to, children }: { to: string; children: unknown }) => createElement("a", { href: to }, children as never),
  useParams: () => ({ guildId: "100000000000000001", companyId: "c0123456789abcdef01234567" }),
}));

vi.mock("./shell", () => ({
  useShell: () => ({
    me: { user: { id: "200000000000000001", username: "ada", globalName: "Ada", avatar: null } },
    setFault: () => undefined,
  }),
  usePageFault: () => undefined,
}));

vi.mock("../lib/api", () => ({
  apiSend: async () => undefined,
  apiGet: async () => ({ members: [] }),
  useGet: () => getState,
}));

import { CompanyPage } from "./company.js";

describe("corporation page", () => {
  it("lists employee, outside, and corporate shareholders", () => {
    getState.loading = false;
    getState.data = company;
    getState.error = undefined;
    getState.status = undefined;
    const html = renderToStaticMarkup(createElement(CompanyPage));
    expect(html).toContain("Shareholders");
    expect(html).toContain("Ada");
    expect(html).toContain("Bea");
    expect(html).toContain("Westwind");
    expect(html).toContain("Corporation");
    expect(html).toContain("700 shares");
    expect(html).toContain("200 shares");
    expect(html).toContain("100 shares");
    expect(html).toContain("https://cdn.discordapp.com/avatars/200000000000000002/c1b2c3d4e5f6789012345678abcdef01.png?size=128");
  });

  it("still lists shareholders when an older payload omits avatars", () => {
    getState.loading = false;
    getState.data = {
      ...company,
      holdings: company.holdings.map(({ avatar: _avatar, ...holding }) => holding),
    };
    getState.error = undefined;
    getState.status = undefined;
    const html = renderToStaticMarkup(createElement(CompanyPage));
    expect(html).toContain("Bea");
    expect(html).toContain("Westwind");
  });

  it("shows the profile layout for the chief executive", () => {
    getState.loading = false;
    getState.data = company;
    getState.error = undefined;
    getState.status = undefined;
    const html = renderToStaticMarkup(createElement(CompanyPage));
    expect(html).toContain("Manage");
    expect(html).toContain("Treasury");
    expect(html).toContain("Shares outstanding");
    expect(html).toContain("Efficiency");
    expect(html).toContain("100%");
    expect(html).toContain("CEO");
    expect(html).toContain("Members");
    expect(html).toContain("Governance");
    expect(html).toContain("CEO · Founder");
    expect(html).not.toContain("12 CR");
    expect(html).not.toContain(">Members</dt>");
  });

  it("hides management controls from a visitor", () => {
    getState.loading = false;
    getState.data = { ...company, isCeo: false, members: [{ ...company.members[0], wage: null }] };
    getState.error = undefined;
    getState.status = undefined;
    const html = renderToStaticMarkup(createElement(CompanyPage));
    expect(html).not.toContain("Manage");
    expect(html).not.toContain("Resign as CEO");
    expect(html).toContain("Shareholders");
  });

  it("keeps a missing corporation distinct from other load failures", () => {
    getState.loading = false;
    getState.data = undefined;
    getState.error = "That corporation is not in this server.";
    getState.status = 404;
    const missing = renderToStaticMarkup(createElement(CompanyPage));
    expect(missing).toContain("That corporation is not in this server.");
    expect(missing).toContain("Back to the registry");
    getState.error = "The ledger is unreachable.";
    getState.status = 503;
    const failed = renderToStaticMarkup(createElement(CompanyPage));
    expect(failed).not.toContain("That corporation is not in this server.");
    expect(failed).not.toContain("This corporation could not be loaded.");
  });
});
