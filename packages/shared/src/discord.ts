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

export function discordAvatarUrl(userId: string, avatar: string | null, size = 128): string {
  const hash = discordAvatarHash(avatar);
  if (hash && /^[0-9]+$/.test(userId)) {
    const ext = hash.startsWith("a_") ? "gif" : "png";
    return `https://cdn.discordapp.com/avatars/${userId}/${hash}.${ext}?size=${size}`;
  }
  let index = 0;
  try {
    index = Number((BigInt(userId) >> 22n) % 6n);
  } catch {
    index = 0;
  }
  return `https://cdn.discordapp.com/embed/avatars/${index}.png`;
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
