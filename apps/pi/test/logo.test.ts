import { randomFillSync } from "node:crypto";
import { crc32 } from "node:zlib";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import { readDiscordAttachment } from "../src/bot/attachments.js";
import { confirmRow, renderFoundingPreview } from "../src/bot/preview.js";
import {
  LOGO_DOWNLOAD_ERROR,
  LOGO_LIMIT_ERROR,
  LOGO_MAX_BYTES,
  LOGO_MAX_SOURCE_BYTES,
  LOGO_SMALL_ERROR,
  LOGO_UNREADABLE_ERROR,
  validateLogo,
} from "../src/domains/logo.js";
import { GUILD_A, USER_A, person, tempApp } from "./helpers.js";

const apps: { close(): void }[] = [];
const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const app of apps.splice(0)) app.close();
});

describe("validateLogo", () => {
  it("rejects a file over the download cap before decoding it", async () => {
    await expect(validateLogo(Buffer.alloc(LOGO_MAX_SOURCE_BYTES + 1))).rejects.toThrow(LOGO_LIMIT_ERROR);
  });

  it("rejects an unreadable file and a file that is too small", async () => {
    await expect(validateLogo(Buffer.from("not an image"))).rejects.toThrow(LOGO_UNREADABLE_ERROR);
    await expect(validateLogo(Buffer.from("%PDF-1.7"))).rejects.toThrow(LOGO_UNREADABLE_ERROR);
    await expect(validateLogo(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"))).rejects.toThrow(LOGO_UNREADABLE_ERROR);
    const tiny = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    await expect(validateLogo(tiny)).rejects.toThrow(LOGO_SMALL_ERROR);
  });

  it("rejects an image whose header exceeds the pixel cap", async () => {
    await expect(validateLogo(pngWithHeader(20_000, 20_000))).rejects.toThrow(LOGO_LIMIT_ERROR);
  });

  it("leaves a fitting image's pixels unchanged and strips private metadata", async () => {
    const jpeg = await sharp({ create: { width: 96, height: 64, channels: 3, background: "#336699" } }).jpeg({ quality: 80 }).toBuffer();
    const clean = await validateLogo(jpeg);
    expect(clean.bytes.equals(jpeg)).toBe(true);
    expect(clean).toMatchObject({ contentType: "image/jpeg", width: 96, height: 64 });

    const marked = insertJpegSegment(jpeg, 0xfe, Buffer.from("SECRET-COMMENT", "ascii"));
    const withExif = insertJpegSegment(marked, 0xe1, Buffer.from("Exif\0\0GPSLatitudeSECRET", "ascii"));
    const stripped = await validateLogo(withExif);
    expect(stripped.bytes.includes("SECRET-COMMENT")).toBe(false);
    expect(stripped.bytes.includes("GPSLatitude")).toBe(false);
    expect(await pixels(stripped.bytes)).toEqual(await pixels(jpeg));

    const png = await sharp({
      create: { width: 80, height: 64, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 0.5 } },
    })
      .png()
      .toBuffer();
    const noted = insertPngText(png, "Comment", "SECRET-PNG");
    const kept = await validateLogo(noted);
    expect(kept.contentType).toBe("image/png");
    expect(kept.bytes.includes("SECRET-PNG")).toBe(false);
    expect(await pixels(kept.bytes)).toEqual(await pixels(png));
    const alpha = await sharp(kept.bytes).ensureAlpha().raw().toBuffer();
    expect(alpha[3]).toBeGreaterThan(100);
    expect(alpha[3]).toBeLessThan(160);

    const webp = await sharp({ create: { width: 70, height: 70, channels: 3, background: "#445566" } }).webp().toBuffer();
    const markedWebp = await sharp(webp).withMetadata({ exif: { IFD0: { ImageDescription: "SECRET-WEBP" } } }).toBuffer();
    const webpLogo = await validateLogo(markedWebp);
    expect(webpLogo.bytes.includes("SECRET-WEBP")).toBe(false);
    expect(await pixels(webpLogo.bytes)).toEqual(await pixels(markedWebp));
  });

  it("applies orientation without cropping", async () => {
    const width = 64;
    const height = 128;
    const raw = Buffer.alloc(width * height * 3);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const index = (y * width + x) * 3;
        if (y < height / 2) raw[index] = 255;
        else raw[index + 2] = 255;
      }
    }
    const turned = await sharp(raw, { raw: { width, height, channels: 3 } })
      .jpeg({ quality: 95 })
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const logo = await validateLogo(turned);
    expect(logo.width).toBe(height);
    expect(logo.height).toBe(width);
    const output = await sharp(logo.bytes).raw().toBuffer();
    let red = 0;
    let blue = 0;
    for (let index = 0; index < output.length; index += 3) {
      if ((output[index] ?? 0) > 200) red += 1;
      if ((output[index + 2] ?? 0) > 200) blue += 1;
    }
    expect(red).toBeGreaterThan(100);
    expect(blue).toBeGreaterThan(100);
    expect(logo.bytes.includes("GPS")).toBe(false);
  });

  it("resizes a large photo to the dimension cap and the byte cap", async () => {
    const width = 2400;
    const height = 1600;
    const noise = Buffer.alloc(width * height * 3);
    randomFillSync(noise);
    const photo = await sharp(noise, { raw: { width, height, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();
    expect(photo.length).toBeGreaterThan(LOGO_MAX_BYTES);
    const logo = await validateLogo(photo);
    expect(logo.contentType).toBe("image/jpeg");
    expect(logo.width).toBe(2048);
    expect(logo.height).toBe(1365);
    expect(logo.bytes.length).toBeLessThanOrEqual(LOGO_MAX_BYTES);
    expect(logo.width / logo.height).toBeCloseTo(width / height, 2);
    const meta = await sharp(logo.bytes).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.format).toBe("jpeg");
  }, 30_000);

  it("keeps the first frame of an animation and the first page of a tiff", async () => {
    const red = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#ff0000" } }).png().toBuffer();
    const blue = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#0000ff" } }).png().toBuffer();
    const gif = await sharp([red, blue], { join: { animated: true } }).gif().toBuffer();
    const tiff = await sharp([red, blue], { join: { animated: true } }).tiff().toBuffer();
    const gifLogo = await validateLogo(gif);
    const tiffLogo = await validateLogo(tiff);
    expect((await sharp(gifLogo.bytes).raw().toBuffer())[0]).toBeGreaterThan(200);
    expect((await sharp(tiffLogo.bytes).raw().toBuffer())[2]).toBeLessThan(40);
    expect(gifLogo.width).toBe(64);
    expect(tiffLogo.width).toBe(64);
  });

  it("accepts an AVIF from its bytes", async () => {
    const avif = await sharp({ create: { width: 72, height: 72, channels: 4, background: { r: 1, g: 2, b: 3, alpha: 0.8 } } })
      .avif()
      .toBuffer();
    const logo = await validateLogo(avif);
    expect(logo.width).toBe(72);
    expect(logo.height).toBe(72);
    expect(["image/png", "image/webp"]).toContain(logo.contentType);
    const alpha = await sharp(logo.bytes).ensureAlpha().raw().toBuffer();
    expect(alpha[3]).toBeGreaterThan(150);
    expect(alpha[3]).toBeLessThan(255);
  });
});

describe("discord logo upload", () => {
  it("downloads the bytes Discord sent and does not trust the filename or content type", async () => {
    const jpeg = await sharp({ create: { width: 96, height: 64, channels: 3, background: "#abcdef" } }).jpeg().toBuffer();
    globalThis.fetch = async () => new Response(jpeg, { status: 200, headers: { "content-type": "text/plain" } });
    const bytes = await readDiscordAttachment({
      url: "https://cdn.discordapp.com/attachments/100/200/vacation.heic?ex=1&hm=2",
      size: jpeg.length,
    });
    expect(bytes.equals(jpeg)).toBe(true);
    const logo = await validateLogo(bytes);
    expect(logo).toMatchObject({ contentType: "image/jpeg", width: 96, height: 64 });
  });

  it("separates a failed download, an unreadable file, and an input that is too large", async () => {
    globalThis.fetch = async () => new Response("<!DOCTYPE html><title>expired</title>", { status: 200, headers: { "content-type": "image/jpeg" } });
    await expect(readDiscordAttachment({ url: "https://cdn.discordapp.com/attachments/1/2/a.jpg", size: 20 })).rejects.toThrow(LOGO_DOWNLOAD_ERROR);

    globalThis.fetch = async () => new Response("no", { status: 404 });
    await expect(readDiscordAttachment({ url: "https://cdn.discordapp.com/attachments/1/2/a.jpg", size: 20 })).rejects.toThrow(LOGO_DOWNLOAD_ERROR);

    globalThis.fetch = async () => {
      throw new Error("socket reset");
    };
    await expect(readDiscordAttachment({ url: "https://media.discordapp.net/attachments/1/2/a.jpg", size: 20 })).rejects.toThrow(LOGO_DOWNLOAD_ERROR);

    await expect(readDiscordAttachment({ url: "http://cdn.discordapp.com/a.jpg", size: 20 })).rejects.toThrow(LOGO_DOWNLOAD_ERROR);
    await expect(readDiscordAttachment({ url: "https://evil.example/a.jpg", size: 20 })).rejects.toThrow(LOGO_DOWNLOAD_ERROR);

    let called = false;
    globalThis.fetch = async () => {
      called = true;
      return new Response(new Uint8Array([1]));
    };
    await expect(
      readDiscordAttachment({ url: "https://cdn.discordapp.com/attachments/1/2/a.jpg", size: LOGO_MAX_SOURCE_BYTES + 1 }),
    ).rejects.toThrow(LOGO_LIMIT_ERROR);
    expect(called).toBe(false);

    globalThis.fetch = async () =>
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { "content-length": String(LOGO_MAX_SOURCE_BYTES + 5), "content-type": "image/jpeg" },
      });
    await expect(readDiscordAttachment({ url: "https://cdn.discordapp.com/attachments/1/2/a.jpg", size: 3 })).rejects.toThrow(LOGO_LIMIT_ERROR);
  });

  it("stops reading a body that grows past the download cap", async () => {
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent > LOGO_MAX_SOURCE_BYTES) {
          controller.close();
          return;
        }
        controller.enqueue(chunk);
        sent += chunk.byteLength;
      },
    });
    globalThis.fetch = async () => new Response(stream, { status: 200, headers: { "content-type": "image/jpeg", "content-length": "100" } });
    await expect(readDiscordAttachment({ url: "https://cdn.discordapp.com/attachments/1/2/a.jpg", size: 100 })).rejects.toThrow(LOGO_LIMIT_ERROR);
    expect(sent).toBeLessThanOrEqual(LOGO_MAX_SOURCE_BYTES + chunk.byteLength);
  });

  it("prepares a logo during incorporation and replacement without a conversion step", async () => {
    const app = tempApp();
    apps.push(app);
    const jpeg = await sharp({ create: { width: 90, height: 70, channels: 3, background: "#112233" } }).jpeg().toBuffer();
    globalThis.fetch = async () => new Response(jpeg, { status: 200, headers: { "content-type": "application/octet-stream" } });
    const downloaded = await readDiscordAttachment({
      url: "https://cdn.discordapp.com/attachments/9/8/flag.png",
      size: jpeg.length,
    });
    const plain = await app.services.companies.openDraft({ guildId: GUILD_A, founder: person(USER_A, "ada"), name: "Preview" });
    const drafted = await app.services.companies.openDraft({
      guildId: GUILD_A,
      founder: person(USER_A, "ada"),
      name: "Preview",
      logo: downloaded,
    });
    expect(renderFoundingPreview(drafted.preview)).toBe(renderFoundingPreview(plain.preview));
    expect(JSON.stringify(confirmRow(drafted.draftId, drafted.preview.quoteHash).toJSON())).toContain("Confirm");
    const draft = app.sqlite.prepare("SELECT logo_id FROM incorporation_drafts WHERE id = ?").get(drafted.draftId) as { logo_id: string };
    const stored = app.sqlite.prepare("SELECT bytes, content_type, width, height FROM corporation_logos WHERE id = ?").get(draft.logo_id) as {
      bytes: Buffer;
      content_type: string;
      width: number;
      height: number;
    };
    expect(stored.content_type).toBe("image/jpeg");
    expect(stored.width).toBe(90);
    expect(stored.height).toBe(70);
    expect(Buffer.from(stored.bytes).equals(jpeg)).toBe(true);

    const created = app.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_A, "ada"),
      name: "Acme",
      idempotencyKey: "logo-replace",
    });
    const transparent = await sharp({
      create: { width: 80, height: 80, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0.4 } },
    })
      .png()
      .toBuffer();
    await app.services.companies.updateProfile({ guildId: GUILD_A, actorUserId: USER_A, company: created.companyId, logo: transparent });
    const replaced = app.services.companies.readLogo(GUILD_A, created.companyId);
    expect(replaced?.contentType).toBe("image/png");
    const replacedAlpha = await sharp(replaced?.bytes ?? Buffer.alloc(0)).ensureAlpha().raw().toBuffer();
    expect(replacedAlpha[0]).toBeGreaterThan(200);
    expect(replacedAlpha[3]).toBeGreaterThan(80);
    expect(replacedAlpha[3]).toBeLessThan(130);
  });
});

async function pixels(bytes: Buffer): Promise<number[]> {
  return [...(await sharp(bytes).raw().toBuffer())];
}

function insertJpegSegment(jpeg: Buffer, marker: number, payload: Buffer): Buffer {
  const segment = Buffer.alloc(4 + payload.length);
  segment[0] = 0xff;
  segment[1] = marker;
  segment.writeUInt16BE(payload.length + 2, 2);
  payload.copy(segment, 4);
  return Buffer.concat([jpeg.subarray(0, 2), segment, jpeg.subarray(2)]);
}

function insertPngText(png: Buffer, keyword: string, text: string): Buffer {
  const data = Buffer.concat([Buffer.from(`${keyword}\0`, "latin1"), Buffer.from(text, "latin1")]);
  const type = Buffer.from("tEXt", "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([type, data])) >>> 0);
  const chunk = Buffer.concat([length, type, data, crc]);
  const end = png.lastIndexOf(Buffer.from("IEND", "ascii"));
  return Buffer.concat([png.subarray(0, end - 4), chunk, png.subarray(end - 4)]);
}

function pngWithHeader(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk("IHDR", ihdr), pngChunk("IEND", Buffer.alloc(0))]);
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])) >>> 0);
  return Buffer.concat([length, typeBuf, data, crc]);
}
