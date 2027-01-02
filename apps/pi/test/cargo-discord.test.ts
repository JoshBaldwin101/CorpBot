import { afterEach, describe, expect, it } from "vitest";
import { writeAccess } from "../src/domains/cargo/access.js";
import { cargoCommandWanted, createCommandSync } from "../src/cargo/command-sync.js";
import { cargoDiscordPreview, createCargoDiscordSender, type CargoDiscordAdapter } from "../src/cargo/discord-posts.js";
import { createCargoOutbox, enqueueCargoPost } from "../src/cargo/outbox.js";
import { replyToCargoComponent, replyToCargoSlash } from "../src/bot/cargo.js";
import { withImmediate } from "../src/db/tx.js";
import { GUILD_A, USER_A, USER_B, eligibleLookup, primeWork, tempApp } from "./helpers.js";

const apps: ReturnType<typeof tempApp>[] = [];

afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

function setup() {
  const app = tempApp();
  apps.push(app);
  primeWork(app.services, GUILD_A, 10);
  withImmediate(app.sqlite, () => app.services.universe.ensurePersonUnlocked(GUILD_A, USER_B, "Bea"));
  writeAccess(app.sqlite, { mode: "pilot", guildIds: [GUILD_A] });
  const settings = app.services.cargo.settings.get(GUILD_A);
  app.services.cargo.settings.update(GUILD_A, USER_A, settings.revision, {
    enabled: true,
    reviewerRoleId: "300000000000000001",
    announcementChannelId: "400000000000000001",
    forumChannelId: "400000000000000002",
  });
  const from = app.services.cargo.settings.addPort(GUILD_A, "Oconomowoc", "OCO");
  const to = app.services.cargo.settings.addPort(GUILD_A, "Milwaukee", "MKE");
  return { app, from, to };
}

describe("cargo discord", () => {
  it("posts one announcement, edits it, replies, and reuses one forum thread", async () => {
    const { app, from, to } = setup();
    const owner = { userId: USER_B, username: "Bea", capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: false } };
    const started = app.services.cargo.runs.start(GUILD_A, owner, {
      requestId: "start-discord1",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: from.id,
      toPortId: to.id,
      cargo: ["coal"],
    });
    const calls: string[] = [];
    const adapter: CargoDiscordAdapter = {
      async sendAnnouncement(_channel, message) {
        calls.push(`announce:${cargoDiscordPreview(message)}`);
        return "msg-1";
      },
      async editMessage(_channel, messageId, message) {
        calls.push(`edit:${messageId}:${cargoDiscordPreview(message)}`);
        return true;
      },
      async reply(_channel, messageId, content) {
        calls.push(`reply:${messageId}:${content}`);
        return "msg-2";
      },
      async createForumThread(_channel, _name, content) {
        calls.push(`forum:${content}`);
        return "thread-1";
      },
      async replyThread(threadId, content) {
        calls.push(`thread:${threadId}:${content}`);
        return "msg-3";
      },
    };
    const outbox = createCargoOutbox(app.sqlite, createCargoDiscordSender(app.sqlite, app.services.cargo.settings, adapter));
    await outbox.sweep();
    app.services.cargo.runs.pause(GUILD_A, started.run.id, owner, "pause-discord1", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    await outbox.sweep();
    app.services.cargo.runs.resume(GUILD_A, started.run.id, owner, "resume-discord1", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version);
    await outbox.sweep();
    enqueueCargoPost(app.sqlite, GUILD_A, started.run.id, "forum", {
      channelId: "400000000000000002",
      content: "Cargo run submitted.",
      runId: started.run.id,
    });
    await outbox.sweep();
    enqueueCargoPost(app.sqlite, GUILD_A, started.run.id, "forum", {
      channelId: "400000000000000002",
      content: "Cargo run paid.",
      runId: started.run.id,
    });
    await outbox.sweep();
    expect(calls.some((item) => item.startsWith("announce:"))).toBe(true);
    expect(calls.some((item) => item.startsWith("edit:msg-1:"))).toBe(true);
    expect(calls.some((item) => item.startsWith("reply:"))).toBe(false);
    expect(calls.filter((item) => item.startsWith("forum:")).length).toBe(1);
    expect(calls.some((item) => item.startsWith("thread:thread-1:"))).toBe(true);
    const stored = app.sqlite.prepare("SELECT announcement_message_id, forum_thread_id FROM cargo_runs WHERE id = ?").get(started.run.id) as {
      announcement_message_id: string;
      forum_thread_id: string;
    };
    expect(stored.announcement_message_id).toBe("msg-1");
    expect(stored.forum_thread_id).toBe("thread-1");
  });

  it("registers /cargo when wanted and skips Discord while access is off", async () => {
    const { app } = setup();
    expect(cargoCommandWanted(app.sqlite, app.services.cargo.settings, GUILD_A)).toBe(true);
    const posts: string[] = [];
    const rest = {
      async post(route: string) {
        posts.push(route);
        return { id: "cmd-1" };
      },
      async delete(route: string) {
        posts.push(`delete:${route}`);
      },
    };
    const sync = createCommandSync(app.sqlite, app.services.cargo.settings, "token", "client", rest);
    await sync.syncGuild(GUILD_A);
    expect(posts).toHaveLength(1);
    expect(app.services.cargo.settings.get(GUILD_A).commandId).toBe("cmd-1");
    await sync.syncGuild(GUILD_A);
    expect(posts).toHaveLength(1);
    writeAccess(app.sqlite, { mode: "off" });
    await sync.syncGuild(GUILD_A);
    expect(posts).toHaveLength(1);
  });

  it("opens a finish panel and pauses from a Discord button", async () => {
    const { app, from, to } = setup();
    const owner = { userId: USER_B, username: "Bea", capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: false } };
    const started = app.services.cargo.runs.start(GUILD_A, owner, {
      requestId: "start-discord2",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: from.id,
      toPortId: to.id,
      cargo: ["coal"],
    });
    const replies: unknown[] = [];
    const slash = {
      guildId: GUILD_A,
      user: { id: USER_B, username: "Bea" },
      options: { getSubcommand: () => "finish" },
      reply: async (payload: unknown) => {
        replies.push(payload);
      },
    };
    await replyToCargoSlash(slash as never, app.services, "https://corpbot.app", eligibleLookup());
    expect(JSON.stringify(replies[0])).toContain("Manage run".slice(0, 0) + `#${started.run.number}`);
    const run = app.services.cargo.runs.load(GUILD_A, started.run.id);
    const button = {
      customId: `cg:pause:${started.run.id}:${run.edit_version}`,
      guildId: GUILD_A,
      user: { id: USER_B, username: "Bea" },
      isStringSelectMenu: () => false,
      isButton: () => true,
      isModalSubmit: () => false,
      isUserSelectMenu: () => false,
      update: async (payload: unknown) => {
        replies.push(payload);
      },
      reply: async (payload: unknown) => {
        replies.push(payload);
      },
    };
    await replyToCargoComponent(button as never, app.services, "https://corpbot.app", eligibleLookup());
    expect(app.services.cargo.runs.load(GUILD_A, started.run.id).state).toBe("paused");
  });

  it("notifies the owner once when a voyage becomes overdue", () => {
    const clock = { now: new Date("2026-11-01T00:00:00.000Z") };
    const app = tempApp({ clock: () => clock.now });
    apps.push(app);
    primeWork(app.services, GUILD_A, 10);
    withImmediate(app.sqlite, () => app.services.universe.ensurePersonUnlocked(GUILD_A, USER_B, "Bea"));
    writeAccess(app.sqlite, { mode: "pilot", guildIds: [GUILD_A] });
    const settings = app.services.cargo.settings.get(GUILD_A);
    app.services.cargo.settings.update(GUILD_A, USER_A, settings.revision, { enabled: true, reviewerRoleId: "300000000000000001" });
    const from = app.services.cargo.settings.addPort(GUILD_A, "Oconomowoc", "OCO");
    const to = app.services.cargo.settings.addPort(GUILD_A, "Milwaukee", "MKE");
    const owner = { userId: USER_B, username: "Bea", capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: false } };
    app.services.cargo.runs.start(GUILD_A, owner, {
      requestId: "start-overdue1",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: from.id,
      toPortId: to.id,
      cargo: ["coal"],
    });
    clock.now = new Date("2026-12-05T00:00:00.000Z");
    app.services.cargo.runs.sweepOverdue();
    app.services.cargo.runs.sweepOverdue();
    const notes = app.sqlite.prepare("SELECT title FROM notifications WHERE guild_id = ? AND recipient_user_id = ?").all(GUILD_A, USER_B) as { title: string }[];
    expect(notes.filter((row) => row.title === "Cargo run overdue")).toHaveLength(1);
  });
});
