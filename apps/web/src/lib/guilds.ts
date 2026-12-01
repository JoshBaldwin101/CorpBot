export type SelectableGuild = {
  id: string;
  name: string;
  botInstalled: boolean;
  canManage: boolean;
};

export type GuildStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

function storageKey(userId: string): string {
  return `corpbot.guild.${userId}`;
}

function byName<T extends SelectableGuild>(left: T, right: T): number {
  const name = left.name.localeCompare(right.name, "en");
  if (name !== 0) return name;
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

export function installedGuilds<T extends SelectableGuild>(guilds: T[]): T[] {
  return guilds.filter((guild) => guild.botInstalled).sort(byName);
}

export function manageableUninstalled<T extends SelectableGuild>(guilds: T[]): T[] {
  return guilds.filter((guild) => guild.canManage && !guild.botInstalled).sort(byName);
}

export function rememberGuild(userId: string, guildId: string, storage: GuildStorage): void {
  storage.setItem(storageKey(userId), guildId);
}

export function forgetGuild(userId: string, storage: GuildStorage): void {
  storage.removeItem(storageKey(userId));
}

export function selectGuild<T extends SelectableGuild>(
  guilds: T[],
  options: { userId: string; deepLink?: string | null; storage: GuildStorage; defaultGuild?: string | null },
): T | null {
  const installed = installedGuilds(guilds);
  if (options.deepLink) {
    const linked = installed.find((guild) => guild.id === options.deepLink);
    if (linked) return linked;
  }
  if (options.defaultGuild && options.defaultGuild !== "last") {
    const preferred = installed.find((guild) => guild.id === options.defaultGuild);
    if (preferred) return preferred;
  }
  const remembered = installed.find((guild) => guild.id === options.storage.getItem(storageKey(options.userId)));
  return remembered ?? installed[0] ?? null;
}
