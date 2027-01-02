import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { GovernanceTab, type GovernanceResponse } from "./governance.js";

vi.mock("../lib/api", () => ({
  apiSend: async () => undefined,
  apiGet: async () => ({ members: [] }),
  ApiError: class ApiError extends Error {
    status = 500;
  },
}));

const votingView: GovernanceResponse = {
  state: "active",
  canMutate: true,
  ceoUserId: "200000000000000001",
  inProgress: true,
  publicOutcome: null,
  restricted: {
    phase: "voting",
    processId: "p1",
    roundId: "r1",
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
  },
};

describe("governance candidate picker", () => {
  it("uses the shared recipient search while a vote is open", () => {
    const html = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        null,
        createElement(GovernanceTab, {
          guildId: "100000000000000001",
          companyId: "c0123456789abcdef01234567",
          paused: false,
          view: votingView,
          loading: false,
          onReload: () => undefined,
        }),
      ),
    );
    expect(html).toContain("Candidate");
    expect(html).toContain("Search by name or username");
    expect(html).toContain("vote-candidate-label");
    expect(html).not.toContain("Candidate name, user ID, or mention");
  });
});
