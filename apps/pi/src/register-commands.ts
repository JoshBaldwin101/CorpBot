import { REST, Routes } from "discord.js";
import { commandDefinitions } from "./bot/definitions.js";
import { retireLegacyGuildCommands } from "./bot/legacy-commands.js";
import {
  assertCommandShapes,
  assertRegisterScope,
  describeCommandShapes,
  formatCommand,
  otherInstalledApplications,
  parseRegisterScope,
  planDuplicateCleanup,
  planGuildDuplicateRemoval,
  readCommandShapes,
  readGuildIds,
  readRegisteredCommands,
  type DuplicateCleanupMode,
} from "./command-registration.js";
import { loadBotConfig } from "./config.js";

const config = loadBotConfig();
const scope = parseRegisterScope(process.env.REGISTER_SCOPE);
const rest = new REST({ version: "10" }).setToken(config.discordBotToken);

if (scope === "global") {
  assertRegisterScope(scope, config.registerGuildId);
  const registered = await rest.put(Routes.applicationCommands(config.discordClientId), { body: commandDefinitions });
  const shapes = readCommandShapes(registered);
  assertCommandShapes(readCommandShapes(commandDefinitions), shapes);
  console.log(`Registered global commands: ${describeCommandShapes(shapes)}`);
  await removeOverridingGuildCommands(rest, config.discordClientId);
  await retireLegacyCommandsEverywhere(rest, config.discordClientId);
} else {
  const guildId = assertRegisterScope(scope, config.registerGuildId);
  if (scope === "guild") {
    await rest.put(Routes.applicationGuildCommands(config.discordClientId, guildId), { body: commandDefinitions });
    console.log(`Registered guild commands for ${guildId}`);
    console.log("Guild commands stack on top of global commands in that server. Clear the guild copies before switching it back.");
  } else {
    await clearGuildDuplicates(rest, config.discordClientId, guildId, "required");
    await retireLegacyGuildCommands(rest, config.discordClientId, guildId);
  }
}

async function removeOverridingGuildCommands(rest: REST, applicationId: string): Promise<void> {
  const guildIds = await listBotGuildIds(rest);
  if (guildIds.length === 0) {
    console.log("The bot is not in a server. No guild command overrides were checked.");
    return;
  }
  for (const guildId of guildIds) {
    await clearGuildDuplicates(rest, applicationId, guildId, "if-present");
  }
}

async function retireLegacyCommandsEverywhere(rest: REST, applicationId: string): Promise<void> {
  const guildIds = await listBotGuildIds(rest);
  for (const guildId of guildIds) {
    await retireLegacyGuildCommands(rest, applicationId, guildId);
  }
}

async function listBotGuildIds(rest: REST): Promise<string[]> {
  const ids: string[] = [];
  let after: string | undefined;
  for (;;) {
    const query = new URLSearchParams({ limit: "200" });
    if (after) query.set("after", after);
    const page = readGuildIds(await rest.get(Routes.userGuilds(), { query }));
    ids.push(...page);
    if (page.length < 200) return ids;
    const next = page[page.length - 1];
    if (!next || next === after) throw new Error("Discord guild list did not advance");
    after = next;
    if (ids.length > 2000) throw new Error("Discord guild list is unexpectedly long");
  }
}

async function clearGuildDuplicates(
  rest: REST,
  applicationId: string,
  guildId: string,
  mode: DuplicateCleanupMode,
): Promise<void> {
  const globalPayload = await rest.get(Routes.applicationCommands(applicationId));
  const guildPayload = await rest.get(Routes.applicationGuildCommands(applicationId, guildId));
  const globalCommands = readRegisteredCommands(globalPayload);
  const guildCommands = readRegisteredCommands(guildPayload);
  console.log(`Global commands: ${describeCommandShapes(readCommandShapes(globalPayload))}`);
  console.log(`Guild commands for ${guildId}: ${describeCommandShapes(readCommandShapes(guildPayload))}`);

  if (guildCommands.length === 0) {
    console.log("No guild commands are registered. Global commands were left in place.");
    return;
  }

  const plan = planGuildDuplicateRemoval(globalCommands, guildCommands, applicationId);
  for (const command of plan.skippedForeign) {
    console.log(
      `Skipped guild ${formatCommand(command)} because application ${command.applicationId} is not ${applicationId}.`,
    );
  }

  const decision = planDuplicateCleanup(plan, mode);
  if (decision.error === "foreign") {
    console.error("Matching names belong to another application. No commands were deleted.");
    await reportOtherApplications(rest, applicationId, guildId);
    process.exitCode = 1;
    return;
  }
  if (decision.error === "unrelated") {
    console.error("Global and guild commands do not share a name and type. No commands were deleted.");
    await reportOtherApplications(rest, applicationId, guildId);
    process.exitCode = 1;
    return;
  }
  if (decision.remove.length === 0) {
    console.log(`No CorpBot guild commands override global commands for ${guildId}.`);
    return;
  }

  const globalIds = globalCommands.map((command) => command.id).sort().join();
  for (const command of decision.remove) {
    await rest.delete(Routes.applicationGuildCommand(applicationId, guildId, command.id));
    console.log(`Removed guild ${formatCommand(command)} ${command.id}`);
  }

  const afterGlobalPayload = await rest.get(Routes.applicationCommands(applicationId));
  const afterGuildPayload = await rest.get(Routes.applicationGuildCommands(applicationId, guildId));
  const afterGlobal = readRegisteredCommands(afterGlobalPayload);
  const afterGuild = readRegisteredCommands(afterGuildPayload);
  if (afterGlobal.map((command) => command.id).sort().join() !== globalIds) {
    throw new Error("Global command ids changed while removing guild duplicates");
  }
  const stillThere = planGuildDuplicateRemoval(afterGlobal, afterGuild, applicationId);
  if (stillThere.matches.length > 0) {
    throw new Error(`Guild commands still match global commands: ${describeCommandShapes(readCommandShapes(afterGuildPayload))}`);
  }

  const removed = new Set(decision.remove.map((command) => command.id));
  const keptGuild = afterGuild.filter((command) => !removed.has(command.id));
  console.log(`Kept global commands: ${describeCommandShapes(readCommandShapes(afterGlobalPayload))}`);
  console.log(
    keptGuild.length === 0
      ? "No guild commands remain."
      : `Left guild commands: ${describeCommandShapes(readCommandShapes(afterGuildPayload))}`,
  );
}

async function reportOtherApplications(rest: REST, applicationId: string, guildId: string): Promise<void> {
  try {
    const others = otherInstalledApplications(await rest.get(Routes.guildIntegrations(guildId)), applicationId);
    if (others.length === 0) {
      console.error("No other application is installed on this server. The duplicate entries are not a second CorpBot registration.");
      return;
    }
    console.error("Other applications installed on this server:");
    for (const app of others) console.error(`- ${app.name} (${app.id})`);
    console.error("Those commands belong to the other application. Remove that integration in Discord. CorpBot's commands were left registered.");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Could not list server integrations: ${message}`);
    console.error("No commands were deleted.");
  }
}
