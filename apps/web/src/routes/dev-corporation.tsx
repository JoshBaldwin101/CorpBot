import type { CompanyDetail } from "@corpbot/shared";
import type { GovernanceResponse, ShareOffer } from "./governance";
import { useMemo, useState } from "react";
import { MobileNav } from "../components/MobileNav";
import { Brand } from "../components/ui";
import { CompanyView } from "./company";

const guildId = "100000000000000001";

function fixture(kind: "ceo" | "visitor"): CompanyDetail {
  const ceo = kind === "ceo";
  return {
    id: "c0123456789abcdef01234567",
    name: ceo ? "Josh Corp" : "Atreides",
    ceoUserId: ceo ? "200000000000000001" : "200000000000000002",
    ceoName: ceo ? "Josh" : "Harbor Ensign",
    ceoUsername: ceo ? "josh" : "ensign",
    ceoAvatar: ceo ? "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" : "cccccccccccccccccccccccccccccccc",
    ceoGuildAvatar: ceo ? "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" : "dddddddddddddddddddddddddddddddd",
    treasury: ceo ? 4 : 20,
    memberCount: ceo ? 2 : 1,
    joined: true,
    isCeo: ceo,
    founderShares: 1000,
    intro: ceo ? "Waddup" : "Here I am, here I remain.",
    logoVersion: null,
    threadUrl: "https://discord.com",
    publicationState: "published",
    publicationError: null,
    listingStatus: "private",
    founderUserId: ceo ? "200000000000000001" : "200000000000000002",
    founderName: ceo ? "Josh" : "Harbor Ensign",
    issuedShares: 1000,
    corporateEfficiency: 1,
    members: ceo
      ? [
          {
            userId: "200000000000000001",
            name: "Josh",
            username: "josh",
            joinedAt: "2026-01-01T00:00:00.000Z",
            avatar: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            guildAvatar: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            wage: 12,
          },
          {
            userId: "200000000000000002",
            name: "Harbor Ensign",
            username: "ensign",
            joinedAt: "2026-01-02T00:00:00.000Z",
            avatar: "cccccccccccccccccccccccccccccccc",
            guildAvatar: "dddddddddddddddddddddddddddddddd",
            wage: 8,
          },
        ]
      : [
          {
            userId: "200000000000000002",
            name: "Harbor Ensign",
            username: "ensign",
            joinedAt: "2026-01-01T00:00:00.000Z",
            avatar: "cccccccccccccccccccccccccccccccc",
            guildAvatar: "dddddddddddddddddddddddddddddddd",
            wage: null,
          },
        ],
    pendingOffers: ceo
      ? [
          {
            id: "o0123456789abcdef01234567",
            recipientUserId: "200000000000000003",
            name: "Riley",
            username: "riley",
            avatar: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
            guildAvatar: "ffffffffffffffffffffffffffffffff",
            wage: 6,
            expiresAt: "2027-01-07T00:00:00.000Z",
          },
        ]
      : [],
    holdings: [
      {
        holderType: "user",
        holderId: ceo ? "200000000000000001" : "200000000000000002",
        holderName: ceo ? "Josh" : "Harbor Ensign",
        username: ceo ? "josh" : "ensign",
        avatar: ceo ? "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" : "cccccccccccccccccccccccccccccccc",
        guildAvatar: ceo ? "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" : "dddddddddddddddddddddddddddddddd",
        shares: 1000,
      },
    ],
    moneyUnit: "custom",
    currencySymbol: "$MH",
    succession: { inProgress: false, publicOutcome: null },
    capabilities: { governance: { state: "active", canMutate: true } },
  };
}

function governanceFixture(kind: "ceo" | "visitor"): GovernanceResponse {
  const ceo = kind === "ceo";
  return {
    state: "active",
    canMutate: true,
    ceoUserId: ceo ? "200000000000000001" : "200000000000000002",
    inProgress: false,
    publicOutcome: null,
    restricted: ceo
      ? {
          phase: null,
          processId: null,
          roundId: null,
          deadlineAt: null,
          leadershipVersion: 1,
          basisProcessId: null,
          outstanding: 1000,
          winningWeight: 501,
          initiationThreshold: 100,
          viewerShares: 1000,
          committed: 0,
          candidates: [],
          ballots: [],
          pendingOffer: null,
          history: [],
        }
      : null,
  };
}

const previewOffers: ShareOffer[] = [];

export function DevCorporation() {
  const [kind, setKind] = useState<"ceo" | "visitor">("ceo");
  const company = useMemo(() => fixture(kind), [kind]);
  return (
    <div className="app">
      <header className="app-bar">
        <div className="nav-cluster">
          <Brand to="/dev/corporation" />
          <nav className="nav-row desktop-nav" aria-label="Sections">
            <a href="/dev/overview">Overview</a>
            <a className="active" href="/dev/corporation">
              Corporations
            </a>
            <a href="/dev/corporation">Notifications</a>
          </nav>
        </div>
        <div className="header-end">
          <div className="nav-row header-tools">
            <button type="button" className="pill ghost" onClick={() => setKind(kind === "ceo" ? "visitor" : "ceo")}>
              {kind === "ceo" ? "CEO view" : "Visitor view"}
            </button>
          </div>
        </div>
      </header>
      <main className="app-main">
        <CompanyView
          guildId={guildId}
          company={company}
          viewer={{ id: "200000000000000001", avatar: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" }}
          now={Date.now()}
          onReload={() => undefined}
          previewGovernance={governanceFixture(kind)}
          previewOffers={previewOffers}
        />
      </main>
      <MobileNav guildId={guildId} pollUnread={false} unreadCount={0} previewActive="corporations" />
    </div>
  );
}
