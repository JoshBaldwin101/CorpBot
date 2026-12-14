import { describe, expect, it } from "vitest";
import { USER_B } from "./helpers.js";
import {
  GUILD_A,
  USER_A,
  USER_C,
  USER_D,
  acceptCeo,
  assertBooks,
  castVote,
  ceo,
  declineCeo,
  ensurePeople,
  found,
  holding,
  leadership,
  openElection,
  openGoverned,
  setShares,
  transfer,
  treasury,
} from "./governance-fixture.js";

function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

describe("governance invariants", () => {
  it("preserves outstanding shares, wallets, and a single succession across a fixed sequence", () => {
    const gov = openGoverned();
    const companyId = found(gov).companyId;
    ensurePeople(gov, [USER_B, USER_C, USER_D]);
    setShares(gov.sqlite, companyId, [
      { userId: USER_A, shares: 400 },
      { userId: USER_B, shares: 300 },
      { userId: USER_C, shares: 200 },
      { userId: USER_D, shares: 100 },
    ]);
    const cash = treasury(gov.sqlite, companyId);
    const holders = [USER_A, USER_B, USER_C, USER_D];
    const next = random(20260601);
    const pick = () => holders[Math.floor(next() * holders.length)] ?? USER_A;
    try {
      for (let step = 0; step < 40; step += 1) {
        const roll = next();
        try {
          if (roll < 0.45) {
            const seller = pick();
            let buyer = pick();
            if (buyer === seller) buyer = holders[(holders.indexOf(seller) + 1) % holders.length] ?? USER_B;
            const shares = holding(gov.sqlite, companyId, seller);
            if (shares > 1) transfer(gov, companyId, seller, buyer, 1 + Math.floor(next() * Math.min(5, shares - 1)));
          } else if (roll < 0.7) {
            const view = gov.services.governance.view(GUILD_A, companyId, USER_A);
            if (!view.inProgress && (view.restricted?.viewerShares ?? 0) >= (view.restricted?.initiationThreshold ?? 1) && ceo(gov.sqlite, companyId)) {
              openElection(gov, companyId, USER_A, `fuzz-start-${step}`);
            }
            const voter = pick();
            if (holding(gov.sqlite, companyId, voter) > 0 && gov.services.governance.view(GUILD_A, companyId, voter).inProgress) {
              castVote(gov, companyId, voter, pick(), `fuzz-vote-${step}`);
            }
          } else if (roll < 0.85 && ceo(gov.sqlite, companyId) === USER_A) {
            gov.services.governance.resign({
              guildId: GUILD_A,
              actorUserId: USER_A,
              companyId,
              requestId: `fuzz-resign-${step}`,
              leadershipVersion: leadership(gov, companyId, USER_A),
            });
          } else if (gov.sqlite.prepare("SELECT 1 AS ok FROM ceo_offers WHERE company_id = ? AND status = 'pending'").get(companyId)) {
            const recipient = (gov.sqlite.prepare("SELECT recipient_user_id AS id FROM ceo_offers WHERE company_id = ? AND status = 'pending'").get(companyId) as { id: string }).id;
            if (next() < 0.5) acceptCeo(gov, companyId, recipient);
            else declineCeo(gov, companyId, recipient);
          }
        } catch {
          // Illegal draws are expected. The books still have to close.
        }
        assertBooks(gov.sqlite, companyId, cash);
      }
    } finally {
      gov.close();
    }
    expect(true).toBe(true);
  });
});
