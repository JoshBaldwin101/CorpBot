import sharp from "sharp";
import { AppError } from "../errors.js";

export const LOGO_MAX_BYTES = 2 * 1024 * 1024;
export const LOGO_MIN_EDGE = 64;
export const LOGO_MAX_EDGE = 2048;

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

export async function validateLogo(input: Buffer): Promise<ValidatedLogo> {
  if (input.length === 0 || input.length > LOGO_MAX_BYTES) {
    throw new AppError("INVALID", "Logos must be a PNG, JPEG, or WebP file of 2 MB or less.", 422);
  }
  try {
    const source = sharp(input, { animated: true, failOn: "error", limitInputPixels: LOGO_MAX_EDGE * LOGO_MAX_EDGE });
    const meta = await source.metadata();
    if ((meta.pages ?? 1) > 1) {
      throw new AppError("INVALID", "Logos must be a still image, not an animation.", 422);
    }
    if (meta.format !== "png" && meta.format !== "jpeg" && meta.format !== "webp") {
      throw new AppError("INVALID", "Logos must be a PNG, JPEG, or WebP file.", 422);
    }
    const width = meta.width ?? 0;
    const height = meta.height ?? 0;
    if (width < LOGO_MIN_EDGE || height < LOGO_MIN_EDGE || width > LOGO_MAX_EDGE || height > LOGO_MAX_EDGE) {
      throw new AppError("INVALID", "Logos must be between 64 and 2048 pixels on each side.", 422);
    }
    const pipeline = sharp(input, { animated: false, failOn: "error", limitInputPixels: LOGO_MAX_EDGE * LOGO_MAX_EDGE }).rotate();
    const encoded =
      meta.format === "jpeg" ? pipeline.jpeg({ quality: 90 }) : meta.format === "webp" ? pipeline.webp() : pipeline.png();
    const bytes = await encoded.toBuffer();
    if (bytes.length > LOGO_MAX_BYTES) {
      throw new AppError("INVALID", "Logos must be a PNG, JPEG, or WebP file of 2 MB or less.", 422);
    }
    return { bytes, contentType: CONTENT_TYPE[meta.format], width, height };
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError("INVALID", "That file is not a valid PNG, JPEG, or WebP image.", 422);
  }
}

export function logoFilename(contentType: ValidatedLogo["contentType"]): string {
  if (contentType === "image/jpeg") return "logo.jpg";
  if (contentType === "image/webp") return "logo.webp";
  return "logo.png";
}
