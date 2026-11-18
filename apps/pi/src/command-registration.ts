export type RegisterScope = "global" | "guild" | "clear-guild";

export type RegisteredCommand = {
  id: string;
  name: string;
  type: number;
  applicationId: string | null;
};

export type InstalledApplication = {
  id: string;
  name: string;
};

export type GuildDuplicatePlan = {
  matches: RegisteredCommand[];
  skippedForeign: RegisteredCommand[];
};

export function parseRegisterScope(value: string | undefined): RegisterScope {
  const scope = (value ?? "").trim().toLowerCase();
  if (scope === "" || scope === "global") return "global";
  if (scope === "guild" || scope === "clear-guild") return scope;
  throw new Error("REGISTER_SCOPE must be global, guild, or clear-guild");
}

export function assertRegisterScope(scope: "global", guildId: string | null): null;
export function assertRegisterScope(scope: "guild" | "clear-guild", guildId: string | null): string;
export function assertRegisterScope(scope: RegisterScope, guildId: string | null): string | null {
  if (scope === "global") {
    if (guildId) {
      throw new Error(
        "Production registration is global. Unset REGISTER_GUILD_ID, or set REGISTER_SCOPE=guild for a deliberate test run.",
      );
    }
    return null;
  }
  if (!guildId) throw new Error("REGISTER_GUILD_ID is required when REGISTER_SCOPE is guild or clear-guild");
  return guildId;
}

export function commandKey(command: Pick<RegisteredCommand, "name" | "type">): string {
  return `${command.type}:${command.name}`;
}

export function formatCommand(command: Pick<RegisteredCommand, "name" | "type">): string {
  return `/${command.name} (type ${command.type})`;
}

export function readRegisteredCommands(value: unknown): RegisteredCommand[] {
  if (!Array.isArray(value)) throw new Error("Discord command list was not an array");
  return value.map((entry, index) => {
    if (!entry || typeof entry !== "object") throw new Error(`Discord command ${index} was not an object`);
    const record = entry as Record<string, unknown>;
    if (typeof record.id !== "string" || typeof record.name !== "string") {
      throw new Error(`Discord command ${index} is missing id or name`);
    }
    const type = record.type === undefined ? 1 : record.type;
    if (typeof type !== "number") throw new Error(`Discord command ${record.name} type was not a number`);
    const applicationId = record.application_id === undefined ? null : record.application_id;
    if (applicationId !== null && typeof applicationId !== "string") {
      throw new Error(`Discord command ${record.name} application_id was not a string`);
    }
    return { id: record.id, name: record.name, type, applicationId };
  });
}

export const LEGACY_COMMAND_NAMES = ["company"] as const;

export function planLegacyRemoval(commands: readonly RegisteredCommand[], applicationId: string): RegisteredCommand[] {
  return commands.filter(
    (command) =>
      (LEGACY_COMMAND_NAMES as readonly string[]).includes(command.name) &&
      (command.applicationId === null || command.applicationId === applicationId),
  );
}

export function planGuildDuplicateRemoval(
  globalCommands: readonly RegisteredCommand[],
  guildCommands: readonly RegisteredCommand[],
  applicationId: string,
): GuildDuplicatePlan {
  const globalKeys = new Set(
    globalCommands.filter((command) => belongsToApplication(command, applicationId)).map((command) => commandKey(command)),
  );
  const matches: RegisteredCommand[] = [];
  const skippedForeign: RegisteredCommand[] = [];
  for (const command of guildCommands) {
    if (!globalKeys.has(commandKey(command))) continue;
    if (!belongsToApplication(command, applicationId)) {
      skippedForeign.push(command);
      continue;
    }
    matches.push(command);
  }
  return { matches, skippedForeign };
}

export function otherInstalledApplications(value: unknown, applicationId: string): InstalledApplication[] {
  if (!Array.isArray(value)) throw new Error("Discord integration list was not an array");
  const apps: InstalledApplication[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const application = asRecord(record.application);
    const account = asRecord(record.account);
    const id = stringField(application, "id") ?? stringField(account, "id");
    if (!id || id === applicationId || apps.some((app) => app.id === id)) continue;
    const name = stringField(application, "name") ?? stringField(account, "name") ?? stringField(record, "name") ?? "unknown";
    apps.push({ id, name });
  }
  return apps;
}

function belongsToApplication(command: RegisteredCommand, applicationId: string): boolean {
  return command.applicationId === null || command.applicationId === applicationId;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object") return null;
  return value as Record<string, unknown>;
}

function stringField(record: Record<string, unknown> | null, key: string): string | null {
  const value = record?.[key];
  return typeof value === "string" ? value : null;
}
