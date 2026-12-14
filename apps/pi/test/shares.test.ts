import { afterEach, describe, expect, it } from "vitest";
import { GUILD_B, USER_B } from "./helpers.js";
import {
  USER_C,
  USER_A,
  GUILD_A,
  assertBooks,
  attest,
  ceo,
  found,
  fund,
  holding,
  openGoverned,
  person,
  setShares,
  shareTradeCount,
  treasury,
  walletBalance,
  type Governed,
} from "./governance-fixture.js";

const apps: Governed[] = [];
afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

function app(): Governed {
  const opened = openGoverned();
  apps.push(opened);
  return opened;
}

describe("private share trading", () => {
  it("T02 T03 T07 keeps the CEO after a gift and does not employ the buyer", () => {
    const gov = app();
    const company = found(gov);
    fund(gov, USER_B, "bea");
    const sale = gov.services.governance.createShareOffer({
      guildId: GUILD_A,
      sellerUserId: USER_A,
      companyId: company.companyId,
      recipient: attest(gov, USER_B, "share_recipient"),
      shares: 1000,
      price: 0,
      requestId: "gift-all",
    });
    const notificationId = (gov.sqlite.prepare("SELECT notification_id AS id FROM share_offers WHERE id = ?").get(sale.offerId) as { id: string }).id;
    gov.services.notifications.respond({
      guildId: GUILD_A,
      userId: USER_B,
      id: notificationId,
      action: "accept",
      via: "web",
      now: gov.now(),
      attestation: attest(gov, USER_B, "share_buyer"),
    });
    expect(holding(gov.sqlite, company.companyId, USER_A)).toBe(0);
    expect(holding(gov.sqlite, company.companyId, USER_B)).toBe(1000);
    expect(ceo(gov.sqlite, company.companyId)).toBe(USER_A);
    expect(gov.sqlite.prepare("SELECT 1 AS ok FROM company_memberships WHERE guild_id = ? AND company_id = ? AND user_id = ? AND status = 'active'").get(GUILD_A, company.companyId, USER_B)).toBeUndefined();
    expect(shareTradeCount(gov.sqlite)).toBe(0);
    expect(gov.sqlite.prepare("SELECT ledger_transaction_id AS id FROM share_offers WHERE id = ?").get(sale.offerId)).toEqual({ id: null });
  });

  it("T04 T05 T06 moves a paid trade without touching the treasury and blocks a zero-share CEO", () => {
    const gov = app();
    const company = found(gov);
    fund(gov, USER_B, "bea");
    fund(gov, USER_C, "cam");
    const before = treasury(gov.sqlite, company.companyId);
    const sellerBefore = walletBalance(gov.sqlite, GUILD_A, USER_A);
    const buyerBefore = walletBalance(gov.sqlite, GUILD_A, USER_B);
    const sale = gov.services.governance.createShareOffer({
      guildId: GUILD_A,
      sellerUserId: USER_A,
      companyId: company.companyId,
      recipient: attest(gov, USER_B, "share_recipient"),
      shares: 200,
      price: 500,
      requestId: "paid-200",
    });
    const notificationId = (gov.sqlite.prepare("SELECT notification_id AS id FROM share_offers WHERE id = ?").get(sale.offerId) as { id: string }).id;
    gov.services.notifications.respond({
      guildId: GUILD_A,
      userId: USER_B,
      id: notificationId,
      action: "accept",
      via: "discord",
      now: gov.now(),
      attestation: attest(gov, USER_B, "share_buyer"),
    });
    expect(holding(gov.sqlite, company.companyId, USER_A)).toBe(800);
    expect(holding(gov.sqlite, company.companyId, USER_B)).toBe(200);
    expect(walletBalance(gov.sqlite, GUILD_A, USER_B)).toBe(buyerBefore - 500);
    expect(walletBalance(gov.sqlite, GUILD_A, USER_A)).toBe(sellerBefore + 500);
    expect(treasury(gov.sqlite, company.companyId)).toBe(before);
    expect(shareTradeCount(gov.sqlite)).toBe(1);
    expect((gov.sqlite.prepare("SELECT ledger_transaction_id AS id FROM share_offers WHERE id = ?").get(sale.offerId) as { id: string }).id).toMatch(/^t/);
    gov.services.companies.join({ guildId: GUILD_A, person: person(USER_C, "cam"), company: company.companyId, idempotencyKey: "join-c" });
    setShares(gov.sqlite, company.companyId, [
      { userId: USER_B, shares: 1000 },
      { userId: USER_C, shares: 0 },
    ]);
    const gift = gov.services.governance.createShareOffer({
      guildId: GUILD_A,
      sellerUserId: USER_B,
      companyId: company.companyId,
      recipient: attest(gov, USER_C, "share_recipient"),
      shares: 100,
      price: 0,
      requestId: "to-employee",
    });
    const giftNotice = (gov.sqlite.prepare("SELECT notification_id AS id FROM share_offers WHERE id = ?").get(gift.offerId) as { id: string }).id;
    gov.services.notifications.respond({
      guildId: GUILD_A,
      userId: USER_C,
      id: giftNotice,
      action: "accept",
      via: "web",
      now: gov.now(),
      attestation: attest(gov, USER_C, "share_buyer"),
    });
    gov.services.companies.leave({ guildId: GUILD_A, person: person(USER_C, "cam"), company: company.companyId, idempotencyKey: "leave-c" });
    expect(holding(gov.sqlite, company.companyId, USER_C)).toBe(100);
    expect(gov.sqlite.prepare("SELECT status FROM company_memberships WHERE guild_id = ? AND user_id = ? AND company_id = ?").get(GUILD_A, USER_C, company.companyId)).toEqual({ status: "left" });
    setShares(gov.sqlite, company.companyId, [{ userId: USER_B, shares: 1000 }]);
    expect(ceo(gov.sqlite, company.companyId)).toBe(USER_A);
    expect(() =>
      gov.services.governance.createShareOffer({
        guildId: GUILD_A,
        sellerUserId: USER_A,
        companyId: company.companyId,
        recipient: attest(gov, USER_B, "share_recipient"),
        shares: 1,
        price: 0,
        requestId: "ceo-empty",
      }),
    ).toThrow(/do not hold/);
    expect(() => gov.services.companies.setWage({ guildId: GUILD_A, actorUserId: USER_A, companyId: company.companyId, userId: USER_A, wage: 3 })).not.toThrow();
    assertBooks(gov.sqlite, company.companyId, before);
  });

  it("T08 T09 T10 rejects bad quantities and prices with no offer row", () => {
    const gov = app();
    const company = found(gov);
    fund(gov, USER_B, "bea");
    const before = gov.sqlite.prepare("SELECT COUNT(*) AS count FROM share_offers").get();
    for (const shares of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() =>
        gov.services.governance.createShareOffer({
          guildId: GUILD_A,
          sellerUserId: USER_A,
          companyId: company.companyId,
          recipient: attest(gov, USER_B, "share_recipient"),
          shares,
          price: 0,
          requestId: `bad-${shares}`,
        }),
      ).toThrow();
    }
    for (const price of [-1, 1.5, Number.NaN]) {
      expect(() =>
        gov.services.governance.createShareOffer({
          guildId: GUILD_A,
          sellerUserId: USER_A,
          companyId: company.companyId,
          recipient: attest(gov, USER_B, "share_recipient"),
          shares: 1,
          price,
          requestId: `price-${price}`,
        }),
      ).toThrow();
    }
    expect(() =>
      gov.services.governance.createShareOffer({
        guildId: GUILD_A,
        sellerUserId: USER_A,
        companyId: company.companyId,
        recipient: attest(gov, USER_B, "share_recipient"),
        shares: 1001,
        price: 0,
        requestId: "too-many",
      }),
    ).toThrow(/do not hold/);
    expect(() =>
      gov.services.governance.createShareOffer({
        guildId: GUILD_A,
        sellerUserId: USER_A,
        companyId: company.companyId,
        recipient: attest(gov, USER_A, "share_recipient"),
        shares: 1,
        price: 0,
        requestId: "self",
      }),
    ).toThrow(/yourself/);
    expect(gov.sqlite.prepare("SELECT COUNT(*) AS count FROM share_offers").get()).toEqual(before);
  });

  it("T11 T12 T13 T14 leaves a failed or withdrawn offer pending or terminal without moving assets", () => {
    const gov = app();
    const company = found(gov);
    fund(gov, USER_B, "bea");
    const first = gov.services.governance.createShareOffer({
      guildId: GUILD_A,
      sellerUserId: USER_A,
      companyId: company.companyId,
      recipient: attest(gov, USER_B, "share_recipient"),
      shares: 80,
      price: 10_000,
      requestId: "overlap-1",
    });
    const second = gov.services.governance.createShareOffer({
      guildId: GUILD_A,
      sellerUserId: USER_A,
      companyId: company.companyId,
      recipient: attest(gov, USER_B, "share_recipient"),
      shares: 80,
      price: 0,
      requestId: "overlap-2",
    });
    expect(first.offerId).not.toBe(second.offerId);
    const poor = (gov.sqlite.prepare("SELECT notification_id AS id FROM share_offers WHERE id = ?").get(first.offerId) as { id: string }).id;
    expect(() =>
      gov.services.notifications.respond({
        guildId: GUILD_A,
        userId: USER_B,
        id: poor,
        action: "accept",
        via: "web",
        now: gov.now(),
        attestation: attest(gov, USER_B, "share_buyer"),
      }),
    ).toThrow(/balance/i);
    expect((gov.sqlite.prepare("SELECT status FROM share_offers WHERE id = ?").get(first.offerId) as { status: string }).status).toBe("pending");
    expect(holding(gov.sqlite, company.companyId, USER_A)).toBe(1000);
    setShares(gov.sqlite, company.companyId, [{ userId: USER_A, shares: 10 }]);
    expect(() =>
      gov.services.notifications.respond({
        guildId: GUILD_A,
        userId: USER_B,
        id: poor,
        action: "accept",
        via: "web",
        now: gov.now(),
        attestation: attest(gov, USER_B, "share_buyer"),
      }),
    ).toThrow(/no longer holds/);
    expect(holding(gov.sqlite, company.companyId, USER_B)).toBe(0);
    setShares(gov.sqlite, company.companyId, [{ userId: USER_A, shares: 1000 }]);
    gov.services.governance.rescindShareOffer({ guildId: GUILD_A, sellerUserId: USER_A, companyId: company.companyId, offerId: first.offerId });
    const giftNotice = (gov.sqlite.prepare("SELECT notification_id AS id FROM share_offers WHERE id = ?").get(second.offerId) as { id: string }).id;
    gov.services.notifications.respond({ guildId: GUILD_A, userId: USER_B, id: giftNotice, action: "decline", via: "web", now: gov.now() });
    expect((gov.sqlite.prepare("SELECT status FROM share_offers WHERE id = ?").get(first.offerId) as { status: string }).status).toBe("rescinded");
    expect((gov.sqlite.prepare("SELECT status FROM share_offers WHERE id = ?").get(second.offerId) as { status: string }).status).toBe("declined");
    gov.advance(8 * 24 * 60 * 60 * 1000);
    const expiring = gov.services.governance.createShareOffer({
      guildId: GUILD_A,
      sellerUserId: USER_A,
      companyId: company.companyId,
      recipient: attest(gov, USER_B, "share_recipient"),
      shares: 1,
      price: 0,
      requestId: "expires",
    });
    gov.advance(7 * 24 * 60 * 60 * 1000);
    const expiredNotice = (gov.sqlite.prepare("SELECT notification_id AS id FROM share_offers WHERE id = ?").get(expiring.offerId) as { id: string }).id;
    expect(() =>
      gov.services.notifications.respond({
        guildId: GUILD_A,
        userId: USER_B,
        id: expiredNotice,
        action: "accept",
        via: "web",
        now: gov.now(),
        attestation: attest(gov, USER_B, "share_buyer"),
      }),
    ).toThrow(/expired/);
    expect((gov.sqlite.prepare("SELECT status FROM share_offers WHERE id = ?").get(expiring.offerId) as { status: string }).status).toBe("expired");
    expect(holding(gov.sqlite, company.companyId, USER_A)).toBe(1000);
  });

  it("T15 T16 T20 rejects the wrong actor and keeps terms after a CEO change", () => {
    const gov = app();
    const company = found(gov);
    fund(gov, USER_B, "bea");
    fund(gov, USER_C, "cam");
    const sale = gov.services.governance.createShareOffer({
      guildId: GUILD_A,
      sellerUserId: USER_A,
      companyId: company.companyId,
      recipient: attest(gov, USER_B, "share_recipient"),
      shares: 5,
      price: 0,
      requestId: "private",
    });
    const notificationId = (gov.sqlite.prepare("SELECT notification_id AS id FROM share_offers WHERE id = ?").get(sale.offerId) as { id: string }).id;
    expect(() =>
      gov.services.notifications.respond({
        guildId: GUILD_A,
        userId: USER_C,
        id: notificationId,
        action: "accept",
        via: "web",
        now: gov.now(),
        attestation: attest(gov, USER_C, "share_buyer"),
      }),
    ).toThrow(/not in this server/);
    expect(() => gov.services.governance.rescindShareOffer({ guildId: GUILD_A, sellerUserId: USER_C, companyId: company.companyId, offerId: sale.offerId })).toThrow(/not in this server/);
    expect(() =>
      gov.services.notifications.respond({
        guildId: GUILD_B,
        userId: USER_B,
        id: notificationId,
        action: "accept",
        via: "web",
        now: gov.now(),
        attestation: attest(gov, USER_B, "share_buyer"),
      }),
    ).toThrow(/not in this server/);
    expect(() =>
      gov.services.governance.createShareOffer({
        guildId: GUILD_A,
        sellerUserId: USER_A,
        companyId: company.companyId,
        recipient: attest(gov, USER_B, "voter"),
        shares: 1,
        price: 0,
        requestId: "wrong-purpose",
      }),
    ).toThrow(/could not be verified/);
    const version = gov.services.governance.view(GUILD_A, company.companyId, USER_A).restricted?.leadershipVersion ?? 0;
    gov.services.governance.resign({ guildId: GUILD_A, actorUserId: USER_A, companyId: company.companyId, requestId: "resign-terms", leadershipVersion: version });
    const stored = gov.sqlite.prepare("SELECT shares, price, status FROM share_offers WHERE id = ?").get(sale.offerId);
    expect(stored).toEqual({ shares: 5, price: 0, status: "pending" });
    gov.services.notifications.respond({
      guildId: GUILD_A,
      userId: USER_B,
      id: notificationId,
      action: "accept",
      via: "web",
      now: gov.now(),
      attestation: attest(gov, USER_B, "share_buyer"),
    });
    expect(holding(gov.sqlite, company.companyId, USER_B)).toBe(5);
    expect(ceo(gov.sqlite, company.companyId)).toBeNull();
  });
});
