import { afterEach, describe, expect, it } from "vitest";
import { cargoStartBodySchema } from "@corpbot/shared";
import { replyToCargoComponent, replyToCargoSlash } from "../src/bot/cargo.js";
import { writeAccess } from "../src/domains/cargo/access.js";
import { withImmediate } from "../src/db/tx.js";
import { GUILD_A, USER_A, USER_B, eligibleLookup, primeWork, tempApp } from "./helpers.js";
import { createCargoHarness } from "./cargo-harness.js";

const apps: ReturnType<typeof tempApp>[] = [];
const harnesses: Awaited<ReturnType<typeof createCargoHarness>>[] = [];

afterEach(async () => {
  for (const app of apps.splice(0)) app.close();
  for (const harness of harnesses.splice(0)) await harness.close();
});

function setup() {
  const app = tempApp();
  apps.push(app);
  primeWork(app.services, GUILD_A, 10);
  withImmediate(app.sqlite, () => app.services.universe.ensurePersonUnlocked(GUILD_A, USER_B, "Bea"));
  writeAccess(app.sqlite, { mode: "pilot", guildIds: [GUILD_A] });
  const settings = app.services.cargo.settings.get(GUILD_A);
  app.services.cargo.settings.update(GUILD_A, USER_A, settings.revision, { enabled: true, reviewerRoleId: "300000000000000001" });
  const from = app.services.cargo.settings.addPort(GUILD_A, "Oconomowoc", "OCO");
  const to = app.services.cargo.settings.addPort(GUILD_A, "Milwaukee", "MKE");
  return { app, from, to };
}

const owner = { userId: USER_B, username: "Bea", capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: false } };

function start(app: ReturnType<typeof tempApp>, from: { id: string }, to: { id: string }, cargo: string[], extra: Record<string, unknown> = {}) {
  return app.services.cargo.runs.start(GUILD_A, owner, {
    requestId: `start-${Math.random().toString(16).slice(2, 10)}`,
    vesselName: "Kestrel",
    propulsion: "steam",
    registrationStatus: "registered",
    fromPortId: from.id,
    toPortId: to.id,
    cargo: cargo as never,
    ...extra,
  });
}

function interaction(customId: string, extras: Record<string, unknown> = {}) {
  const replies: unknown[] = [];
  const modals: unknown[] = [];
  return {
    replies,
    modals,
    interaction: {
      id: `ix-${customId}-${Math.random().toString(16).slice(2)}`,
      customId,
      guildId: GUILD_A,
      guild: null,
      user: { id: USER_B, username: "Bea" },
      values: extras.values ?? [],
      isStringSelectMenu: () => extras.kind === "select",
      isButton: () => extras.kind === "button",
      isModalSubmit: () => extras.kind === "modal",
      isUserSelectMenu: () => false,
      fields: {
        getTextInputValue: (id: string) => String((extras.fields as Record<string, string> | undefined)?.[id] ?? ""),
        getCheckbox: (id: string) => Boolean((extras.checks as Record<string, boolean> | undefined)?.[id]),
      },
      reply: async (payload: unknown) => {
        replies.push(payload);
      },
      update: async (payload: unknown) => {
        replies.push(payload);
      },
      showModal: async (payload: unknown) => {
        modals.push(payload);
      },
      followUp: async (payload: unknown) => {
        replies.push(payload);
      },
    },
  };
}

describe("cargo batch 1 discord and integrity", () => {
  it("refuses Discord cancellation without affirmation", async () => {
    const { app, from, to } = setup();
    const started = start(app, from, to, ["coal"]);
    const more = interaction(`cg:more:${started.run.id}`, { kind: "select", values: ["cancel"] });
    await replyToCargoComponent(more.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
    const modal = JSON.stringify(more.modals[0] ?? more.replies[0]);
    expect(modal).toContain("The ship never left port and no cargo was lost.");
    expect(modal).toContain("affirm");
    const submit = interaction(`cg:cancel:${started.run.id}`, { kind: "modal", fields: { reason: "Started by mistake" }, checks: { affirm: false } });
    await replyToCargoComponent(submit.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
    expect(app.services.cargo.runs.load(GUILD_A, started.run.id).state).toBe("active");
    const affirmed = interaction(`cg:cancel:${started.run.id}`, { kind: "modal", fields: { reason: "Started by mistake" }, checks: { affirm: true } });
    await replyToCargoComponent(affirmed.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
    expect(["cancelled", "submitted"]).toContain(app.services.cargo.runs.load(GUILD_A, started.run.id).state);
  });

  it("records each Discord loss outcome and keeps the player reason", async () => {
    for (const outcome of ["sunk", "abandoned", "cargo_lost"] as const) {
      const { app, from, to } = setup();
      const started = start(app, from, to, ["coal"]);
      const pick = interaction(`cg:lossout:${started.run.id}`, { kind: "select", values: [outcome] });
      await replyToCargoComponent(pick.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
      const submit = interaction(`cg:loss:${started.run.id}:${outcome}`, {
        kind: "modal",
        fields: { reason: `${outcome} in the channel` },
      });
      await replyToCargoComponent(submit.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
      const row = app.services.cargo.runs.load(GUILD_A, started.run.id);
      expect(row.state).toBe("submitted");
      expect(row.outcome).toBe(outcome);
      expect(row.player_statement).toContain(outcome);
    }
  });

  it("lets a player declare without submitting", async () => {
    const { app, from, to } = setup();
    const started = start(app, from, to, ["coal"]);
    app.services.cargo.runs.finish(GUILD_A, started.run.id, owner, "finish-decl1", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    const open = interaction(`cg:declare:${started.run.id}`, { kind: "button" });
    await replyToCargoComponent(open.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
    const shown = JSON.stringify(open.replies[0] ?? open.modals[0]);
    expect(shown).toContain("Component mods during transport");
    expect(shown).toContain('"label":"Component mods during transport"');
    const choose = interaction(`cg:declpick:${started.run.id}`, { kind: "select", values: ["component_mods"] });
    await replyToCargoComponent(choose.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
    const row = app.services.cargo.runs.load(GUILD_A, started.run.id);
    expect(row.state).toBe("ended");
    expect(JSON.parse(row.declarations_json)).toContain("component_mods");
  });

  it("keeps small crates distinct from large crates and both log sizes", async () => {
    const { app, from, to } = setup();
    const replies: unknown[] = [];
    const slash = {
      guildId: GUILD_A,
      user: { id: USER_B, username: "Bea" },
      options: {
        getSubcommand: () => "start",
        getString: (name: string) => ({ vessel: "Kestrel", from: from.id, to: to.id, cargo: "crates" })[name],
        getUser: () => null,
      },
      reply: async (payload: unknown) => {
        replies.push(payload);
      },
    };
    await replyToCargoSlash(slash as never, app.services, "https://corpbot.app", eligibleLookup());
    const preview = JSON.stringify(replies[0]);
    expect(preview).toContain("Large crate");
    expect(preview).toContain("Small crate");
    expect(preview).not.toContain("Start & announce");
  });

  it("edits oil without changing coal losses and vice versa", async () => {
    const { app, from, to } = setup();
    const started = start(app, from, to, ["coal", "oil"]);
    let run = app.services.cargo.runs.load(GUILD_A, started.run.id);
    app.services.cargo.runs.finish(GUILD_A, started.run.id, owner, "finish-mix1", run.edit_version);
    run = app.services.cargo.runs.load(GUILD_A, started.run.id);
    app.services.cargo.runs.draft(GUILD_A, started.run.id, owner, {
      requestId: "draft-mix1",
      expectedEditVersion: run.edit_version,
      travelledMetres: 20_000,
      maxSpeedHundredths: 1400,
      lostCargo: true,
      lines: [
        { type: "coal", loaded: 1000, delivered: 800, lost: 200 },
        { type: "oil", loaded: 5000, delivered: 4500, lost: 500 },
      ],
    });
    const editOil = interaction(`cg:values:${started.run.id}:oil:1`, {
      kind: "modal",
      fields: { travelled: "20", speed: "14", delivered: "4000", loaded: "5000" },
    });
    await replyToCargoComponent(editOil.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
    const afterOil = app.services.cargo.runs.lines(GUILD_A, started.run.id);
    expect(afterOil.find((line) => line.type === "coal")).toMatchObject({ loaded: 1000, delivered: 800, lost: 200 });
    expect(afterOil.find((line) => line.type === "oil")).toMatchObject({ loaded: 5000, delivered: 4000, lost: 1000 });
    const editCoal = interaction(`cg:values:${started.run.id}:coal:1`, {
      kind: "modal",
      fields: { travelled: "20", speed: "14", delivered: "700", loaded: "1000" },
    });
    await replyToCargoComponent(editCoal.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
    const afterCoal = app.services.cargo.runs.lines(GUILD_A, started.run.id);
    expect(afterCoal.find((line) => line.type === "oil")).toMatchObject({ loaded: 5000, delivered: 4000, lost: 1000 });
    expect(afterCoal.find((line) => line.type === "coal")).toMatchObject({ loaded: 1000, delivered: 700, lost: 300 });
  });

  it("opens partial-loss editing for the chosen line rather than the first line", async () => {
    const { app, from, to } = setup();
    const started = start(app, from, to, ["coal", "oil"]);
    app.services.cargo.runs.finish(GUILD_A, started.run.id, owner, "finish-mix2", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    const lost = interaction(`cg:eline:${started.run.id}`, { kind: "select", values: ["lost"] });
    await replyToCargoComponent(lost.interaction as never, app.services, "https://corpbot.app", eligibleLookup());
    const shown = JSON.stringify(lost.modals[0] ?? lost.replies[0]);
    expect(shown.includes("oil") || shown.includes("Oil")).toBe(true);
  });

  it("leaves untouched draft values eligible for AI extraction", async () => {
    const { app, from, to } = setup();
    const started = start(app, from, to, ["coal"]);
    app.services.cargo.runs.finish(GUILD_A, started.run.id, owner, "finish-ai1", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    app.sqlite.prepare("UPDATE cargo_runs SET travelled_metres = 37400 WHERE guild_id = ? AND id = ?").run(GUILD_A, started.run.id);
    app.sqlite
      .prepare(
        `INSERT INTO cargo_readings (guild_id, id, run_id, field, value, source, evidence_id, uncertain, actor_user_id, created_at)
         VALUES (?, 'rd0123456789abcdef01234567', ?, 'travelledKm', '37.4', 'ai', NULL, 0, NULL, ?)`,
      )
      .run(GUILD_A, started.run.id, new Date().toISOString());
    const run = app.services.cargo.runs.load(GUILD_A, started.run.id);
    app.services.cargo.runs.draft(GUILD_A, started.run.id, owner, {
      requestId: "draft-ai1",
      expectedEditVersion: run.edit_version,
      maxSpeedHundredths: 1420,
    });
    const locked = app.sqlite
      .prepare("SELECT 1 AS ok FROM cargo_readings WHERE guild_id = ? AND run_id = ? AND field = 'travelledKm' AND source IN ('player', 'reviewer')")
      .get(GUILD_A, started.run.id);
    expect(locked).toBeUndefined();
    expect(app.services.cargo.runs.load(GUILD_A, started.run.id).travelled_metres).toBe(37400);
  });

  it("rejects a stale draft after polling advanced the edit version", async () => {
    const harness = await createCargoHarness();
    harnesses.push(harness);
    const started = await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs`, {
      requestId: crypto.randomUUID(),
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: harness.from.id,
      toPortId: harness.to.id,
      cargo: ["coal"],
    });
    const runId = (started.body.run as { id: string }).id;
    let run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/finish`, { requestId: crypto.randomUUID(), expectedEditVersion: run.edit_version });
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    const pinned = run.edit_version;
    await harness.call("player", "PATCH", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/draft`, {
      requestId: crypto.randomUUID(),
      expectedEditVersion: pinned,
      travelledMetres: 20_000,
    });
    const stale = await harness.call("player", "PATCH", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/draft`, {
      requestId: crypto.randomUUID(),
      expectedEditVersion: pinned,
      maxSpeedHundredths: 1400,
    });
    expect(stale.status).toBe(409);
  });

  it("persists navigation assistance from Dashboard start and removes the distance bonus", async () => {
    const harness = await createCargoHarness();
    harnesses.push(harness);
    expect(
      cargoStartBodySchema.parse({
        requestId: crypto.randomUUID(),
        vesselName: "Kestrel",
        propulsion: "steam",
        registrationStatus: "registered",
        navigationAids: true,
        fromPortId: harness.from.id,
        toPortId: harness.to.id,
        cargo: ["coal"],
      }).navigationAids,
    ).toBe(true);
    const started = await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs`, {
      requestId: crypto.randomUUID(),
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      navigationAids: true,
      fromPortId: harness.from.id,
      toPortId: harness.to.id,
      cargo: ["coal"],
    });
    expect(started.status).toBe(200);
    const runId = (started.body.run as { id: string }).id;
    const vessel = harness.app.sqlite.prepare("SELECT navigation_aids, vessel_snapshot_json FROM cargo_vessels JOIN cargo_runs ON cargo_runs.vessel_id = cargo_vessels.id WHERE cargo_runs.id = ?").get(runId) as
      | { navigation_aids: number; vessel_snapshot_json: string }
      | undefined;
    expect(vessel?.navigation_aids).toBe(1);
    expect(JSON.parse(vessel?.vessel_snapshot_json ?? "{}").navigationAids).toBe(true);
    let run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/finish`, { requestId: crypto.randomUUID(), expectedEditVersion: run.edit_version });
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    await harness.call("player", "PATCH", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/draft`, {
      requestId: crypto.randomUUID(),
      expectedEditVersion: run.edit_version,
      travelledMetres: 37_400,
      maxSpeedHundredths: 1410,
      lines: [{ type: "coal", loaded: 150_262, delivered: 150_262, lost: 0 }],
    });
    run = harness.app.services.cargo.runs.refreshDerived(GUILD_A, runId);
    expect(run.payout).toBe(579);
    const finding = harness.app.sqlite.prepare("SELECT status FROM cargo_findings WHERE run_id = ? AND rule_id = 'nav_assist'").get(runId) as { status: string } | undefined;
    expect(finding?.status).toBe("open");
  });
});
