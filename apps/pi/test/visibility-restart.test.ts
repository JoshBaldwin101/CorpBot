import { afterEach, describe, expect, it } from "vitest";
import { createServices } from "../src/domains/services.js";
import { GUILD_B, USER_B, person, tempApp } from "./helpers.js";
import {
  GUILD_A,
  USER_A,
  USER_C,
  acceptCeo,
  attest,
  castVote,
  createOffer,
  declineCeo,
  ensurePeople,
  found,
  leadership,
  openElection,
  openGoverned,
  setShares,
  type Governed,
} from "./governance-fixture.js";

const apps: Governed[] = [];
afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

describe("visibility, restart, and delivery", () => {
  it("T85 T86 T87 T88 T89 T90 T91 T92 hides ballots from everyone who does not hold shares", () => {
    const gov = openGoverned();
    apps.push(gov);
    const companyId = found(gov).companyId;
    ensurePeople(gov, [USER_B, USER_C]);
    gov.services.companies.join({ guildId: GUILD_A, person: person(USER_B, "bea"), company: companyId, idempotencyKey: "join-viewer" });
    setShares(gov.sqlite, companyId, [
      { userId: USER_A, shares: 100 },
      { userId: USER_C, shares: 900 },
    ]);
    openElection(gov, companyId, USER_A, "visible");
    castVote(gov, companyId, USER_A, USER_B, "public-vote");
    const employee = gov.services.governance.view(GUILD_A, companyId, USER_B);
    expect(employee.ceoUserId).toBe(USER_A);
    expect(employee.inProgress).toBe(true);
    expect(employee.restricted).toBeNull();
    const holder = gov.services.governance.view(GUILD_A, companyId, USER_A);
    expect(holder.restricted?.ballots?.length).toBe(1);
    expect(holder.restricted?.candidates.some((candidate) => candidate.userId === USER_B)).toBe(true);
    setShares(gov.sqlite, companyId, [{ userId: USER_C, shares: 1000 }]);
    const former = gov.services.governance.view(GUILD_A, companyId, USER_A);
    expect(former.restricted?.ballots).toBeNull();
    expect(former.restricted?.candidates.length).toBeGreaterThan(0);
    expect(former.restricted?.history.length).toBe(0);
    expect(() => castVote(gov, companyId, USER_A, USER_B, "sold-out")).toThrow(/shareholders/);
    const owner = gov.services.governance.view(GUILD_A, companyId, USER_C);
    expect(owner.restricted?.ballots).not.toBeNull();
    castVote(gov, companyId, USER_C, USER_B, "wins");
    const outsider = gov.services.notifications.get(
      GUILD_A,
      USER_B,
      (gov.sqlite.prepare("SELECT notification_id AS id FROM ceo_offers WHERE company_id = ? AND status = 'pending'").get(companyId) as { id: string }).id,
      gov.now(),
    );
    expect(outsider.title).toContain("CEO");
    expect(gov.services.governance.view(GUILD_A, companyId, USER_B).restricted).toBeNull();
    declineCeo(gov, companyId, USER_B);
    const closed = gov.services.governance.view(GUILD_A, companyId, USER_B);
    expect(closed.publicOutcome).toBe("offer_failed");
    expect(JSON.stringify(closed)).not.toContain(USER_B);
    expect(() => gov.services.governance.view(GUILD_B, companyId, USER_A)).toThrow(/not in this server/);
    const sale = createOffer(gov, companyId, USER_C, USER_A, 1, 0, "private");
    expect(gov.services.governance.listShareOffers(GUILD_A, companyId, USER_B).offers.some((offer) => offer.id === sale.offerId)).toBe(false);
  });

  it("T93 T94 T95 T98 recovers elections, offers, and vacancy reminders after restart", () => {
    const gov = openGoverned();
    apps.push(gov);
    const companyId = found(gov).companyId;
    ensurePeople(gov, [USER_B, USER_C]);
    setShares(gov.sqlite, companyId, [
      { userId: USER_A, shares: 400 },
      { userId: USER_B, shares: 600 },
    ]);
    const started = openElection(gov, companyId, USER_A, "persist");
    castVote(gov, companyId, USER_A, USER_C, "persist-vote");
    const deadline = gov.sqlite.prepare("SELECT deadline_at FROM succession_rounds WHERE id = ?").get(started.roundId);
    gov.reopen();
    expect(gov.sqlite.prepare("SELECT deadline_at FROM succession_rounds WHERE id = ?").get(started.roundId)).toEqual(deadline);
    expect(gov.sqlite.prepare("SELECT weight FROM succession_ballots WHERE voter_user_id = ?").get(USER_A)).toEqual({ weight: 400 });
    castVote(gov, companyId, USER_B, USER_C, "after-restart");
    const offerId = (gov.sqlite.prepare("SELECT id FROM ceo_offers WHERE company_id = ? AND status = 'pending'").get(companyId) as { id: string }).id;
    gov.reopen();
    expect(gov.sqlite.prepare("SELECT status FROM ceo_offers WHERE id = ?").get(offerId)).toEqual({ status: "pending" });
    gov.advance(24 * 60 * 60 * 1000);
    expect(() => acceptCeo(gov, companyId, USER_C)).toThrow(/expired/);
    expect(gov.sqlite.prepare("SELECT status FROM ceo_offers WHERE id = ?").get(offerId)).toEqual({ status: "expired" });

    const vacant = found(gov, "Vacant").companyId;
    setShares(gov.sqlite, vacant, [
      { userId: USER_A, shares: 600 },
      { userId: USER_B, shares: 400 },
    ]);
    gov.services.governance.resign({
      guildId: GUILD_A,
      actorUserId: USER_A,
      companyId: vacant,
      requestId: "vacate",
      leadershipVersion: leadership(gov, vacant, USER_A),
    });
    expect(gov.services.governance.remind(gov.now())).toBe(0);
    gov.advance(24 * 60 * 60 * 1000);
    expect(gov.services.governance.remind(gov.now())).toBeGreaterThan(0);
    expect(gov.services.governance.remind(gov.now())).toBe(0);
    castVote(gov, vacant, USER_A, USER_C, "exclude-me");
    gov.advance(23 * 60 * 60 * 1000);
    expect(gov.services.governance.remind(gov.now())).toBe(0);
    declineCeo(gov, vacant, USER_C);
    gov.reopen();
    expect(gov.sqlite.prepare("SELECT status, mode FROM succession_processes WHERE company_id = ?").get(vacant)).toEqual({ status: "active", mode: "vacancy" });
    expect(gov.sqlite.prepare("SELECT 1 AS ok FROM succession_exclusions WHERE user_id = ?").get(USER_C)).toEqual({ ok: 1 });
    expect(gov.sqlite.prepare("SELECT COUNT(*) AS count FROM succession_rounds WHERE company_id = ? AND closed_at IS NULL").get(vacant)).toEqual({ count: 1 });
  });

  it("T96 T99 T100 keeps offers, publications, and existing earnings intact", () => {
    const gov = openGoverned();
    apps.push(gov);
    const companyId = found(gov).companyId;
    ensurePeople(gov, [USER_B]);
    const sale = createOffer(gov, companyId, USER_A, USER_B, 5, 0, "dm-fails");
    const saleNotice = (gov.sqlite.prepare("SELECT notification_id AS id FROM share_offers WHERE id = ?").get(sale.offerId) as { id: string }).id;
    gov.sqlite
      .prepare("UPDATE notification_deliveries SET status = 'failed', attempts = 2, last_error = 'unreachable' WHERE guild_id = ? AND notification_id = ?")
      .run(GUILD_A, saleNotice);
    expect(gov.sqlite.prepare("SELECT status FROM share_offers WHERE id = ?").get(sale.offerId)).toEqual({ status: "pending" });
    gov.services.notifications.respond({
      guildId: GUILD_A,
      userId: USER_B,
      id: (gov.sqlite.prepare("SELECT notification_id AS id FROM share_offers WHERE id = ?").get(sale.offerId) as { id: string }).id,
      action: "accept",
      via: "web",
      now: gov.now(),
      attestation: attest(gov, USER_B, "share_buyer"),
    });
    expect(gov.sqlite.prepare("SELECT status FROM share_offers WHERE id = ?").get(sale.offerId)).toEqual({ status: "accepted" });
    gov.sqlite
      .prepare(
        `INSERT INTO corporation_publications (
          guild_id, company_id, forum_channel_id, state, thread_id, published_revision, attempts, updated_at
        ) VALUES (?, ?, '100000000000000099', 'published', '100000000000000088', 1, 0, ?)`,
      )
      .run(GUILD_A, companyId, gov.now().toISOString());
    const untouched = found(gov, "Quiet").companyId;
    gov.sqlite
      .prepare(
        `INSERT INTO corporation_publications (
          guild_id, company_id, state, published_revision, attempts, updated_at
        ) VALUES (?, ?, 'not_published', 0, 0, ?)`,
      )
      .run(GUILD_A, untouched, gov.now().toISOString());
    const repair = found(gov, "Repair").companyId;
    gov.sqlite
      .prepare(
        `INSERT INTO corporation_publications (
          guild_id, company_id, state, published_revision, attempts, error_code, updated_at
        ) VALUES (?, ?, 'repair_required', 0, 1, 'missing', ?)`,
      )
      .run(GUILD_A, repair, gov.now().toISOString());
    gov.services.governance.resign({
      guildId: GUILD_A,
      actorUserId: USER_A,
      companyId,
      requestId: "publish",
      leadershipVersion: leadership(gov, companyId, USER_A),
    });
    expect(gov.sqlite.prepare("SELECT revision FROM corporation_profiles WHERE company_id = ?").get(companyId)).toEqual({ revision: 2 });
    expect(gov.sqlite.prepare("SELECT state, thread_id FROM corporation_publications WHERE company_id = ?").get(companyId)).toEqual({
      state: "pending",
      thread_id: "100000000000000088",
    });
    gov.services.governance.resign({
      guildId: GUILD_A,
      actorUserId: USER_A,
      companyId: untouched,
      requestId: "quiet",
      leadershipVersion: leadership(gov, untouched, USER_A),
    });
    expect(gov.sqlite.prepare("SELECT state FROM corporation_publications WHERE company_id = ?").get(untouched)).toEqual({ state: "not_published" });
    gov.services.governance.resign({
      guildId: GUILD_A,
      actorUserId: USER_A,
      companyId: repair,
      requestId: "repair",
      leadershipVersion: leadership(gov, repair, USER_A),
    });
    expect(gov.sqlite.prepare("SELECT state FROM corporation_publications WHERE company_id = ?").get(repair)).toEqual({ state: "repair_required" });
    const worked = gov.services.economy.work({ guildId: GUILD_A, person: person(USER_B, "bea"), idempotencyKey: "after-governance" });
    expect(worked.award).toBeGreaterThan(0);

    const dark = tempApp();
    try {
      expect(() => dark.services.governance.view(GUILD_A, "missing", USER_A)).toThrow(/Not found/);
    } finally {
      dark.close();
    }
    const pending = createOffer(gov, companyId, USER_A, USER_B, 1, 0, "paused-note");
    const paused = createServices(gov.sqlite, { clock: gov.now });
    const shareBody = paused.notifications.get(
      GUILD_A,
      USER_B,
      (gov.sqlite.prepare("SELECT notification_id AS id FROM share_offers WHERE id = ?").get(pending.offerId) as { id: string }).id,
      gov.now(),
    ).body;
    expect(shareBody).toContain("Governance actions are temporarily unavailable.");
    const succession = gov.sqlite.prepare("SELECT id FROM notifications WHERE guild_id = ? AND kind = 'succession_notice' LIMIT 1").get(GUILD_A) as { id: string };
    const successionRow = gov.sqlite.prepare("SELECT recipient_user_id AS userId FROM notifications WHERE id = ?").get(succession.id) as { userId: string };
    expect(paused.notifications.get(GUILD_A, successionRow.userId, succession.id, gov.now()).body ?? "").not.toContain("temporarily unavailable");
  });
});
