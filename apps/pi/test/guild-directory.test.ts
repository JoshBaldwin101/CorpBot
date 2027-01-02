import { afterEach, describe, expect, it } from "vitest";
import { createGuildDirectory, type DirectoryMember } from "../src/discord/guild-directory.js";
import { createMemberSearch, type MemberDirectory } from "../src/discord/member-search.js";
import { GUILD_A, GUILD_B, USER_A, primeWork, tempApp } from "./helpers.js";

const NEWCOMER = "200000000000000021";
const LEAVER = "200000000000000022";
const apps: { close(): void }[] = [];

afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

function member(partial: Partial<DirectoryMember> & Pick<DirectoryMember, "userId" | "username">): DirectoryMember {
  return {
    globalName: partial.globalName ?? partial.username,
    nickname: partial.nickname ?? null,
    avatar: partial.avatar ?? null,
    guildAvatar: partial.guildAvatar ?? null,
    bot: partial.bot ?? false,
    pending: partial.pending ?? false,
    ...partial,
  };
}

describe("guild discovery directory", () => {
  it("does not delete unseen members when a sync fails or is only partly applied", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 5);
    const directory = createGuildDirectory(app.sqlite);
    directory.upsertEvent(GUILD_A, member({ userId: LEAVER, username: "fay", globalName: "Fay" }));
    const started = directory.beginSync(GUILD_A);
    directory.applyChunk(GUILD_A, started.syncId, [member({ userId: NEWCOMER, username: "newbie", globalName: "New Bee" })]);
    directory.failSync(GUILD_A, started.syncId);
    expect(directory.get(GUILD_A, LEAVER)?.username).toBe("fay");
    expect(directory.get(GUILD_A, NEWCOMER)?.username).toBe("newbie");
    expect(directory.syncComplete(GUILD_A)).toBe(false);

    const failed = await directory.syncGuild(GUILD_A, async function* () {
      yield [member({ userId: NEWCOMER, username: "newbie", globalName: "New Bee" })];
      throw new Error("discord down");
    });
    expect(failed).toBe("failed");
    expect(directory.get(GUILD_A, LEAVER)?.username).toBe("fay");
  });

  it("does not let a delayed chunk resurrect a member who left during sync", () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 5);
    const directory = createGuildDirectory(app.sqlite);
    directory.upsertEvent(GUILD_A, member({ userId: LEAVER, username: "fay", globalName: "Fay" }));
    const started = directory.beginSync(GUILD_A);
    directory.removeMember(GUILD_A, LEAVER);
    directory.applyChunk(GUILD_A, started.syncId, [member({ userId: LEAVER, username: "fay", globalName: "Fay" })]);
    expect(directory.get(GUILD_A, LEAVER)).toBeNull();
    directory.completeSync(GUILD_A, started.syncId);
    directory.applyChunk(GUILD_A, started.syncId, [member({ userId: LEAVER, username: "fay", globalName: "Fay" })]);
    expect(directory.get(GUILD_A, LEAVER)).toBeNull();
  });

  it("does not overwrite a newer membership event with an older chunk", () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 5);
    const directory = createGuildDirectory(app.sqlite);
    const started = directory.beginSync(GUILD_A);
    directory.upsertEvent(GUILD_A, member({ userId: NEWCOMER, username: "newbie", globalName: "Screened", pending: false }));
    directory.applyChunk(GUILD_A, started.syncId, [member({ userId: NEWCOMER, username: "newbie", globalName: "Pending", pending: true })]);
    expect(directory.get(GUILD_A, NEWCOMER)).toEqual(expect.objectContaining({ globalName: "Screened", pending: false }));
  });

  it("reconciles members who left while CorpBot was offline only after a complete sync", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 5);
    const directory = createGuildDirectory(app.sqlite);
    directory.upsertEvent(GUILD_A, member({ userId: LEAVER, username: "fay", globalName: "Fay" }));
    directory.upsertEvent(GUILD_A, member({ userId: NEWCOMER, username: "newbie", globalName: "New Bee" }));
    const status = await directory.syncGuild(GUILD_A, async function* () {
      yield [member({ userId: NEWCOMER, username: "newbie", globalName: "New Bee" })];
    });
    expect(status).toBe("complete");
    expect(directory.get(GUILD_A, LEAVER)).toBeNull();
    expect(directory.get(GUILD_A, NEWCOMER)?.username).toBe("newbie");
  });

  it("clears discovery rows when CorpBot leaves a guild and keeps economic history", () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 5);
    app.services.universe.ensurePersonUnlocked(GUILD_A, USER_A, "ada", "Ada");
    const directory = createGuildDirectory(app.sqlite);
    directory.upsertEvent(GUILD_A, member({ userId: USER_A, username: "ada", globalName: "Ada" }));
    directory.clearGuild(GUILD_A);
    expect(directory.get(GUILD_A, USER_A)).toBeNull();
    expect(app.sqlite.prepare("SELECT COUNT(*) AS count FROM universe_members WHERE guild_id = ? AND user_id = ?").get(GUILD_A, USER_A)).toEqual({
      count: 1,
    });
    expect(app.sqlite.prepare("SELECT COUNT(*) AS count FROM accounts WHERE guild_id = ? AND owner_user_id = ?").get(GUILD_A, USER_A)).toEqual({
      count: 1,
    });
  });

  it("finds a never-seen member by global display name after a complete sync", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 5);
    const directory = createGuildDirectory(app.sqlite);
    await directory.syncGuild(GUILD_A, async function* () {
      yield [member({ userId: NEWCOMER, username: "newbie", globalName: "New Bee" })];
    });
    const rest: MemberDirectory = {
      async search() {
        return [];
      },
      async get() {
        return null;
      },
    };
    const search = createMemberSearch({
      directory: rest,
      sqlite: app.sqlite,
      memberNameStyle: () => "display_name",
      guildDirectory: directory,
    });
    expect(await search.search(GUILD_A, "New Bee")).toEqual([expect.objectContaining({ userId: NEWCOMER, displayName: "New Bee" })]);
    expect(app.sqlite.prepare("SELECT COUNT(*) AS count FROM accounts WHERE owner_user_id = ?").get(NEWCOMER)).toEqual({ count: 0 });
    await directory.syncGuild(GUILD_A, async function* () {
      yield [member({ userId: NEWCOMER, username: "newbie", globalName: "New Bee", pending: true })];
    });
    expect(await search.searchWithNotice(GUILD_A, "New Bee")).toEqual({
      members: [],
      notice: "They still need to accept this server's rules.",
    });
  });

  it("keeps a rejoined member after a delayed chunk from the leave", () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 5);
    const directory = createGuildDirectory(app.sqlite);
    directory.upsertEvent(GUILD_A, member({ userId: LEAVER, username: "fay", globalName: "Fay" }));
    const started = directory.beginSync(GUILD_A);
    directory.removeMember(GUILD_A, LEAVER);
    directory.upsertEvent(GUILD_A, member({ userId: LEAVER, username: "fay", globalName: "Fay Again", pending: false }));
    directory.applyChunk(GUILD_A, started.syncId, [member({ userId: LEAVER, username: "fay", globalName: "Fay", pending: true })]);
    expect(directory.get(GUILD_A, LEAVER)).toEqual(expect.objectContaining({ globalName: "Fay Again", pending: false }));
    directory.completeSync(GUILD_A, started.syncId);
    expect(directory.get(GUILD_A, LEAVER)?.globalName).toBe("Fay Again");
  });

  it("does not trust a previous process roster after restart until this process finishes a sync", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 5);
    const directory = createGuildDirectory(app.sqlite);
    await directory.syncGuild(GUILD_A, async function* () {
      yield [member({ userId: LEAVER, username: "fay", globalName: "Fay" })];
    });
    expect(directory.syncComplete(GUILD_A)).toBe(true);
    directory.invalidateCompletedSyncs();
    expect(directory.syncComplete(GUILD_A)).toBe(false);
    expect(directory.get(GUILD_A, LEAVER)?.username).toBe("fay");
    const rest: MemberDirectory = {
      async search() {
        return [];
      },
      async get() {
        return null;
      },
    };
    const search = createMemberSearch({
      directory: rest,
      sqlite: app.sqlite,
      memberNameStyle: () => "display_name",
      guildDirectory: directory,
    });
    expect(await search.search(GUILD_A, "Fay")).toEqual([]);
  });

  it("does not rewrite unchanged members or overlap a second roster sync", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 5);
    const directory = createGuildDirectory(app.sqlite);
    const roster = [member({ userId: NEWCOMER, username: "newbie", globalName: "New Bee" })];
    await directory.syncGuild(GUILD_A, async function* () {
      yield roster;
    });
    const first = app.sqlite.prepare("SELECT revision, seen_sync_id FROM guild_member_directory WHERE guild_id = ? AND user_id = ?").get(GUILD_A, NEWCOMER) as {
      revision: number;
      seen_sync_id: string;
    };
    let lists = 0;
    const lister = async function* () {
      lists += 1;
      yield roster;
    };
    const [left, right] = await Promise.all([directory.syncGuild(GUILD_A, lister), directory.syncGuild(GUILD_A, lister)]);
    expect(left).toBe("complete");
    expect(right).toBe("complete");
    expect(lists).toBe(1);
    const second = app.sqlite.prepare("SELECT revision, seen_sync_id FROM guild_member_directory WHERE guild_id = ? AND user_id = ?").get(GUILD_A, NEWCOMER) as {
      revision: number;
      seen_sync_id: string;
    };
    expect(second.revision).toBe(first.revision);
    expect(second.seen_sync_id).not.toBe(first.seen_sync_id);
  });

  it("removes members who left before this process after the first completed sync", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 5);
    const directory = createGuildDirectory(app.sqlite);
    directory.upsertEvent(GUILD_A, member({ userId: LEAVER, username: "fay", globalName: "Fay" }));
    directory.upsertEvent(GUILD_A, member({ userId: NEWCOMER, username: "newbie", globalName: "New Bee" }));
    await directory.syncGuild(GUILD_A, async function* () {
      yield [
        member({ userId: LEAVER, username: "fay", globalName: "Fay" }),
        member({ userId: NEWCOMER, username: "newbie", globalName: "New Bee" }),
      ];
    });
    directory.invalidateCompletedSyncs();
    const status = await directory.syncGuild(GUILD_A, async function* () {
      yield [member({ userId: NEWCOMER, username: "newbie", globalName: "New Bee" })];
    });
    expect(status).toBe("complete");
    expect(directory.get(GUILD_A, LEAVER)).toBeNull();
    expect(directory.get(GUILD_A, NEWCOMER)?.username).toBe("newbie");
  });

  it("recovers a missed departure on the next complete roster sync", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 5);
    const directory = createGuildDirectory(app.sqlite);
    await directory.syncGuild(GUILD_A, async function* () {
      yield [member({ userId: LEAVER, username: "fay", globalName: "Fay" })];
    });
    expect(directory.get(GUILD_A, LEAVER)?.username).toBe("fay");
    const status = await directory.syncGuild(GUILD_A, async function* () {
      yield [];
    });
    expect(status).toBe("complete");
    expect(directory.get(GUILD_A, LEAVER)).toBeNull();
    expect(app.sqlite.prepare("SELECT COUNT(*) AS count FROM universe_members WHERE user_id = ?").get(LEAVER)).toEqual({ count: 0 });
  });

  it("keeps discovery rows and pending notices inside one guild", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 5);
    primeWork(app.services, GUILD_B, 5);
    const directory = createGuildDirectory(app.sqlite);
    await directory.syncGuild(GUILD_A, async function* () {
      yield [member({ userId: NEWCOMER, username: "newbie", globalName: "New Bee", pending: true })];
    });
    await directory.syncGuild(GUILD_B, async function* () {
      yield [member({ userId: NEWCOMER, username: "newbie", globalName: "New Bee", pending: false })];
    });
    const rest: MemberDirectory = {
      async search() {
        return [];
      },
      async get() {
        return null;
      },
    };
    const search = createMemberSearch({
      directory: rest,
      sqlite: app.sqlite,
      memberNameStyle: () => "display_name",
      guildDirectory: directory,
    });
    expect(await search.searchWithNotice(GUILD_A, "New Bee")).toEqual({
      members: [],
      notice: "They still need to accept this server's rules.",
    });
    expect(await search.search(GUILD_B, "New Bee")).toEqual([expect.objectContaining({ userId: NEWCOMER, displayName: "New Bee" })]);
    directory.removeMember(GUILD_A, NEWCOMER);
    expect(directory.get(GUILD_A, NEWCOMER)).toBeNull();
    expect(directory.get(GUILD_B, NEWCOMER)?.username).toBe("newbie");
  });
});
