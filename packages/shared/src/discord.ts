export const BOT_INVITE_PERMISSIONS = "8";

const AVATAR_HASH = /^(a_)?[0-9a-f]{32}$/i;

export function discordAvatarHash(value: unknown): string | null {
  return typeof value === "string" && AVATAR_HASH.test(value) ? value : null;
}

export function discordGuildIconUrl(guildId: string, icon: string | null, size = 64): string | null {
  const hash = discordAvatarHash(icon);
  if (!hash || !/^[0-9]+$/.test(guildId)) return null;
  return `https://cdn.discordapp.com/icons/${guildId}/${hash}.png?size=${size}`;
}

export function discordDefaultAvatarUrl(userId: string): string {
  let index = 0;
  try {
    index = Number((BigInt(userId) >> 22n) % 6n);
  } catch {
    index = 0;
  }
  return `https://cdn.discordapp.com/embed/avatars/${index}.png`;
}

export function discordAvatarUrl(userId: string, avatar: string | null, size = 128): string {
  const hash = discordAvatarHash(avatar);
  if (hash && /^[0-9]+$/.test(userId)) {
    const ext = hash.startsWith("a_") ? "gif" : "png";
    return `https://cdn.discordapp.com/avatars/${userId}/${hash}.${ext}?size=${size}`;
  }
  return discordDefaultAvatarUrl(userId);
}

export function discordGuildAvatarUrl(guildId: string, userId: string, avatar: string | null, size = 128): string | null {
  const hash = discordAvatarHash(avatar);
  if (!hash || !/^[0-9]+$/.test(guildId) || !/^[0-9]+$/.test(userId)) return null;
  const ext = hash.startsWith("a_") ? "gif" : "png";
  return `https://cdn.discordapp.com/guilds/${guildId}/users/${userId}/avatars/${hash}.${ext}?size=${size}`;
}

export function discordMemberAvatarSources(input: {
  guildId?: string | null;
  userId: string;
  guildAvatar?: string | null;
  avatar?: string | null;
  size?: number;
}): string[] {
  const size = input.size ?? 128;
  const sources: string[] = [];
  const guildUrl = input.guildId ? discordGuildAvatarUrl(input.guildId, input.userId, input.guildAvatar ?? null, size) : null;
  if (guildUrl) sources.push(guildUrl);
  const globalHash = discordAvatarHash(input.avatar);
  if (globalHash && /^[0-9]+$/.test(input.userId)) {
    const ext = globalHash.startsWith("a_") ? "gif" : "png";
    const globalUrl = `https://cdn.discordapp.com/avatars/${input.userId}/${globalHash}.${ext}?size=${size}`;
    if (!sources.includes(globalUrl)) sources.push(globalUrl);
  }
  const fallback = discordDefaultAvatarUrl(input.userId);
  if (!sources.includes(fallback)) sources.push(fallback);
  return sources;
}

export function nextMemberAvatarSource(sources: readonly string[], failedSrc: string | null): string | null {
  if (!failedSrc) return sources[0] ?? null;
  const index = sources.indexOf(failedSrc);
  if (index < 0) return sources[0] ?? null;
  return sources[index + 1] ?? null;
}

export function discordInviteUrl(clientId: string, options?: { guildId?: string }): string {
  const url = new URL("https://discord.com/oauth2/authorize");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("permissions", BOT_INVITE_PERMISSIONS);
  url.searchParams.set("scope", "bot applications.commands");
  if (options?.guildId) applyGuildInvite(url, options.guildId);
  return url.toString();
}

export function withGuildInvite(inviteUrl: string, guildId: string): string {
  const url = new URL(inviteUrl);
  applyGuildInvite(url, guildId);
  return url.toString();
}

function applyGuildInvite(url: URL, guildId: string): void {
  url.searchParams.set("guild_id", guildId);
  url.searchParams.set("disable_guild_select", "true");
}

export function formatDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${rest}s`;
  return `${rest}s`;
}

export function canManageGuild(owner: boolean, permissions: string): boolean {
  if (owner) return true;
  if (!/^[0-9]+$/.test(permissions)) return false;
  const bits = BigInt(permissions);
  const administrator = 0x8n;
  const manageGuild = 0x20n;
  return (bits & administrator) === administrator || (bits & manageGuild) === manageGuild;
}

export function canEditGuildSettings(owner: boolean, permissions: string): boolean {
  if (owner) return true;
  if (!/^[0-9]+$/.test(permissions)) return false;
  return (BigInt(permissions) & 0x8n) === 0x8n;
}
