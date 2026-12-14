import { afterEach, describe, expect, it } from "vitest";
import { USER_B } from "./helpers.js";
import { forkJob } from "./governance-fork.js";
import {
  GUILD_A,
  USER_A,
  USER_C,
  USER_D,
  assertBooks,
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

describe("serialized governance races", () => {
  it("T17 T18 T19 never oversells and settles an offer once", async () => {
    const gov = openGoverned();
    apps.push(gov);
    const companyId = found(gov).companyId;
    ensurePeople(gov, [USER_B, USER_C]);
    setShares(gov.sqlite, companyId, [{ userId: USER_A, shares: 100 }]);
    const cash = treasury(gov.sqlite, companyId);
    const first = createOffer(gov, companyId, USER_A, USER_B, 80, 0, "race-a");
    const second = createOffer(gov, companyId, USER_A, USER_C, 80, 0, "race-b");
    const firstNotice = (gov.sqlite.prepare("SELECT notification_id AS id FROM share_offers WHERE id = ?").get(first.offerId) as { id: string }).id;
    const secondNotice = (gov.sqlite.prepare("SELECT notification_id AS id FROM share_offers WHERE id = ?").get(second.offerId) as { id: string }).id;
    gov.sqlite.close();
    const accepted = await Promise.all([
      forkJob({ dbPath: gov.dbPath, op: "accept-share", lookedUpAt: gov.now().toISOString(), guildId: GUILD_A, userId: USER_B, companyId, notificationId: firstNotice }),
      forkJob({ dbPath: gov.dbPath, op: "accept-share", lookedUpAt: gov.now().toISOString(), guildId: GUILD_A, userId: USER_C, companyId, notificationId: secondNotice }),
    ]);
    gov.reopen();
    expect(accepted.filter((result) => result.ok)).toHaveLength(1);
    expect(holding(gov.sqlite, companyId, USER_A) + holding(gov.sqlite, companyId, USER_B) + holding(gov.sqlite, companyId, USER_C)).toBe(100);
    expect(holding(gov.sqlite, companyId, USER_B) + holding(gov.sqlite, companyId, USER_C)).toBe(80);
    assertBooks(gov.sqlite, companyId, cash);

    const contested = createOffer(gov, companyId, USER_A, USER_B, 10, 0, "race-rescind");
    const contestedNotice = (gov.sqlite.prepare("SELECT notification_id AS id FROM share_offers WHERE id = ?").get(contested.offerId) as { id: string }).id;
    const before = holding(gov.sqlite, companyId, USER_B);
    gov.sqlite.close();
    const raced = await Promise.all([
      forkJob({ dbPath: gov.dbPath, op: "accept-share", lookedUpAt: gov.now().toISOString(), guildId: GUILD_A, userId: USER_B, companyId, notificationId: contestedNotice }),
      forkJob({ dbPath: gov.dbPath, op: "rescind-share", lookedUpAt: gov.now().toISOString(), guildId: GUILD_A, userId: USER_A, companyId, offerId: contested.offerId }),
    ]);
    gov.reopen();
    expect(raced.filter((result) => result.ok)).toHaveLength(1);
    const status = (gov.sqlite.prepare("SELECT status FROM share_offers WHERE id = ?").get(contested.offerId) as { status: string }).status;
    expect(["accepted", "rescinded"]).toContain(status);
    expect(holding(gov.sqlite, companyId, USER_B)).toBe(status === "accepted" ? before + 10 : before);

    const repeat = createOffer(gov, companyId, USER_A, USER_B, 5, 20, "race-repeat");
    const repeatNotice = (gov.sqlite.prepare("SELECT notification_id AS id FROM share_offers WHERE id = ?").get(repeat.offerId) as { id: string }).id;
    gov.sqlite.close();
    const doubled = await Promise.all([
      forkJob({ dbPath: gov.dbPath, op: "accept-share", lookedUpAt: gov.now().toISOString(), guildId: GUILD_A, userId: USER_B, companyId, notificationId: repeatNotice }),
      forkJob({ dbPath: gov.dbPath, op: "accept-share", lookedUpAt: gov.now().toISOString(), guildId: GUILD_A, userId: USER_B, companyId, notificationId: repeatNotice }),
    ]);
    gov.reopen();
    expect(doubled.filter((result) => result.ok)).toHaveLength(1);
    expect(gov.sqlite.prepare("SELECT COUNT(*) AS count FROM ledger_transactions WHERE operation_type = 'share_trade' AND idempotency_key = ?").get(`share_offer:${repeat.offerId}`)).toEqual({ count: 1 });
    assertBooks(gov.sqlite, companyId, cash);
  });

  it("T44 T45 T83 keeps one result when votes, trades, and resignation overlap", async () => {
    const gov = openGoverned();
    apps.push(gov);
    const companyId = found(gov).companyId;
    ensurePeople(gov, [USER_B, USER_C, USER_D]);
    setShares(gov.sqlite, companyId, [
      { userId: USER_A, shares: 600 },
      { userId: USER_B, shares: 400 },
    ]);
    const started = openElection(gov, companyId, USER_A, "race-vote");
    const sale = createOffer(gov, companyId, USER_A, USER_B, 100, 0, "during-vote");
    const saleNotice = (gov.sqlite.prepare("SELECT notification_id AS id FROM share_offers WHERE id = ?").get(sale.offerId) as { id: string }).id;
    gov.sqlite.close();
    await Promise.all([
      forkJob({
        dbPath: gov.dbPath,
        op: "vote",
        lookedUpAt: gov.now().toISOString(),
        guildId: GUILD_A,
        userId: USER_A,
        companyId,
        processId: started.processId,
        roundId: started.roundId,
        candidateUserId: USER_C,
        requestId: "race-vote-a",
      }),
      forkJob({ dbPath: gov.dbPath, op: "accept-share", lookedUpAt: gov.now().toISOString(), guildId: GUILD_A, userId: USER_B, companyId, notificationId: saleNotice }),
    ]);
    gov.reopen();
    const weight = (gov.sqlite.prepare("SELECT weight FROM succession_ballots WHERE voter_user_id = ?").get(USER_A) as { weight: number } | undefined)?.weight ?? 0;
    expect(weight).toBeLessThanOrEqual(holding(gov.sqlite, companyId, USER_A));
    expect(holding(gov.sqlite, companyId, USER_A) + holding(gov.sqlite, companyId, USER_B)).toBe(1000);

    const both = found(gov, "Both").companyId;
    setShares(gov.sqlite, both, [
      { userId: USER_A, shares: 600 },
      { userId: USER_B, shares: 600 },
    ]);
    const round = openElection(gov, both, USER_A, "both-start");
    gov.sqlite.close();
    await Promise.all([
      forkJob({
        dbPath: gov.dbPath,
        op: "vote",
        lookedUpAt: gov.now().toISOString(),
        guildId: GUILD_A,
        userId: USER_A,
        companyId: both,
        processId: round.processId,
        roundId: round.roundId,
        candidateUserId: USER_C,
        requestId: "both-a",
      }),
      forkJob({
        dbPath: gov.dbPath,
        op: "vote",
        lookedUpAt: gov.now().toISOString(),
        guildId: GUILD_A,
        userId: USER_B,
        companyId: both,
        processId: round.processId,
        roundId: round.roundId,
        candidateUserId: USER_C,
        requestId: "both-b",
      }),
    ]);
    gov.reopen();
    expect(gov.sqlite.prepare("SELECT COUNT(*) AS count FROM ceo_offers WHERE company_id = ?").get(both)).toEqual({ count: 1 });
    const version = leadership(gov, both, USER_A);
    const notice = (gov.sqlite.prepare("SELECT notification_id AS id FROM ceo_offers WHERE company_id = ?").get(both) as { id: string }).id;
    gov.sqlite.close();
    await Promise.all([
      forkJob({
        dbPath: gov.dbPath,
        op: "resign",
        lookedUpAt: gov.now().toISOString(),
        guildId: GUILD_A,
        userId: USER_A,
        companyId: both,
        requestId: "race-resign",
        leadershipVersion: version,
      }),
      forkJob({ dbPath: gov.dbPath, op: "accept-ceo", lookedUpAt: gov.now().toISOString(), guildId: GUILD_A, userId: USER_C, companyId: both, notificationId: notice }),
    ]);
    gov.reopen();
    expect(ceo(gov.sqlite, both)).toBe(USER_C);
    expect(gov.sqlite.prepare("SELECT COUNT(*) AS count FROM succession_processes WHERE company_id = ? AND status = 'active'").get(both)).toEqual({ count: 0 });

    const repeat = found(gov, "Repeat").companyId;
    const repeatVersion = leadership(gov, repeat, USER_A);
    gov.sqlite.close();
    const resigned = await Promise.all([
      forkJob({ dbPath: gov.dbPath, op: "resign", lookedUpAt: gov.now().toISOString(), guildId: GUILD_A, userId: USER_A, companyId: repeat, requestId: "resign-1", leadershipVersion: repeatVersion }),
      forkJob({ dbPath: gov.dbPath, op: "resign", lookedUpAt: gov.now().toISOString(), guildId: GUILD_A, userId: USER_A, companyId: repeat, requestId: "resign-2", leadershipVersion: repeatVersion }),
    ]);
    gov.reopen();
    expect(resigned.filter((result) => result.ok)).toHaveLength(1);
    expect(ceo(gov.sqlite, repeat)).toBeNull();
    expect(gov.sqlite.prepare("SELECT COUNT(*) AS count FROM succession_processes WHERE company_id = ?").get(repeat)).toEqual({ count: 1 });
    expect(gov.sqlite.prepare("SELECT COUNT(*) AS count FROM ceo_changes WHERE company_id = ? AND kind = 'resigned'").get(repeat)).toEqual({ count: 1 });
  });

  it("replays one create when two requests share an idempotency key", async () => {
    const gov = openGoverned();
    apps.push(gov);
    const companyId = found(gov).companyId;
    ensurePeople(gov, [USER_D]);
    gov.sqlite.close();
    const created = await Promise.all([
      forkJob({
        dbPath: gov.dbPath,
        op: "create-offer",
        lookedUpAt: gov.now().toISOString(),
        guildId: GUILD_A,
        userId: USER_A,
        companyId,
        recipientUserId: USER_D,
        shares: 2,
        price: 0,
        requestId: "same-request",
      }),
      forkJob({
        dbPath: gov.dbPath,
        op: "create-offer",
        lookedUpAt: gov.now().toISOString(),
        guildId: GUILD_A,
        userId: USER_A,
        companyId,
        recipientUserId: USER_D,
        shares: 2,
        price: 0,
        requestId: "same-request",
      }),
    ]);
    gov.reopen();
    expect(created.every((result) => result.ok)).toBe(true);
    expect(gov.sqlite.prepare("SELECT COUNT(*) AS count FROM share_offers WHERE company_id = ?").get(companyId)).toEqual({ count: 1 });
  });
});
