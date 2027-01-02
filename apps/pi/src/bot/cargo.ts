import { randomBytes } from "node:crypto";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuBuilder,
  type AutocompleteInteraction,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Client,
  type Guild,
  type ModalSubmitInteraction,
  type VoiceState,
} from "discord.js";
import { CARGO_RULE_BY_ID, canPlayerUploadEvidence, isClosedState, parseCargoMeasurement, type CargoRunState, type CargoType } from "@corpbot/shared";
import type { Services } from "../domains/services.js";
import { AppError } from "../errors.js";
import { cargoHash } from "../domains/cargo/hash.js";
import { EVIDENCE_SOURCE_MAX_BYTES } from "../cargo/evidence-store.js";
import { readDiscordAttachment } from "./attachments.js";
import { requireEligibleMembers, type MembershipLookup } from "../discord/membership.js";
import { voiceMemberIsBot } from "./voice-members.js";

type PendingStart = {
  guildId: string;
  userId: string;
  fromPortId: string;
  toPortId: string;
  vesselName: string;
  streamerUserId: string | null;
  cargo: CargoType[];
  customCar: boolean;
  createdAt: number;
};

const pendingStarts = new Map<string, PendingStart>();
const START_TTL_MS = 15 * 60 * 1000;

function parseCargo(value: string): CargoType[] {
  const mapped: CargoType[] = [];
  for (const item of value.split(",")) {
    if (item === "car" || item === "oil" || item === "coal" || item === "large_crate" || item === "small_crate" || item === "log_10m" || item === "log_5m") {
      mapped.push(item);
    }
  }
  return mapped;
}

function needsCargoChoice(cargo: string): boolean {
  return cargo === "mixed" || cargo === "crates" || cargo === "logs";
}

const DECLARE_RULES = [...CARGO_RULE_BY_ID.values()].filter((rule) => rule.class === "blocking" || rule.class === "adjusting" || rule.class === "discretionary");

function actor(interaction: { user: { id: string; username: string } }) {
  return {
    userId: interaction.user.id,
    username: interaction.user.username,
    capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: false },
  };
}

function rememberStart(input: Omit<PendingStart, "createdAt">): string {
  const now = Date.now();
  for (const [token, pending] of pendingStarts) {
    if (now - pending.createdAt > START_TTL_MS) pendingStarts.delete(token);
  }
  const token = randomBytes(8).toString("hex");
  pendingStarts.set(token, { ...input, createdAt: now });
  return token;
}

function takeStart(token: string, guildId: string, userId: string): PendingStart {
  const pending = pendingStarts.get(token);
  if (!pending || pending.guildId !== guildId || pending.userId !== userId || Date.now() - pending.createdAt > START_TTL_MS) {
    throw new AppError("INVALID", "That start preview expired. Run /cargo start again.", 422);
  }
  return pending;
}

function valuesHash(run: { lines: { type: string; delivered: number | null }[]; travelledMetres: number | null; maxSpeedHundredths: number | null }): string {
  return cargoHash({
    lines: run.lines.map((line) => ({ type: line.type, delivered: line.delivered })),
    travelledMetres: run.travelledMetres,
    maxSpeedHundredths: run.maxSpeedHundredths,
  }).slice(0, 8);
}

function portLabel(services: Services, guildId: string, portId: string): string {
  return services.cargo.settings.listPorts(guildId).find((port) => port.id === portId)?.name ?? portId;
}

function startPreview(pending: PendingStart, token: string, services: Services) {
  const from = portLabel(services, pending.guildId, pending.fromPortId);
  const to = portLabel(services, pending.guildId, pending.toPortId);
  const cargo = pending.cargo.length > 0 ? pending.cargo.join(", ") : "choose cargo";
  const components = [];
  if (pending.cargo.length === 0) {
    const options =
      pending.cargo.length === 0 && pending.vesselName
        ? [
            { label: "Coal", value: "coal" },
            { label: "Oil", value: "oil" },
            { label: "Large crate", value: "large_crate" },
            { label: "Small crate", value: "small_crate" },
            { label: "Cars", value: "car" },
            { label: "10 m log", value: "log_10m" },
            { label: "5 m log", value: "log_5m" },
          ]
        : [];
    components.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder().setCustomId(`cg:mix:${token}`).setMinValues(1).setMaxValues(7).addOptions(options),
      ),
    );
  } else {
    components.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(`cg:go:${token}`).setLabel("Start & announce").setStyle(ButtonStyle.Primary),
      ),
    );
  }
  return {
    content: `${pending.vesselName}: ${from} to ${to}. ${cargo}. Seed 8066, component mods off, multiplayer hosted by me.`,
    components,
  };
}

export async function replyToCargoSlash(
  interaction: ChatInputCommandInteraction,
  services: Services,
  origin: string,
  lookup?: MembershipLookup,
): Promise<void> {
  if (!interaction.guildId) {
    await interaction.reply({ content: "Cargo runs work in a server.", flags: MessageFlags.Ephemeral });
    return;
  }
  if (!services.cargo.accessOn(interaction.guildId)) {
    await interaction.reply({ content: "Cargo runs are temporarily unavailable.", flags: MessageFlags.Ephemeral });
    return;
  }
  try {
  const sub = interaction.options.getSubcommand();
  if (sub === "start" && !services.cargo.settings.get(interaction.guildId).enabled) {
    await interaction.reply({ content: "Cargo runs are off in this server.", flags: MessageFlags.Ephemeral });
    return;
  }
  if (sub === "start") {
    const vessel = interaction.options.getString("vessel", true);
    const from = interaction.options.getString("from", true);
    const to = interaction.options.getString("to", true);
    const cargo = interaction.options.getString("cargo", true);
    const streamer = interaction.options.getUser("streamer");
    await requireEligibleMembers(lookup, interaction.guildId, [
      { userId: interaction.user.id, role: "actor" },
      ...(streamer ? [{ userId: streamer.id, role: "streamer" as const }] : []),
    ]);
    const ports = services.cargo.settings.listPorts(interaction.guildId);
    const fromPort = ports.find((port) => port.id === from || port.name === from);
    const toPort = ports.find((port) => port.id === to || port.name === to);
    if (!fromPort || !toPort) {
      await interaction.reply({ content: "Choose listed ports.", flags: MessageFlags.Ephemeral });
      return;
    }
    const token = rememberStart({
      guildId: interaction.guildId,
      userId: interaction.user.id,
      fromPortId: fromPort.id,
      toPortId: toPort.id,
      vesselName: vessel,
      streamerUserId: streamer?.id ?? null,
      cargo: needsCargoChoice(cargo) ? [] : parseCargo(cargo),
      customCar: false,
    });
    const preview = startPreview(pendingStarts.get(token)!, token, services);
    const member = interaction.guild ? await interaction.guild.members.fetch(interaction.user.id).catch(() => null) : null;
    const voice = member?.voice.channel?.name ?? (member ? "Not in voice" : "Unknown");
    const stream = member?.voice.streaming ? "Detected" : member ? "Not detected" : "Unknown";
    await interaction.reply({
      flags: MessageFlags.Ephemeral,
      ...preview,
      content: `${preview.content}\nVoice: ${voice}. Livestream: ${stream}.`,
    });
    return;
  }
  const mine = services.cargo.runs.list(interaction.guildId, actor(interaction), "mine").filter((run) => ["active", "paused", "ended"].includes(run.state) || run.openRequest);
  if (mine.length === 0) {
    await interaction.reply({ content: "No voyage to open.", flags: MessageFlags.Ephemeral });
    return;
  }
  if (mine.length === 1 && mine[0]) {
    await interaction.reply({ ...panel(mine[0], origin, interaction.guildId), flags: MessageFlags.Ephemeral });
    return;
  }
  await interaction.reply({
    flags: MessageFlags.Ephemeral,
    content: "Choose a voyage.",
    components: [
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("cg:pick")
          .addOptions(mine.slice(0, 25).map((run) => ({ label: `#${run.number} ${run.fromPort} to ${run.toPort}`, value: run.id }))),
      ),
    ],
  });
  } catch (error) {
    const message = error instanceof AppError ? error.message : "That cargo action failed.";
    if (interaction.deferred || interaction.replied) await interaction.followUp({ content: message, flags: MessageFlags.Ephemeral }).catch(() => undefined);
    else await interaction.reply({ content: message, flags: MessageFlags.Ephemeral }).catch(() => undefined);
  }
}

export async function replyToCargoAutocomplete(interaction: AutocompleteInteraction, services: Services): Promise<void> {
  if (!interaction.guildId) {
    await interaction.respond([]);
    return;
  }
  const focused = interaction.options.getFocused(true);
  const query = focused.value.toLowerCase();
  if (focused.name === "vessel") {
    const vessels = services.cargo.runs.listVessels(interaction.guildId, interaction.user.id) as { id: string; name: string; archived?: number }[];
    await interaction.respond(
      vessels
        .filter((vessel) => vessel.archived !== 1 && vessel.name.toLowerCase().includes(query))
        .slice(0, 25)
        .map((vessel) => ({ name: vessel.name, value: vessel.name })),
    );
    return;
  }
  const ports = services.cargo.settings.listPorts(interaction.guildId).filter((port) => port.active && port.name.toLowerCase().includes(query));
  await interaction.respond(ports.slice(0, 25).map((port) => ({ name: port.name, value: port.id })));
}

export async function replyToCargoComponent(
  interaction: ButtonInteraction | ModalSubmitInteraction | import("discord.js").StringSelectMenuInteraction | import("discord.js").UserSelectMenuInteraction,
  services: Services,
  origin: string,
  lookup?: MembershipLookup,
): Promise<boolean> {
  const id = interaction.customId;
  if (!id.startsWith("cg:")) return false;
  if (!interaction.guildId) {
    await interaction.reply({ content: "Cargo runs work in a server.", flags: MessageFlags.Ephemeral });
    return true;
  }
  try {
    if (interaction.isStringSelectMenu() && id.startsWith("cg:mix:")) {
      const token = id.slice("cg:mix:".length);
      const pending = takeStart(token, interaction.guildId, interaction.user.id);
      pending.cargo = parseCargo(interaction.values.join(","));
      pending.customCar = false;
      pendingStarts.set(token, pending);
      await interaction.update(startPreview(pending, token, services));
      return true;
    }
    if (interaction.isButton() && id.startsWith("cg:go:")) {
      const token = id.slice("cg:go:".length);
      const pending = takeStart(token, interaction.guildId, interaction.user.id);
      if (pending.cargo.length === 0) throw new AppError("INVALID", "Choose the cargo types.", 422);
      const saved = (
        services.cargo.runs.listVessels(interaction.guildId, interaction.user.id) as {
          id: string;
          name: string;
          propulsion: "diesel" | "steam" | "sail";
          registration_status?: string;
          archived?: number;
        }[]
      ).find((item) => item.name === pending.vesselName && item.archived !== 1);
      if (!saved) {
        const modal = new ModalBuilder().setCustomId(`cg:ship:${token}`).setTitle("Ship details");
        modal.addComponents(
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder().setCustomId("propulsion").setLabel("Propulsion: diesel, steam or sail").setStyle(TextInputStyle.Short).setRequired(true).setValue("steam"),
          ),
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId("registration")
              .setLabel("Registration")
              .setStyle(TextInputStyle.Short)
              .setRequired(true)
              .setValue("registered"),
          ),
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder().setCustomId("auxiliary").setLabel("Auxiliary engine: yes or no").setStyle(TextInputStyle.Short).setRequired(true).setValue("no"),
          ),
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder().setCustomId("navigation").setLabel("Navigation aids: yes or no").setStyle(TextInputStyle.Short).setRequired(true).setValue("no"),
          ),
        );
        await interaction.showModal(modal);
        return true;
      }
      await assertCargoMembers(lookup, interaction.guildId, interaction.user.id, pending.streamerUserId ?? interaction.user.id);
      const started = services.cargo.runs.start(interaction.guildId, actor(interaction), {
        requestId: `ix:${interaction.id}`,
        vesselId: saved.id,
        fromPortId: pending.fromPortId,
        toPortId: pending.toPortId,
        cargo: pending.cargo,
        customCar: pending.customCar,
        streamerUserId: pending.streamerUserId ?? interaction.user.id,
      });
      pendingStarts.delete(token);
      await snapshotAttendance(interaction.guild, services, started.run.id);
      services.cargo.wakeDelivery();
      await interaction.update({ content: `Voyage #${started.run.number} started.`, components: [] });
      return true;
    }
    if (interaction.isModalSubmit() && id.startsWith("cg:ship:")) {
      const token = id.slice("cg:ship:".length);
      const pending = takeStart(token, interaction.guildId, interaction.user.id);
      const propulsion = interaction.fields.getTextInputValue("propulsion").trim().toLowerCase();
      const registration = interaction.fields.getTextInputValue("registration").trim().toLowerCase();
      const auxiliary = interaction.fields.getTextInputValue("auxiliary").trim().toLowerCase();
      const navigation = interaction.fields.getTextInputValue("navigation").trim().toLowerCase();
      if (propulsion !== "diesel" && propulsion !== "steam" && propulsion !== "sail") throw new AppError("INVALID", "Choose diesel, steam or sail.", 422);
      if (registration !== "registered" && registration !== "pending" && registration !== "unregistered") {
        throw new AppError("INVALID", "Choose registered, pending or unregistered.", 422);
      }
      await assertCargoMembers(lookup, interaction.guildId, interaction.user.id, pending.streamerUserId ?? interaction.user.id);
      const started = services.cargo.runs.start(interaction.guildId, actor(interaction), {
        requestId: `ix:${interaction.id}`,
        vesselName: pending.vesselName,
        propulsion,
        registrationStatus: registration,
        auxiliaryEngine: auxiliary === "yes",
        navigationAids: navigation === "yes",
        customCar: pending.customCar,
        fromPortId: pending.fromPortId,
        toPortId: pending.toPortId,
        cargo: pending.cargo,
        streamerUserId: pending.streamerUserId ?? interaction.user.id,
      });
      pendingStarts.delete(token);
      await snapshotAttendance(interaction.guild, services, started.run.id);
      services.cargo.wakeDelivery();
      await interaction.reply({ content: `Voyage #${started.run.number} started.`, flags: MessageFlags.Ephemeral });
      return true;
    }
    if (interaction.isStringSelectMenu() && id === "cg:pick") {
      const runId = interaction.values[0] ?? "";
      const view = services.cargo.runs.getForViewer(interaction.guildId, runId, actor(interaction), false);
      await interaction.update(panel(view.run, origin, interaction.guildId));
      return true;
    }
    if (interaction.isButton() && id.startsWith("cg:open:")) {
      const runId = id.slice("cg:open:".length);
      const view = services.cargo.runs.getForViewer(interaction.guildId, runId, actor(interaction), false);
      await interaction.reply({ ...panel(view.run, origin, interaction.guildId), flags: MessageFlags.Ephemeral });
      return true;
    }
    if (interaction.isButton() && id.startsWith("cg:photos:")) {
      const runId = id.split(":")[2] ?? "";
      const row = services.cargo.runs.load(interaction.guildId, runId);
      if (row.owner_user_id !== interaction.user.id) throw new AppError("FORBIDDEN", "That voyage belongs to someone else.", 403);
      const view = services.cargo.runs.playerView(row);
      const blocked = uploadBlockReason(view);
      if (blocked) throw new AppError("INVALID", blocked, 422);
      await interaction.reply({ flags: MessageFlags.Ephemeral, ...photoCategoryMenu(runId, view) });
      return true;
    }
    if (interaction.isStringSelectMenu() && id.startsWith("cg:photocat:")) {
      const runId = id.slice("cg:photocat:".length);
      const row = services.cargo.runs.load(interaction.guildId, runId);
      if (row.owner_user_id !== interaction.user.id) throw new AppError("FORBIDDEN", "That voyage belongs to someone else.", 403);
      const view = services.cargo.runs.playerView(row);
      const blocked = uploadBlockReason(view);
      if (blocked) throw new AppError("INVALID", blocked, 422);
      const choice = interaction.values[0] ?? "distance_calculator";
      const consent = services.cargo.consent(interaction.user.id);
      const modal = new ModalBuilder().setCustomId(`cg:upload:${runId}:${choice}`).setTitle("Add photos");
      modal.addLabelComponents({
        type: 18,
        label: "Photos",
        component: { type: 19, custom_id: "photos", min_values: 1, max_values: 10, required: true },
      } as never);
      if (consent.readingAvailable && !consent.accepted) {
        modal.addLabelComponents({
          type: 18,
          label: "Fill in values automatically",
          description: `Sends screenshots to OpenAI. 18+ or guardian permission. ${origin.replace(/\/$/, "")}/privacy`,
          component: { type: 23, custom_id: "consent" },
        } as never);
      }
      await interaction.showModal(modal);
      return true;
    }
    if (interaction.isModalSubmit() && id.startsWith("cg:upload:")) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const [, , runId, categoryPart, cargoPart] = id.split(":");
      const category = categoryPart ?? "distance_calculator";
      try {
        const row = services.cargo.runs.load(interaction.guildId, runId ?? "");
        if (row.owner_user_id !== interaction.user.id) throw new AppError("FORBIDDEN", "That voyage belongs to someone else.", 403);
        const view = services.cargo.runs.playerView(row);
        const blocked = uploadBlockReason(view);
        if (blocked) throw new AppError("INVALID", blocked, 422);
        try {
          if (interaction.fields.getCheckbox("consent")) services.cargo.acceptConsent(interaction.user.id);
        } catch {
          // Consent checkbox is absent after the first acceptance.
        }
        const files = interaction.fields.getUploadedFiles("photos", true);
        if (files.size === 0) throw new AppError("INVALID", "Choose at least one photo.", 422);
        for (const file of files.values()) {
          const bytes = await readDiscordAttachment(
            { url: file.url, size: file.size },
            { maxBytes: EVIDENCE_SOURCE_MAX_BYTES, limitMessage: "That photo is too large to process. Keep it under 25 MB." },
          );
          const uploaded = await services.cargo.evidence.upload(interaction.guildId, runId ?? "", actor(interaction), {
            requestId: `ix:${interaction.id}:${file.id}`,
            category,
            bytes,
            cargoType: cargoPart === "coal" || cargoPart === "oil" ? cargoPart : null,
            evidenceRequestId: view.openRequest?.status === "open" ? view.openRequest.id : null,
          });
          const stored = services.cargo.evidence.read(interaction.guildId, runId ?? "", uploaded.evidenceId, actor(interaction), "full", false);
          if (!uploaded.evidenceId || stored.bytes.length === 0) throw new AppError("INVALID", "That photo could not be saved.", 422);
          void services.cargo.extraction.readPhoto({
            guildId: interaction.guildId,
            runId: runId ?? "",
            evidenceId: uploaded.evidenceId,
            ownerUserId: uploaded.ownerUserId ?? interaction.user.id,
            bytes: stored.bytes,
            category: uploaded.category ?? category,
          });
        }
        await interaction.editReply("Photos saved.");
      } catch (error) {
        const message = error instanceof AppError ? error.message : "That photo could not be saved.";
        await interaction.editReply(message);
      }
      return true;
    }
    if (interaction.isButton() && id.startsWith("cg:edit:")) {
      const runId = id.split(":")[2] ?? "";
      const view = services.cargo.runs.playerView(services.cargo.runs.load(interaction.guildId, runId));
      if (view.lines.length > 1) {
        await interaction.update({
          content: "Choose which cargo to edit.",
          components: [
            new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
              new StringSelectMenuBuilder()
                .setCustomId(`cg:eline:${runId}`)
                .addOptions([
                  ...view.lines.map((line) => ({ label: line.type.replaceAll("_", " "), value: line.type })),
                  { label: "Some cargo was lost", value: "lost" },
                ]),
            ),
          ],
        });
        return true;
      }
      await interaction.showModal(editModal(runId, view, view.lines[0]?.type ?? "coal", false));
      return true;
    }
    if (interaction.isStringSelectMenu() && id.startsWith("cg:eline:")) {
      const runId = id.slice("cg:eline:".length);
      const view = services.cargo.runs.playerView(services.cargo.runs.load(interaction.guildId, runId));
      const choice = interaction.values[0] ?? view.lines[0]?.type ?? "coal";
      if (choice === "lost") {
        await interaction.update({
          content: "Choose which cargo was lost.",
          components: [
            new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
              new StringSelectMenuBuilder()
                .setCustomId(`cg:lline:${runId}`)
                .addOptions(view.lines.map((line) => ({ label: line.type.replaceAll("_", " "), value: line.type }))),
            ),
          ],
        });
        return true;
      }
      await interaction.showModal(editModal(runId, view, choice, false));
      return true;
    }
    if (interaction.isStringSelectMenu() && id.startsWith("cg:lline:")) {
      const runId = id.slice("cg:lline:".length);
      const view = services.cargo.runs.playerView(services.cargo.runs.load(interaction.guildId, runId));
      await interaction.showModal(editModal(runId, view, interaction.values[0] ?? view.lines[0]?.type ?? "coal", true));
      return true;
    }
    if (interaction.isModalSubmit() && id.startsWith("cg:values:")) {
      const [, , runId, cargoType, lostFlag] = id.split(":");
      const run = services.cargo.runs.load(interaction.guildId, runId ?? "");
      const travelled = parseCargoMeasurement(interaction.fields.getTextInputValue("travelled"), "travelled", "Travelled distance");
      const speed = parseCargoMeasurement(interaction.fields.getTextInputValue("speed"), "speed", "Maximum speed");
      const delivered = parseCargoMeasurement(interaction.fields.getTextInputValue("delivered"), "delivered", "Delivered cargo");
      const loadedRaw = lostFlag === "1" ? interaction.fields.getTextInputValue("loaded") : "";
      const loaded = lostFlag === "1" ? parseCargoMeasurement(loadedRaw, "loaded", "Loaded cargo") : delivered;
      if (!travelled.ok || !speed.ok || !delivered.ok || !loaded.ok) {
        throw new AppError("INVALID", "Enter distances and speeds as numbers, and cargo quantities as whole numbers.", 422);
      }
      services.cargo.runs.draft(interaction.guildId, run.id, actor(interaction), {
        requestId: `ix:${interaction.id}`,
        expectedEditVersion: run.edit_version,
        travelledMetres: travelled.value == null ? null : Math.round(travelled.value * 1000),
        maxSpeedHundredths: speed.value == null ? null : Math.round(speed.value * 100),
        lines: [
          {
            type: cargoType as CargoType,
            loaded: loaded.value,
            delivered: delivered.value,
            lost: lostFlag === "1" && loaded.value != null && delivered.value != null ? loaded.value - delivered.value : 0,
          },
        ],
        lostCargo: lostFlag === "1",
      });
      await interaction.reply({ ...panel(services.cargo.runs.playerView(services.cargo.runs.load(interaction.guildId, run.id)), origin, interaction.guildId), flags: MessageFlags.Ephemeral });
      return true;
    }
    if (interaction.isButton() && id.startsWith("cg:reply:")) {
      const runId = id.slice("cg:reply:".length);
      const modal = new ModalBuilder().setCustomId(`cg:answered:${runId}`).setTitle("Send reply");
      modal.addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder().setCustomId("message").setLabel("Reply").setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(500),
        ),
      );
      await interaction.showModal(modal);
      return true;
    }
    if (interaction.isModalSubmit() && id.startsWith("cg:answered:")) {
      const runId = id.slice("cg:answered:".length);
      const view = services.cargo.runs.playerView(services.cargo.runs.load(interaction.guildId, runId));
      if (!view.openRequest) throw new AppError("INVALID", "There is no evidence request to answer.", 422);
      services.cargo.runs.reply(interaction.guildId, runId, view.openRequest.id, actor(interaction), {
        requestId: `ix:${interaction.id}`,
        message: interaction.fields.getTextInputValue("message"),
      });
      await interaction.reply({ content: "Reply sent.", flags: MessageFlags.Ephemeral });
      return true;
    }
    if (interaction.isButton() && id.startsWith("cg:declare:")) {
      const runId = id.split(":")[2] ?? "";
      await interaction.update({
        content: "Choose what to declare. This does not submit the voyage.",
        components: [
          new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
            new StringSelectMenuBuilder()
              .setCustomId(`cg:declpick:${runId}`)
              .setMinValues(1)
              .setMaxValues(Math.min(DECLARE_RULES.length, 25))
              .addOptions(DECLARE_RULES.slice(0, 25).map((rule) => ({ label: rule.label.slice(0, 100), value: rule.id }))),
          ),
        ],
      });
      return true;
    }
    if (interaction.isStringSelectMenu() && id.startsWith("cg:declpick:")) {
      const runId = id.slice("cg:declpick:".length);
      const run = services.cargo.runs.load(interaction.guildId, runId);
      services.cargo.runs.draft(interaction.guildId, run.id, actor(interaction), {
        requestId: `ix:${interaction.id}`,
        expectedEditVersion: run.edit_version,
        declarations: interaction.values,
      });
      await interaction.update(panel(services.cargo.runs.playerView(services.cargo.runs.load(interaction.guildId, run.id)), origin, interaction.guildId));
      return true;
    }
    if (interaction.isStringSelectMenu() && id.startsWith("cg:more:")) {
      const runId = id.slice("cg:more:".length);
      const choice = interaction.values[0];
      const current = services.cargo.runs.playerView(services.cargo.runs.load(interaction.guildId, runId));
      if (choice === "streamer") {
        requireOpenVoyage(current.state, "The streamer cannot be changed.");
        await interaction.update({
          content: "Choose a streamer, or enter an external stream link.",
          components: [
            new ActionRowBuilder<UserSelectMenuBuilder>().addComponents(
              new UserSelectMenuBuilder().setCustomId(`cg:streamer:${runId}`).setMinValues(1).setMaxValues(1),
            ),
            new ActionRowBuilder<ButtonBuilder>().addComponents(
              new ButtonBuilder().setCustomId(`cg:slink:${runId}`).setLabel("External stream link").setStyle(ButtonStyle.Secondary),
            ),
          ],
        });
        return true;
      }
      if (choice === "dashboard") {
        await interaction.update({ content: `${origin}/app/${interaction.guildId}/cargo/${runId}`, components: [] });
        return true;
      }
      if (choice === "withdraw") {
        services.cargo.withdrawConsent(interaction.user.id);
        await interaction.update({ content: "Automatic reading is off. You can still type the values.", components: [] });
        return true;
      }
      if (choice === "loss") {
        requireOpenVoyage(current.state, "A loss cannot be reported.");
        await interaction.update({
          content: "Choose the loss outcome.",
          components: [
            new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
              new StringSelectMenuBuilder()
                .setCustomId(`cg:lossout:${runId}`)
                .addOptions(
                  { label: "Sank", value: "sunk" },
                  { label: "Abandoned", value: "abandoned" },
                  { label: "All cargo lost", value: "cargo_lost" },
                ),
            ),
          ],
        });
        return true;
      }
      if (choice === "cancel") {
        requireOpenVoyage(current.state, "This voyage cannot be cancelled.");
        const modal = new ModalBuilder().setCustomId(`cg:cancel:${runId}`).setTitle("Cancel");
        modal.addComponents(
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder().setCustomId("reason").setLabel("Reason").setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(300),
          ),
        );
        modal.addLabelComponents({
          type: 18,
          label: "Confirm the cancel statement",
          description: "The ship never left port and no cargo was lost.",
          component: { type: 23, custom_id: "affirm" },
        } as never);
        await interaction.showModal(modal);
        return true;
      }
    }
    if (interaction.isButton() && id.startsWith("cg:slink:")) {
      const runId = id.slice("cg:slink:".length);
      const modal = new ModalBuilder().setCustomId(`cg:link:${runId}`).setTitle("External stream");
      modal.addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder().setCustomId("link").setLabel("Stream link").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(300),
        ),
      );
      await interaction.showModal(modal);
      return true;
    }
    if (interaction.isModalSubmit() && id.startsWith("cg:link:")) {
      const runId = id.slice("cg:link:".length);
      const run = services.cargo.runs.load(interaction.guildId, runId);
      const previous = services.cargo.attendance.streamer(interaction.guildId, runId);
      services.cargo.runs.setStreamer(interaction.guildId, runId, actor(interaction), run.edit_version, null, interaction.fields.getTextInputValue("link"));
      await services.cargo.tracker.streamerChanged(interaction.guildId, runId, previous?.userId ?? null);
      await interaction.reply({ ...panel(services.cargo.runs.playerView(services.cargo.runs.load(interaction.guildId, runId)), origin, interaction.guildId), flags: MessageFlags.Ephemeral });
      return true;
    }
    if (interaction.isUserSelectMenu() && id.startsWith("cg:streamer:")) {
      const runId = id.slice("cg:streamer:".length);
      const run = services.cargo.runs.load(interaction.guildId, runId);
      const previous = services.cargo.attendance.streamer(interaction.guildId, runId);
      await assertCargoMembers(lookup, interaction.guildId, interaction.user.id, interaction.values[0] ?? null);
      services.cargo.runs.setStreamer(interaction.guildId, runId, actor(interaction), run.edit_version, interaction.values[0] ?? null, null);
      await services.cargo.tracker.streamerChanged(interaction.guildId, runId, previous?.userId ?? null);
      await interaction.update(panel(services.cargo.runs.playerView(services.cargo.runs.load(interaction.guildId, runId)), origin, interaction.guildId));
      return true;
    }
    if (interaction.isStringSelectMenu() && id.startsWith("cg:lossout:")) {
      const runId = id.slice("cg:lossout:".length);
      const outcome = interaction.values[0] ?? "sunk";
      const modal = new ModalBuilder().setCustomId(`cg:loss:${runId}:${outcome}`).setTitle("Report loss");
      modal.addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder().setCustomId("reason").setLabel("Reason").setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(300),
        ),
      );
      await interaction.showModal(modal);
      return true;
    }
    if (interaction.isModalSubmit() && (id.startsWith("cg:loss:") || id.startsWith("cg:cancel:"))) {
      const parts = id.split(":");
      const runId = parts[2] ?? "";
      const run = services.cargo.runs.load(interaction.guildId, runId);
      const reason = interaction.fields.getTextInputValue("reason");
      if (id.startsWith("cg:loss:")) {
        const outcome = parts[3];
        if (outcome !== "sunk" && outcome !== "abandoned" && outcome !== "cargo_lost") throw new AppError("INVALID", "Choose sank, abandoned or all cargo lost.", 422);
        services.cargo.runs.reportLoss(interaction.guildId, runId, actor(interaction), `ix:${interaction.id}`, run.edit_version, outcome, undefined, reason);
      } else {
        let affirmed = false;
        try {
          affirmed = interaction.fields.getCheckbox("affirm");
        } catch {
          affirmed = false;
        }
        if (!reason.trim() || !affirmed) throw new AppError("INVALID", "Confirm that the ship never left port and no cargo was lost.", 422);
        services.cargo.runs.cancel(
          interaction.guildId,
          runId,
          actor(interaction),
          `ix:${interaction.id}`,
          run.edit_version,
          reason,
          "The ship never left port and no cargo was lost.",
        );
      }
      services.cargo.wakeDelivery();
      await interaction.reply({ content: id.startsWith("cg:loss:") ? "Loss reported." : "Cancel sent.", flags: MessageFlags.Ephemeral });
      return true;
    }
    if (interaction.isButton() && id.startsWith("cg:submit:")) {
      const [, , runId, version, hash] = id.split(":");
      const run = services.cargo.runs.load(interaction.guildId, runId ?? "");
      const view = services.cargo.runs.playerView(run);
      if (String(run.edit_version) !== version || valuesHash(view) !== hash) {
        await interaction.update(panel(view, origin, interaction.guildId));
        return true;
      }
      await services.cargo.runs.submit(
        interaction.guildId,
        run.id,
        actor(interaction),
        `ix:${interaction.id}`,
        run.edit_version,
        "",
        JSON.parse(run.declarations_json || "[]") as string[],
      );
      services.cargo.wakeDelivery();
      await interaction.update({ content: `Voyage #${run.number} submitted.`, components: [] });
      return true;
    }
    if (interaction.isButton() && (id.startsWith("cg:pause:") || id.startsWith("cg:finish:") || id.startsWith("cg:resume:"))) {
      const [, action, runId, version] = id.split(":");
      const run = services.cargo.runs.load(interaction.guildId, runId ?? "");
      if (String(run.edit_version) !== version) {
        await interaction.update(panel(services.cargo.runs.playerView(run), origin, interaction.guildId));
        return true;
      }
      if (action === "pause") services.cargo.runs.pause(interaction.guildId, run.id, actor(interaction), `ix:${interaction.id}`, run.edit_version);
      if (action === "resume") {
        services.cargo.runs.resume(interaction.guildId, run.id, actor(interaction), `ix:${interaction.id}`, run.edit_version);
        await snapshotAttendance(interaction.guild, services, run.id);
      }
      if (action === "finish") services.cargo.runs.finish(interaction.guildId, run.id, actor(interaction), `ix:${interaction.id}`, run.edit_version);
      services.cargo.wakeDelivery();
      const next = services.cargo.runs.playerView(services.cargo.runs.load(interaction.guildId, run.id));
      await interaction.update(panel(next, origin, interaction.guildId));
      return true;
    }
  } catch (error) {
    const message = error instanceof AppError ? error.message : "That cargo action failed.";
    if (interaction.deferred || interaction.replied) await interaction.followUp({ content: message, flags: MessageFlags.Ephemeral }).catch(() => undefined);
    else await interaction.reply({ content: message, flags: MessageFlags.Ephemeral }).catch(() => undefined);
    return true;
  }
  return true;
}

function voyageStateLabel(state: string): string {
  if (state === "active") return "Underway";
  if (state === "paused") return "Paused";
  if (state === "ended") return "Finishing";
  if (state === "submitted") return "Awaiting review";
  if (state === "paid") return "Paid";
  if (state === "denied") return "Denied";
  if (state === "loss_recorded") return "Loss recorded";
  if (state === "cancelled") return "Cancelled";
  if (state === "reversed") return "Reversed";
  return state;
}

function uploadBlockReason(run: { state: string; openRequest?: { status: string } | null }): string | null {
  if (canPlayerUploadEvidence(run.state, run.openRequest?.status)) return null;
  if (isClosedState(run.state as CargoRunState)) return "That voyage is closed.";
  if (run.state === "submitted") return "This voyage was already submitted.";
  return "Photos cannot be added to this voyage.";
}

function requireOpenVoyage(state: string, action: string): void {
  if (state === "active" || state === "paused" || state === "ended") return;
  if (state === "submitted") throw new AppError("INVALID", `This voyage was already submitted. ${action}`, 422);
  throw new AppError("INVALID", `That voyage is closed. ${action}`, 422);
}

function photoCategoryMenu(
  runId: string,
  view: { lines: { type: string }[]; customCar?: boolean },
) {
  const types = view.lines.map((line) => line.type);
  const gauges = types.filter((type) => type === "coal" || type === "oil");
  const options = [
    { label: "Before loading", value: "before_loading" },
    { label: "During loading", value: "during_loading" },
    { label: "Departure", value: "departure" },
    { label: "During voyage", value: "during_voyage" },
    { label: "Arrival", value: "arrival" },
    { label: "Distance calculator", value: "distance_calculator" },
  ];
  if (gauges.length === 1) options.push({ label: "Cargo amount", value: `cargo_amount:${gauges[0]}` });
  if (gauges.includes("coal") && gauges.includes("oil")) {
    options.push({ label: "Coal gauge", value: "cargo_amount:coal" });
    options.push({ label: "Oil gauge", value: "cargo_amount:oil" });
  }
  if (types.some((type) => type === "large_crate" || type === "small_crate" || type === "car" || type === "log_10m" || type === "log_5m")) {
    options.push({ label: "During unloading", value: "during_unloading" });
    options.push({ label: "Fully unloaded", value: "fully_unloaded" });
  }
  if (view.customCar) options.push({ label: "Proof of mass", value: "proof_of_mass" });
  options.push({ label: "Other", value: "other" });
  return {
    content: "Choose the photo type.",
    components: [
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder().setCustomId(`cg:photocat:${runId}`).addOptions(options),
      ),
    ],
  };
}

function editModal(
  runId: string,
  view: { travelledMetres: number | null; maxSpeedHundredths: number | null; lines: { type: string; loaded: number | null; delivered: number | null }[] },
  cargoType: string,
  lost: boolean,
) {
  const line = view.lines.find((item) => item.type === cargoType) ?? view.lines[0];
  const modal = new ModalBuilder().setCustomId(`cg:values:${runId}:${cargoType}:${lost ? "1" : "0"}`).setTitle("Edit values");
  modal.addComponents(
    new ActionRowBuilder<TextInputBuilder>().addComponents(
      new TextInputBuilder()
        .setCustomId("travelled")
        .setLabel("Travelled km")
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setValue(view.travelledMetres ? String(view.travelledMetres / 1000) : ""),
    ),
    new ActionRowBuilder<TextInputBuilder>().addComponents(
      new TextInputBuilder()
        .setCustomId("speed")
        .setLabel("Maximum speed kn")
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setValue(view.maxSpeedHundredths ? String(view.maxSpeedHundredths / 100) : ""),
    ),
    new ActionRowBuilder<TextInputBuilder>().addComponents(
      new TextInputBuilder()
        .setCustomId("delivered")
        .setLabel("Delivered")
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setValue(line?.delivered != null ? String(line.delivered) : ""),
    ),
  );
  if (lost) {
    modal.addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId("loaded")
          .setLabel("Loaded")
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setValue(line?.loaded != null ? String(line.loaded) : ""),
      ),
    );
  }
  return modal;
}

function panel(
  run: {
    id: string;
    number: number;
    state: string;
    editVersion: number;
    fromPort: string;
    toPort: string;
    estimate: number | null;
    lines: { type: string; delivered: number | null }[];
    travelledMetres: number | null;
    maxSpeedHundredths: number | null;
    openRequest?: { id: string; question: string; status: string } | null;
    liveAttendance?: { voice?: string; stream?: string; channelName?: string | null } | null;
  },
  origin: string,
  guildId: string,
) {
  const buttons: ButtonBuilder[] = [];
  if (canPlayerUploadEvidence(run.state, run.openRequest?.status)) {
    buttons.push(new ButtonBuilder().setCustomId(`cg:photos:${run.id}`).setLabel("Add photos").setStyle(ButtonStyle.Secondary));
  }
  if (run.openRequest?.status === "open") {
    buttons.push(new ButtonBuilder().setCustomId(`cg:reply:${run.id}`).setLabel("Send reply").setStyle(ButtonStyle.Primary));
  }
  if (run.state === "ended") {
    buttons.push(new ButtonBuilder().setCustomId(`cg:edit:${run.id}:${run.editVersion}`).setLabel("Edit values").setStyle(ButtonStyle.Secondary));
    buttons.push(new ButtonBuilder().setCustomId(`cg:submit:${run.id}:${run.editVersion}:${valuesHash(run)}`).setLabel("Submit").setStyle(ButtonStyle.Success));
    buttons.push(new ButtonBuilder().setCustomId(`cg:declare:${run.id}`).setLabel("Something to declare").setStyle(ButtonStyle.Secondary));
    if (buttons.length < 5) buttons.push(new ButtonBuilder().setCustomId(`cg:resume:${run.id}:${run.editVersion}`).setLabel("Resume").setStyle(ButtonStyle.Secondary));
  } else if (run.state === "active" || run.state === "paused") {
    buttons.push(new ButtonBuilder().setCustomId(`cg:finish:${run.id}:${run.editVersion}`).setLabel("Finish").setStyle(ButtonStyle.Primary));
    buttons.push(
      new ButtonBuilder()
        .setCustomId(run.state === "paused" ? `cg:resume:${run.id}:${run.editVersion}` : `cg:pause:${run.id}:${run.editVersion}`)
        .setLabel(run.state === "paused" ? "Resume" : "Pause")
        .setStyle(ButtonStyle.Secondary),
    );
  }
  const values =
    run.state === "ended"
      ? `\nTravelled ${run.travelledMetres !== null ? `${run.travelledMetres / 1000} km` : "—"} · ${run.maxSpeedHundredths !== null ? `${run.maxSpeedHundredths / 100} kn` : "—"} · ${run.lines
          .map((line) => `${line.type} ${line.delivered ?? "—"}`)
          .join(", ")}`
      : "";
  const question = run.openRequest?.question ? `\n${run.openRequest.question}` : "";
  const live =
    run.state === "active" || run.state === "paused"
      ? `\nVoice: ${run.liveAttendance?.voice === "present" ? run.liveAttendance.channelName ?? "In voice" : run.liveAttendance?.voice === "absent" ? "Not in voice" : "Unknown"}. Livestream: ${
          run.liveAttendance?.stream === "present" ? "Detected" : run.liveAttendance?.stream === "absent" ? "Not detected" : "Unknown"
        }.`
      : "";
  const moreOptions = [
    ...(run.state === "active" || run.state === "paused" || run.state === "ended"
      ? [
          { label: "Change streamer", value: "streamer" },
          { label: "Report loss", value: "loss" },
          { label: "Cancel", value: "cancel" },
        ]
      : []),
    { label: "Open Dashboard", value: "dashboard" },
    { label: "Turn off automatic reading", value: "withdraw" },
  ];
  const components = [];
  if (buttons.length > 0) components.push(new ActionRowBuilder<ButtonBuilder>().addComponents(buttons.slice(0, 5)));
  components.push(
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder().setCustomId(`cg:more:${run.id}`).setPlaceholder("More").addOptions(moreOptions),
    ),
  );
  return {
    content: `#${run.number} ${run.fromPort} to ${run.toPort}${run.estimate !== null ? ` · ${run.estimate}` : ""} · ${voyageStateLabel(run.state)}${values}${question}${live}\n${origin}/app/${guildId}/cargo/${run.id}`,
    components,
  };
}

async function snapshotAttendance(guild: Guild | null, services: Services, runId: string): Promise<void> {
  if (!guild) return;
  await services.cargo.tracker.snapshot(guild.id, runId);
}

export function wireCargoVoice(client: Client, services: Services): void {
  client.on("voiceStateUpdate", (_before: VoiceState, after: VoiceState) => {
    void (async () => {
      const bot = await voiceMemberIsBot(after.guild, after.id, after.member);
      await services.cargo.tracker.voiceUpdate(after.guild.id, after.id, {
        channelId: after.channelId,
        channelName: after.channel?.name ?? null,
        streaming: after.streaming ?? false,
        bot,
      });
    })().catch((error: unknown) => {
      console.error("cargo voice update failed", error instanceof Error ? error.message : "error");
    });
    services.cargo.tracker.heartbeat();
  });
  client.on("shardDisconnect", () => {
    services.cargo.tracker.disconnect();
  });
  client.on("shardResume", () => {
    void services.cargo.tracker.resumeConnection([...client.guilds.cache.keys()]).catch((error: unknown) => {
      console.error("cargo voice resume failed", error instanceof Error ? error.message : "error");
    });
  });
  client.on("shardReady", () => {
    void services.cargo.tracker.restart([...client.guilds.cache.keys()]).catch((error: unknown) => {
      console.error("cargo voice restart failed", error instanceof Error ? error.message : "error");
    });
  });
}

async function assertCargoMembers(
  lookup: MembershipLookup | undefined,
  guildId: string,
  actorUserId: string,
  streamerUserId: string | null,
): Promise<void> {
  await requireEligibleMembers(lookup, guildId, [
    { userId: actorUserId, role: "actor" },
    ...(streamerUserId ? [{ userId: streamerUserId, role: "streamer" as const }] : []),
  ]);
}

export async function downloadCargoAttachment(url: string, size: number): Promise<Buffer> {
  return readDiscordAttachment(
    { url, size },
    { maxBytes: EVIDENCE_SOURCE_MAX_BYTES, limitMessage: "That photo is too large to process. Keep it under 25 MB." },
  );
}
