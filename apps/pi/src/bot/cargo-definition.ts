import { SlashCommandBuilder } from "discord.js";

export const cargoCommandDefinition = new SlashCommandBuilder()
  .setName("cargo")
  .setDescription("Start or finish a cargo voyage in this server.")
  .setDMPermission(false)
  .addSubcommand((sub) =>
    sub
      .setName("start")
      .setDescription("Start and announce a cargo voyage.")
      .addStringOption((option) => option.setName("vessel").setDescription("Ship name").setRequired(true).setAutocomplete(true))
      .addStringOption((option) => option.setName("from").setDescription("Starting port").setRequired(true).setAutocomplete(true))
      .addStringOption((option) => option.setName("to").setDescription("Destination port").setRequired(true).setAutocomplete(true))
      .addStringOption((option) =>
        option
          .setName("cargo")
          .setDescription("Cargo type")
          .setRequired(true)
          .addChoices(
            { name: "Coal", value: "coal" },
            { name: "Oil", value: "oil" },
            { name: "Crates", value: "crates" },
            { name: "Cars", value: "car" },
            { name: "Logs", value: "logs" },
            { name: "Mixed", value: "mixed" },
          ),
      )
      .addUserOption((option) => option.setName("streamer").setDescription("Who is streaming, if not you").setRequired(false)),
  )
  .addSubcommand((sub) => sub.setName("finish").setDescription("Open your cargo voyage."))
  .toJSON();

export function cargoCommandHash(): string {
  return JSON.stringify(cargoCommandDefinition);
}
