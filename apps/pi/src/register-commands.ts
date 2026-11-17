import { REST, Routes } from "discord.js";
import { commandDefinitions } from "./bot/definitions.js";
import { loadBotConfig } from "./config.js";

const config = loadBotConfig();
const rest = new REST({ version: "10" }).setToken(config.discordBotToken);
if (config.registerGuildId) {
  await rest.put(Routes.applicationGuildCommands(config.discordClientId, config.registerGuildId), { body: commandDefinitions });
  console.log(`Registered guild commands for ${config.registerGuildId}`);
} else {
  await rest.put(Routes.applicationCommands(config.discordClientId), { body: commandDefinitions });
  console.log("Registered global commands");
}
