import { DEFAULT_GOVERNANCE_POLICY } from "@corpbot/shared";
import { afterEach, describe, expect, it } from "vitest";
import { USER_B, person } from "./helpers.js";
import {
  GUILD_A,
  USER_A,
  USER_C,
  USER_D,
  acceptCeo,
  attest,
  castVote,
  ceo,
  createOffer,
  ensurePeople,
  found,
  holding,
  leadership,
  openElection,
  openGoverned,
  setShares,
  treasury,
  type Governed,
} from "./governance-fixture.js";

const apps: Governed[] = [];
afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

function open(policy = DEFAULT_GOVERNANCE_POLICY): Governed {
  const app = openGoverned(policy);
  apps.push(app);
  return app;
}

function majority(gov: Governed, name: string, candidate = USER_C) {
  const company = found(gov, name);
  ensurePeople(gov, [USER_B, USER_C, USER_D]);
  setShares(gov.sqlite, company.companyId, [{ userId: USER_A, shares: 1000 }]);
  openElection(gov, company.companyId, USER_A, `${name}-start`);
  castVote(gov, company.companyId, USER_A, candidate, `${name}-vote`);
  return company.companyId;
}

describe("CEO offers", () => {
  it("T49 T50 T51 T57 creates one offer and rejects everyone else", () => {
    const gov = open();
    const quiet = found(gov).companyId;
    ensurePeople(gov, [USER_B, USER_C]);
    setShares(gov.sqlite, quiet, [
      { userId: USER_A, shares: 100 },
      { userId: USER_B, shares: 900 },
    ]);
    openElection(gov, quiet, USER_A, "nominate");
    castVote(gov, quiet, USER_A, USER_C, "not-enough");
    expect(gov.sqlite.prepare("SELECT COUNT(*) AS count FROM notifications WHERE recipient_user_id = ? AND kind = 'ceo_offer'").get(USER_C)).toEqual({ count: 0 });
    const companyId = majority(gov, "Winner");
    expect(gov.sqlite.prepare("SELECT COUNT(*) AS count FROM ceo_offers WHERE company_id = ? AND status = 'pending'").get(companyId)).toEqual({ count: 1 });
    expect(ceo(gov.sqlite, companyId)).toBe(USER_A);
    expect(() => gov.services.companies.setWage({ guildId: GUILD_A, actorUserId: USER_C, companyId, userId: USER_A, wage: 1 })).toThrow(/chief executive/);
    const notice = (gov.sqlite.prepare("SELECT notification_id AS id FROM ceo_offers WHERE company_id = ?").get(companyId) as { id: string }).id;
    expect(() =>
      gov.services.notifications.respond({
        guildId: GUILD_A,
        userId: USER_B,
        id: notice,
        action: "accept",
        via: "discord",
        now: gov.now(),
        attestation: attest(gov, USER_B, "ceo_recipient"),
      }),
    ).toThrow(/not in this server/);
    expect(gov.sqlite.prepare("SELECT status FROM ceo_offers WHERE company_id = ?").get(companyId)).toEqual({ status: "pending" });
    expect(() => openElection(gov, companyId, USER_A, "during")).toThrow(/underway/);
  });

  it("T52 T53 T54 T55 T56 T62 T63 T64 T65 T66 T67 moves authority once and preserves unrelated work", () => {
    const gov = open();
    const companyId = majority(gov, "Seat");
    const before = treasury(gov.sqlite, companyId);
    gov.services.companies.setWage({ guildId: GUILD_A, actorUserId: USER_A, companyId, userId: USER_A, wage: 12 });
    const sharesBefore = holding(gov.sqlite, companyId, USER_A);
    acceptCeo(gov, companyId, USER_C);
    expect(ceo(gov.sqlite, companyId)).toBe(USER_C);
    expect(holding(gov.sqlite, companyId, USER_A)).toBe(sharesBefore);
    expect(holding(gov.sqlite, companyId, USER_C)).toBe(0);
    expect(treasury(gov.sqlite, companyId)).toBe(before);
    expect(gov.sqlite.prepare("SELECT wage, status FROM company_memberships WHERE company_id = ? AND user_id = ?").get(companyId, USER_A)).toEqual({ wage: 0, status: "active" });
    expect(gov.sqlite.prepare("SELECT wage FROM company_memberships WHERE company_id = ? AND user_id = ? AND status = 'active'").get(companyId, USER_C)).toEqual({ wage: 0 });
    expect(() => gov.services.companies.setWage({ guildId: GUILD_A, actorUserId: USER_A, companyId, userId: USER_C, wage: 4 })).toThrow(/chief executive/);
    const notice = (gov.sqlite.prepare("SELECT notification_id AS id FROM ceo_offers WHERE company_id = ?").get(companyId) as { id: string }).id;
    expect(() =>
      gov.services.notifications.respond({
        guildId: GUILD_A,
        userId: USER_C,
        id: notice,
        action: "accept",
        via: "discord",
        now: gov.now(),
        attestation: attest(gov, USER_C, "ceo_recipient"),
      }),
    ).toThrow(/already/);
    expect(gov.sqlite.prepare("SELECT COUNT(*) AS count FROM ceo_changes WHERE company_id = ? AND kind = 'appointed'").get(companyId)).toEqual({ count: 1 });

    const declined = majority(gov, "Decline");
    gov.services.companies.setWage({ guildId: GUILD_A, actorUserId: USER_A, companyId: declined, userId: USER_A, wage: 9 });
    const declineNotice = (gov.sqlite.prepare("SELECT notification_id AS id FROM ceo_offers WHERE company_id = ?").get(declined) as { id: string }).id;
    gov.services.notifications.respond({ guildId: GUILD_A, userId: USER_C, id: declineNotice, action: "decline", via: "web", now: gov.now() });
    expect(ceo(gov.sqlite, declined)).toBe(USER_A);
    expect(gov.sqlite.prepare("SELECT wage FROM company_memberships WHERE company_id = ? AND user_id = ?").get(declined, USER_A)).toEqual({ wage: 9 });
    expect(gov.sqlite.prepare("SELECT end_reason FROM succession_processes WHERE company_id = ?").get(declined)).toEqual({ end_reason: "offer_failed" });

    const expired = majority(gov, "Expire");
    gov.advance(24 * 60 * 60 * 1000);
    const expiredNotice = (gov.sqlite.prepare("SELECT notification_id AS id FROM ceo_offers WHERE company_id = ?").get(expired) as { id: string }).id;
    expect(() =>
      gov.services.notifications.respond({
        guildId: GUILD_A,
        userId: USER_C,
        id: expiredNotice,
        action: "accept",
        via: "web",
        now: gov.now(),
        attestation: attest(gov, USER_C, "ceo_recipient"),
      }),
    ).toThrow(/expired/);
    expect(ceo(gov.sqlite, expired)).toBe(USER_A);
    expect(gov.sqlite.prepare("SELECT status FROM ceo_offers WHERE company_id = ?").get(expired)).toEqual({ status: "expired" });

    const absent = majority(gov, "Absent");
    const absentNotice = (gov.sqlite.prepare("SELECT notification_id AS id FROM ceo_offers WHERE company_id = ?").get(absent) as { id: string }).id;
    gov.services.notifications.respond({
      guildId: GUILD_A,
      userId: USER_C,
      id: absentNotice,
      action: "accept",
      via: "web",
      now: gov.now(),
      attestation: attest(gov, USER_C, "ceo_recipient", "absent"),
    });
    expect(ceo(gov.sqlite, absent)).toBe(USER_A);
    expect(gov.sqlite.prepare("SELECT status, end_reason FROM succession_processes WHERE company_id = ?").get(absent)).toMatchObject({ status: "closed" });
    expect(gov.sqlite.prepare("SELECT status FROM ceo_offers WHERE company_id = ?").get(absent)).toEqual({ status: "invalidated" });

    const unknown = majority(gov, "Unknown");
    const unknownNotice = (gov.sqlite.prepare("SELECT notification_id AS id FROM ceo_offers WHERE company_id = ?").get(unknown) as { id: string }).id;
    expect(() =>
      gov.services.notifications.respond({
        guildId: GUILD_A,
        userId: USER_C,
        id: unknownNotice,
        action: "accept",
        via: "web",
        now: gov.now(),
        attestation: attest(gov, USER_C, "ceo_recipient", "unknown"),
      }),
    ).toThrow(/confirm/);
    expect(gov.sqlite.prepare("SELECT status FROM ceo_offers WHERE company_id = ?").get(unknown)).toEqual({ status: "pending" });
    expect(gov.sqlite.prepare("SELECT status FROM succession_processes WHERE company_id = ?").get(unknown)).toEqual({ status: "active" });
    expect(ceo(gov.sqlite, unknown)).toBe(USER_A);

    const screening = majority(gov, "Screening");
    const screeningNotice = (gov.sqlite.prepare("SELECT notification_id AS id FROM ceo_offers WHERE company_id = ?").get(screening) as { id: string }).id;
    expect(() =>
      gov.services.notifications.respond({
        guildId: GUILD_A,
        userId: USER_C,
        id: screeningNotice,
        action: "accept",
        via: "web",
        now: gov.now(),
        attestation: attest(gov, USER_C, "ceo_recipient", "member", false, true),
      }),
    ).toThrow(/finished joining/);
    expect(gov.sqlite.prepare("SELECT status FROM ceo_offers WHERE company_id = ?").get(screening)).toEqual({ status: "pending" });
    expect(gov.sqlite.prepare("SELECT status FROM succession_processes WHERE company_id = ?").get(screening)).toEqual({ status: "active" });
    expect(ceo(gov.sqlite, screening)).toBe(USER_A);

    const employed = found(gov, "Employed").companyId;
    setShares(gov.sqlite, employed, [{ userId: USER_A, shares: 1000 }]);
    gov.services.companies.join({ guildId: GUILD_A, person: person(USER_B, "bea"), company: employed, idempotencyKey: "join-bea" });
    gov.services.companies.setWage({ guildId: GUILD_A, actorUserId: USER_A, companyId: employed, userId: USER_B, wage: 7 });
    openElection(gov, employed, USER_A, "employed-start");
    castVote(gov, employed, USER_A, USER_B, "employed-vote");
    acceptCeo(gov, employed, USER_B);
    expect(gov.sqlite.prepare("SELECT wage FROM company_memberships WHERE company_id = ? AND user_id = ? AND status = 'active'").get(employed, USER_B)).toEqual({ wage: 7 });

    const elsewhere = found(gov, "Elsewhere").companyId;
    gov.services.companies.join({ guildId: GUILD_A, person: person(USER_D, "dee"), company: elsewhere, idempotencyKey: "join-elsewhere" });
    gov.services.companies.setWage({ guildId: GUILD_A, actorUserId: USER_A, companyId: elsewhere, userId: USER_D, wage: 6 });
    const capped = found(gov, "Capped").companyId;
    gov.services.universe.updateSettings(GUILD_A, USER_A, { memberCap: 1 });
    setShares(gov.sqlite, capped, [{ userId: USER_A, shares: 1000 }]);
    openElection(gov, capped, USER_A, "cap-start");
    castVote(gov, capped, USER_A, USER_D, "cap-vote");
    acceptCeo(gov, capped, USER_D);
    expect(gov.sqlite.prepare("SELECT wage, status FROM company_memberships WHERE company_id = ? AND user_id = ?").get(capped, USER_D)).toEqual({ wage: 0, status: "active" });
    expect(gov.sqlite.prepare("SELECT wage FROM company_memberships WHERE company_id = ? AND user_id = ? AND status = 'active'").get(elsewhere, USER_D)).toEqual({ wage: 6 });
    expect(ceo(gov.sqlite, capped)).toBe(USER_D);
    expect(() => gov.services.companies.join({ guildId: GUILD_A, person: person(USER_C, "cam"), company: capped, idempotencyKey: "over-cap" })).toThrow(/limit/);

    gov.services.universe.updateSettings(GUILD_A, USER_A, { memberCap: 100 });
    const jobs = found(gov, "Jobs").companyId;
    const sent = gov.services.jobOffers.send({
      guildId: GUILD_A,
      actor: person(USER_A, "ada"),
      company: jobs,
      recipient: person(USER_C, "cam"),
      wage: 4,
      idempotencyKey: "job-before",
    });
    gov.services.governance.resign({
      guildId: GUILD_A,
      actorUserId: USER_A,
      companyId: jobs,
      requestId: "resign-jobs",
      leadershipVersion: leadership(gov, jobs, USER_A),
    });
    expect(gov.sqlite.prepare("SELECT status, offered_by_user_id, wage FROM job_offers WHERE id = ?").get(sent.offerId)).toEqual({
      status: "pending",
      offered_by_user_id: USER_A,
      wage: 4,
    });
    expect(createOffer(gov, jobs, USER_A, USER_B, 1, 0, "after-resign").offerId).toBeTruthy();
  });

  it("T58 T59 T60 T61 keeps a pending offer from overlapping the next election", () => {
    const gov = open();
    const companyId = majority(gov, "Cooldown");
    gov.advance(23 * 60 * 60 * 1000);
    expect(() => openElection(gov, companyId, USER_A, "still-open")).toThrow(/underway/);
    const early = majority(gov, "Early");
    const notice = (gov.sqlite.prepare("SELECT notification_id AS id FROM ceo_offers WHERE company_id = ?").get(early) as { id: string }).id;
    gov.services.notifications.respond({ guildId: GUILD_A, userId: USER_C, id: notice, action: "decline", via: "web", now: gov.now() });
    expect(() => openElection(gov, early, USER_A, "cooldown-remains")).toThrow(/cooldown/);
    gov.advance(24 * 60 * 60 * 1000);
    expect(openElection(gov, early, USER_A, "both-clear").processId).toBeTruthy();

    const custom = open({ ...DEFAULT_GOVERNANCE_POLICY, cooldownMs: 48 * 60 * 60 * 1000, offerMs: 72 * 60 * 60 * 1000 });
    const blocked = majority(custom, "Custom");
    custom.advance(48 * 60 * 60 * 1000);
    expect(custom.sqlite.prepare("SELECT status FROM ceo_offers WHERE company_id = ?").get(blocked)).toEqual({ status: "pending" });
    expect(() => openElection(custom, blocked, USER_A, "custom-block")).toThrow(/underway/);
    expect(custom.sqlite.prepare("SELECT COUNT(*) AS count FROM succession_rounds WHERE company_id = ? AND closed_at IS NULL").get(blocked)).toEqual({ count: 0 });
  });
});
