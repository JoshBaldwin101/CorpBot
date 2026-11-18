import { REST, Routes } from "discord.js";
import { formatCommand, planLegacyRemoval, readRegisteredCommands } from "../command-registration.js";

export async function retireLegacyGuildCommands(rest: REST, applicationId: string, guildId: string): Promise<void> {
  const guildCommands = readRegisteredCommands(await rest.get(Routes.applicationGuildCommands(applicationId, guildId)));
  for (const command of planLegacyRemoval(guildCommands, applicationId)) {
    await rest.delete(Routes.applicationGuildCommand(applicationId, guildId, command.id));
    console.log(`Removed legacy guild ${formatCommand(command)} ${command.id}`);
  }
}
