import { LOGO_MAX_BYTES } from "../domains/logo.js";
import { AppError } from "../errors.js";

const HOSTS = new Set(["cdn.discordapp.com", "media.discordapp.net"]);

export async function readDiscordAttachment(attachment: { url: string; size: number }): Promise<Buffer> {
  if (attachment.size > LOGO_MAX_BYTES) {
    throw new AppError("INVALID", "Logos must be a PNG, JPEG, or WebP file of 2 MB or less.", 422);
  }
  let url: URL;
  try {
    url = new URL(attachment.url);
  } catch {
    throw new AppError("INVALID", "That logo upload could not be read.", 422);
  }
  if (url.protocol !== "https:" || !HOSTS.has(url.hostname)) {
    throw new AppError("INVALID", "That logo upload could not be read.", 422);
  }
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
  if (!response?.ok) throw new AppError("INVALID", "That logo upload could not be read.", 422);
  const advertised = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(advertised) && advertised > LOGO_MAX_BYTES) {
    throw new AppError("INVALID", "Logos must be a PNG, JPEG, or WebP file of 2 MB or less.", 422);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > LOGO_MAX_BYTES) {
    throw new AppError("INVALID", "Logos must be a PNG, JPEG, or WebP file of 2 MB or less.", 422);
  }
  return bytes;
}
