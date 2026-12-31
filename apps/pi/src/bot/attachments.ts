import {
  hasImageMagic,
  LOGO_DOWNLOAD_ERROR,
  LOGO_LIMIT_ERROR,
  LOGO_MAX_SOURCE_BYTES,
} from "../domains/logo.js";
import { AppError } from "../errors.js";

const HOSTS = new Set(["cdn.discordapp.com", "media.discordapp.net"]);

export async function readDiscordAttachment(
  attachment: { url: string; size: number },
  limits: { maxBytes?: number; limitMessage?: string } = {},
): Promise<Buffer> {
  const maxBytes = limits.maxBytes ?? LOGO_MAX_SOURCE_BYTES;
  const limitMessage = limits.limitMessage ?? LOGO_LIMIT_ERROR;
  if (attachment.size > maxBytes) throw new AppError("INVALID", limitMessage, 422);
  let url: URL;
  try {
    url = new URL(attachment.url);
  } catch {
    throw downloadError();
  }
  if (url.protocol !== "https:" || !HOSTS.has(url.hostname)) throw downloadError();
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000), redirect: "follow" }).catch(() => null);
  if (!response?.ok) throw downloadError();
  if (response.url) {
    let finalUrl: URL;
    try {
      finalUrl = new URL(response.url);
    } catch {
      throw downloadError();
    }
    if (finalUrl.protocol !== "https:" || !HOSTS.has(finalUrl.hostname)) throw downloadError();
  }
  const advertised = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(advertised) && advertised > maxBytes) throw new AppError("INVALID", limitMessage, 422);
  const bytes = await readBounded(response, maxBytes, limitMessage);
  if (Number.isFinite(advertised) && advertised > 0 && bytes.length !== advertised) throw downloadError();
  const contentType = response.headers.get("content-type") ?? "";
  if (isHostErrorPage(bytes, contentType)) throw downloadError();
  return bytes;
}

function downloadError(): AppError {
  return new AppError("INVALID", LOGO_DOWNLOAD_ERROR, 422);
}

async function readBounded(response: Response, maxBytes = LOGO_MAX_SOURCE_BYTES, limitMessage = LOGO_LIMIT_ERROR): Promise<Buffer> {
  const reader = response.body?.getReader();
  if (!reader) throw downloadError();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value?.byteLength) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new AppError("INVALID", limitMessage, 422);
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw downloadError();
  }
  if (total === 0) throw downloadError();
  return Buffer.concat(chunks);
}

function isHostErrorPage(bytes: Buffer, contentType: string): boolean {
  if (hasImageMagic(bytes)) return false;
  const type = contentType.toLowerCase();
  if (type.includes("text/html") || type.includes("application/json")) return true;
  const head = bytes.subarray(0, 80).toString("utf8").trimStart().toLowerCase();
  return head.startsWith("<!doctype html") || head.startsWith("<html") || head.startsWith("{") || head.startsWith("[");
}
