import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { prepareEvidenceImage } from "../src/cargo/evidence-store.js";
import { assertHeifSafeToDecode, inspectHeifDimensions, readHeifDimensions } from "../src/domains/heif.js";
import { LOGO_LIMIT_ERROR, LOGO_UNREADABLE_ERROR, validateLogo } from "../src/domains/logo.js";

const SAMPLE = readFileSync(join(import.meta.dirname, "fixtures", "sample.heic"));

function box(type: string, payload: Buffer): Buffer {
  const out = Buffer.alloc(8 + payload.length);
  out.writeUInt32BE(out.length, 0);
  out.write(type, 4, 4, "ascii");
  payload.copy(out, 8);
  return out;
}

function heifWithIspe(width: number, height: number): Buffer {
  const ftypPayload = Buffer.alloc(16);
  ftypPayload.write("mif1", 0, 4, "ascii");
  ftypPayload.writeUInt32BE(0, 4);
  ftypPayload.write("mif1", 8, 4, "ascii");
  ftypPayload.write("heic", 12, 4, "ascii");
  const ispe = Buffer.alloc(12);
  ispe.writeUInt32BE(width, 4);
  ispe.writeUInt32BE(height, 8);
  const ipco = box("ipco", box("ispe", ispe));
  const iprp = box("iprp", ipco);
  const metaPayload = Buffer.concat([Buffer.alloc(4), iprp]);
  return Buffer.concat([box("ftyp", ftypPayload), box("meta", metaPayload)]);
}

describe("HEIC memory safety", () => {
  it("reads dimensions from a real HEIC fixture before decoding", async () => {
    const declared = readHeifDimensions(SAMPLE);
    expect(declared).not.toBeNull();
    expect(declared!.width).toBeGreaterThan(0);
    expect(declared!.height).toBeGreaterThan(0);
    const inspected = await inspectHeifDimensions(SAMPLE);
    expect(inspected.pixels).toBe(declared!.pixels);
  });

  it("converts a real HEIC fixture into a stored logo and cargo photo", async () => {
    const logo = await validateLogo(SAMPLE);
    expect(logo.width).toBeGreaterThanOrEqual(64);
    expect(logo.height).toBeGreaterThanOrEqual(64);
    expect(["image/png", "image/jpeg", "image/webp"]).toContain(logo.contentType);
    const photo = await prepareEvidenceImage(SAMPLE);
    expect(photo.width).toBeGreaterThan(0);
    expect(photo.height).toBeGreaterThan(0);
    expect(photo.bytes.length).toBeGreaterThan(0);
  });

  it("rejects oversized, malformed and uninspectable HEIC inputs before raster decode", async () => {
    await expect(assertHeifSafeToDecode(heifWithIspe(20_000, 20_000), 40_000_000, "too large")).rejects.toThrow(/too large/);
    await expect(validateLogo(heifWithIspe(20_000, 20_000))).rejects.toThrow(LOGO_LIMIT_ERROR);
    await expect(prepareEvidenceImage(heifWithIspe(20_000, 20_000))).rejects.toThrow(/too large|photo/i);
    const truncated = Buffer.concat([Buffer.from("xxxxftypmif1"), Buffer.alloc(8)]);
    await expect(inspectHeifDimensions(truncated)).rejects.toThrow(/inspected safely|HEIC/i);
    await expect(validateLogo(truncated)).rejects.toThrow(LOGO_UNREADABLE_ERROR);
    await expect(prepareEvidenceImage(Buffer.from("not-an-image"))).rejects.toThrow(/photo/i);
    const ftypOnly = box("ftyp", Buffer.from("mif1\0\0\0\0mif1heic"));
    await expect(inspectHeifDimensions(ftypOnly)).rejects.toThrow(/inspected safely/);
  });
});
