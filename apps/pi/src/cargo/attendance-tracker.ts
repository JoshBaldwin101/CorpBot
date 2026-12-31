import type { AttendanceDomain } from "../domains/cargo/attendance.js";
import type { CargoRunsDomain } from "../domains/cargo/runs.js";
import type { CargoSettingsDomain } from "../domains/cargo/settings.js";

export type MemberVoice = {
  channelId: string | null;
  channelName: string | null;
  streaming: boolean;
  bot: boolean;
};

export type VoiceDirectory = {
  member(guildId: string, userId: string): Promise<MemberVoice | null> | MemberVoice | null;
  channelMembers(guildId: string, channelId: string): Promise<{ userId: string; bot: boolean }[]> | { userId: string; bot: boolean }[];
  afkChannelId(guildId: string): Promise<string | null> | string | null;
};

type Observed = {
  status: "present" | "absent" | "unknown";
  channelId: string | null;
  channelName: string | null;
};

export function createAttendanceTracker(
  runs: CargoRunsDomain,
  settings: CargoSettingsDomain,
  attendance: AttendanceDomain,
  clock: () => Date,
  initialDirectory: VoiceDirectory | null,
) {
  let directory = initialDirectory;
  let connected = true;
  let disconnectedAt: string | null = null;
  const replayed = new Set<string>();
  const queues = new Map<string, Promise<void>>();

  function enqueue(runId: string, work: () => Promise<void>): Promise<void> {
    const previous = queues.get(runId) ?? Promise.resolve();
    const next = previous.then(work, work);
    queues.set(
      runId,
      next.then(
        () => undefined,
        () => undefined,
      ),
    );
    return next;
  }

  function now(): string {
    return clock().toISOString();
  }

  function allowed(guildId: string, channelId: string | null, afkChannelId: string | null): boolean {
    if (!channelId || channelId === afkChannelId) return false;
    const current = settings.get(guildId);
    if (current.voiceChannelMode === "listed") return current.voiceChannelIds.includes(channelId);
    return true;
  }

  async function lookup(guildId: string, userId: string): Promise<MemberVoice | null | undefined> {
    if (!directory) return undefined;
    return directory.member(guildId, userId);
  }

  function observeVoice(guildId: string, member: MemberVoice | null | undefined, afk: string | null): Observed {
    if (member === undefined || member === null) return { status: "unknown", channelId: null, channelName: null };
    const present = allowed(guildId, member.channelId, afk);
    return {
      status: present ? "present" : "absent",
      channelId: member.channelId,
      channelName: member.channelName,
    };
  }

  function observeStream(
    guildId: string,
    member: MemberVoice | null | undefined,
    afk: string | null,
    streamLink: string | null | undefined,
  ): Observed {
    if (streamLink) {
      return {
        status: "unknown",
        channelId: member && member !== null ? member.channelId : null,
        channelName: member && member !== null ? member.channelName : null,
      };
    }
    if (member === undefined || member === null) return { status: "unknown", channelId: null, channelName: null };
    const present = allowed(guildId, member.channelId, afk);
    return {
      status: member.streaming && present ? "present" : "absent",
      channelId: member.channelId,
      channelName: member.channelName,
    };
  }

  function replaceInterval(
    guildId: string,
    runId: string,
    userId: string,
    kind: "voice" | "stream",
    observed: Observed,
    stamp: string,
  ): void {
    const open = attendance.intervals(guildId, runId).find((row) => row.kind === kind && row.user_id === userId && row.ended_at === null);
    if (
      open &&
      open.status === observed.status &&
      (open.channel_id ?? null) === observed.channelId &&
      (open.channel_name ?? null) === observed.channelName
    ) {
      return;
    }
    attendance.closeOpenForKind(guildId, runId, userId, kind, stamp);
    attendance.openInterval({
      guildId,
      runId,
      userId,
      kind,
      status: observed.status,
      channelId: observed.channelId,
      channelName: observed.channelName,
      at: stamp,
    });
  }

  async function snapshot(guildId: string, runId: string): Promise<void> {
    return enqueue(runId, () => snapshotNow(guildId, runId));
  }

  async function snapshotNow(guildId: string, runId: string): Promise<void> {
    const run = runs.load(guildId, runId);
    if (run.state !== "active") return;
    const stamp = now();
    const streamer = attendance.streamer(guildId, runId);
    const afk = directory ? await directory.afkChannelId(guildId) : null;
    const owner = await lookup(guildId, run.owner_user_id);
    replaceInterval(guildId, runId, run.owner_user_id, "voice", observeVoice(guildId, owner, afk), stamp);
    const streamerId = streamer?.userId ?? run.owner_user_id;
    const streamMember = await lookup(guildId, streamerId);
    replaceInterval(guildId, runId, streamerId, "stream", observeStream(guildId, streamMember, afk, streamer?.streamLink), stamp);
    const ownerChannel = owner && owner !== null ? owner.channelId : null;
    await refreshWitnesses(guildId, runId, run.owner_user_id, ownerChannel, afk, stamp);
  }

  async function refreshWitnesses(
    guildId: string,
    runId: string,
    ownerUserId: string,
    channelId: string | null,
    afk: string | null,
    stamp: string,
  ): Promise<void> {
    const open = attendance.intervals(guildId, runId).filter((row) => row.kind === "witness" && row.ended_at === null);
    const wanted = new Set<string>();
    if (directory && channelId && allowed(guildId, channelId, afk)) {
      const members = await directory.channelMembers(guildId, channelId);
      for (const member of members) {
        if (member.bot || member.userId === ownerUserId) continue;
        wanted.add(member.userId);
      }
    }
    for (const row of open) {
      if (!wanted.has(row.user_id) || row.channel_id !== channelId) {
        attendance.closeOpenForKind(guildId, runId, row.user_id, "witness", stamp);
      } else {
        wanted.delete(row.user_id);
      }
    }
    for (const userId of wanted) {
      attendance.openInterval({
        guildId,
        runId,
        userId,
        kind: "witness",
        status: "present",
        channelId,
        at: stamp,
      });
    }
  }

  function markUnknown(guildId: string, runId: string, from: string, to: string): void {
    const run = runs.load(guildId, runId);
    attendance.closeOpen(guildId, runId, from);
    attendance.openInterval({ guildId, runId, userId: run.owner_user_id, kind: "voice", status: "unknown", at: from });
    const streamer = attendance.streamer(guildId, runId);
    attendance.openInterval({
      guildId,
      runId,
      userId: streamer?.userId ?? run.owner_user_id,
      kind: "stream",
      status: "unknown",
      at: from,
    });
    attendance.closeOpen(guildId, runId, to);
  }

  async function snapshotActive(guildIds: string[]): Promise<void> {
    for (const guildId of guildIds) {
      for (const run of runs.activeInGuild(guildId)) {
        await snapshot(guildId, run.id);
      }
    }
  }

  return {
    snapshot,
    async begin(guildId: string, runId: string) {
      await snapshot(guildId, runId);
    },
    stop(guildId: string, runId: string) {
      attendance.closeOpen(guildId, runId, now());
    },
    async resume(guildId: string, runId: string) {
      await snapshot(guildId, runId);
    },
    async streamerChanged(guildId: string, runId: string, previousUserId: string | null) {
      const stamp = now();
      if (previousUserId) attendance.closeOpenForKind(guildId, runId, previousUserId, "stream", stamp);
      await snapshot(guildId, runId);
    },
    async voiceUpdate(guildId: string, userId: string, next: MemberVoice) {
      if (next.bot) return;
      if (!connected) {
        replayed.add(`${guildId}:${userId}`);
        return;
      }
      const stamp = now();
      const afk = directory ? await directory.afkChannelId(guildId) : null;
      for (const run of runs.activeInGuild(guildId)) {
        await enqueue(run.id, async () => {
          const active = runs.load(guildId, run.id);
          if (active.state !== "active") return;
          const streamer = attendance.streamer(guildId, run.id);
          if (run.owner_user_id === userId) {
            replaceInterval(guildId, run.id, userId, "voice", observeVoice(guildId, next, afk), stamp);
          }
          if ((streamer?.userId ?? run.owner_user_id) === userId) {
            replaceInterval(guildId, run.id, userId, "stream", observeStream(guildId, next, afk, streamer?.streamLink), stamp);
          }
          const owner = await lookup(guildId, run.owner_user_id);
          const ownerChannel = owner && owner !== null ? owner.channelId : run.owner_user_id === userId ? next.channelId : null;
          await refreshWitnesses(guildId, run.id, run.owner_user_id, ownerChannel, afk, stamp);
        });
      }
    },
    disconnect() {
      connected = false;
      disconnectedAt = now();
      replayed.clear();
    },
    async resumeConnection(guildIds: string[]) {
      const stamp = now();
      const from = disconnectedAt ?? stamp;
      for (const guildId of guildIds) {
        for (const run of runs.activeInGuild(guildId)) {
          await enqueue(run.id, async () => {
            const ownerKey = `${guildId}:${run.owner_user_id}`;
            const streamer = attendance.streamer(guildId, run.id);
            const streamerKey = streamer?.userId ? `${guildId}:${streamer.userId}` : ownerKey;
            if (replayed.has(ownerKey) || replayed.has(streamerKey)) {
              markUnknown(guildId, run.id, from, stamp);
            }
            await snapshotNow(guildId, run.id);
          });
        }
      }
      connected = true;
      disconnectedAt = null;
      replayed.clear();
    },
    async restart(guildIds: string[]) {
      const stamp = now();
      const heartbeat = attendance.lastHeartbeat()?.heartbeatAt ?? stamp;
      for (const guildId of guildIds) {
        for (const run of runs.activeInGuild(guildId)) {
          await enqueue(run.id, async () => {
            markUnknown(guildId, run.id, heartbeat, stamp);
            await snapshotNow(guildId, run.id);
          });
        }
      }
      connected = true;
      disconnectedAt = null;
      replayed.clear();
    },
    heartbeat() {
      if (!connected) return;
      attendance.heartbeat("pi", now());
    },
    setDirectory(next: VoiceDirectory | null) {
      directory = next;
    },
    async directoryReady(guildIds: string[]) {
      await snapshotActive(guildIds);
    },
    liveStatus(guildId: string, runId: string) {
      const run = runs.load(guildId, runId);
      const all = attendance.intervals(guildId, runId);
      const open = all.filter((row) => row.ended_at === null);
      const rows = open.length > 0 || run.state !== "paused" ? open : all;
      const latest = (kind: "voice" | "stream" | "witness", userId?: string) =>
        [...rows].reverse().find((row) => row.kind === kind && (userId ? row.user_id === userId : true));
      const voice = latest("voice", run.owner_user_id);
      const streamer = attendance.streamer(guildId, runId);
      const stream = latest("stream", streamer?.userId ?? run.owner_user_id);
      const witnesses = (open.length > 0 ? open : []).filter((row) => row.kind === "witness").length;
      return {
        voice: voice?.status ?? "unknown",
        stream: stream?.status ?? "unknown",
        streamerUserId: streamer?.userId ?? run.owner_user_id,
        streamLink: streamer?.streamLink ?? null,
        witnesses,
        channelName: voice?.channel_name ?? null,
      };
    },
  };
}

export type AttendanceTracker = ReturnType<typeof createAttendanceTracker>;
