import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { LOGO_MAX_BYTES, validateLogo } from "../src/domains/logo.js";

const photographicPng = fileURLToPath(new URL("../../../Retro Robot Executive Boardroom Triumph.png", import.meta.url));

describe("validateLogo", () => {
  it("accepts a photographic PNG whose default re-encode exceeds 2 MB", async () => {
    const input = readFileSync(photographicPng);
    expect(input.length).toBeLessThanOrEqual(LOGO_MAX_BYTES);
    const naive = await sharp(input).png().toBuffer();
    expect(naive.length).toBeGreaterThan(LOGO_MAX_BYTES);

    const logo = await validateLogo(input);
    expect(logo.contentType).toBe("image/png");
    expect(logo.width).toBe(1600);
    expect(logo.height).toBe(724);
    expect(logo.bytes.length).toBeLessThanOrEqual(LOGO_MAX_BYTES);
    const stored = await sharp(logo.bytes).metadata();
    expect(stored.format).toBe("png");
    expect(stored.width).toBe(1600);
    expect(stored.height).toBe(724);
  });

  it("rejects an upload over 2 MB before decoding it", async () => {
    await expect(validateLogo(Buffer.alloc(LOGO_MAX_BYTES + 1))).rejects.toThrow(/2 MB or less/);
  });
});
