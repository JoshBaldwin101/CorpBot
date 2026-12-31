import { createRequire } from "node:module";
import { AppError } from "../errors.js";

const require = createRequire(import.meta.url);
const decodeHeic = require("heic-decode") as {
  (input: { buffer: Buffer }): Promise<{ width: number; height: number; data: Uint8ClampedArray }>;
  all: (input: { buffer: Buffer }) => Promise<HeicImageList>;
};

type HeicImageList = Array<{ width: number; height: number; decode: () => Promise<{ width: number; height: number; data: Uint8ClampedArray }> }> & {
  dispose: () => void;
};

export type HeifDimensions = { width: number; height: number; pixels: number };

const CONTAINERS = new Set(["meta", "iprp", "ipco"]);

export function isHeif(input: Buffer): boolean {
  return input.length >= 12 && input.toString("ascii", 4, 8) === "ftyp";
}

export function readHeifDimensions(input: Buffer): HeifDimensions | null {
  if (!isHeif(input)) return null;
  const found: HeifDimensions[] = [];
  if (!walkBoxes(input, 0, input.length, found)) return found.length > 0 ? largest(found) : null;
  return found.length > 0 ? largest(found) : null;
}

export async function inspectHeifDimensions(input: Buffer): Promise<HeifDimensions> {
  const declared = readHeifDimensions(input);
  if (declared) return declared;
  let images: HeicImageList;
  try {
    images = await decodeHeic.all({ buffer: input });
  } catch {
    throw new AppError("INVALID", "That HEIC photo could not be inspected safely.", 422);
  }
  try {
    if (!images.length) throw new AppError("INVALID", "That HEIC photo could not be inspected safely.", 422);
    const dims = images.map((image) => dimensions(image.width, image.height)).filter((item): item is HeifDimensions => item !== null);
    if (dims.length === 0) throw new AppError("INVALID", "That HEIC photo could not be inspected safely.", 422);
    return largest(dims);
  } finally {
    images.dispose();
  }
}

export async function assertHeifSafeToDecode(input: Buffer, maxPixels: number, limitMessage: string): Promise<HeifDimensions> {
  const declared = readHeifDimensions(input);
  if (declared && declared.pixels > maxPixels) throw new AppError("INVALID", limitMessage, 422);
  const inspected = declared ?? (await inspectHeifDimensions(input));
  if (inspected.pixels > maxPixels) throw new AppError("INVALID", limitMessage, 422);
  return inspected;
}

export async function decodeHeicRaster(input: Buffer): Promise<{ width: number; height: number; data: Uint8ClampedArray }> {
  return decodeHeic({ buffer: input });
}

function largest(items: HeifDimensions[]): HeifDimensions {
  return items.reduce((best, item) => (item.pixels > best.pixels ? item : best));
}

function dimensions(width: number, height: number): HeifDimensions | null {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) return null;
  const pixels = width * height;
  if (!Number.isSafeInteger(pixels) || pixels < 1) return null;
  return { width, height, pixels };
}

function walkBoxes(input: Buffer, start: number, end: number, found: HeifDimensions[]): boolean {
  let offset = start;
  while (offset + 8 <= end) {
    const size32 = input.readUInt32BE(offset);
    const type = input.toString("ascii", offset + 4, offset + 8);
    let header = 8;
    let size = size32;
    if (size32 === 1) {
      if (offset + 16 > end) return false;
      const high = input.readUInt32BE(offset + 8);
      const low = input.readUInt32BE(offset + 12);
      if (high !== 0) return false;
      size = low;
      header = 16;
    } else if (size32 === 0) {
      size = end - offset;
    }
    if (size < header || offset + size > end) return false;
    const payloadStart = offset + header;
    const payloadEnd = offset + size;
    if (type === "ispe") {
      if (payloadStart + 12 > payloadEnd) return false;
      const parsed = dimensions(input.readUInt32BE(payloadStart + 4), input.readUInt32BE(payloadStart + 8));
      if (!parsed) return false;
      found.push(parsed);
    } else if (CONTAINERS.has(type)) {
      const childStart = type === "meta" ? payloadStart + 4 : payloadStart;
      if (childStart > payloadEnd) return false;
      if (!walkBoxes(input, childStart, payloadEnd, found)) return false;
    }
    offset += size;
  }
  return offset === end;
}
