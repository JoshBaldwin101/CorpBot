import { PermissionFlagsBits, SlashCommandBuilder, type SlashCommandStringOption } from "discord.js";

function corporationOption(option: SlashCommandStringOption): SlashCommandStringOption {
  return option.setName("corporation").setDescription("Corporation name").setRequired(true).setAutocomplete(true);
}

function employerOption(option: SlashCommandStringOption): SlashCommandStringOption {
  return option
    .setName("employer")
    .setDescription("Who you are working for. Leave this empty to repeat your last choice.")
    .setRequired(false)
    .setAutocomplete(true);
}

const corporation = new SlashCommandBuilder()
  .setName("corporation")
  .setDescription("Found and manage a corporation in this server.")
  .setDMPermission(false)
  .addSubcommand((sub) =>
    sub
      .setName("create")
      .setDescription("Incorporate. You become chief executive with 1,000 shares.")
      .addStringOption((option) => option.setName("name").setDescription("Corporation name").setRequired(true).setMaxLength(40))
      .addStringOption((option) => option.setName("intro").setDescription("Short introduction").setRequired(false).setMaxLength(300))
      .addAttachmentOption((option) => option.setName("logo").setDescription("Logo or flag. A missing logo does not block founding.").setRequired(false))
      .addIntegerOption((option) =>
        option.setName("deposit").setDescription("Opening treasury deposit. Defaults to the server minimum.").setRequired(false).setMinValue(0),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("info")
      .setDescription("Show a corporation's treasury, chief executive, and founder shares.")
      .addStringOption(corporationOption),
  )
  .addSubcommand((sub) =>
    sub
      .setName("manage")
      .setDescription("Manage your employment, shares, and corporate responsibilities.")
      .addStringOption((option) =>
        option.setName("corporation").setDescription("Corporation name").setRequired(false).setAutocomplete(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("members")
      .setDescription("List the people who work at a corporation.")
      .addStringOption(corporationOption)
      .addIntegerOption((option) => option.setName("page").setDescription("Page number").setMinValue(1)),
  );

export const commandDefinitions = [
  new SlashCommandBuilder()
    .setName("work")
    .setDescription("Draw this server's configured wage.")
    .setDMPermission(false)
    .addStringOption(employerOption),
  new SlashCommandBuilder().setName("w").setDescription("Draw this server's configured wage.").setDMPermission(false),
  new SlashCommandBuilder().setName("balance").setDescription("Show your balance in this server.").setDMPermission(false),
  new SlashCommandBuilder()
    .setName("pay")
    .setDescription("Pay a member or a corporation from your wallet or a treasury you control.")
    .setDMPermission(false)
    .addIntegerOption((option) =>
      option.setName("amount").setDescription("Whole units of this server's currency").setRequired(true).setMinValue(1),
    )
    .addUserOption((option) => option.setName("user").setDescription("Member to pay").setRequired(false))
    .addStringOption((option) =>
      option.setName("corporation").setDescription("Corporation to pay").setRequired(false).setAutocomplete(true),
    )
    .addStringOption((option) =>
      option
        .setName("from")
        .setDescription("Leave empty, or choose -- My Account --, to pay from your wallet.")
        .setRequired(false)
        .setAutocomplete(true),
    )
    .addStringOption((option) => option.setName("memo").setDescription("Note stored with the payment").setRequired(false).setMaxLength(300)),
  corporation,
  new SlashCommandBuilder()
    .setName("setup")
    .setDescription("Open this server's CorpBot settings.")
    .setDMPermission(false)
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),
].map((builder) => builder.toJSON());
