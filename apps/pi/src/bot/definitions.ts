import { SlashCommandBuilder } from "discord.js";

const company = new SlashCommandBuilder()
  .setName("company")
  .setDescription("Found, join, or move a company treasury in this server.")
  .setDMPermission(false)
  .addSubcommand((sub) =>
    sub
      .setName("create")
      .setDescription("Incorporate a company. You start as CEO with 100 shares.")
      .addStringOption((option) => option.setName("name").setDescription("Company name").setRequired(true).setMaxLength(40)),
  )
  .addSubcommand((sub) =>
    sub
      .setName("info")
      .setDescription("Show a company's treasury, CEO, and founder shares.")
      .addStringOption((option) => option.setName("company").setDescription("Company name").setRequired(true)),
  )
  .addSubcommand((sub) =>
    sub
      .setName("join")
      .setDescription("Join a company. You can belong to more than one.")
      .addStringOption((option) => option.setName("company").setDescription("Company name").setRequired(true)),
  )
  .addSubcommand((sub) =>
    sub
      .setName("leave")
      .setDescription("Leave a company. The CEO cannot leave.")
      .addStringOption((option) => option.setName("company").setDescription("Company name").setRequired(true)),
  )
  .addSubcommand((sub) =>
    sub
      .setName("members")
      .setDescription("List the people who work at a company.")
      .addStringOption((option) => option.setName("company").setDescription("Company name").setRequired(true))
      .addIntegerOption((option) => option.setName("page").setDescription("Page number").setMinValue(1)),
  )
  .addSubcommand((sub) =>
    sub
      .setName("deposit")
      .setDescription("Move your credits into a company treasury.")
      .addStringOption((option) => option.setName("company").setDescription("Company name").setRequired(true))
      .addIntegerOption((option) => option.setName("amount").setDescription("Whole credits").setRequired(true).setMinValue(1)),
  )
  .addSubcommand((sub) =>
    sub
      .setName("pay")
      .setDescription("CEO: pay a member from the company treasury.")
      .addStringOption((option) => option.setName("company").setDescription("Company name").setRequired(true))
      .addUserOption((option) => option.setName("user").setDescription("Recipient").setRequired(true))
      .addIntegerOption((option) => option.setName("amount").setDescription("Whole credits").setRequired(true).setMinValue(1)),
  );

export const commandDefinitions = [
  new SlashCommandBuilder().setName("work").setDescription("Draw this server's configured wage.").setDMPermission(false),
  new SlashCommandBuilder().setName("w").setDescription("Draw this server's configured wage.").setDMPermission(false),
  new SlashCommandBuilder().setName("balance").setDescription("Show your balance in this server.").setDMPermission(false),
  new SlashCommandBuilder().setName("bal").setDescription("Show your balance in this server.").setDMPermission(false),
  new SlashCommandBuilder()
    .setName("pay")
    .setDescription("Transfer credits to another member of this server.")
    .setDMPermission(false)
    .addUserOption((option) => option.setName("user").setDescription("Recipient").setRequired(true))
    .addIntegerOption((option) => option.setName("amount").setDescription("Whole credits").setRequired(true).setMinValue(1)),
  company,
  new SlashCommandBuilder().setName("setup").setDescription("Open this server's CorpBot settings.").setDMPermission(false),
  new SlashCommandBuilder().setName("status").setDescription("Check that CorpBot is online.").setDMPermission(false),
].map((builder) => builder.toJSON());
