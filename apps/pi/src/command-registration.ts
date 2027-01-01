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

export type DuplicateCleanupMode = "required" | "if-present";

export type CommandOptionShape = {
  name: string;
  type: number;
  required: boolean;
  autocomplete: boolean;
  options: CommandOptionShape[];
};

export type CommandShape = {
  name: string;
  type: number;
  options: CommandOptionShape[];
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

export const LEGACY_COMMAND_NAMES = ["company", "bal", "w"] as const;

export function planLegacyRemoval(commands: readonly RegisteredCommand[], applicationId: string): RegisteredCommand[] {
  return commands.filter(
    (command) =>
      (LEGACY_COMMAND_NAMES as readonly string[]).includes(command.name) &&
      (command.applicationId === null || command.applicationId === applicationId),
  );
}

export function planDuplicateCleanup(
  plan: GuildDuplicatePlan,
  mode: DuplicateCleanupMode,
): { remove: RegisteredCommand[]; error: "foreign" | "unrelated" | null } {
  if (plan.matches.length > 0) return { remove: [...plan.matches], error: null };
  if (mode === "if-present") return { remove: [], error: null };
  if (plan.skippedForeign.length > 0) return { remove: [], error: "foreign" };
  return { remove: [], error: "unrelated" };
}

export function readGuildIds(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error("Discord guild list was not an array");
  return value.map((entry, index) => {
    if (!entry || typeof entry !== "object") throw new Error(`Discord guild ${index} was not an object`);
    const id = (entry as Record<string, unknown>).id;
    if (typeof id !== "string" || !/^\d{5,30}$/.test(id)) throw new Error(`Discord guild ${index} is missing an id`);
    return id;
  });
}

export function readCommandShapes(value: unknown): CommandShape[] {
  if (!Array.isArray(value)) throw new Error("Discord command list was not an array");
  return value.map((entry, index) => readCommandShape(entry, `command ${index}`));
}

export function describeCommandShapes(commands: readonly CommandShape[]): string {
  if (commands.length === 0) return "(none)";
  return [...commands]
    .sort((left, right) => commandKey(left).localeCompare(commandKey(right)))
    .map((command) => {
      const options = describeOptions(command.options);
      return options ? `/${command.name} ${options}` : `/${command.name}`;
    })
    .join(", ");
}

export function assertCommandShapes(expected: readonly CommandShape[], actual: readonly CommandShape[]): void {
  const problems: string[] = [];
  const actualByKey = new Map(actual.map((command) => [commandKey(command), command]));
  const expectedKeys = new Set(expected.map((command) => commandKey(command)));
  for (const command of expected) {
    const found = actualByKey.get(commandKey(command));
    if (!found) {
      problems.push(`missing ${formatCommand(command)}`);
      continue;
    }
    const expectedText = describeOptions(command.options);
    const actualText = describeOptions(found.options);
    const sameIdentity = optionIdentity(command.options) === optionIdentity(found.options);
    if (expectedText !== actualText || !sameIdentity) {
      const detail = expectedText === actualText ? " (option type, required flag, or autocomplete differs)" : "";
      problems.push(`/${command.name} options: expected ${expectedText || "(none)"}; got ${actualText || "(none)"}${detail}`);
    }
  }
  for (const command of actual) {
    if (!expectedKeys.has(commandKey(command))) problems.push(`unexpected ${formatCommand(command)}`);
  }
  if (problems.length > 0) {
    throw new Error(`Registered Discord commands do not match the definitions. ${problems.join("; ")}`);
  }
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

function readCommandShape(value: unknown, label: string): CommandShape {
  const record = asRecord(value);
  if (!record) throw new Error(`Discord ${label} was not an object`);
  const name = stringField(record, "name");
  if (!name) throw new Error(`Discord ${label} is missing a name`);
  const type = record.type === undefined ? 1 : record.type;
  if (typeof type !== "number") throw new Error(`Discord command ${name} type was not a number`);
  return { name, type, options: readOptionShapes(record.options, name) };
}

function readOptionShapes(value: unknown, label: string): CommandOptionShape[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`Discord ${label} options were not an array`);
  return value.map((entry, index) => {
    const record = asRecord(entry);
    if (!record) throw new Error(`Discord ${label} option ${index} was not an object`);
    const name = stringField(record, "name");
    if (!name) throw new Error(`Discord ${label} option ${index} is missing a name`);
    if (typeof record.type !== "number") throw new Error(`Discord ${label} option ${name} type was not a number`);
    return {
      name,
      type: record.type,
      required: record.required === true,
      autocomplete: record.autocomplete === true,
      options: readOptionShapes(record.options, `${label} ${name}`),
    };
  });
}

function describeOptions(options: readonly CommandOptionShape[]): string {
  return options.map(describeOption).join(" ");
}

function describeOption(option: CommandOptionShape): string {
  const flags = `${option.required ? "*" : ""}${option.autocomplete ? "+" : ""}`;
  const nested = option.options.length ? `(${option.options.map(describeOption).join(" ")})` : "";
  return `${option.name}${flags}${nested}`;
}

function optionIdentity(options: readonly CommandOptionShape[]): string {
  return options
    .map((option) => `${option.name}:${option.type}:${option.required ? 1 : 0}:${option.autocomplete ? 1 : 0}(${optionIdentity(option.options)})`)
    .join(",");
}
