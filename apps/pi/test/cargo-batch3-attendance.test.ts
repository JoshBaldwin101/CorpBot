import { afterEach, describe, expect, it } from "vitest";
import { writeAccess } from "../src/domains/cargo/access.js";
import type { MemberVoice, VoiceDirectory } from "../src/cargo/attendance-tracker.js";
import { wireCargoVoice } from "../src/bot/cargo.js";
import { withImmediate } from "../src/db/tx.js";
import { GUILD_A, USER_A, USER_B, primeWork, tempApp } from "./helpers.js";
import { createCargoHarness } from "./cargo-harness.js";

const STREAMER = "200000000000000007";
const WITNESS = "200000000000000008";
const OTHER = "200000000000000009";
const OWNER_B = "200000000000000010";
const MIN = 60_000;
const apps: ReturnType<typeof tempApp>[] = [];
const harnesses: Awaited<ReturnType<typeof createCargoHarness>>[] = [];

afterEach(async () => {
  for (const app of apps.splice(0)) app.close();
  for (const harness of harnesses.splice(0)) await harness.close();
});

type VoiceRow = { channelId: string | null; channelName?: string | null; streaming: boolean; bot?: boolean; fail?: boolean };

function directory(state: Record<string, VoiceRow>, afk = "afk"): VoiceDirectory {
  return {
    member(_guild, userId) {
      const row = state[userId];
      if (row?.fail) return null;
      if (!row) return { channelId: null, channelName: null, streaming: false, bot: false };
      return {
        channelId: row.channelId,
        channelName: row.channelName ?? (row.channelId ? row.channelId : null),
        streaming: row.streaming,
        bot: row.bot === true,
      };
    },
    channelMembers(_guild, channelId) {
      return Object.entries(state)
        .filter(([, row]) => row.channelId === channelId && row.fail !== true)
        .map(([userId, row]) => ({ userId, bot: row.bot === true }));
    },
    afkChannelId() {
      return afk;
    },
  };
}

const owner = { userId: USER_B, username: "Bea", capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: false } };
const otherOwner = { userId: OWNER_B, username: "Oli", capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: false } };

function setup(
  state: Record<string, VoiceRow>,
  clock: { now: Date },
  options: { directory?: VoiceDirectory | null; listed?: string[] } = {},
) {
  const app = tempApp({ clock: () => clock.now, cargo: { directory: options.directory === undefined ? directory(state) : options.directory } });
  apps.push(app);
  primeWork(app.services, GUILD_A, 10);
  withImmediate(app.sqlite, () => {
    app.services.universe.ensurePersonUnlocked(GUILD_A, USER_B, "Bea");
    app.services.universe.ensurePersonUnlocked(GUILD_A, STREAMER, "Sam");
    app.services.universe.ensurePersonUnlocked(GUILD_A, WITNESS, "Wit");
    app.services.universe.ensurePersonUnlocked(GUILD_A, OTHER, "Oth");
    app.services.universe.ensurePersonUnlocked(GUILD_A, OWNER_B, "Oli");
  });
  writeAccess(app.sqlite, { mode: "pilot", guildIds: [GUILD_A] });
  const settings = app.services.cargo.settings.get(GUILD_A);
  app.services.cargo.settings.update(GUILD_A, USER_A, settings.revision, {
    enabled: true,
    reviewerRoleId: "300000000000000001",
    ...(options.listed ? { voiceChannelMode: "listed" as const, voiceChannelIds: options.listed } : {}),
  });
  const from = app.services.cargo.settings.addPort(GUILD_A, "Oconomowoc", "OCO");
  const to = app.services.cargo.settings.addPort(GUILD_A, "Milwaukee", "MKE");
  return { app, from, to };
}

function start(
  app: ReturnType<typeof tempApp>,
  from: { id: string },
  to: { id: string },
  extra: Record<string, unknown> = {},
  actor = owner,
) {
  return app.services.cargo.runs.start(GUILD_A, actor, {
    requestId: `start-${Math.random().toString(16).slice(2, 10)}`,
    vesselName: "Kestrel",
    propulsion: "steam",
    registrationStatus: "registered",
    fromPortId: from.id,
    toPortId: to.id,
    cargo: ["coal"],
    ...extra,
  });
}

function advance(clock: { now: Date }, ms: number) {
  clock.now = new Date(clock.now.getTime() + ms);
}

function voice(state: Record<string, VoiceRow>, userId: string, next: VoiceRow): MemberVoice {
  state[userId] = next;
  return {
    channelId: next.channelId,
    channelName: next.channelName ?? next.channelId,
    streaming: next.streaming,
    bot: next.bot === true,
  };
}

type Totals = {
  activeMs: number;
  voicePresentMs: number;
  voiceAbsentMs: number;
  voiceUnknownMs: number;
  streamPresentMs: number;
  streamAbsentMs: number;
  streamUnknownMs: number;
};

function expectExact(actual: Totals, expected: Totals) {
  expect(actual.voicePresentMs).toBe(expected.voicePresentMs);
  expect(actual.voiceAbsentMs).toBe(expected.voiceAbsentMs);
  expect(actual.voiceUnknownMs).toBe(expected.voiceUnknownMs);
  expect(actual.streamPresentMs).toBe(expected.streamPresentMs);
  expect(actual.streamAbsentMs).toBe(expected.streamAbsentMs);
  expect(actual.streamUnknownMs).toBe(expected.streamUnknownMs);
  expect(actual.voicePresentMs + actual.voiceAbsentMs + actual.voiceUnknownMs).toBe(expected.activeMs);
  expect(actual.streamPresentMs + actual.streamAbsentMs + actual.streamUnknownMs).toBe(expected.activeMs);
  expect(actual.activeMs).toBe(expected.activeMs);
}

function assertCoverage(app: ReturnType<typeof tempApp>, runId: string, ownerId: string, streamerId: string, activeMs: number, at: string) {
  const rows = app.services.cargo.attendance.intervals(GUILD_A, runId);
  for (const [kind, userId] of [
    ["voice", ownerId],
    ["stream", streamerId],
  ] as const) {
    const slice = rows
      .filter((row) => row.kind === kind && row.user_id === userId)
      .map((row) => ({
        start: Date.parse(row.started_at),
        end: Date.parse(row.ended_at ?? at),
      }))
      .sort((left, right) => left.start - right.start);
    expect(slice.length).toBeGreaterThan(0);
    let covered = 0;
    for (let index = 0; index < slice.length; index += 1) {
      const row = slice[index]!;
      expect(row.end).toBeGreaterThanOrEqual(row.start);
      covered += row.end - row.start;
      if (index > 0) expect(row.start).toBe(slice[index - 1]!.end);
    }
    expect(covered).toBe(activeMs);
  }
}

function totals(app: ReturnType<typeof tempApp>, runId: string, clock: { now: Date }) {
  return app.services.cargo.attendance.totals(GUILD_A, runId, clock.now.toISOString());
}

describe("batch 3 simulated attendance", () => {
  it("records a clean 45-minute voyage with continuous voice and streaming", async () => {
    const clock = { now: new Date("2026-12-28T12:00:00.000Z") };
    const state = { [USER_B]: { channelId: "voice-1", streaming: true } };
    const { app, from, to } = setup(state, clock);
    const started = start(app, from, to);
    await app.services.cargo.tracker.begin(GUILD_A, started.run.id);
    advance(clock, 45 * MIN);
    app.services.cargo.runs.finish(GUILD_A, started.run.id, owner, "finish-45", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    const value = totals(app, started.run.id, clock);
    expectExact(value, {
      activeMs: 45 * MIN,
      voicePresentMs: 45 * MIN,
      voiceAbsentMs: 0,
      voiceUnknownMs: 0,
      streamPresentMs: 45 * MIN,
      streamAbsentMs: 0,
      streamUnknownMs: 0,
    });
    assertCoverage(app, started.run.id, USER_B, USER_B, 45 * MIN, clock.now.toISOString());
  });

  it("snapshots a player who is already connected and streaming at departure", async () => {
    const clock = { now: new Date("2026-12-28T12:00:00.000Z") };
    const state = { [USER_B]: { channelId: "voice-1", streaming: true } };
    const { app, from, to } = setup(state, clock);
    const started = start(app, from, to);
    await app.services.cargo.tracker.begin(GUILD_A, started.run.id);
    const live = app.services.cargo.tracker.liveStatus(GUILD_A, started.run.id);
    expect(live.voice).toBe("present");
    expect(live.stream).toBe("present");
    advance(clock, 5 * MIN);
    expectExact(totals(app, started.run.id, clock), {
      activeMs: 5 * MIN,
      voicePresentMs: 5 * MIN,
      voiceAbsentMs: 0,
      voiceUnknownMs: 0,
      streamPresentMs: 5 * MIN,
      streamAbsentMs: 0,
      streamUnknownMs: 0,
    });
  });

  it("records absence until the owner joins voice after departure", async () => {
    const clock = { now: new Date("2026-12-28T12:00:00.000Z") };
    const state: Record<string, VoiceRow> = { [USER_B]: { channelId: null, streaming: false } };
    const { app, from, to } = setup(state, clock);
    const started = start(app, from, to);
    await app.services.cargo.tracker.begin(GUILD_A, started.run.id);
    advance(clock, 8 * MIN);
    await app.services.cargo.tracker.voiceUpdate(GUILD_A, USER_B, voice(state, USER_B, { channelId: "voice-1", streaming: true }));
    advance(clock, 7 * MIN);
    expectExact(totals(app, started.run.id, clock), {
      activeMs: 15 * MIN,
      voicePresentMs: 7 * MIN,
      voiceAbsentMs: 8 * MIN,
      voiceUnknownMs: 0,
      streamPresentMs: 7 * MIN,
      streamAbsentMs: 8 * MIN,
      streamUnknownMs: 0,
    });
  });

  it("records each leave and rejoin without overlapping voice intervals", async () => {
    const clock = { now: new Date("2026-12-28T12:00:00.000Z") };
    const state: Record<string, VoiceRow> = { [USER_B]: { channelId: "voice-1", streaming: true } };
    const { app, from, to } = setup(state, clock);
    const started = start(app, from, to);
    await app.services.cargo.tracker.begin(GUILD_A, started.run.id);
    advance(clock, 4 * MIN);
    await app.services.cargo.tracker.voiceUpdate(GUILD_A, USER_B, voice(state, USER_B, { channelId: null, streaming: false }));
    advance(clock, 3 * MIN);
    await app.services.cargo.tracker.voiceUpdate(GUILD_A, USER_B, voice(state, USER_B, { channelId: "voice-1", streaming: true }));
    advance(clock, 5 * MIN);
    await app.services.cargo.tracker.voiceUpdate(GUILD_A, USER_B, voice(state, USER_B, { channelId: null, streaming: false }));
    advance(clock, 2 * MIN);
    await app.services.cargo.tracker.voiceUpdate(GUILD_A, USER_B, voice(state, USER_B, { channelId: "voice-1", streaming: true }));
    advance(clock, 6 * MIN);
    expectExact(totals(app, started.run.id, clock), {
      activeMs: 20 * MIN,
      voicePresentMs: 15 * MIN,
      voiceAbsentMs: 5 * MIN,
      voiceUnknownMs: 0,
      streamPresentMs: 15 * MIN,
      streamAbsentMs: 5 * MIN,
      streamUnknownMs: 0,
    });
    assertCoverage(app, started.run.id, USER_B, USER_B, 20 * MIN, clock.now.toISOString());
  });

  it("tracks streaming independently when Go Live stops and restarts", async () => {
    const clock = { now: new Date("2026-12-28T12:00:00.000Z") };
    const state: Record<string, VoiceRow> = { [USER_B]: { channelId: "voice-1", streaming: true } };
    const { app, from, to } = setup(state, clock);
    const started = start(app, from, to);
    await app.services.cargo.tracker.begin(GUILD_A, started.run.id);
    advance(clock, 10 * MIN);
    await app.services.cargo.tracker.voiceUpdate(GUILD_A, USER_B, voice(state, USER_B, { channelId: "voice-1", streaming: false }));
    advance(clock, 4 * MIN);
    await app.services.cargo.tracker.voiceUpdate(GUILD_A, USER_B, voice(state, USER_B, { channelId: "voice-1", streaming: true }));
    advance(clock, 6 * MIN);
    expectExact(totals(app, started.run.id, clock), {
      activeMs: 20 * MIN,
      voicePresentMs: 20 * MIN,
      voiceAbsentMs: 0,
      voiceUnknownMs: 0,
      streamPresentMs: 16 * MIN,
      streamAbsentMs: 4 * MIN,
      streamUnknownMs: 0,
    });
  });

  it("keeps voice and stream continuous across allowed channels and treats AFK as absence", async () => {
    const clock = { now: new Date("2026-12-28T12:00:00.000Z") };
    const state: Record<string, VoiceRow> = { [USER_B]: { channelId: "voice-1", streaming: true } };
    const { app, from, to } = setup(state, clock, { listed: ["voice-1", "voice-2"] });
    const started = start(app, from, to);
    await app.services.cargo.tracker.begin(GUILD_A, started.run.id);
    advance(clock, 5 * MIN);
    await app.services.cargo.tracker.voiceUpdate(GUILD_A, USER_B, voice(state, USER_B, { channelId: "voice-2", streaming: true }));
    advance(clock, 5 * MIN);
    await app.services.cargo.tracker.voiceUpdate(GUILD_A, USER_B, voice(state, USER_B, { channelId: "afk", streaming: false }));
    advance(clock, 3 * MIN);
    await app.services.cargo.tracker.voiceUpdate(GUILD_A, USER_B, voice(state, USER_B, { channelId: "disallowed", streaming: true }));
    advance(clock, 2 * MIN);
    await app.services.cargo.tracker.voiceUpdate(GUILD_A, USER_B, voice(state, USER_B, { channelId: "voice-1", streaming: true }));
    advance(clock, 5 * MIN);
    expectExact(totals(app, started.run.id, clock), {
      activeMs: 20 * MIN,
      voicePresentMs: 15 * MIN,
      voiceAbsentMs: 5 * MIN,
      voiceUnknownMs: 0,
      streamPresentMs: 15 * MIN,
      streamAbsentMs: 5 * MIN,
      streamUnknownMs: 0,
    });
  });

  it("counts only the designated streamer when another person streams throughout", async () => {
    const clock = { now: new Date("2026-12-28T12:00:00.000Z") };
    const state: Record<string, VoiceRow> = {
      [USER_B]: { channelId: "voice-1", streaming: false },
      [STREAMER]: { channelId: "voice-1", streaming: true },
    };
    const { app, from, to } = setup(state, clock);
    const started = start(app, from, to, { streamerUserId: USER_B });
    await app.services.cargo.tracker.begin(GUILD_A, started.run.id);
    advance(clock, 12 * MIN);
    expectExact(totals(app, started.run.id, clock), {
      activeMs: 12 * MIN,
      voicePresentMs: 12 * MIN,
      voiceAbsentMs: 0,
      voiceUnknownMs: 0,
      streamPresentMs: 0,
      streamAbsentMs: 12 * MIN,
      streamUnknownMs: 0,
    });
  });

  it("closes only the previous stream interval when the designated streamer changes", async () => {
    const clock = { now: new Date("2026-12-28T12:00:00.000Z") };
    const state: Record<string, VoiceRow> = {
      [USER_B]: { channelId: "voice-1", streaming: true },
      [STREAMER]: { channelId: "voice-1", streaming: true },
      [WITNESS]: { channelId: "voice-1", streaming: false },
    };
    const { app, from, to } = setup(state, clock);
    const started = start(app, from, to);
    await app.services.cargo.tracker.begin(GUILD_A, started.run.id);
    advance(clock, 10 * MIN);
    app.services.cargo.runs.setStreamer(GUILD_A, started.run.id, owner, app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version, STREAMER, null);
    await app.services.cargo.tracker.streamerChanged(GUILD_A, started.run.id, USER_B);
    const openVoice = app.services.cargo.attendance.intervals(GUILD_A, started.run.id).filter((row) => row.kind === "voice" && row.ended_at === null);
    const openWitness = app.services.cargo.attendance.intervals(GUILD_A, started.run.id).filter((row) => row.kind === "witness" && row.ended_at === null);
    expect(openVoice).toHaveLength(1);
    expect(openVoice[0]?.user_id).toBe(USER_B);
    expect(openWitness.map((row) => row.user_id).sort()).toEqual([STREAMER, WITNESS].sort());
    advance(clock, 10 * MIN);
    expectExact(totals(app, started.run.id, clock), {
      activeMs: 20 * MIN,
      voicePresentMs: 20 * MIN,
      voiceAbsentMs: 0,
      voiceUnknownMs: 0,
      streamPresentMs: 20 * MIN,
      streamAbsentMs: 0,
      streamUnknownMs: 0,
    });
    const voiceRows = app.services.cargo.attendance
      .intervals(GUILD_A, started.run.id)
      .filter((row) => row.kind === "voice" && row.user_id === USER_B)
      .map((row) => ({ start: Date.parse(row.started_at), end: Date.parse(row.ended_at ?? clock.now.toISOString()) }))
      .sort((left, right) => left.start - right.start);
    expect(voiceRows.reduce((sum, row) => sum + (row.end - row.start), 0)).toBe(20 * MIN);
    for (let index = 1; index < voiceRows.length; index += 1) expect(voiceRows[index]!.start).toBe(voiceRows[index - 1]!.end);
  });

  it("recalculates witnesses when people join, leave and change channels", async () => {
    const clock = { now: new Date("2026-12-28T12:00:00.000Z") };
    const state: Record<string, VoiceRow> = {
      [USER_B]: { channelId: "voice-1", streaming: true },
      [WITNESS]: { channelId: "voice-1", streaming: false },
    };
    const { app, from, to } = setup(state, clock);
    const started = start(app, from, to);
    await app.services.cargo.tracker.begin(GUILD_A, started.run.id);
    expect(app.services.cargo.tracker.liveStatus(GUILD_A, started.run.id).witnesses).toBe(1);
    advance(clock, 4 * MIN);
    await app.services.cargo.tracker.voiceUpdate(GUILD_A, OTHER, voice(state, OTHER, { channelId: "voice-1", streaming: false }));
    expect(app.services.cargo.tracker.liveStatus(GUILD_A, started.run.id).witnesses).toBe(2);
    advance(clock, 3 * MIN);
    await app.services.cargo.tracker.voiceUpdate(GUILD_A, WITNESS, voice(state, WITNESS, { channelId: "voice-2", streaming: false }));
    expect(app.services.cargo.tracker.liveStatus(GUILD_A, started.run.id).witnesses).toBe(1);
    advance(clock, 3 * MIN);
    await app.services.cargo.tracker.voiceUpdate(GUILD_A, USER_B, voice(state, USER_B, { channelId: "afk", streaming: false }));
    expect(app.services.cargo.tracker.liveStatus(GUILD_A, started.run.id).witnesses).toBe(0);
    const afkWitnesses = app.services.cargo.attendance
      .intervals(GUILD_A, started.run.id)
      .filter((row) => row.kind === "witness" && row.ended_at === null);
    expect(afkWitnesses).toHaveLength(0);
  });

  it("does not count witnesses in AFK or a disallowed owner channel", async () => {
    const clock = { now: new Date("2026-12-28T12:00:00.000Z") };
    const state: Record<string, VoiceRow> = {
      [USER_B]: { channelId: "afk", streaming: false },
      [WITNESS]: { channelId: "afk", streaming: false },
    };
    const { app, from, to } = setup(state, clock, { listed: ["voice-1"] });
    const started = start(app, from, to);
    await app.services.cargo.tracker.begin(GUILD_A, started.run.id);
    expect(app.services.cargo.tracker.liveStatus(GUILD_A, started.run.id).witnesses).toBe(0);
    expect(app.services.cargo.tracker.liveStatus(GUILD_A, started.run.id).voice).toBe("absent");
  });

  it("excludes paused time and takes a fresh witness snapshot on resume", async () => {
    const clock = { now: new Date("2026-12-28T12:00:00.000Z") };
    const state: Record<string, VoiceRow> = {
      [USER_B]: { channelId: "voice-1", streaming: true },
      [WITNESS]: { channelId: "voice-1", streaming: false },
    };
    const { app, from, to } = setup(state, clock);
    const started = start(app, from, to);
    await app.services.cargo.tracker.begin(GUILD_A, started.run.id);
    advance(clock, 10 * MIN);
    app.services.cargo.runs.pause(GUILD_A, started.run.id, owner, "pause-2h", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    advance(clock, 120 * MIN);
    expectExact(totals(app, started.run.id, clock), {
      activeMs: 10 * MIN,
      voicePresentMs: 10 * MIN,
      voiceAbsentMs: 0,
      voiceUnknownMs: 0,
      streamPresentMs: 10 * MIN,
      streamAbsentMs: 0,
      streamUnknownMs: 0,
    });
    state[WITNESS] = { channelId: null, streaming: false };
    state[OTHER] = { channelId: "voice-1", streaming: false };
    app.services.cargo.runs.resume(GUILD_A, started.run.id, owner, "resume-2h", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    await app.services.cargo.tracker.resume(GUILD_A, started.run.id);
    const witnesses = app.services.cargo.attendance.intervals(GUILD_A, started.run.id).filter((row) => row.kind === "witness" && row.ended_at === null);
    expect(witnesses.map((row) => row.user_id)).toEqual([OTHER]);
    advance(clock, 10 * MIN);
    expectExact(totals(app, started.run.id, clock), {
      activeMs: 20 * MIN,
      voicePresentMs: 20 * MIN,
      voiceAbsentMs: 0,
      voiceUnknownMs: 0,
      streamPresentMs: 20 * MIN,
      streamAbsentMs: 0,
      streamUnknownMs: 0,
    });
  });

  it("keeps observed attendance when Discord resumes with no replayed events", async () => {
    const clock = { now: new Date("2026-12-28T12:00:00.000Z") };
    const state = { [USER_B]: { channelId: "voice-1", streaming: true } };
    const { app, from, to } = setup(state, clock);
    const started = start(app, from, to);
    await app.services.cargo.tracker.begin(GUILD_A, started.run.id);
    advance(clock, 5 * MIN);
    app.services.cargo.tracker.disconnect();
    advance(clock, 1 * MIN);
    await app.services.cargo.tracker.resumeConnection([GUILD_A]);
    expectExact(totals(app, started.run.id, clock), {
      activeMs: 6 * MIN,
      voicePresentMs: 6 * MIN,
      voiceAbsentMs: 0,
      voiceUnknownMs: 0,
      streamPresentMs: 6 * MIN,
      streamAbsentMs: 0,
      streamUnknownMs: 0,
    });
  });

  it("marks the disconnect gap unknown when voice events are replayed and does not overlap intervals", async () => {
    const clock = { now: new Date("2026-12-28T12:00:00.000Z") };
    const state: Record<string, VoiceRow> = { [USER_B]: { channelId: "voice-1", streaming: true } };
    const { app, from, to } = setup(state, clock);
    const started = start(app, from, to);
    await app.services.cargo.tracker.begin(GUILD_A, started.run.id);
    advance(clock, 10 * MIN);
    app.services.cargo.tracker.disconnect();
    advance(clock, 2 * MIN);
    await app.services.cargo.tracker.voiceUpdate(GUILD_A, USER_B, voice(state, USER_B, { channelId: "voice-1", streaming: false }));
    advance(clock, 3 * MIN);
    await app.services.cargo.tracker.resumeConnection([GUILD_A]);
    expectExact(totals(app, started.run.id, clock), {
      activeMs: 15 * MIN,
      voicePresentMs: 10 * MIN,
      voiceAbsentMs: 0,
      voiceUnknownMs: 5 * MIN,
      streamPresentMs: 10 * MIN,
      streamAbsentMs: 0,
      streamUnknownMs: 5 * MIN,
    });
    assertCoverage(app, started.run.id, USER_B, USER_B, 15 * MIN, clock.now.toISOString());
    advance(clock, 5 * MIN);
    expectExact(totals(app, started.run.id, clock), {
      activeMs: 20 * MIN,
      voicePresentMs: 15 * MIN,
      voiceAbsentMs: 0,
      voiceUnknownMs: 5 * MIN,
      streamPresentMs: 10 * MIN,
      streamAbsentMs: 5 * MIN,
      streamUnknownMs: 5 * MIN,
    });
  });

  it("marks unknown time from the last heartbeat after a fresh Discord connection", async () => {
    const clock = { now: new Date("2026-12-28T12:00:00.000Z") };
    const state = { [USER_B]: { channelId: "voice-1", streaming: true } };
    const { app, from, to } = setup(state, clock);
    const started = start(app, from, to);
    await app.services.cargo.tracker.begin(GUILD_A, started.run.id);
    advance(clock, 10 * MIN);
    app.services.cargo.tracker.heartbeat();
    app.services.cargo.tracker.disconnect();
    advance(clock, 4 * MIN);
    await app.services.cargo.tracker.restart([GUILD_A]);
    expectExact(totals(app, started.run.id, clock), {
      activeMs: 14 * MIN,
      voicePresentMs: 10 * MIN,
      voiceAbsentMs: 0,
      voiceUnknownMs: 4 * MIN,
      streamPresentMs: 10 * MIN,
      streamAbsentMs: 0,
      streamUnknownMs: 4 * MIN,
    });
  });

  it("marks unknown time from the last heartbeat after a Pi process restart", async () => {
    const clock = { now: new Date("2026-12-28T12:00:00.000Z") };
    const state = { [USER_B]: { channelId: "voice-1", streaming: true } };
    const { app, from, to } = setup(state, clock);
    const started = start(app, from, to);
    await app.services.cargo.tracker.begin(GUILD_A, started.run.id);
    app.services.cargo.tracker.heartbeat();
    advance(clock, 10 * MIN);
    app.services.cargo.tracker.heartbeat();
    advance(clock, 90_000);
    await app.services.cargo.tracker.restart([GUILD_A]);
    expectExact(totals(app, started.run.id, clock), {
      activeMs: 10 * MIN + 90_000,
      voicePresentMs: 10 * MIN,
      voiceAbsentMs: 0,
      voiceUnknownMs: 90_000,
      streamPresentMs: 10 * MIN,
      streamAbsentMs: 0,
      streamUnknownMs: 90_000,
    });
  });

  it("records external stream time as unknown until a reviewer verifies it", async () => {
    const clock = { now: new Date("2026-12-28T12:00:00.000Z") };
    const state = { [USER_B]: { channelId: "voice-1", streaming: false } };
    const { app, from, to } = setup(state, clock);
    const started = start(app, from, to, { streamLink: "https://example.test/live" });
    await app.services.cargo.tracker.begin(GUILD_A, started.run.id);
    advance(clock, 9 * MIN);
    expectExact(totals(app, started.run.id, clock), {
      activeMs: 9 * MIN,
      voicePresentMs: 9 * MIN,
      voiceAbsentMs: 0,
      voiceUnknownMs: 0,
      streamPresentMs: 0,
      streamAbsentMs: 0,
      streamUnknownMs: 9 * MIN,
    });
    expect(app.services.cargo.attendance.summary(GUILD_A, started.run.id, clock.now.toISOString()).verificationRequired).toBe(true);
  });

  it("closes attendance on finish, cancel and loss", async () => {
    const clock = { now: new Date("2026-12-28T12:00:00.000Z") };
    const state = { [USER_B]: { channelId: "voice-1", streaming: true }, [OWNER_B]: { channelId: "voice-1", streaming: true } };
    const { app, from, to } = setup(state, clock);
    const finished = start(app, from, to);
    await app.services.cargo.tracker.begin(GUILD_A, finished.run.id);
    const cancelled = start(app, from, to, { requestId: "start-cancel-b3" }, otherOwner);
    await app.services.cargo.tracker.begin(GUILD_A, cancelled.run.id);
    advance(clock, 6 * MIN);
    app.services.cargo.runs.finish(GUILD_A, finished.run.id, owner, "finish-b3", app.services.cargo.runs.load(GUILD_A, finished.run.id).edit_version);
    app.services.cargo.runs.cancel(
      GUILD_A,
      cancelled.run.id,
      otherOwner,
      "cancel-b3",
      app.services.cargo.runs.load(GUILD_A, cancelled.run.id).edit_version,
      "Changed plans",
      "The ship never left port and no cargo was lost.",
    );
    const lost = start(app, from, to, { requestId: "start-loss-b3" });
    await app.services.cargo.tracker.begin(GUILD_A, lost.run.id);
    advance(clock, 4 * MIN);
    app.services.cargo.runs.reportLoss(
      GUILD_A,
      lost.run.id,
      owner,
      "loss-b3",
      app.services.cargo.runs.load(GUILD_A, lost.run.id).edit_version,
      "sunk",
      undefined,
      "Hit a rock",
    );
    expect(app.services.cargo.attendance.intervals(GUILD_A, finished.run.id).every((row) => row.ended_at !== null)).toBe(true);
    expect(app.services.cargo.attendance.intervals(GUILD_A, cancelled.run.id).every((row) => row.ended_at !== null)).toBe(true);
    expect(app.services.cargo.attendance.intervals(GUILD_A, lost.run.id).every((row) => row.ended_at !== null)).toBe(true);
    expectExact(totals(app, finished.run.id, clock), {
      activeMs: 6 * MIN,
      voicePresentMs: 6 * MIN,
      voiceAbsentMs: 0,
      voiceUnknownMs: 0,
      streamPresentMs: 6 * MIN,
      streamAbsentMs: 0,
      streamUnknownMs: 0,
    });
    expectExact(totals(app, lost.run.id, clock), {
      activeMs: 4 * MIN,
      voicePresentMs: 4 * MIN,
      voiceAbsentMs: 0,
      voiceUnknownMs: 0,
      streamPresentMs: 4 * MIN,
      streamAbsentMs: 0,
      streamUnknownMs: 0,
    });
  });

  it("tracks overlapping participants on simultaneous voyages independently", async () => {
    const clock = { now: new Date("2026-12-28T12:00:00.000Z") };
    const state: Record<string, VoiceRow> = {
      [USER_B]: { channelId: "voice-1", streaming: true },
      [OWNER_B]: { channelId: "voice-2", streaming: true },
      [WITNESS]: { channelId: "voice-1", streaming: false },
    };
    const { app, from, to } = setup(state, clock);
    const first = start(app, from, to);
    await app.services.cargo.tracker.begin(GUILD_A, first.run.id);
    const second = start(app, from, to, { requestId: "start-second-b3" }, otherOwner);
    await app.services.cargo.tracker.begin(GUILD_A, second.run.id);
    advance(clock, 5 * MIN);
    await app.services.cargo.tracker.voiceUpdate(GUILD_A, WITNESS, voice(state, WITNESS, { channelId: "voice-2", streaming: false }));
    advance(clock, 5 * MIN);
    expectExact(totals(app, first.run.id, clock), {
      activeMs: 10 * MIN,
      voicePresentMs: 10 * MIN,
      voiceAbsentMs: 0,
      voiceUnknownMs: 0,
      streamPresentMs: 10 * MIN,
      streamAbsentMs: 0,
      streamUnknownMs: 0,
    });
    expectExact(totals(app, second.run.id, clock), {
      activeMs: 10 * MIN,
      voicePresentMs: 10 * MIN,
      voiceAbsentMs: 0,
      voiceUnknownMs: 0,
      streamPresentMs: 10 * MIN,
      streamAbsentMs: 0,
      streamUnknownMs: 0,
    });
    const firstWitness = app.services.cargo.attendance.intervals(GUILD_A, first.run.id).filter((row) => row.kind === "witness" && row.user_id === WITNESS);
    const secondWitness = app.services.cargo.attendance.intervals(GUILD_A, second.run.id).filter((row) => row.kind === "witness" && row.user_id === WITNESS);
    expect(firstWitness.some((row) => row.ended_at !== null)).toBe(true);
    expect(secondWitness.some((row) => row.ended_at === null)).toBe(true);
  });

  it("records unknown rather than absence when Discord lookup fails", async () => {
    const clock = { now: new Date("2026-12-28T12:00:00.000Z") };
    const state: Record<string, VoiceRow> = { [USER_B]: { channelId: "voice-1", streaming: true, fail: true } };
    const { app, from, to } = setup(state, clock);
    const started = start(app, from, to);
    await app.services.cargo.tracker.begin(GUILD_A, started.run.id);
    advance(clock, 3 * MIN);
    expectExact(totals(app, started.run.id, clock), {
      activeMs: 3 * MIN,
      voicePresentMs: 0,
      voiceAbsentMs: 0,
      voiceUnknownMs: 3 * MIN,
      streamPresentMs: 0,
      streamAbsentMs: 0,
      streamUnknownMs: 3 * MIN,
    });
  });

  it("records unknown while the voice directory is unavailable at startup", async () => {
    const clock = { now: new Date("2026-12-28T12:00:00.000Z") };
    const state = { [USER_B]: { channelId: "voice-1", streaming: true } };
    const { app, from, to } = setup(state, clock, { directory: null });
    const started = start(app, from, to);
    await app.services.cargo.tracker.begin(GUILD_A, started.run.id);
    advance(clock, 2 * MIN);
    expectExact(totals(app, started.run.id, clock), {
      activeMs: 2 * MIN,
      voicePresentMs: 0,
      voiceAbsentMs: 0,
      voiceUnknownMs: 2 * MIN,
      streamPresentMs: 0,
      streamAbsentMs: 0,
      streamUnknownMs: 2 * MIN,
    });
    app.services.cargo.tracker.setDirectory(directory(state));
    await app.services.cargo.tracker.snapshot(GUILD_A, started.run.id);
    advance(clock, 4 * MIN);
    expectExact(totals(app, started.run.id, clock), {
      activeMs: 6 * MIN,
      voicePresentMs: 4 * MIN,
      voiceAbsentMs: 0,
      voiceUnknownMs: 2 * MIN,
      streamPresentMs: 4 * MIN,
      streamAbsentMs: 0,
      streamUnknownMs: 2 * MIN,
    });
  });

  it("does not open a second snapshot when Dashboard start already tracked the voyage", async () => {
    const clock = { now: new Date("2026-12-28T12:00:00.000Z") };
    const state = { [USER_B]: { channelId: "voice-1", streaming: true } };
    const harness = await createCargoHarness();
    harnesses.push(harness);
    harness.app.services.cargo.tracker.setDirectory(directory(state));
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
    const open = harness.app.services.cargo.attendance.intervals(GUILD_A, runId).filter((row) => row.ended_at === null && row.kind !== "witness");
    expect(open.filter((row) => row.kind === "voice")).toHaveLength(1);
    expect(open.filter((row) => row.kind === "stream")).toHaveLength(1);
    void clock;
  });

  it("does not take a second streamer snapshot from both the domain hook and the Dashboard route", async () => {
    const state: Record<string, VoiceRow> = {
      [USER_B]: { channelId: "voice-1", streaming: true },
      [STREAMER]: { channelId: "voice-1", streaming: true },
    };
    const harness = await createCargoHarness();
    harnesses.push(harness);
    harness.app.services.cargo.tracker.setDirectory(directory(state));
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
    const run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    const changed = await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/streamer`, {
      requestId: crypto.randomUUID(),
      expectedEditVersion: run.edit_version,
      streamerUserId: STREAMER,
    });
    expect(changed.status).toBe(200);
    const streamRows = harness.app.services.cargo.attendance.intervals(GUILD_A, runId).filter((row) => row.kind === "stream");
    const openStream = streamRows.filter((row) => row.ended_at === null);
    expect(openStream).toHaveLength(1);
    expect(openStream[0]?.user_id).toBe(STREAMER);
    const zero = streamRows.filter((row) => row.ended_at !== null && row.started_at === row.ended_at);
    expect(zero).toHaveLength(0);
  });

  it("keeps a 50 percent absence summary after private intervals are purged", async () => {
    const clock = { now: new Date("2026-12-28T12:00:00.000Z") };
    const state: Record<string, VoiceRow> = { [USER_B]: { channelId: "voice-1", streaming: true } };
    const { app, from, to } = setup(state, clock);
    const started = start(app, from, to);
    await app.services.cargo.tracker.begin(GUILD_A, started.run.id);
    advance(clock, 10 * MIN);
    await app.services.cargo.tracker.voiceUpdate(GUILD_A, USER_B, voice(state, USER_B, { channelId: null, streaming: false }));
    advance(clock, 10 * MIN);
    app.services.cargo.runs.finish(GUILD_A, started.run.id, owner, "finish-half", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    const before = app.services.cargo.runs.getForViewer(GUILD_A, started.run.id, { ...owner, capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: true } }, true);
    expect(before.view).toBe("player");
    const reviewer = app.services.cargo.runs.reviewerView(app.services.cargo.runs.load(GUILD_A, started.run.id));
    expect(reviewer.attendanceSummary).toContain("Voice absent 10m · 50%");
    app.services.cargo.attendance.purgeRun(GUILD_A, started.run.id);
    const after = app.services.cargo.runs.reviewerView(app.services.cargo.runs.load(GUILD_A, started.run.id));
    expect(after.attendanceSummary).toContain("Voice absent 10m · 50%");
    expect(after.attendanceSummary).not.toBe("Unknown");
  });

  it("hides witness identities, notes and reviewer details from the owner", async () => {
    const clock = { now: new Date("2026-12-28T12:00:00.000Z") };
    const state: Record<string, VoiceRow> = {
      [USER_B]: { channelId: "voice-1", streaming: true },
      [WITNESS]: { channelId: "voice-1", streaming: false },
    };
    const harness = await createCargoHarness();
    harnesses.push(harness);
    harness.app.services.cargo.tracker.setDirectory(directory(state));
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
    const player = await harness.call("player", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`);
    const encoded = JSON.stringify(player.body);
    expect(encoded).not.toContain(WITNESS);
    expect(encoded).not.toContain("internalNote");
    expect(encoded).not.toContain("attendanceSummary");
    const denied = await harness.call("player", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/attendance`);
    expect(denied.status).toBe(403);
    const reviewer = await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/attendance`);
    expect(reviewer.status).toBe(200);
    expect(JSON.stringify(reviewer.body)).toContain(WITNESS);
    void clock;
  });

  it("drives attendance from the real Discord voice handlers", async () => {
    const clock = { now: new Date("2026-12-28T12:00:00.000Z") };
    const state: Record<string, VoiceRow> = { [USER_B]: { channelId: "voice-1", streaming: true } };
    const { app, from, to } = setup(state, clock);
    const started = start(app, from, to);
    await app.services.cargo.tracker.begin(GUILD_A, started.run.id);
    const handlers = new Map<string, (...args: never[]) => void>();
    wireCargoVoice(
      {
        on(event: string, handler: (...args: never[]) => void) {
          handlers.set(event, handler);
        },
        guilds: { cache: new Map([[GUILD_A, { id: GUILD_A }]]) },
      } as never,
      app.services,
    );
    advance(clock, 5 * MIN);
    handlers.get("voiceStateUpdate")?.(
      {} as never,
      {
        guild: { id: GUILD_A },
        id: USER_B,
        channelId: null,
        channel: null,
        streaming: false,
        member: { user: { bot: false } },
      } as never,
    );
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    state[USER_B] = { channelId: null, streaming: false };
    advance(clock, 5 * MIN);
    expectExact(totals(app, started.run.id, clock), {
      activeMs: 10 * MIN,
      voicePresentMs: 5 * MIN,
      voiceAbsentMs: 5 * MIN,
      voiceUnknownMs: 0,
      streamPresentMs: 5 * MIN,
      streamAbsentMs: 5 * MIN,
      streamUnknownMs: 0,
    });
  });
});
