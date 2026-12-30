import { describe, expect, it } from "vitest";
import { logoBase64FromDataUrl, profileHasChanges, profileIntroChanged } from "./profile-form.js";

describe("company profile draft", () => {
  it("treats trimmed introduction text as unchanged", () => {
    expect(profileIntroChanged("Harbor lights", "Harbor lights")).toBe(false);
    expect(profileIntroChanged("  Harbor lights  ", "Harbor lights")).toBe(false);
    expect(profileIntroChanged("Harbor lights.", "Harbor lights")).toBe(true);
  });

  it("enables save only when the introduction or logo draft differs", () => {
    expect(profileHasChanges({ intro: "Hello", savedIntro: "Hello", logo: null, removeLogo: false })).toBe(false);
    expect(profileHasChanges({ intro: "Hello there", savedIntro: "Hello", logo: null, removeLogo: false })).toBe(true);
    expect(profileHasChanges({ intro: "Hello", savedIntro: "Hello", logo: "abc", removeLogo: false })).toBe(true);
    expect(profileHasChanges({ intro: "Hello", savedIntro: "Hello", logo: null, removeLogo: true })).toBe(true);
  });

  it("strips a data URL prefix before sending a logo", () => {
    expect(logoBase64FromDataUrl("data:image/png;base64,abc123")).toBe("abc123");
    expect(logoBase64FromDataUrl("abc123")).toBe("abc123");
  });
});
