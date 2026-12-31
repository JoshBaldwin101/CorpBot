import sharp from "sharp";
import type { Metadata, Sharp } from "sharp";
import { AppError } from "../errors.js";
import { assertHeifSafeToDecode, decodeHeicRaster, readHeifDimensions } from "./heif.js";

export const LOGO_MAX_BYTES = 2 * 1024 * 1024;
export const LOGO_MAX_SOURCE_BYTES = 25 * 1024 * 1024;
export const LOGO_MAX_INPUT_PIXELS = 64_000_000;
export const LOGO_MIN_EDGE = 64;
export const LOGO_MAX_EDGE = 2048;

export const LOGO_DOWNLOAD_ERROR = "Couldn't download that logo. Try sending it again.";
export const LOGO_UNREADABLE_ERROR = "Couldn't read that image. Send a PNG, JPEG, WebP, GIF, TIFF, or HEIC file.";
export const LOGO_LIMIT_ERROR = "That image is too large to process. Keep it under 25 MB and 64 megapixels.";
export const LOGO_SMALL_ERROR = "Logos must be at least 64 pixels on each side.";

export type ValidatedLogo = {
  bytes: Buffer;
  contentType: "image/png" | "image/jpeg" | "image/webp";
  width: number;
  height: number;
};

const CONTENT_TYPE = {
  png: "image/png",
  jpeg: "image/jpeg",
  webp: "image/webp",
} as const;

const SHARP_INPUT = new Set(["jpeg", "png", "webp", "gif", "tiff", "heif"]);
const PASSTHROUGH = new Set(["jpeg", "png", "webp"]);
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PRIVATE_PNG_CHUNKS = new Set(["tEXt", "zTXt", "iTXt", "eXIf", "tIME"]);
const QUALITIES = [90, 80, 70, 60];

type OutputMode = "png" | "webp" | "jpeg";
type Raster =
  | { kind: "file"; bytes: Buffer }
  | { kind: "raw"; data: Buffer; width: number; height: number; channels: 3 | 4 };

const decodeOptions = { failOn: "none" as const, limitInputPixels: LOGO_MAX_INPUT_PIXELS, pages: 1, animated: false };

export function hasImageMagic(input: Buffer): boolean {
  if (input.length < 12) return false;
  if (input[0] === 0xff && input[1] === 0xd8 && input[2] === 0xff) return true;
  if (input[0] === 0x89 && input.toString("ascii", 1, 4) === "PNG") return true;
  const head = input.toString("ascii", 0, 12);
  if (head.startsWith("GIF87a") || head.startsWith("GIF89a")) return true;
  if (head.startsWith("RIFF") && head.endsWith("WEBP")) return true;
  if ((head.startsWith("II") && input[2] === 42 && input[3] === 0) || (head.startsWith("MM") && input[2] === 0 && input[3] === 42)) return true;
  return input.toString("ascii", 4, 8) === "ftyp";
}

let logoQueue: Promise<void> = Promise.resolve();

export async function validateLogo(input: Buffer): Promise<ValidatedLogo> {
  const run = logoQueue.then(() => validateLogoNow(input));
  logoQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function validateLogoNow(input: Buffer): Promise<ValidatedLogo> {
  if (input.length === 0 || looksLikeMarkup(input)) throw unreadable();
  if (input.length > LOGO_MAX_SOURCE_BYTES) throw limit();
  const declared = headerPixels(input) ?? readHeifDimensions(input)?.pixels ?? null;
  if (declared !== null && declared > LOGO_MAX_INPUT_PIXELS) throw limit();
  const meta = await readMetadata(input);
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (width < 1 || height < 1 || !meta.format) throw unreadable();
  if (width * height > LOGO_MAX_INPUT_PIXELS) throw limit();
  if (meta.format === "heif" && meta.compression !== "av1") return finishHeic(input);
  if (!SHARP_INPUT.has(meta.format)) throw unreadable();
  const display = displaySize(meta);
  if (display.width < LOGO_MIN_EDGE || display.height < LOGO_MIN_EDGE) throw small();
  const kept = await passthrough(input, meta, display);
  if (kept) return kept;
  const hasAlpha = meta.hasAlpha === true;
  return encodeFitted({ kind: "file", bytes: input }, meta.format, hasAlpha);
}

export function logoFilename(contentType: ValidatedLogo["contentType"]): string {
  if (contentType === "image/jpeg") return "logo.jpg";
  if (contentType === "image/webp") return "logo.webp";
  return "logo.png";
}

function unreadable(): AppError {
  return new AppError("INVALID", LOGO_UNREADABLE_ERROR, 422);
}

function limit(): AppError {
  return new AppError("INVALID", LOGO_LIMIT_ERROR, 422);
}

function small(): AppError {
  return new AppError("INVALID", LOGO_SMALL_ERROR, 422);
}

function headerPixels(input: Buffer): number | null {
  const png = pngHeaderPixels(input);
  if (png !== null) return png;
  const jpeg = jpegHeaderPixels(input);
  if (jpeg !== null) return jpeg;
  return gifHeaderPixels(input);
}


function pngHeaderPixels(input: Buffer): number | null {
  if (input.length < 24 || input[0] !== 0x89 || input.toString("ascii", 12, 16) !== "IHDR") return null;
  const width = input.readUInt32BE(16);
  const height = input.readUInt32BE(20);
  if (width < 1 || height < 1) return null;
  return width * height;
}

function jpegHeaderPixels(input: Buffer): number | null {
  if (input.length < 4 || input[0] !== 0xff || input[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 8 < input.length) {
    if (input[offset] !== 0xff) return null;
    while (offset < input.length && input[offset] === 0xff) offset += 1;
    if (offset >= input.length) return null;
    const marker = input[offset] ?? 0;
    offset += 1;
    if (marker === 0xda || marker === 0xd9) return null;
    if (offset + 1 >= input.length) return null;
    const length = input.readUInt16BE(offset);
    if (length < 2 || offset + length > input.length) return null;
    const startOfFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (startOfFrame && length >= 7) {
      const height = input.readUInt16BE(offset + 3);
      const width = input.readUInt16BE(offset + 5);
      if (width > 0 && height > 0) return width * height;
    }
    offset += length;
  }
  return null;
}

function gifHeaderPixels(input: Buffer): number | null {
  if (input.length < 10) return null;
  const head = input.toString("ascii", 0, 6);
  if (head !== "GIF87a" && head !== "GIF89a") return null;
  const width = input.readUInt16LE(6);
  const height = input.readUInt16LE(8);
  if (width < 1 || height < 1) return null;
  return width * height;
}

function looksLikeMarkup(input: Buffer): boolean {
  const head = input.subarray(0, 64).toString("utf8").trimStart().toLowerCase();
  return head.startsWith("<");
}

async function readMetadata(input: Buffer): Promise<Metadata> {
  try {
    return await sharp(input, decodeOptions).metadata();
  } catch (error) {
    if (error instanceof AppError) throw error;
    const message = error instanceof Error ? error.message : "";
    if (/pixel limit/i.test(message)) throw limit();
    throw unreadable();
  }
}

function displaySize(meta: Metadata): { width: number; height: number } {
  return {
    width: meta.autoOrient?.width ?? meta.width ?? 0,
    height: meta.autoOrient?.height ?? meta.height ?? 0,
  };
}

async function finishHeic(input: Buffer): Promise<ValidatedLogo> {
  await assertHeifSafeToDecode(input, LOGO_MAX_INPUT_PIXELS, LOGO_LIMIT_ERROR);
  let image: { width: number; height: number; data: Uint8ClampedArray };
  try {
    image = await decodeHeicRaster(input);
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw unreadable();
  }
  if (image.width < 1 || image.height < 1 || image.data.length < image.width * image.height * 4) throw unreadable();
  if (image.width * image.height > LOGO_MAX_INPUT_PIXELS) throw limit();
  if (image.width < LOGO_MIN_EDGE || image.height < LOGO_MIN_EDGE) throw small();
  const data = Buffer.from(image.data.buffer, image.data.byteOffset, image.data.byteLength);
  return encodeFitted({ kind: "raw", data, width: image.width, height: image.height, channels: 4 }, "heif", rawHasAlpha(data));
}

function rawHasAlpha(data: Buffer): boolean {
  for (let index = 3; index < data.length; index += 4) {
    if (data[index] !== 255) return true;
  }
  return false;
}

async function passthrough(
  input: Buffer,
  meta: Metadata,
  display: { width: number; height: number },
): Promise<ValidatedLogo | null> {
  const format = meta.format;
  if (!format || !PASSTHROUGH.has(format)) return null;
  if ((meta.pages ?? 1) !== 1 || (meta.orientation ?? 1) !== 1) return null;
  if (display.width > LOGO_MAX_EDGE || display.height > LOGO_MAX_EDGE || input.length > LOGO_MAX_BYTES) return null;
  const stripped = stripPrivateMetadata(input, format);
  if (!stripped || stripped.length === 0 || stripped.length > LOGO_MAX_BYTES) return null;
  try {
    const check = await sharp(stripped, decodeOptions).metadata();
    const privateLeft = Boolean(check.exif?.length || check.xmp?.length || check.iptc?.length || check.comments?.length);
    if (privateLeft || check.format !== format || check.width !== meta.width || check.height !== meta.height) return null;
  } catch {
    return null;
  }
  const stored = format === "jpeg" || format === "png" || format === "webp" ? format : null;
  if (!stored) return null;
  return { bytes: stripped, contentType: CONTENT_TYPE[stored], width: display.width, height: display.height };
}

function stripPrivateMetadata(input: Buffer, format: string): Buffer | null {
  if (format === "jpeg") return stripJpegMetadata(input);
  if (format === "png") return stripPngMetadata(input);
  if (format === "webp") return stripWebpMetadata(input);
  return null;
}

function stripJpegMetadata(input: Buffer): Buffer | null {
  if (input.length < 4 || input[0] !== 0xff || input[1] !== 0xd8) return null;
  const parts: Buffer[] = [input.subarray(0, 2)];
  let removed = false;
  let offset = 2;
  while (offset + 1 < input.length) {
    if (input[offset] !== 0xff) return null;
    const markerStart = offset;
    while (offset < input.length && input[offset] === 0xff) offset += 1;
    if (offset >= input.length) return null;
    const marker = input[offset] ?? 0;
    offset += 1;
    if (marker === 0xd9 || marker === 0xda) {
      parts.push(input.subarray(markerStart));
      return removed ? Buffer.concat(parts) : input;
    }
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      parts.push(input.subarray(markerStart, offset));
      continue;
    }
    if (offset + 1 >= input.length) return null;
    const length = input.readUInt16BE(offset);
    if (length < 2 || offset + length > input.length) return null;
    const payloadEnd = offset + length;
    const signature = input.toString("ascii", offset + 2, Math.min(payloadEnd, offset + 5));
    const drop = marker === 0xe1 || marker === 0xed || marker === 0xfe || (marker === 0xe2 && signature === "MPF");
    if (drop) removed = true;
    else parts.push(input.subarray(markerStart, offset + length));
    offset += length;
  }
  return null;
}

function stripPngMetadata(input: Buffer): Buffer | null {
  if (input.length < PNG_SIGNATURE.length || !input.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return null;
  const parts: Buffer[] = [PNG_SIGNATURE];
  let removed = false;
  let offset = PNG_SIGNATURE.length;
  while (offset + 12 <= input.length) {
    const length = input.readUInt32BE(offset);
    const type = input.toString("ascii", offset + 4, offset + 8);
    const end = offset + 12 + length;
    if (end > input.length) return null;
    if (PRIVATE_PNG_CHUNKS.has(type)) removed = true;
    else parts.push(input.subarray(offset, end));
    offset = end;
    if (type === "IEND") return removed ? Buffer.concat(parts) : input;
  }
  return null;
}

function stripWebpMetadata(input: Buffer): Buffer | null {
  if (input.length < 12 || input.toString("ascii", 0, 4) !== "RIFF" || input.toString("ascii", 8, 12) !== "WEBP") return null;
  const chunks: { type: string; data: Buffer }[] = [];
  let removed = false;
  let offset = 12;
  while (offset + 8 <= input.length) {
    const type = input.toString("ascii", offset, offset + 4);
    const size = input.readUInt32LE(offset + 4);
    const end = offset + 8 + size;
    if (end > input.length) return null;
    if (type === "EXIF" || type === "XMP ") removed = true;
    else chunks.push({ type, data: Buffer.from(input.subarray(offset + 8, end)) });
    offset = end + (size % 2);
  }
  if (!removed) return input;
  const body: Buffer[] = [];
  for (const chunk of chunks) {
    const data = chunk.type === "VP8X" && chunk.data.length > 0 ? clearWebpMetadataFlags(chunk.data) : chunk.data;
    const header = Buffer.alloc(8);
    header.write(chunk.type, 0, 4, "ascii");
    header.writeUInt32LE(data.length, 4);
    body.push(header, data);
    if (data.length % 2 === 1) body.push(Buffer.from([0]));
  }
  const payload = Buffer.concat(body);
  const riff = Buffer.alloc(12);
  riff.write("RIFF", 0, 4, "ascii");
  riff.writeUInt32LE(payload.length + 4, 4);
  riff.write("WEBP", 8, 4, "ascii");
  return Buffer.concat([riff, payload]);
}

function clearWebpMetadataFlags(data: Buffer): Buffer {
  const copy = Buffer.from(data);
  const flags = copy[0] ?? 0;
  copy[0] = flags & ~0x0c;
  return copy;
}

async function encodeFitted(source: Raster, format: string, hasAlpha: boolean): Promise<ValidatedLogo> {
  const modes = outputModes(format, hasAlpha);
  let edge = LOGO_MAX_EDGE;
  for (let shrink = 0; shrink < 8; shrink += 1) {
    for (const mode of modes) {
      const qualities = mode === "png" ? [100] : QUALITIES;
      for (const quality of qualities) {
        const encoded = await encode(source, edge, mode, quality, hasAlpha);
        if (encoded.bytes.length <= LOGO_MAX_BYTES && encoded.width >= LOGO_MIN_EDGE && encoded.height >= LOGO_MIN_EDGE) {
          return { bytes: encoded.bytes, contentType: contentTypeFor(mode), width: encoded.width, height: encoded.height };
        }
      }
    }
    const next = Math.floor(edge * 0.85);
    if (next < LOGO_MIN_EDGE) break;
    edge = next;
  }
  throw limit();
}

function outputModes(format: string, hasAlpha: boolean): OutputMode[] {
  if (hasAlpha) return ["png", "webp"];
  if (format === "jpeg" || format === "heif" || format === "tiff") return ["jpeg"];
  return ["png", "webp", "jpeg"];
}

function contentTypeFor(mode: OutputMode): ValidatedLogo["contentType"] {
  if (mode === "jpeg") return "image/jpeg";
  if (mode === "webp") return "image/webp";
  return "image/png";
}

async function encode(source: Raster, edge: number, mode: OutputMode, quality: number, hasAlpha: boolean): Promise<ValidatedLogo> {
  let pipeline = openRaster(source, edge);
  if (!hasAlpha && source.kind === "raw" && source.channels === 4) pipeline = pipeline.removeAlpha();
  const formatted =
    mode === "png"
      ? pipeline.png({ compressionLevel: 9, adaptiveFiltering: true })
      : mode === "webp"
        ? pipeline.webp({ quality, alphaQuality: 100, effort: 4 })
        : pipeline.jpeg({ quality, chromaSubsampling: quality >= 90 ? "4:4:4" : "4:2:0" });
  try {
    const { data, info } = await formatted.toBuffer({ resolveWithObject: true });
    return { bytes: data, contentType: contentTypeFor(mode), width: info.width, height: info.height };
  } catch (error) {
    if (error instanceof AppError) throw error;
    const message = error instanceof Error ? error.message : "";
    if (/pixel limit/i.test(message)) throw limit();
    throw unreadable();
  }
}

function openRaster(source: Raster, edge: number): Sharp {
  const decoded =
    source.kind === "file"
      ? sharp(source.bytes, decodeOptions)
      : sharp(source.data, {
          ...decodeOptions,
          raw: { width: source.width, height: source.height, channels: source.channels },
        });
  return decoded.rotate().resize({
    width: edge,
    height: edge,
    fit: "inside",
    withoutEnlargement: true,
    fastShrinkOnLoad: false,
  });
}
