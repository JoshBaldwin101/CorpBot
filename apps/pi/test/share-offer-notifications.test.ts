import { afterEach, describe, expect, it } from "vitest";
import { renderNotificationDm } from "../src/notifications/discord.js";
import { newId } from "../src/ids.js";
import { GUILD_A, USER_A, person } from "./helpers.js";
import { USER_C, attest, found, fund, openGoverned, type Governed } from "./governance-fixture.js";

const USER_B = "200000000000000002";
const apps: Governed[] = [];

afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

function app(): Governed {
  const opened = openGoverned();
  apps.push(opened);
  return opened;
}

function names(gov: Governed): void {
  gov.services.universe.ensurePersonUnlocked(GUILD_A, USER_A, "ada", "Ada");
  gov.services.universe.ensurePersonUnlocked(GUILD_A, USER_B, "ensign", "Ensign");
  gov.services.universe.ensurePersonUnlocked(GUILD_A, USER_C, "cam", "Cam");
}

function offerNotice(gov: Governed, offerId: string): string {
  return (gov.sqlite.prepare("SELECT notification_id AS id FROM share_offers WHERE id = ?").get(offerId) as { id: string }).id;
}

function sellerOutcome(gov: Governed, title: string) {
  return gov.services.notifications.list({ guildId: GUILD_A, userId: USER_A, filter: "informational", now: gov.now() }).notifications.find((item) => item.title === title);
}

describe("share offer notifications", () => {
  it("describes an accepted sale with the recipient, corporation, shares, and receipt", () => {
    const gov = app();
    const company = found(gov, "Josh Corp");
    fund(gov, USER_B, "ensign");
    names(gov);
    const sale = gov.services.governance.createShareOffer({
      guildId: GUILD_A,
      sellerUserId: USER_A,
      companyId: company.companyId,
      recipient: attest(gov, USER_B, "share_recipient"),
      shares: 1,
      price: 20,
      requestId: "sale-1",
    });
    names(gov);
    const pending = gov.services.notifications.get(GUILD_A, USER_B, offerNotice(gov, sale.offerId), gov.now());
    expect(pending.title).toBe("Share offer");
    expect(pending.summary).toBe("1 share of Josh Corp for 20 CR.");
    expect(pending.details.find((detail) => detail.label === "Shares")?.display).toBe("1 share");
    const pendingDm = renderNotificationDm(pending, { origin: "http://localhost:5173", guildName: "Alpha" });
    expect(pendingDm.embeds[0]?.fields?.some((field) => field.name === "Expires")).toBe(true);
    gov.services.notifications.respond({
      guildId: GUILD_A,
      userId: USER_B,
      id: pending.id,
      action: "accept",
      via: "web",
      now: gov.now(),
      attestation: attest(gov, USER_B, "share_buyer"),
    });
    names(gov);
    const notice = sellerOutcome(gov, "Share offer accepted");
    expect(notice).toMatchObject({
      title: "Share offer accepted",
      summary: "Ensign purchased 1 share of Josh Corp for 20 CR.",
      icon: "check",
      interactive: false,
    });
    expect(notice?.body).toContain("Ensign accepted your offer and purchased 1 share of Josh Corp.");
    expect(notice?.details.map((detail) => detail.label)).toEqual(["Corporation", "Recipient", "Shares", "Amount received"]);
    expect(notice?.details.find((detail) => detail.label === "Recipient")?.display).toBe("Ensign");
    expect(notice?.details.find((detail) => detail.label === "Shares")?.display).toBe("1 share");
    expect(notice?.details.find((detail) => detail.label === "Amount received")?.display).toBe("20 CR");
    expect(notice?.details.find((detail) => detail.label === "Corporation")?.companyId).toBe(company.companyId);
    const rendered = renderNotificationDm(notice!, { origin: "http://localhost:5173", guildName: "Alpha" });
    expect(rendered.embeds[0]?.title).toBe("Share offer accepted");
    expect(rendered.embeds[0]?.color).toBe(0xa8f07a);
    expect(rendered.embeds[0]?.description).toBe("Ensign accepted your share offer for Josh Corp.");
    expect(rendered.embeds[0]?.footer?.text).toBe("Alpha");
    expect(rendered.embeds[0]?.fields).toEqual([
      { name: "Shares sold", value: "1 share", inline: true },
      { name: "Total received", value: "20 CR", inline: true },
    ]);
    expect(JSON.stringify(rendered.components)).toContain("View on website");
    expect(JSON.stringify(rendered.components)).toContain(`/notifications/${notice!.id}`);
    expect(rendered.embeds[0]?.footer?.text).not.toContain("ref ");
    const acceptedOffer = gov.services.notifications.get(GUILD_A, USER_B, pending.id, gov.now());
    expect(acceptedOffer.outcome?.resolution).toBe("accepted");
    const acceptedOfferDm = renderNotificationDm(acceptedOffer, { origin: "http://localhost:5173", guildName: "Alpha" });
    expect(acceptedOfferDm.embeds[0]?.fields?.some((field) => field.name === "Expires")).toBe(false);
    expect(acceptedOfferDm.embeds[0]?.fields?.map((field) => field.name)).toEqual(["Corporation", "Shares", "Price", "From"]);
  });

  it("describes declined, expired, and rescinded offers without claiming a transfer", () => {
    const gov = app();
    const company = found(gov, "Josh Corp");
    fund(gov, USER_B, "ensign");
    names(gov);
    const declined = gov.services.governance.createShareOffer({
      guildId: GUILD_A,
      sellerUserId: USER_A,
      companyId: company.companyId,
      recipient: attest(gov, USER_B, "share_recipient"),
      shares: 2,
      price: 40,
      requestId: "decline-2",
    });
    names(gov);
    gov.services.notifications.respond({
      guildId: GUILD_A,
      userId: USER_B,
      id: offerNotice(gov, declined.offerId),
      action: "decline",
      via: "web",
      now: gov.now(),
    });
    names(gov);
    const declinedNotice = sellerOutcome(gov, "Share offer declined");
    expect(declinedNotice?.summary).toBe("Ensign declined your offer of 2 shares of Josh Corp.");
    expect(declinedNotice?.icon).toBe("x");
    expect(declinedNotice?.body).toContain("No shares or money were transferred.");
    expect(declinedNotice?.details.find((detail) => detail.label === "Amount received")).toBeUndefined();
    expect(declinedNotice?.details.find((detail) => detail.label === "Total price")?.display).toBe("40 CR");
    const declinedDm = renderNotificationDm(declinedNotice!, { origin: "http://localhost:5173", guildName: "Alpha" });
    expect(declinedDm.embeds[0]?.color).toBe(0xff8665);
    expect(declinedDm.embeds[0]?.fields).toEqual([
      { name: "Shares offered", value: "2 shares", inline: true },
      { name: "Total price", value: "40 CR", inline: true },
    ]);
    const declinedOffer = gov.services.notifications.get(GUILD_A, USER_B, offerNotice(gov, declined.offerId), gov.now());
    expect(declinedOffer.outcome?.resolution).toBe("declined");
    const declinedOfferDm = renderNotificationDm(declinedOffer, { origin: "http://localhost:5173", guildName: "Alpha" });
    expect(declinedOfferDm.embeds[0]?.fields?.some((field) => field.name === "Expires")).toBe(false);
    expect(declinedOfferDm.embeds[0]?.fields?.map((field) => field.name)).toEqual(["Corporation", "Shares", "Price", "From"]);

    const withdrawn = gov.services.governance.createShareOffer({
      guildId: GUILD_A,
      sellerUserId: USER_A,
      companyId: company.companyId,
      recipient: attest(gov, USER_B, "share_recipient"),
      shares: 1,
      price: 0,
      requestId: "rescind-gift",
    });
    names(gov);
    gov.services.governance.rescindShareOffer({
      guildId: GUILD_A,
      sellerUserId: USER_A,
      companyId: company.companyId,
      offerId: withdrawn.offerId,
    });
    names(gov);
    const rescinded = gov.services.notifications.list({ guildId: GUILD_A, userId: USER_B, filter: "informational", now: gov.now() }).notifications.find((item) => item.kind === "share_offer_outcome");
    expect(rescinded).toMatchObject({
      title: "Share offer rescinded",
      summary: "Ada rescinded the gift of 1 share of Josh Corp.",
      icon: "undo",
    });
    expect(rescinded?.body).toContain("No shares or money were transferred.");
    expect(rescinded?.details.find((detail) => detail.label === "From")?.display).toBe("Ada");
    expect(rescinded?.details.find((detail) => detail.label === "Total price")?.display).toBe("Gift");

    const expiring = gov.services.governance.createShareOffer({
      guildId: GUILD_A,
      sellerUserId: USER_A,
      companyId: company.companyId,
      recipient: attest(gov, USER_B, "share_recipient"),
      shares: 3,
      price: 15,
      requestId: "expire-3",
    });
    gov.advance(7 * 24 * 60 * 60 * 1000);
    gov.services.governance.settleCompany(GUILD_A, company.companyId);
    names(gov);
    const expired = sellerOutcome(gov, "Share offer expired");
    expect(expired?.summary).toBe("Your offer of 3 shares of Josh Corp to Ensign expired.");
    expect(expired?.icon).toBe("clock");
    expect(expired?.body).toContain("No shares or money were transferred.");
    expect(gov.sqlite.prepare("SELECT status FROM share_offers WHERE id = ?").get(expiring.offerId)).toEqual({ status: "expired" });
  });

  it("treats a completed zero-price offer as a gift", () => {
    const gov = app();
    const company = found(gov, "Josh Corp");
    fund(gov, USER_B, "ensign");
    names(gov);
    const gift = gov.services.governance.createShareOffer({
      guildId: GUILD_A,
      sellerUserId: USER_A,
      companyId: company.companyId,
      recipient: attest(gov, USER_B, "share_recipient"),
      shares: 1,
      price: 0,
      requestId: "gift-1",
    });
    names(gov);
    const pending = gov.services.notifications.get(GUILD_A, USER_B, offerNotice(gov, gift.offerId), gov.now());
    expect(pending.summary).toBe("Gift of 1 share of Josh Corp.");
    expect(pending.details.find((detail) => detail.label === "Price")?.display).toBe("Gift");
    gov.services.notifications.respond({
      guildId: GUILD_A,
      userId: USER_B,
      id: pending.id,
      action: "accept",
      via: "web",
      now: gov.now(),
      attestation: attest(gov, USER_B, "share_buyer"),
    });
    names(gov);
    const notice = sellerOutcome(gov, "Share offer accepted");
    expect(notice?.summary).toBe("Ensign accepted your gift of 1 share of Josh Corp.");
    expect(notice?.details.find((detail) => detail.label === "Amount received")?.display).toBe("Gift");
    const rendered = renderNotificationDm(notice!, { origin: "http://localhost:5173", guildName: "Alpha" });
    expect(rendered.embeds[0]?.description).toBe("Ensign accepted your gift of shares in Josh Corp.");
    expect(rendered.embeds[0]?.fields?.find((field) => field.name === "Total received")?.value).toBe("Gift");
  });

  it("keeps the original corporation name and recovers legacy notices", () => {
    const gov = app();
    const company = found(gov, "Josh Corp");
    fund(gov, USER_B, "ensign");
    names(gov);
    const sale = gov.services.governance.createShareOffer({
      guildId: GUILD_A,
      sellerUserId: USER_A,
      companyId: company.companyId,
      recipient: attest(gov, USER_B, "share_recipient"),
      shares: 1,
      price: 20,
      requestId: "rename-1",
    });
    names(gov);
    gov.services.notifications.respond({
      guildId: GUILD_A,
      userId: USER_B,
      id: offerNotice(gov, sale.offerId),
      action: "accept",
      via: "web",
      now: gov.now(),
      attestation: attest(gov, USER_B, "share_buyer"),
    });
    gov.sqlite.prepare("UPDATE companies SET name = ? WHERE guild_id = ? AND id = ?").run("Renamed Corp", GUILD_A, company.companyId);
    names(gov);
    expect(sellerOutcome(gov, "Share offer accepted")?.summary).toBe("Ensign purchased 1 share of Josh Corp for 20 CR.");

    const legacyId = newId("n");
    gov.sqlite
      .prepare(
        `INSERT INTO notifications (
          guild_id, id, recipient_user_id, kind, interactive, title, summary, icon, payload_json,
          subject_type, subject_id, dedupe_key, created_at, expires_at, read_at, resolution, resolved_at, resolved_via, state_revision
        ) VALUES (?, ?, ?, 'share_offer_outcome', 0, 'Offer declined', 'Your share offer was declined.', 'info', ?, NULL, NULL, ?, ?, NULL, NULL, NULL, NULL, NULL, 1)`,
      )
      .run(
        GUILD_A,
        legacyId,
        USER_A,
        JSON.stringify({ body: "The recipient declined the share offer." }),
        `share_offer_outcome:${sale.offerId}:declined`,
        gov.now().toISOString(),
      );
    names(gov);
    const legacy = gov.services.notifications.get(GUILD_A, USER_A, legacyId, gov.now());
    expect(legacy.title).toBe("Share offer declined");
    expect(legacy.summary).toBe("Ensign declined your offer of 1 share of Renamed Corp.");
    expect(legacy.details.find((detail) => detail.label === "Shares")?.display).toBe("1 share");
    expect(legacy.body).toContain("No shares or money were transferred.");

    const bareId = newId("n");
    gov.sqlite
      .prepare(
        `INSERT INTO notifications (
          guild_id, id, recipient_user_id, kind, interactive, title, summary, icon, payload_json,
          subject_type, subject_id, dedupe_key, created_at, expires_at, read_at, resolution, resolved_at, resolved_via, state_revision
        ) VALUES (?, ?, ?, 'share_offer_outcome', 0, 'Offer accepted', 'Your share offer was accepted.', 'info', ?, NULL, NULL, 'legacy-share-accepted', ?, NULL, NULL, NULL, NULL, NULL, 1)`,
      )
      .run(GUILD_A, bareId, USER_A, JSON.stringify({ body: "The offer of 4 shares was accepted.", source: "Old Corp" }), gov.now().toISOString());
    const bare = gov.services.notifications.get(GUILD_A, USER_A, bareId, gov.now());
    expect(bare.title).toBe("Share offer accepted");
    expect(bare.summary).toBe("Your share offer for Old Corp was accepted.");
    expect(bare.details.find((detail) => detail.label === "Corporation")?.display).toBe("Old Corp");
    expect(bare.details.find((detail) => detail.label === "Shares")?.display).toBe("4 shares");
    expect(bare.details.find((detail) => detail.label === "Recipient")).toBeUndefined();
  });

  it("keeps job offer outcome titles distinct from share offers", () => {
    const gov = app();
    const company = found(gov, "Josh Corp");
    gov.services.jobOffers.send({
      guildId: GUILD_A,
      actor: person(USER_A, "ada"),
      company: company.companyId,
      recipient: person(USER_C, "cam"),
      wage: 8,
      idempotencyKey: "job-distinct",
    });
    const jobNotice = gov.services.notifications.list({ guildId: GUILD_A, userId: USER_C, filter: "interactive", now: gov.now() }).notifications[0];
    gov.services.notifications.respond({ guildId: GUILD_A, userId: USER_C, id: jobNotice!.id, action: "decline", via: "web", now: gov.now() });
    const jobOutcome = gov.services.notifications.list({ guildId: GUILD_A, userId: USER_A, filter: "informational", now: gov.now() }).notifications.find((item) => item.kind === "job_offer_outcome");
    expect(jobOutcome?.title).toBe("Offer declined");
    expect(jobOutcome?.title).not.toBe("Share offer declined");
  });
});
