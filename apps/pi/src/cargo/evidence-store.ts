import { createHash } from "node:crypto";
import { mkdirSync, openSync, closeSync, fsyncSync, writeFileSync, renameSync, readFileSync, existsSync, unlinkSync, statSync, readdirSync, statfsSync } from "node:fs";
import { dirname, join } from "node:path";
import sharp from "sharp";
import { hasImageMagic } from "../domains/logo.js";
import { assertHeifSafeToDecode, decodeHeicRaster, readHeifDimensions } from "../domains/heif.js";
import { AppError } from "../errors.js";

export const EVIDENCE_MAX_STORED_BYTES = 4_000_000;
export const EVIDENCE_MAX_UPLOAD_BYTES = 4_100_000;
export const EVIDENCE_MAX_PIXELS = 40_000_000;
export const EVIDENCE_SOURCE_MAX_BYTES = 25 * 1024 * 1024;

const PHOTO_UNREADABLE = "That file is not a photo CorpBot can read.";
const PHOTO_TOO_LARGE = "That photo is too large to process.";
const SHARP_INPUT = { failOn: "error" as const, limitInputPixels: EVIDENCE_MAX_PIXELS, pages: 1, animated: false };

export type StoredImage = {
  bytes: Buffer;
  contentType: "image/jpeg" | "image/png" | "image/webp";
  width: number;
  height: number;
  resized: boolean;
  hash: string;
};

export function evidenceRoot(databasePath: string): string {
  return join(dirname(databasePath), "evidence");
}

export function sourceHash(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function looksLikeArchiveOrExecutable(bytes: Buffer): boolean {
  if (bytes.length >= 2 && bytes[0] === 0x4d && bytes[1] === 0x5a) return true;
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07)) return true;
  if (bytes.length >= 4 && bytes[0] === 0x7f && bytes.toString("ascii", 1, 4) === "ELF") return true;
  const head = bytes.subarray(0, 8).toString("ascii");
  return head.startsWith("%PDF") || head.startsWith("Rar!") || head.startsWith("7z\xBC\xAF");
}

async function decodeHeic(input: Buffer): Promise<Buffer> {
  await assertHeifSafeToDecode(input, EVIDENCE_MAX_PIXELS, PHOTO_TOO_LARGE);
  const decoded = await decodeHeicRaster(input);
  if (decoded.width * decoded.height > EVIDENCE_MAX_PIXELS) throw new AppError("INVALID", PHOTO_TOO_LARGE, 422);
  return sharp(Buffer.from(decoded.data), { raw: { width: decoded.width, height: decoded.height, channels: 4 } }).jpeg({ quality: 92 }).toBuffer();
}

export async function decodeEvidenceImage(bytes: Buffer): Promise<boolean> {
  if (bytes.length < 12 || !hasImageMagic(bytes)) return false;
  try {
    const image = sharp(bytes, SHARP_INPUT).rotate();
    const meta = await image.metadata();
    if (!meta.width || !meta.height || meta.width * meta.height > EVIDENCE_MAX_PIXELS) return false;
    await image.raw().toBuffer();
    return true;
  } catch {
    return false;
  }
}

export async function prepareEvidenceImage(input: Buffer, alreadyResized = false): Promise<StoredImage> {
  if (input.length === 0 || looksLikeArchiveOrExecutable(input) || !hasImageMagic(input)) throw new AppError("INVALID", PHOTO_UNREADABLE, 422);
  if (input.length > EVIDENCE_SOURCE_MAX_BYTES) throw new AppError("INVALID", PHOTO_TOO_LARGE, 422);
  const declared = readHeifDimensions(input);
  if (declared && declared.pixels > EVIDENCE_MAX_PIXELS) throw new AppError("INVALID", PHOTO_TOO_LARGE, 422);
  let source = input;
  try {
    const probe = await sharp(input, { ...SHARP_INPUT, failOn: "none" }).metadata();
    if ((probe.pages ?? 1) > 1 && probe.format !== "gif" && probe.format !== "tiff" && probe.format !== "webp" && probe.format !== "heif") {
      throw new AppError("INVALID", PHOTO_UNREADABLE, 422);
    }
    if (probe.width && probe.height && probe.width * probe.height > EVIDENCE_MAX_PIXELS) throw new AppError("INVALID", PHOTO_TOO_LARGE, 422);
    if (probe.format === "heif" && probe.compression !== "av1") source = await decodeHeic(input);
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (input.toString("ascii", 4, 8) === "ftyp") source = await decodeHeic(input);
    else throw new AppError("INVALID", PHOTO_UNREADABLE, 422);
  }
  const image = sharp(source, SHARP_INPUT).rotate();
  let meta;
  try {
    meta = await image.metadata();
  } catch {
    throw new AppError("INVALID", PHOTO_UNREADABLE, 422);
  }
  const width = meta.autoOrient?.width ?? meta.width ?? 0;
  const height = meta.autoOrient?.height ?? meta.height ?? 0;
  if (width < 1 || height < 1) throw new AppError("INVALID", PHOTO_UNREADABLE, 422);
  if (width * height > EVIDENCE_MAX_PIXELS) throw new AppError("INVALID", PHOTO_TOO_LARGE, 422);
  const keepPng = meta.format === "png" && !meta.hasAlpha ? false : meta.format === "png";
  let encoded: Buffer;
  let contentType: StoredImage["contentType"] = "image/jpeg";
  try {
    if (meta.format === "png" || keepPng) {
      encoded = await image.png({ compressionLevel: 9 }).toBuffer();
      contentType = "image/png";
      if (encoded.length > EVIDENCE_MAX_STORED_BYTES) {
        encoded = await sharp(source, SHARP_INPUT).rotate().jpeg({ quality: 90, mozjpeg: true }).toBuffer();
        contentType = "image/jpeg";
      }
    } else if (meta.format === "webp" && source.length <= EVIDENCE_MAX_STORED_BYTES) {
      encoded = await image.webp({ quality: 90 }).toBuffer();
      contentType = "image/webp";
    } else {
      encoded = await image.jpeg({ quality: 92, mozjpeg: true }).toBuffer();
    }
  } catch {
    throw new AppError("INVALID", PHOTO_UNREADABLE, 422);
  }
  let quality = 92;
  let scale = 1;
  while (encoded.length > EVIDENCE_MAX_STORED_BYTES && quality > 60) {
    quality -= 8;
    encoded = await sharp(source, SHARP_INPUT).rotate().jpeg({ quality, mozjpeg: true }).toBuffer();
    contentType = "image/jpeg";
  }
  while (encoded.length > EVIDENCE_MAX_STORED_BYTES && scale > 0.2) {
    scale *= 0.85;
    encoded = await sharp(source, SHARP_INPUT)
      .rotate()
      .resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), fit: "inside" })
      .jpeg({ quality: 60, mozjpeg: true })
      .toBuffer();
    contentType = "image/jpeg";
  }
  if (encoded.length > EVIDENCE_MAX_STORED_BYTES) throw new AppError("INVALID", PHOTO_TOO_LARGE, 422);
  const out = await sharp(encoded, { limitInputPixels: EVIDENCE_MAX_PIXELS }).metadata();
  return {
    bytes: encoded,
    contentType,
    width: out.width ?? width,
    height: out.height ?? height,
    resized: alreadyResized || encoded.length !== input.length || contentType !== (meta.format === "png" ? "image/png" : meta.format === "webp" ? "image/webp" : "image/jpeg"),
    hash: sourceHash(alreadyResized ? input : source),
  };
}

export async function writeEvidenceFiles(root: string, guildId: string, runId: string, evidenceId: string, image: StoredImage): Promise<{ path: string; thumbPath: string }> {
  const dir = join(root, guildId, runId);
  mkdirSync(dir, { recursive: true });
  const ext = image.contentType === "image/png" ? "png" : image.contentType === "image/webp" ? "webp" : "jpg";
  const path = join(dir, `${evidenceId}.${ext}`);
  const thumbPath = join(dir, `${evidenceId}.thumb.jpg`);
  try {
    atomicWrite(path, image.bytes);
    const thumb = await sharp(image.bytes, { limitInputPixels: EVIDENCE_MAX_PIXELS }).resize({ width: 480, height: 480, fit: "inside" }).jpeg({ quality: 70 }).toBuffer();
    atomicWrite(thumbPath, thumb);
    return { path, thumbPath };
  } catch (error) {
    removeEvidenceFiles(path, thumbPath);
    throw error;
  }
}

function atomicWrite(path: string, bytes: Buffer): void {
  const temp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temp, bytes);
  const fd = openSync(temp, "r+");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temp, path);
}

export function readEvidenceFile(path: string): Buffer {
  if (!existsSync(path)) throw new AppError("NOT_FOUND", "Image unavailable.", 404);
  return readFileSync(path);
}

export function removeEvidenceFiles(path: string, thumbPath: string | null): void {
  if (existsSync(path)) unlinkSync(path);
  if (thumbPath && existsSync(thumbPath)) unlinkSync(thumbPath);
}

export function freeBytes(path: string): number {
  try {
    mkdirSync(path, { recursive: true });
    const stats = statfsSync(path);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return 0;
  }
}

export function diskAllowsUpload(evidenceRoot: string, databasePath: string, lossReport: boolean): boolean {
  const free = freeBytes(evidenceRoot);
  let databaseSize = 0;
  try {
    databaseSize = statSync(databasePath).size;
  } catch {
    databaseSize = 0;
  }
  const floor = lossReport ? 500 * 1024 * 1024 : Math.max(2 * 1024 * 1024 * 1024, databaseSize + 1024 * 1024 * 1024);
  return free >= floor;
}

export function sweepTempFiles(root: string, olderThanMs: number, now = Date.now()): void {
  if (!existsSync(root)) return;
  walk(root, (file) => {
    if (!file.endsWith(".tmp")) return;
    const age = now - statSync(file).mtimeMs;
    if (age > olderThanMs) unlinkSync(file);
  });
}

export function sweepOrphanFiles(root: string, sqlite: { prepare: (sql: string) => { all: () => unknown[] } }, olderThanMs: number, now = Date.now()): void {
  if (!existsSync(root)) return;
  const known = new Set(
    (sqlite.prepare("SELECT path, thumb_path FROM cargo_evidence").all() as { path: string; thumb_path: string | null }[]).flatMap((row) => [row.path, row.thumb_path].filter(Boolean) as string[]),
  );
  walk(root, (file) => {
    if (file.endsWith(".tmp") || known.has(file)) return;
    if (now - statSync(file).mtimeMs > olderThanMs) unlinkSync(file);
  });
}

function walk(dir: string, visit: (file: string) => void): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, visit);
    else visit(path);
  }
}
