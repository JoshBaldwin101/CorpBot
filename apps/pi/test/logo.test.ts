import { describe, expect, it } from "vitest";
import { LOGO_MAX_BYTES, validateLogo } from "../src/domains/logo.js";

describe("validateLogo", () => {
  it("rejects an upload over 2 MB before decoding it", async () => {
    await expect(validateLogo(Buffer.alloc(LOGO_MAX_BYTES + 1))).rejects.toThrow(/2 MB or less/);
  });
});
