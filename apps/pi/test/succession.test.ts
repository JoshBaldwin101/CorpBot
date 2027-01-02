import { afterEach, describe, expect, it } from "vitest";
import { USER_B } from "./helpers.js";
import {
  GUILD_A,
  USER_A,
  USER_C,
  USER_D,
  assertBooks,
  attest,
  castVote,
  ceo,
  ensurePeople,
  found,
  holding,
  leadership,
  openElection,
  openGoverned,
  setShares,
  transfer,
  treasury,
  type Governed,
} from "./governance-fixture.js";

const apps: Governed[] = [];
afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

function open(): Governed {
  const app = openGoverned();
  apps.push(app);
  return app;
}

function companyWith(gov: Governed, holders: { userId: string; shares: number }[], name = "Harbor") {
  const company = found(gov, name);
  ensurePeople(gov, holders.map((holder) => holder.userId));
  setShares(gov.sqlite, company.companyId, holders);
  return company.companyId;
}

describe("succession voting", () => {
  it("T21 T22 T23 T24 gates initiation and lets any shareholder vote", () => {
    const gov = open();
    const companyId = companyWith(gov, [
      { userId: USER_A, shares: 99 },
      { userId: USER_B, shares: 901 },
    ]);
    expect(() => openElection(gov, companyId, USER_A, "too-small")).toThrow(/10%/);
    transfer(gov, companyId, USER_B, USER_A, 1);
    expect(holding(gov.sqlite, companyId, USER_A)).toBe(100);
    const started = openElection(gov, companyId, USER_A, "enough");
    expect(started.processId).toBeTruthy();
    gov.services.governance.clearBallot({
      guildId: GUILD_A,
      voterUserId: USER_A,
      companyId,
      processId: started.processId,
      roundId: started.roundId,
      requestId: "clear-none",
      voter: attest(gov, USER_A, "voter"),
    });
    const odd = companyWith(gov, [
      { userId: USER_A, shares: 10 },
      { userId: USER_B, shares: 91 },
    ], "Odd");
    expect(() => openElection(gov, odd, USER_A, "odd-no")).toThrow(/10%/);
    transfer(gov, odd, USER_B, USER_A, 1);
    expect(openElection(gov, odd, USER_A, "odd-yes").roundId).toBeTruthy();
    const tiny = companyWith(gov, [
      { userId: USER_A, shares: 1 },
      { userId: USER_B, shares: 999 },
    ], "Tiny");
    const round = openElection(gov, tiny, USER_B, "big-start");
    expect(castVote(gov, tiny, USER_A, USER_C, "one-share").weight).toBe(1);
    expect(gov.sqlite.prepare("SELECT weight FROM succession_ballots WHERE process_id = ? AND voter_user_id = ?").get(round.processId, USER_A)).toEqual({ weight: 1 });
    const empty = companyWith(gov, [{ userId: USER_B, shares: 1000 }], "Empty");
    gov.services.companies.join({ guildId: GUILD_A, person: { userId: USER_C, username: USER_C, globalName: USER_C, isBot: false }, company: empty, idempotencyKey: "join-empty" });
    const holderRound = openElection(gov, empty, USER_B, "holder-starts");
    expect(() => castVote(gov, empty, USER_A, USER_B, "ceo-no-shares")).toThrow(/shareholders/);
    expect(() =>
      gov.services.governance.vote({
        guildId: GUILD_A,
        voterUserId: USER_C,
        companyId: empty,
        processId: holderRound.processId,
        roundId: holderRound.roundId,
        candidateUserId: USER_B,
        requestId: "employee-no-shares",
        voter: attest(gov, USER_C, "voter"),
      }),
    ).toThrow(/shareholders/);
    expect(ceo(gov.sqlite, empty)).toBe(USER_A);
  });

  it("T25 T26 T27 T28 T29 T37 resolves majorities without appointing anyone", () => {
    const gov = open();
    const companyId = found(gov, "Major").companyId;
    ensurePeople(gov, [USER_B, USER_C, USER_D]);
    setShares(gov.sqlite, companyId, [
      { userId: USER_A, shares: 100 },
      { userId: USER_B, shares: 900 },
    ]);
    openElection(gov, companyId, USER_A, "continue");
    castVote(gov, companyId, USER_A, USER_C, "keep-going");
    transfer(gov, companyId, USER_A, USER_B, 50);
    expect(gov.services.governance.view(GUILD_A, companyId, USER_B).inProgress).toBe(true);
    expect(gov.sqlite.prepare("SELECT weight FROM succession_ballots WHERE voter_user_id = ?").get(USER_A)).toEqual({ weight: 50 });

    const decisive = found(gov, "Decisive").companyId;
    setShares(gov.sqlite, decisive, [
      { userId: USER_A, shares: 501 },
      { userId: USER_B, shares: 499 },
    ]);
    openElection(gov, decisive, USER_A, "majority-start");
    const closed = castVote(gov, decisive, USER_A, USER_C, "majority-vote");
    expect(closed.closed).toBe(true);
    expect(ceo(gov.sqlite, decisive)).toBe(USER_A);
    expect(gov.sqlite.prepare("SELECT COUNT(*) AS count FROM ceo_offers WHERE company_id = ? AND status = 'pending'").get(decisive)).toEqual({ count: 1 });
    expect(gov.sqlite.prepare("SELECT COUNT(*) AS count FROM company_memberships WHERE company_id = ? AND user_id = ? AND status = 'active'").get(decisive, USER_C)).toEqual({ count: 0 });

    const exact = found(gov, "Exact").companyId;
    setShares(gov.sqlite, exact, [
      { userId: USER_A, shares: 500 },
      { userId: USER_B, shares: 500 },
    ]);
    openElection(gov, exact, USER_A, "half");
    expect(castVote(gov, exact, USER_A, USER_C, "five-hundred").closed).toBe(false);
    expect(gov.sqlite.prepare("SELECT COUNT(*) AS count FROM ceo_offers WHERE company_id = ?").get(exact)).toEqual({ count: 0 });

    const split = found(gov, "Split").companyId;
    setShares(gov.sqlite, split, [
      { userId: USER_A, shares: 300 },
      { userId: USER_B, shares: 400 },
      { userId: USER_C, shares: 300 },
    ]);
    openElection(gov, split, USER_B, "split-start");
    castVote(gov, split, USER_A, USER_D, "three");
    castVote(gov, split, USER_B, USER_C, "four");
    expect(gov.sqlite.prepare("SELECT COUNT(*) AS count FROM ceo_offers WHERE company_id = ?").get(split)).toEqual({ count: 0 });

    const tie = found(gov, "Tie").companyId;
    setShares(gov.sqlite, tie, [
      { userId: USER_A, shares: 500 },
      { userId: USER_B, shares: 500 },
    ]);
    openElection(gov, tie, USER_A, "tie-start");
    castVote(gov, tie, USER_A, USER_C, "left");
    castVote(gov, tie, USER_B, USER_D, "right");
    expect(gov.sqlite.prepare("SELECT COUNT(*) AS count FROM ceo_offers WHERE company_id = ?").get(tie)).toEqual({ count: 0 });
    castVote(gov, tie, USER_B, USER_C, "same");
    expect(gov.sqlite.prepare("SELECT COUNT(*) AS count FROM ceo_offers WHERE company_id = ? AND status = 'pending'").get(tie)).toEqual({ count: 1 });

    const retain = found(gov, "Retain").companyId;
    setShares(gov.sqlite, retain, [{ userId: USER_B, shares: 1000 }]);
    const wageBefore = (gov.sqlite.prepare("SELECT wage FROM company_memberships WHERE company_id = ? AND user_id = ? AND status = 'active'").get(retain, USER_A) as { wage: number }).wage;
    openElection(gov, retain, USER_B, "retain-start");
    expect(castVote(gov, retain, USER_B, USER_A, "retain-vote").closed).toBe(true);
    expect(ceo(gov.sqlite, retain)).toBe(USER_A);
    expect(gov.sqlite.prepare("SELECT COUNT(*) AS count FROM ceo_offers WHERE company_id = ?").get(retain)).toEqual({ count: 0 });
    expect(gov.sqlite.prepare("SELECT wage FROM company_memberships WHERE company_id = ? AND user_id = ? AND status = 'active'").get(retain, USER_A)).toEqual({ wage: wageBefore });
    expect(gov.sqlite.prepare("SELECT end_reason FROM succession_processes WHERE company_id = ?").get(retain)).toEqual({ end_reason: "retained" });
    expect(() => openElection(gov, retain, USER_B, "cooldown")).toThrow(/cooldown/);
  });

  it("T30 T31 T32 T33 T34 records one live ballot and rejects ineligible candidates", () => {
    const gov = open();
    const companyId = companyWith(gov, [
      { userId: USER_A, shares: 40 },
      { userId: USER_B, shares: 960 },
    ]);
    openElection(gov, companyId, USER_B, "write-in");
    castVote(gov, companyId, USER_A, USER_C, "write");
    expect(gov.sqlite.prepare("SELECT candidate_user_id FROM succession_ballots WHERE voter_user_id = ?").get(USER_A)).toEqual({ candidate_user_id: USER_C });
    expect(gov.sqlite.prepare("SELECT COUNT(*) AS count FROM notifications WHERE recipient_user_id = ? AND kind = 'ceo_offer'").get(USER_C)).toEqual({ count: 0 });
    expect(() =>
      gov.services.governance.vote({
        guildId: GUILD_A,
        voterUserId: USER_A,
        companyId,
        processId: gov.services.governance.view(GUILD_A, companyId, USER_A).restricted?.processId ?? "",
        roundId: gov.services.governance.view(GUILD_A, companyId, USER_A).restricted?.roundId ?? "",
        candidateUserId: USER_D,
        requestId: "bot",
        voter: attest(gov, USER_A, "voter"),
        candidate: attest(gov, USER_D, "candidate", "member", true),
      }),
    ).toThrow(/Bots cannot/);
    expect(gov.sqlite.prepare("SELECT COUNT(*) AS count FROM succession_ballots WHERE voter_user_id = ?").get(USER_A)).toEqual({ count: 1 });
    castVote(gov, companyId, USER_A, USER_D, "switch");
    expect(gov.sqlite.prepare("SELECT candidate_user_id, weight FROM succession_ballots WHERE voter_user_id = ?").get(USER_A)).toEqual({ candidate_user_id: USER_D, weight: 40 });
    expect(gov.sqlite.prepare("SELECT COALESCE(SUM(weight), 0) AS total FROM succession_ballots").get()).toEqual({ total: 40 });
    const round = gov.services.governance.view(GUILD_A, companyId, USER_A).restricted;
    gov.services.governance.clearBallot({
      guildId: GUILD_A,
      voterUserId: USER_A,
      companyId,
      processId: round?.processId ?? "",
      roundId: round?.roundId ?? "",
      requestId: "clear",
      voter: attest(gov, USER_A, "voter"),
    });
    expect(gov.sqlite.prepare("SELECT COUNT(*) AS count FROM succession_ballots").get()).toEqual({ count: 0 });
    expect(gov.services.governance.view(GUILD_A, companyId, USER_A).restricted?.outstanding).toBe(1000);
    const outsider = found(gov, "Outsider").companyId;
    setShares(gov.sqlite, outsider, [{ userId: USER_A, shares: 1000 }]);
    openElection(gov, outsider, USER_A, "outsider-start");
    expect(castVote(gov, outsider, USER_A, USER_C, "outsider-vote").closed).toBe(true);
    expect(holding(gov.sqlite, outsider, USER_C)).toBe(0);
    expect(ceo(gov.sqlite, outsider)).toBe(USER_A);
  });

  it("T35 T36 closes a missed deadline and anchors the cooldown", () => {
    const gov = open();
    const companyId = companyWith(gov, [
      { userId: USER_A, shares: 200 },
      { userId: USER_B, shares: 800 },
    ]);
    const started = openElection(gov, companyId, USER_A, "deadline");
    castVote(gov, companyId, USER_A, USER_C, "short");
    gov.advance(48 * 60 * 60 * 1000);
    expect(() => castVote(gov, companyId, USER_B, USER_C, "late")).toThrow();
    expect(gov.sqlite.prepare("SELECT status, end_reason, ceo_after FROM succession_processes WHERE id = ?").get(started.processId)).toEqual({
      status: "closed",
      end_reason: "no_majority",
      ceo_after: USER_A,
    });
    expect(ceo(gov.sqlite, companyId)).toBe(USER_A);
    expect(() => openElection(gov, companyId, USER_B, "too-soon")).toThrow(/cooldown/);
    gov.advance(24 * 60 * 60 * 1000);
    expect(openElection(gov, companyId, USER_B, "after-cooldown").processId).toBeTruthy();
  });

  it("T38 T39 T40 T41 T42 T43 T46 T48 keeps commitments inside current holdings", () => {
    const gov = open();
    const companyId = companyWith(gov, [
      { userId: USER_A, shares: 45 },
      { userId: USER_B, shares: 55 },
    ], "Caps");
    const cash = treasury(gov.sqlite, companyId);
    openElection(gov, companyId, USER_A, "cap-start");
    castVote(gov, companyId, USER_A, USER_C, "forty-five");
    transfer(gov, companyId, USER_A, USER_B, 10);
    expect(gov.sqlite.prepare("SELECT weight FROM succession_ballots WHERE voter_user_id = ?").get(USER_A)).toEqual({ weight: 35 });
    assertBooks(gov.sqlite, companyId, cash);

    const backed = found(gov, "Backed").companyId;
    setShares(gov.sqlite, backed, [
      { userId: USER_A, shares: 40 },
      { userId: USER_B, shares: 60 },
    ]);
    openElection(gov, backed, USER_B, "backed-start");
    castVote(gov, backed, USER_A, USER_C, "forty");
    transfer(gov, backed, USER_B, USER_A, 20);
    expect(gov.sqlite.prepare("SELECT weight FROM succession_ballots WHERE voter_user_id = ? AND process_id IN (SELECT id FROM succession_processes WHERE company_id = ?)").get(USER_A, backed)).toEqual({ weight: 40 });
    transfer(gov, backed, USER_A, USER_B, 10);
    expect(gov.sqlite.prepare("SELECT weight FROM succession_ballots WHERE process_id IN (SELECT id FROM succession_processes WHERE company_id = ?) AND voter_user_id = ?").get(backed, USER_A)).toEqual({ weight: 40 });

    const grow = found(gov, "Grow").companyId;
    setShares(gov.sqlite, grow, [
      { userId: USER_A, shares: 45 },
      { userId: USER_B, shares: 55 },
    ]);
    openElection(gov, grow, USER_B, "grow-start");
    castVote(gov, grow, USER_A, USER_C, "stay");
    transfer(gov, grow, USER_B, USER_A, 10);
    expect(gov.sqlite.prepare("SELECT weight FROM succession_ballots WHERE process_id IN (SELECT id FROM succession_processes WHERE company_id = ?) AND voter_user_id = ?").get(grow, USER_A)).toEqual({ weight: 45 });
    expect(gov.sqlite.prepare("SELECT COUNT(*) AS count FROM ceo_offers WHERE company_id = ?").get(grow)).toEqual({ count: 0 });
    expect(castVote(gov, grow, USER_A, USER_C, "update").closed).toBe(true);
    expect(gov.sqlite.prepare("SELECT weight FROM succession_round_ballots WHERE voter_user_id = ? AND round_id IN (SELECT id FROM succession_rounds WHERE company_id = ?)").get(USER_A, grow)).toEqual({ weight: 55 });

    const gone = found(gov, "Gone").companyId;
    setShares(gov.sqlite, gone, [
      { userId: USER_A, shares: 40 },
      { userId: USER_B, shares: 60 },
    ]);
    openElection(gov, gone, USER_B, "gone-start");
    castVote(gov, gone, USER_A, USER_C, "then-gone");
    transfer(gov, gone, USER_A, USER_B, 40);
    expect(gov.sqlite.prepare("SELECT COUNT(*) AS count FROM succession_ballots WHERE process_id IN (SELECT id FROM succession_processes WHERE company_id = ?) AND voter_user_id = ?").get(gone, USER_A)).toEqual({ count: 0 });
    transfer(gov, gone, USER_B, USER_A, 40);
    expect(gov.sqlite.prepare("SELECT COUNT(*) AS count FROM succession_ballots WHERE process_id IN (SELECT id FROM succession_processes WHERE company_id = ?) AND voter_user_id = ?").get(gone, USER_A)).toEqual({ count: 0 });
    expect(castVote(gov, gone, USER_A, USER_C, "again").weight).toBe(40);

    const gifted = found(gov, "Gifted").companyId;
    setShares(gov.sqlite, gifted, [
      { userId: USER_A, shares: 45 },
      { userId: USER_B, shares: 55 },
    ]);
    openElection(gov, gifted, USER_A, "gift-start");
    castVote(gov, gifted, USER_A, USER_C, "gift-vote");
    transfer(gov, gifted, USER_A, USER_B, 10, 0);
    expect(gov.sqlite.prepare("SELECT weight FROM succession_ballots WHERE process_id IN (SELECT id FROM succession_processes WHERE company_id = ?) AND voter_user_id = ?").get(gifted, USER_A)).toEqual({ weight: 35 });

    const history = found(gov, "History").companyId;
    setShares(gov.sqlite, history, [{ userId: USER_A, shares: 1000 }]);
    openElection(gov, history, USER_A, "history-start");
    castVote(gov, history, USER_A, USER_C, "history-vote");
    const pending = gov.sqlite.prepare("SELECT id, recipient_user_id FROM ceo_offers WHERE company_id = ? AND status = 'pending'").get(history) as { id: string; recipient_user_id: string };
    const snapshot = gov.sqlite.prepare("SELECT weight FROM succession_round_ballots WHERE voter_user_id = ? AND round_id IN (SELECT id FROM succession_rounds WHERE company_id = ?)").get(USER_A, history);
    transfer(gov, history, USER_A, USER_B, 100);
    expect(snapshot).toEqual({ weight: 1000 });
    expect(gov.sqlite.prepare("SELECT id, status, recipient_user_id FROM ceo_offers WHERE id = ?").get(pending.id)).toEqual({
      id: pending.id,
      status: "pending",
      recipient_user_id: USER_C,
    });
    expect(gov.sqlite.prepare("SELECT COUNT(*) AS count FROM ceo_offers WHERE company_id = ?").get(history)).toEqual({ count: 1 });

    const sold = found(gov, "Sold").companyId;
    setShares(gov.sqlite, sold, [
      { userId: USER_A, shares: 100 },
      { userId: USER_B, shares: 900 },
    ]);
    openElection(gov, sold, USER_A, "sold-start");
    transfer(gov, sold, USER_A, USER_B, 100);
    const former = gov.services.governance.view(GUILD_A, sold, USER_A);
    expect(former.restricted?.viewerShares).toBe(0);
    expect(former.restricted?.ballots).toBeNull();
    expect(JSON.stringify(former.restricted)).not.toContain("voterUserId");
    expect(() => castVote(gov, sold, USER_A, USER_C, "stale-ui")).toThrow(/shareholders/);
    expect(ceo(gov.sqlite, sold)).toBe(USER_A);
    expect(leadership(gov, sold, USER_B)).toBe(0);
  });
});
