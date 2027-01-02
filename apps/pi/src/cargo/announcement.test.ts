import { describe, expect, it } from "vitest";
import {
  CARGO_ANNOUNCEMENT_GREEN,
  CARGO_ANNOUNCEMENT_GREY,
  CARGO_ANNOUNCEMENT_RED_ORANGE,
  cargoAnnouncementButton,
  cargoAnnouncementColor,
  cargoAnnouncementDescription,
  cargoAnnouncementStatus,
} from "./announcement.js";

describe("cargo announcement copy", () => {
  it("uses natural status wording, signature colors, and a company-ready description", () => {
    expect(cargoAnnouncementStatus("active", null)).toBe("Underway");
    expect(cargoAnnouncementStatus("paused", null)).toBe("Paused");
    expect(cargoAnnouncementStatus("ended", null)).toBe("Finished");
    expect(cargoAnnouncementStatus("submitted", "delivered")).toBe("Awaiting review");
    expect(cargoAnnouncementStatus("submitted", "sunk")).toBe("Loss reported");
    expect(cargoAnnouncementStatus("submitted", "cancel_request")).toBe("Cancellation requested");
    expect(cargoAnnouncementStatus("paid", "delivered")).toBe("Paid");
    expect(cargoAnnouncementStatus("denied", "delivered")).toBe("Payment denied");
    expect(cargoAnnouncementStatus("loss_recorded", "sunk")).toBe("Loss recorded");
    expect(cargoAnnouncementStatus("cancelled", "cancel_request")).toBe("Cancelled");
    expect(cargoAnnouncementStatus("reversed", "delivered")).toBe("Payment reversed");

    expect(cargoAnnouncementColor("Underway")).toBe(CARGO_ANNOUNCEMENT_GREEN);
    expect(cargoAnnouncementColor("Paid")).toBe(CARGO_ANNOUNCEMENT_GREEN);
    expect(cargoAnnouncementColor("Paused")).toBe(CARGO_ANNOUNCEMENT_GREY);
    expect(cargoAnnouncementColor("Finished")).toBe(CARGO_ANNOUNCEMENT_GREY);
    expect(cargoAnnouncementColor("Awaiting review")).toBe(CARGO_ANNOUNCEMENT_GREY);
    expect(cargoAnnouncementColor("Cancellation requested")).toBe(CARGO_ANNOUNCEMENT_GREY);
    expect(cargoAnnouncementColor("Loss reported")).toBe(CARGO_ANNOUNCEMENT_RED_ORANGE);
    expect(cargoAnnouncementColor("Payment denied")).toBe(CARGO_ANNOUNCEMENT_RED_ORANGE);
    expect(cargoAnnouncementColor("Cancelled")).toBe(CARGO_ANNOUNCEMENT_RED_ORANGE);

    expect(cargoAnnouncementButton("active")).toBe("Manage run");
    expect(cargoAnnouncementButton("ended")).toBe("Manage run");
    expect(cargoAnnouncementButton("submitted")).toBe("View run");
    expect(cargoAnnouncementButton("paid")).toBe("View run");

    expect(cargoAnnouncementDescription({ vesselName: "Oconomowoc", propulsion: "steam", status: "Underway" })).toBe("Oconomowoc · Steam\n\nUnderway");
    expect(
      cargoAnnouncementDescription({
        vesselName: "Oconomowoc",
        propulsion: "steam",
        status: "Underway",
        companyName: "North Harbor Freight",
      }),
    ).toBe("Oconomowoc · Steam\nNorth Harbor Freight\n\nUnderway");
  });
});
