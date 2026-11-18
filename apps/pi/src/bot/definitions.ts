import { SlashCommandBuilder } from "discord.js";

const corporation = new SlashCommandBuilder()
  .setName("corporation")
  .setDescription("Found, join, or move a corporation treasury in this server.")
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
      .addStringOption((option) => option.setName("corporation").setDescription("Corporation name").setRequired(true)),
  )
  .addSubcommand((sub) =>
    sub
      .setName("join")
      .setDescription("Join a corporation. You can belong to more than one.")
      .addStringOption((option) => option.setName("corporation").setDescription("Corporation name").setRequired(true)),
  )
  .addSubcommand((sub) =>
    sub
      .setName("leave")
      .setDescription("Leave a corporation. The chief executive cannot leave.")
      .addStringOption((option) => option.setName("corporation").setDescription("Corporation name").setRequired(true)),
  )
  .addSubcommand((sub) =>
    sub
      .setName("members")
      .setDescription("List the people who work at a corporation.")
      .addStringOption((option) => option.setName("corporation").setDescription("Corporation name").setRequired(true))
      .addIntegerOption((option) => option.setName("page").setDescription("Page number").setMinValue(1)),
  )
  .addSubcommand((sub) =>
    sub
      .setName("deposit")
      .setDescription("Move money from your balance into a corporation treasury.")
      .addStringOption((option) => option.setName("corporation").setDescription("Corporation name").setRequired(true))
      .addIntegerOption((option) => option.setName("amount").setDescription("Whole units of this server's currency").setRequired(true).setMinValue(1)),
  )
  .addSubcommand((sub) =>
    sub
      .setName("pay")
      .setDescription("Chief executive: pay a member from the corporation treasury.")
      .addStringOption((option) => option.setName("corporation").setDescription("Corporation name").setRequired(true))
      .addUserOption((option) => option.setName("user").setDescription("Recipient").setRequired(true))
      .addIntegerOption((option) => option.setName("amount").setDescription("Whole units of this server's currency").setRequired(true).setMinValue(1)),
  )
  .addSubcommand((sub) =>
    sub
      .setName("profile-edit")
      .setDescription("Chief executive: change the introduction or logo.")
      .addStringOption((option) => option.setName("corporation").setDescription("Corporation name").setRequired(true))
      .addStringOption((option) => option.setName("intro").setDescription("New introduction").setRequired(false).setMaxLength(300))
      .addAttachmentOption((option) => option.setName("logo").setDescription("New logo or flag").setRequired(false)),
  )
  .addSubcommand((sub) =>
    sub
      .setName("profile-remove-logo")
      .setDescription("Chief executive: remove the logo from the listing.")
      .addStringOption((option) => option.setName("corporation").setDescription("Corporation name").setRequired(true)),
  )
  .addSubcommand((sub) =>
    sub
      .setName("profile-publish")
      .setDescription("Chief executive: post this corporation in the server forum.")
      .addStringOption((option) => option.setName("corporation").setDescription("Corporation name").setRequired(true)),
  );

export const commandDefinitions = [
  new SlashCommandBuilder().setName("work").setDescription("Draw this server's configured wage.").setDMPermission(false),
  new SlashCommandBuilder().setName("w").setDescription("Draw this server's configured wage.").setDMPermission(false),
  new SlashCommandBuilder().setName("balance").setDescription("Show your balance in this server.").setDMPermission(false),
  new SlashCommandBuilder().setName("bal").setDescription("Show your balance in this server.").setDMPermission(false),
  new SlashCommandBuilder()
    .setName("pay")
    .setDescription("Transfer money to another member of this server.")
    .setDMPermission(false)
    .addUserOption((option) => option.setName("user").setDescription("Recipient").setRequired(true))
    .addIntegerOption((option) => option.setName("amount").setDescription("Whole units of this server's currency").setRequired(true).setMinValue(1)),
  corporation,
  new SlashCommandBuilder().setName("setup").setDescription("Open this server's CorpBot settings.").setDMPermission(false),
  new SlashCommandBuilder().setName("status").setDescription("Check that CorpBot is online.").setDMPermission(false),
].map((builder) => builder.toJSON());
