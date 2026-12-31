import { afterEach, describe, expect, it } from "vitest";
import { writeAccess } from "../src/domains/cargo/access.js";
import type { VoiceDirectory } from "../src/cargo/attendance-tracker.js";
import { withImmediate } from "../src/db/tx.js";
import { GUILD_A, USER_A, USER_B, primeWork, tempApp } from "./helpers.js";

const STREAMER = "200000000000000007";
const WITNESS = "200000000000000008";
const apps: ReturnType<typeof tempApp>[] = [];

afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

function directory(state: Record<string, { channelId: string | null; streaming: boolean; bot?: boolean }>): VoiceDirectory {
  return {
    member(_guild, userId) {
      const row = state[userId];
      if (!row) return { channelId: null, channelName: null, streaming: false, bot: false };
      return { channelId: row.channelId, channelName: row.channelId ? "Lounge" : null, streaming: row.streaming, bot: row.bot === true };
    },
    channelMembers(_guild, channelId) {
      return Object.entries(state)
        .filter(([, row]) => row.channelId === channelId)
        .map(([userId, row]) => ({ userId, bot: row.bot === true }));
    },
    afkChannelId() {
      return "afk";
    },
  };
}

function setup(state: Record<string, { channelId: string | null; streaming: boolean; bot?: boolean }>, clock: { now: Date }) {
  const app = tempApp({ clock: () => clock.now, cargo: { directory: directory(state) } });
  apps.push(app);
  primeWork(app.services, GUILD_A, 10);
  withImmediate(app.sqlite, () => {
    app.services.universe.ensurePersonUnlocked(GUILD_A, USER_B, "Bea");
    app.services.universe.ensurePersonUnlocked(GUILD_A, STREAMER, "Sam");
    app.services.universe.ensurePersonUnlocked(GUILD_A, WITNESS, "Wit");
  });
  writeAccess(app.sqlite, { mode: "pilot", guildIds: [GUILD_A] });
  const settings = app.services.cargo.settings.get(GUILD_A);
  app.services.cargo.settings.update(GUILD_A, USER_A, settings.revision, { enabled: true, reviewerRoleId: "300000000000000001" });
  const from = app.services.cargo.settings.addPort(GUILD_A, "Oconomowoc", "OCO");
  const to = app.services.cargo.settings.addPort(GUILD_A, "Milwaukee", "MKE");
  return { app, from, to };
}

const owner = { userId: USER_B, username: "Bea", capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: false } };

describe("cargo attendance", () => {
  it("snapshots Dashboard start, streamer changes, witnesses, pause and resume", async () => {
    const clock = { now: new Date("2026-12-28T12:00:00.000Z") };
    const state = {
      [USER_B]: { channelId: "voice-1", streaming: true },
      [STREAMER]: { channelId: "voice-1", streaming: false },
      [WITNESS]: { channelId: "voice-1", streaming: false },
    };
    const { app, from, to } = setup(state, clock);
    const started = app.services.cargo.runs.start(GUILD_A, owner, {
      requestId: "start-attend1",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: from.id,
      toPortId: to.id,
      cargo: ["coal"],
    });
    await app.services.cargo.tracker.begin(GUILD_A, started.run.id);
    clock.now = new Date("2026-12-28T12:10:00.000Z");
    let totals = app.services.cargo.attendance.totals(GUILD_A, started.run.id, clock.now.toISOString());
    expect(totals.voicePresentMs).toBe(10 * 60 * 1000);
    expect(totals.streamPresentMs).toBe(10 * 60 * 1000);
    expect(app.services.cargo.attendance.intervals(GUILD_A, started.run.id).some((row) => row.kind === "witness" && row.user_id === WITNESS)).toBe(true);

    app.services.cargo.runs.setStreamer(GUILD_A, started.run.id, owner, app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version, STREAMER, null);
    await app.services.cargo.tracker.streamerChanged(GUILD_A, started.run.id, USER_B);
    clock.now = new Date("2026-12-28T12:20:00.000Z");
    totals = app.services.cargo.attendance.totals(GUILD_A, started.run.id, clock.now.toISOString());
    expect(totals.activeMs).toBe(20 * 60 * 1000);
    expect(totals.streamAbsentMs).toBe(10 * 60 * 1000);

    app.services.cargo.runs.pause(GUILD_A, started.run.id, owner, "pause-attend", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    clock.now = new Date("2026-12-28T12:30:00.000Z");
    totals = app.services.cargo.attendance.totals(GUILD_A, started.run.id, clock.now.toISOString());
    expect(totals.activeMs).toBe(20 * 60 * 1000);

    app.services.cargo.runs.resume(GUILD_A, started.run.id, owner, "resume-attend", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    await app.services.cargo.tracker.resume(GUILD_A, started.run.id);
    const witnesses = app.services.cargo.attendance.intervals(GUILD_A, started.run.id).filter((row) => row.kind === "witness" && row.ended_at === null);
    expect(witnesses.map((row) => row.user_id).sort()).toEqual([STREAMER, WITNESS].sort());
  });

  it("records unknown time across restart and resume with replayed events", async () => {
    const clock = { now: new Date("2026-12-28T12:00:00.000Z") };
    const state = { [USER_B]: { channelId: "voice-1", streaming: true } };
    const { app, from, to } = setup(state, clock);
    const started = app.services.cargo.runs.start(GUILD_A, owner, {
      requestId: "start-attend2",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: from.id,
      toPortId: to.id,
      cargo: ["coal"],
    });
    await app.services.cargo.tracker.begin(GUILD_A, started.run.id);
    app.services.cargo.tracker.heartbeat();
    clock.now = new Date("2026-12-28T12:10:00.000Z");
    await app.services.cargo.tracker.restart([GUILD_A]);
    let totals = app.services.cargo.attendance.totals(GUILD_A, started.run.id, clock.now.toISOString());
    expect(totals.voiceUnknownMs).toBe(10 * 60 * 1000);
    expect(totals.voicePresentMs).toBe(0);
    expect(totals.streamUnknownMs).toBe(10 * 60 * 1000);

    app.services.cargo.tracker.disconnect();
    clock.now = new Date("2026-12-28T12:15:00.000Z");
    await app.services.cargo.tracker.voiceUpdate(GUILD_A, USER_B, { channelId: "voice-1", channelName: "Lounge", streaming: false, bot: false });
    await app.services.cargo.tracker.resumeConnection([GUILD_A]);
    totals = app.services.cargo.attendance.totals(GUILD_A, started.run.id, clock.now.toISOString());
    expect(totals.voiceUnknownMs).toBe(15 * 60 * 1000);
    expect(totals.voicePresentMs).toBe(0);
    expect(totals.streamUnknownMs).toBe(15 * 60 * 1000);
    expect(totals.streamPresentMs + totals.streamAbsentMs + totals.streamUnknownMs).toBe(15 * 60 * 1000);
    expect(totals.voicePresentMs + totals.voiceAbsentMs + totals.voiceUnknownMs).toBe(15 * 60 * 1000);
  });

  it("keeps observed state when resume has no replayed voice events", async () => {
    const clock = { now: new Date("2026-12-28T12:00:00.000Z") };
    const state = { [USER_B]: { channelId: "voice-1", streaming: true } };
    const { app, from, to } = setup(state, clock);
    const started = app.services.cargo.runs.start(GUILD_A, owner, {
      requestId: "start-attend3",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: from.id,
      toPortId: to.id,
      cargo: ["coal"],
    });
    await app.services.cargo.tracker.begin(GUILD_A, started.run.id);
    clock.now = new Date("2026-12-28T12:05:00.000Z");
    app.services.cargo.tracker.disconnect();
    clock.now = new Date("2026-12-28T12:06:00.000Z");
    await app.services.cargo.tracker.resumeConnection([GUILD_A]);
    const totals = app.services.cargo.attendance.totals(GUILD_A, started.run.id, clock.now.toISOString());
    expect(totals.voiceUnknownMs).toBe(0);
    expect(totals.voicePresentMs).toBe(6 * 60 * 1000);
  });

  it("treats AFK as absence and keeps voice continuous across allowed channels", async () => {
    const clock = { now: new Date("2026-12-28T12:00:00.000Z") };
    const state = { [USER_B]: { channelId: "voice-1", streaming: true } };
    const { app, from, to } = setup(state, clock);
    const started = app.services.cargo.runs.start(GUILD_A, owner, {
      requestId: "start-attend4",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: from.id,
      toPortId: to.id,
      cargo: ["coal"],
    });
    await app.services.cargo.tracker.begin(GUILD_A, started.run.id);
    clock.now = new Date("2026-12-28T12:05:00.000Z");
    state[USER_B] = { channelId: "voice-2", streaming: true };
    await app.services.cargo.tracker.voiceUpdate(GUILD_A, USER_B, { channelId: "voice-2", channelName: "Hold", streaming: true, bot: false });
    clock.now = new Date("2026-12-28T12:10:00.000Z");
    let totals = app.services.cargo.attendance.totals(GUILD_A, started.run.id, clock.now.toISOString());
    expect(totals.voicePresentMs).toBe(10 * 60 * 1000);
    state[USER_B] = { channelId: "afk", streaming: false };
    await app.services.cargo.tracker.voiceUpdate(GUILD_A, USER_B, { channelId: "afk", channelName: "AFK", streaming: false, bot: false });
    clock.now = new Date("2026-12-28T12:12:00.000Z");
    totals = app.services.cargo.attendance.totals(GUILD_A, started.run.id, clock.now.toISOString());
    expect(totals.voiceAbsentMs).toBe(2 * 60 * 1000);
  });
});

