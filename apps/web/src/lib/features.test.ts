import { describe, expect, it } from "vitest";
import { SERVER_INSTALLATION_ENABLED } from "./features.js";

describe("server installation flag", () => {
  it("keeps Dashboard installation disabled behind one frontend switch", () => {
    expect(SERVER_INSTALLATION_ENABLED).toBe(false);
  });
});
