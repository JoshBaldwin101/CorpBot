import { afterEach, describe, expect, it } from "vitest";
import { USER_B, person } from "./helpers.js";
import {
  GUILD_A,
  USER_A,
  USER_C,
  USER_D,
  acceptCeo,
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

function resign(gov: Governed, companyId: string, requestId: string) {
  return gov.services.governance.resign({
    guildId: GUILD_A,
    actorUserId: USER_A,
    companyId,
    requestId,
    leadershipVersion: leadership(gov, companyId, USER_A),
  });
}

describe("resignation and vacancy", () => {
  it("T68 T69 T70 T74 T75 T76 T84 removes authority without waiting for a deadline", () => {
    const gov = open();
    const companyId = found(gov).companyId;
    ensurePeople(gov, [USER_B, USER_C]);
    gov.services.companies.setWage({ guildId: GUILD_A, actorUserId: USER_A, companyId, userId: USER_A, wage: 8 });
    openElection(gov, companyId, USER_A, "ordinary");
    gov.advance(23 * 60 * 60 * 1000);
    const started = resign(gov, companyId, "during-vote");
    expect(ceo(gov.sqlite, companyId)).toBeNull();
    expect(gov.sqlite.prepare("SELECT wage, status FROM company_memberships WHERE company_id = ? AND user_id = ?").get(companyId, USER_A)).toEqual({ wage: 0, status: "active" });
    expect(gov.sqlite.prepare("SELECT mode, status FROM succession_processes WHERE id = ?").get(started.processId)).toEqual({ mode: "vacancy", status: "active" });
    expect(gov.sqlite.prepare("SELECT deadline_at FROM succession_rounds WHERE process_id = ? AND closed_at IS NULL").get(started.processId)).toEqual({ deadline_at: null });
    expect(() => gov.services.companies.setWage({ guildId: GUILD_A, actorUserId: USER_A, companyId, userId: USER_A, wage: 1 })).toThrow(/no CEO/);
    gov.advance(48 * 60 * 60 * 1000);
    expect(gov.sqlite.prepare("SELECT status FROM succession_processes WHERE id = ?").get(started.processId)).toEqual({ status: "active" });
    expect(ceo(gov.sqlite, companyId)).toBeNull();
    setShares(gov.sqlite, companyId, [
      { userId: USER_A, shares: 10 },
      { userId: USER_B, shares: 990 },
    ]);
    expect(() => gov.services.companies.setWage({ guildId: GUILD_A, actorUserId: USER_B, companyId, userId: USER_B, wage: 3 })).toThrow(/no CEO/);
    castVote(gov, companyId, USER_A, USER_C, "minority");
    expect(gov.sqlite.prepare("SELECT COUNT(*) AS count FROM ceo_offers WHERE company_id = ?").get(companyId)).toEqual({ count: 0 });
    expect(() => resign(gov, companyId, "again")).toThrow(/chief executive/);
    expect(gov.sqlite.prepare("SELECT COUNT(*) AS count FROM succession_processes WHERE company_id = ?").get(companyId)).toEqual({ count: 1 });
    expect(gov.sqlite.prepare("SELECT COUNT(*) AS count FROM ceo_changes WHERE company_id = ? AND kind = 'resigned'").get(companyId)).toEqual({ count: 1 });

    const bare = found(gov, "Bare").companyId;
    setShares(gov.sqlite, bare, [{ userId: USER_B, shares: 1000 }]);
    expect(gov.services.governance.view(GUILD_A, bare, USER_A).restricted?.ballots).toBeNull();
    expect(gov.services.governance.view(GUILD_A, bare, USER_A).restricted?.outstanding).toBe(1000);
    gov.services.governance.resign({
      guildId: GUILD_A,
      actorUserId: USER_A,
      companyId: bare,
      requestId: "zero-share",
      leadershipVersion: leadership(gov, bare, USER_A),
    });
    expect(ceo(gov.sqlite, bare)).toBeNull();
    expect(holding(gov.sqlite, bare, USER_A)).toBe(0);
    expect(gov.services.governance.view(GUILD_A, bare, USER_A).restricted).toBeNull();
  });

  it("T47 T71 T72 T73 T77 T78 T79 T80 T81 resumes the same vacancy and excludes only that candidate", () => {
    const gov = open();
    const companyId = found(gov).companyId;
    ensurePeople(gov, [USER_B, USER_C, USER_D]);
    setShares(gov.sqlite, companyId, [
      { userId: USER_A, shares: 700 },
      { userId: USER_B, shares: 300 },
    ]);
    resign(gov, companyId, "vacate");
    castVote(gov, companyId, USER_B, USER_D, "other");
    castVote(gov, companyId, USER_A, USER_C, "lead");
    expect(gov.sqlite.prepare("SELECT deadline_at FROM succession_rounds WHERE company_id = ? AND closed_at IS NULL").get(companyId)).toBeUndefined();
    const offer = gov.sqlite.prepare("SELECT id, expires_at FROM ceo_offers WHERE company_id = ? AND status = 'pending'").get(companyId) as { id: string; expires_at: string };
    transfer(gov, companyId, USER_A, USER_B, 250);
    transfer(gov, companyId, USER_B, USER_A, 250);
    expect(gov.sqlite.prepare("SELECT weight FROM succession_ballots WHERE voter_user_id = ?").get(USER_A)).toEqual({ weight: 450 });
    expect(gov.sqlite.prepare("SELECT weight FROM succession_ballots WHERE voter_user_id = ?").get(USER_B)).toEqual({ weight: 300 });
    expect(gov.sqlite.prepare("SELECT status, expires_at FROM ceo_offers WHERE id = ?").get(offer.id)).toEqual({ status: "pending", expires_at: offer.expires_at });

    const filled = found(gov, "Filled").companyId;
    setShares(gov.sqlite, filled, [{ userId: USER_A, shares: 1000 }]);
    openElection(gov, filled, USER_A, "offer-first");
    castVote(gov, filled, USER_A, USER_C, "offer-vote");
    const pending = gov.sqlite.prepare("SELECT id, expires_at FROM ceo_offers WHERE company_id = ? AND status = 'pending'").get(filled) as { id: string; expires_at: string };
    gov.services.companies.setWage({ guildId: GUILD_A, actorUserId: USER_A, companyId: filled, userId: USER_A, wage: 5 });
    resign(gov, filled, "during-offer");
    expect(ceo(gov.sqlite, filled)).toBeNull();
    expect(gov.sqlite.prepare("SELECT status, expires_at FROM ceo_offers WHERE id = ?").get(pending.id)).toEqual({ status: "pending", expires_at: pending.expires_at });
    expect(gov.sqlite.prepare("SELECT COUNT(*) AS count FROM succession_rounds WHERE company_id = ? AND closed_at IS NULL").get(filled)).toEqual({ count: 0 });
    acceptCeo(gov, filled, USER_C);
    expect(ceo(gov.sqlite, filled)).toBe(USER_C);
    expect(gov.sqlite.prepare("SELECT COUNT(*) AS count FROM ceo_changes WHERE company_id = ? AND kind = 'appointed'").get(filled)).toEqual({ count: 1 });
    expect(gov.sqlite.prepare("SELECT wage FROM company_memberships WHERE company_id = ? AND user_id = ? AND status = 'active'").get(filled, USER_A)).toEqual({ wage: 0 });
    declineCeo(gov, companyId, USER_C);
    expect(gov.sqlite.prepare("SELECT weight, candidate_user_id FROM succession_ballots WHERE voter_user_id = ?").get(USER_B)).toEqual({ weight: 300, candidate_user_id: USER_D });
    expect(
      gov.sqlite
        .prepare(
          `SELECT COUNT(*) AS count FROM succession_ballots ballot
           JOIN succession_processes process ON process.guild_id = ballot.guild_id AND process.id = ballot.process_id
           WHERE process.company_id = ? AND ballot.voter_user_id = ?`,
        )
        .get(companyId, USER_A),
    ).toEqual({ count: 0 });
    expect(holding(gov.sqlite, companyId, USER_A)).toBe(700);

    const resume = found(gov, "Resume").companyId;
    setShares(gov.sqlite, resume, [
      { userId: USER_A, shares: 600 },
      { userId: USER_B, shares: 400 },
    ]);
    resign(gov, resume, "resume");
    castVote(gov, resume, USER_B, USER_D, "kept");
    castVote(gov, resume, USER_A, USER_C, "first");
    declineCeo(gov, resume, USER_C);
    expect(
      gov.sqlite
        .prepare(
          `SELECT ballot.weight AS weight, ballot.candidate_user_id AS candidate_user_id
           FROM succession_ballots ballot
           JOIN succession_processes process ON process.guild_id = ballot.guild_id AND process.id = ballot.process_id
           WHERE process.company_id = ? AND ballot.voter_user_id = ?`,
        )
        .get(resume, USER_B),
    ).toEqual({ weight: 400, candidate_user_id: USER_D });
    expect(
      gov.sqlite
        .prepare(
          `SELECT COUNT(*) AS count FROM succession_ballots ballot
           JOIN succession_processes process ON process.guild_id = ballot.guild_id AND process.id = ballot.process_id
           WHERE process.company_id = ? AND ballot.candidate_user_id = ?`,
        )
        .get(resume, USER_C),
    ).toEqual({ count: 0 });
    expect(gov.sqlite.prepare("SELECT COUNT(*) AS count FROM succession_rounds WHERE company_id = ? AND closed_at IS NULL").get(resume)).toEqual({ count: 1 });
    expect(() => castVote(gov, resume, USER_A, USER_C, "excluded")).toThrow(/not eligible/);
    castVote(gov, resume, USER_A, USER_D, "second");
    expect(gov.sqlite.prepare("SELECT COUNT(*) AS count FROM ceo_offers WHERE company_id = ?").get(resume)).toEqual({ count: 2 });
    expect(gov.sqlite.prepare("SELECT COUNT(*) AS count FROM ceo_offers WHERE company_id = ? AND status = 'pending'").get(resume)).toEqual({ count: 1 });
    gov.advance(24 * 60 * 60 * 1000);
    gov.services.governance.view(GUILD_A, resume, USER_B);
    expect(gov.sqlite.prepare("SELECT status FROM succession_processes WHERE company_id = ?").get(resume)).toEqual({ status: "active" });
    expect(gov.sqlite.prepare("SELECT COUNT(*) AS count FROM succession_rounds WHERE company_id = ? AND closed_at IS NULL").get(resume)).toEqual({ count: 1 });
    expect(gov.sqlite.prepare("SELECT COUNT(*) AS count FROM ceo_offers WHERE company_id = ? AND status = 'pending'").get(resume)).toEqual({ count: 0 });
    expect(() => castVote(gov, resume, USER_B, USER_D, "still-excluded")).toThrow(/not eligible/);
    expect(() => castVote(gov, resume, USER_A, USER_C, "still-out")).toThrow(/not eligible/);

    const later = found(gov, "Later").companyId;
    setShares(gov.sqlite, later, [{ userId: USER_B, shares: 1000 }]);
    openElection(gov, later, USER_B, "fresh");
    expect(() => castVote(gov, later, USER_B, USER_C, "allowed-again")).not.toThrow();

    const self = found(gov, "Self").companyId;
    setShares(gov.sqlite, self, [{ userId: USER_B, shares: 1000 }]);
    gov.services.governance.resign({
      guildId: GUILD_A,
      actorUserId: USER_A,
      companyId: self,
      requestId: "self-vacancy",
      leadershipVersion: leadership(gov, self, USER_A),
    });
    castVote(gov, self, USER_B, USER_B, "self");
    acceptCeo(gov, self, USER_B);
    expect(ceo(gov.sqlite, self)).toBe(USER_B);
    expect(gov.sqlite.prepare("SELECT status FROM succession_processes WHERE company_id = ?").get(self)).toEqual({ status: "closed" });
  });

  it("T82 keeps payroll and work running while CEO-only actions fail", () => {
    const gov = open();
    const companyId = found(gov).companyId;
    ensurePeople(gov, [USER_B]);
    gov.services.companies.join({ guildId: GUILD_A, person: person(USER_B, "bea"), company: companyId, idempotencyKey: "payroll-member" });
    gov.services.companies.setWage({ guildId: GUILD_A, actorUserId: USER_A, companyId, userId: USER_B, wage: 15 });
    gov.sqlite.prepare("UPDATE accounts SET balance = 100 WHERE guild_id = ? AND owner_company_id = ? AND kind = 'company_treasury'").run(GUILD_A, companyId);
    resign(gov, companyId, "payroll");
    gov.sqlite
      .prepare("INSERT INTO payroll_cursors (guild_id, last_period) VALUES (?, '2020-01-01') ON CONFLICT(guild_id) DO UPDATE SET last_period = '2020-01-01'")
      .run(GUILD_A);
    gov.services.payroll.sweep(new Date("2026-06-02T00:00:00.000Z"));
    expect((gov.sqlite.prepare("SELECT paid FROM payroll_lines WHERE company_id = ? AND user_id = ?").get(companyId, USER_B) as { paid: number }).paid).toBeGreaterThan(0);
    expect(() => gov.services.companies.setWage({ guildId: GUILD_A, actorUserId: USER_A, companyId, userId: USER_B, wage: 1 })).toThrow(/no CEO/);
    const worked = gov.services.economy.work({ guildId: GUILD_A, person: person(USER_B, "bea"), idempotencyKey: "still-works" });
    expect(worked.award).toBe(500);
    transfer(gov, companyId, USER_A, USER_B, 10);
    expect(holding(gov.sqlite, companyId, USER_B)).toBe(10);
  });
});
