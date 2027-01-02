import { describe, expect, it } from "vitest";
import {
  memberHitDisplayName,
  memberHitUsername,
  parseWholePrice,
  parseWholeShares,
  reviewShareOffer,
  shareOfferConfirmMessage,
  shareOfferRecipientLabel,
} from "./share-offers.js";

describe("share offer form", () => {
  it("prefers a display name and keeps the Discord username", () => {
    expect(memberHitDisplayName({ globalName: "Ensign", username: "ensign" })).toBe("Ensign");
    expect(memberHitDisplayName({ globalName: "  ", username: "ensign" })).toBe("ensign");
    expect(memberHitUsername({ username: " ensign " })).toBe("ensign");
    expect(memberHitUsername({ username: null })).toBeNull();
    expect(shareOfferRecipientLabel(null, "", "200000000000000002")).toBe("Member");
    expect(shareOfferRecipientLabel(null, "200000000000000002", "200000000000000002")).toBe("Member");
  });

  it("identifies the recipient, share count, and price in the confirmation", () => {
    expect(
      shareOfferRecipientLabel({ userId: "1", username: "ensign", globalName: "Ensign" }, "Ensign", "1"),
    ).toBe("Ensign (ensign)");
    expect(
      shareOfferConfirmMessage({
        recipient: "Ensign (ensign)",
        shares: 1,
        price: 10,
        priceLabel: "10 $MH",
      }),
    ).toBe("Offer 1 share to Ensign (ensign) for 10 $MH.");
    expect(
      shareOfferConfirmMessage({
        recipient: "Ensign (ensign)",
        shares: 2,
        price: 0,
        priceLabel: "0 $MH",
      }),
    ).toBe("Gift 2 shares to Ensign (ensign). This is a gift with a total price of zero.");
  });

  it("keeps the existing whole-number share and price rules", () => {
    expect(parseWholeShares("1")).toBe(1);
    expect(parseWholeShares("0")).toBeNull();
    expect(parseWholeShares("1.5")).toBeNull();
    expect(parseWholePrice("0")).toBe(0);
    expect(parseWholePrice("10")).toBe(10);
    expect(parseWholePrice("")).toBeNull();
    expect(parseWholePrice("-1")).toBeNull();
  });

  it("requires a selected recipient before an offer can be reviewed", () => {
    expect(reviewShareOffer({ recipient: null, shares: "1", price: "0" })).toEqual({
      ok: false,
      message: "Choose a recipient.",
    });
    expect(
      reviewShareOffer({
        recipient: { userId: "200000000000000002", username: "ensign", globalName: "Ensign" },
        shares: "2",
        price: "0",
      }),
    ).toEqual({
      ok: true,
      recipientUserId: "200000000000000002",
      recipient: "Ensign (ensign)",
      shares: 2,
      price: 0,
    });
  });
});
