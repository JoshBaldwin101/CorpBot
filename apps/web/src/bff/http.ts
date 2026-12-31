import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export type BffEnv = {
  piBaseUrl: string;
  piToken: string;
  cfId: string;
  cfSecret: string;
  discordClientId: string;
  discordClientSecret: string;
  sessionSecret: string;
  origins: string[];
  privacyContact: string;
};

export function readBffEnv(env: NodeJS.ProcessEnv = process.env): BffEnv {
  const primary = (env.PUBLIC_ORIGIN ?? "").replace(/\/$/, "");
  const aliases = (env.PUBLIC_ORIGIN_ALIASES ?? "")
    .split(",")
    .map((item) => item.trim().replace(/\/$/, ""))
    .filter(Boolean);
  return {
    piBaseUrl: (env.PI_API_BASE_URL ?? "").replace(/\/$/, ""),
    piToken: env.PI_INTERNAL_API_TOKEN ?? "",
    cfId: env.CF_ACCESS_CLIENT_ID ?? "",
    cfSecret: env.CF_ACCESS_CLIENT_SECRET ?? "",
    discordClientId: env.DISCORD_CLIENT_ID ?? "",
    discordClientSecret: env.DISCORD_CLIENT_SECRET ?? "",
    sessionSecret: env.SESSION_SIGNING_SECRET ?? "",
    origins: [primary, ...aliases].filter(Boolean),
    privacyContact: (env.PRIVACY_CONTACT ?? "").trim(),
  };
}

export function signJson(payload: unknown, secret: string): string {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${signature}`;
}

export function verifyJson<T>(value: string, secret: string): T | null {
  const index = value.lastIndexOf(".");
  if (index <= 0 || !secret) return null;
  const body = value.slice(0, index);
  const signature = value.slice(index + 1);
  const expected = createHmac("sha256", secret).update(body).digest("base64url");
  const left = Buffer.from(signature);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;
  try {
    return JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as T;
  } catch {
    return null;
  }
}

export function codeChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export function sessionHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function readCookies(header: string | null): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!header) return cookies;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    cookies[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return cookies;
}

export function sessionCookieName(secure: boolean): string {
  return secure ? "__Host-corpbot_session" : "corpbot_session";
}

export function writeCookie(name: string, value: string, options: { maxAge: number; httpOnly: boolean; secure: boolean }): string {
  const parts = [`${name}=${encodeURIComponent(value)}`, "Path=/", "SameSite=Lax", `Max-Age=${options.maxAge}`];
  if (options.httpOnly) parts.push("HttpOnly");
  if (options.secure) parts.push("Secure");
  return parts.join("; ");
}

export function clearCookie(name: string, secure: boolean): string {
  const parts = [`${name}=`, "Path=/", "SameSite=Lax", "Max-Age=0"];
  if (name.startsWith("__Host-") || secure) parts.push("Secure");
  return parts.join("; ");
}

export function json(status: number, body: unknown, cookies: string[] = []): Response {
  const headers = new Headers({
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(JSON.stringify(body), { status, headers });
}

export function redirect(location: string, cookies: string[] = []): Response {
  const headers = new Headers({ location, "cache-control": "no-store" });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(null, { status: 302, headers });
}

export function unavailable(message: string): { error: { code: string; message: string } } {
  return { error: { code: "UNAVAILABLE", message } };
}
