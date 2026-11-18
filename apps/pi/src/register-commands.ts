import { REST, Routes } from "discord.js";
import { commandDefinitions } from "./bot/definitions.js";
import { retireLegacyGuildCommands } from "./bot/legacy-commands.js";
import {
  assertRegisterScope,
  commandKey,
  formatCommand,
  otherInstalledApplications,
  parseRegisterScope,
  planGuildDuplicateRemoval,
  readRegisteredCommands,
  type RegisteredCommand,
} from "./command-registration.js";
import { loadBotConfig } from "./config.js";

const config = loadBotConfig();
const scope = parseRegisterScope(process.env.REGISTER_SCOPE);
const rest = new REST({ version: "10" }).setToken(config.discordBotToken);

if (scope === "global") {
  assertRegisterScope(scope, config.registerGuildId);
  const registered = readRegisteredCommands(
    await rest.put(Routes.applicationCommands(config.discordClientId), { body: commandDefinitions }),
  );
  console.log(`Registered global commands: ${listCommands(registered)}`);
} else {
  const guildId = assertRegisterScope(scope, config.registerGuildId);
  if (scope === "guild") {
    await rest.put(Routes.applicationGuildCommands(config.discordClientId, guildId), { body: commandDefinitions });
    console.log(`Registered guild commands for ${guildId}`);
    console.log("Guild commands stack on top of global commands in that server. Clear the guild copies before switching it back.");
  } else {
    await clearGuildDuplicates(rest, config.discordClientId, guildId);
    await retireLegacyGuildCommands(rest, config.discordClientId, guildId);
  }
}

async function clearGuildDuplicates(rest: REST, applicationId: string, guildId: string): Promise<void> {
  const globalCommands = readRegisteredCommands(await rest.get(Routes.applicationCommands(applicationId)));
  const guildCommands = readRegisteredCommands(await rest.get(Routes.applicationGuildCommands(applicationId, guildId)));
  console.log(`Global commands: ${listCommands(globalCommands)}`);
  console.log(`Guild commands for ${guildId}: ${listCommands(guildCommands)}`);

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

  if (plan.matches.length === 0) {
    console.error(
      plan.skippedForeign.length > 0
        ? "Matching names belong to another application. No commands were deleted."
        : "Global and guild commands do not share a name and type. No commands were deleted.",
    );
    await reportOtherApplications(rest, applicationId, guildId);
    process.exitCode = 1;
    return;
  }

  const globalIds = globalCommands.map((command) => command.id).sort().join();
  for (const command of plan.matches) {
    await rest.delete(Routes.applicationGuildCommand(applicationId, guildId, command.id));
    console.log(`Removed guild ${formatCommand(command)} ${command.id}`);
  }

  const afterGlobal = readRegisteredCommands(await rest.get(Routes.applicationCommands(applicationId)));
  const afterGuild = readRegisteredCommands(await rest.get(Routes.applicationGuildCommands(applicationId, guildId)));
  if (afterGlobal.map((command) => command.id).sort().join() !== globalIds) {
    throw new Error("Global command ids changed while removing guild duplicates");
  }
  const stillThere = planGuildDuplicateRemoval(afterGlobal, afterGuild, applicationId);
  if (stillThere.matches.length > 0) {
    throw new Error(`Guild commands still match global commands: ${listCommands(stillThere.matches)}`);
  }

  const removed = new Set(plan.matches.map((command) => command.id));
  const keptGuild = afterGuild.filter((command) => !removed.has(command.id));
  console.log(`Kept global commands: ${listCommands(afterGlobal)}`);
  console.log(keptGuild.length === 0 ? "No guild commands remain." : `Left guild commands: ${listCommands(keptGuild)}`);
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

function listCommands(commands: readonly RegisteredCommand[]): string {
  if (commands.length === 0) return "(none)";
  return [...commands]
    .sort((left, right) => commandKey(left).localeCompare(commandKey(right)))
    .map((command) => formatCommand(command))
    .join(", ");
}
