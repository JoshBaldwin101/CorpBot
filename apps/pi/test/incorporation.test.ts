import { fork } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import { commandDefinitions } from "../src/bot/definitions.js";
import { executeCommand } from "../src/bot/execute.js";
import { renderFoundingPreview } from "../src/bot/preview.js";
import { QuoteChangedError } from "../src/domains/companies.js";
import { validateLogo } from "../src/domains/logo.js";
import { ForumError, type ForumAdapter, type ForumMessage, type ForumPostRef } from "../src/publish/forum.js";
import { createPublisher } from "../src/publish/worker.js";
import { GUILD_A, GUILD_B, USER_A, USER_B, person, primeWork, tempApp, walletBalance } from "./helpers.js";

const USER_C = "200000000000000003";

const apps: { close(): void }[] = [];
afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

function open() {
  const app = tempApp();
  apps.push(app);
  return app;
}

function fund(app: ReturnType<typeof open>, amount: number) {
  primeWork(app.services, GUILD_A, amount, 0);
  app.services.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: `wage-${amount}` });
}

function setCosts(app: ReturnType<typeof open>, fee: number, minimum: number, forum: string | null = null) {
  app.services.universe.ensureUniverse(GUILD_A, "Alpha");
  app.services.universe.updateSettings(GUILD_A, USER_A, { filingFee: fee, minStartingCapital: minimum, forumChannelId: forum });
}

function profileRow(app: ReturnType<typeof open>, companyId: string) {
  return app.sqlite.prepare("SELECT intro, logo_id, revision FROM corporation_profiles WHERE guild_id = ? AND company_id = ?").get(GUILD_A, companyId) as {
    intro: string;
    logo_id: string | null;
    revision: number;
  };
}

function publicationState(app: ReturnType<typeof open>, companyId: string) {
  return (
    app.sqlite.prepare("SELECT state FROM corporation_publications WHERE guild_id = ? AND company_id = ?").get(GUILD_A, companyId) as {
      state: string;
    }
  ).state;
}

describe("incorporation money", () => {
  it("charges fee and deposit, skips a free filing, and keeps a legacy 100-share corporation", async () => {
    const app = open();
    fund(app, 700);
    setCosts(app, 200, 0);
    const both = app.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_A, "ada"),
      name: "Both",
      deposit: 400,
      idempotencyKey: "both",
      expectedQuote: { fee: 200, deposit: 400, forumChannelId: null },
    });
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(100);
    expect(both.treasury).toBe(400);
    expect(both.founderShares).toBe(1000);
    const sink = app.sqlite.prepare("SELECT balance FROM accounts WHERE guild_id = ? AND id = 'sys_sink'").get(GUILD_A) as { balance: number };
    expect(sink.balance).toBe(200);
    expect(app.services.economy.reconcile(GUILD_A).entrySum).toBe(0);

    setCosts(app, 50, 0);
    app.services.companies.create({ guildId: GUILD_A, founder: person(USER_A, "ada"), name: "Fee", deposit: 0, idempotencyKey: "fee" });
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(50);
    setCosts(app, 0, 0);
    app.services.companies.create({ guildId: GUILD_A, founder: person(USER_A, "ada"), name: "Deposit", deposit: 20, idempotencyKey: "deposit-only" });
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(30);
    const before = app.sqlite.prepare("SELECT COUNT(*) AS count FROM ledger_transactions WHERE guild_id = ?").get(GUILD_A) as { count: number };
    app.services.companies.create({ guildId: GUILD_A, founder: person(USER_A, "ada"), name: "Free", idempotencyKey: "free" });
    const after = app.sqlite.prepare("SELECT COUNT(*) AS count FROM ledger_transactions WHERE guild_id = ?").get(GUILD_A) as { count: number };
    expect(after.count).toBe(before.count);
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(30);

    app.sqlite.prepare("UPDATE company_share_classes SET issued = 100 WHERE guild_id = ? AND company_id = ?").run(GUILD_A, both.companyId);
    app.sqlite.prepare("UPDATE share_holdings SET shares = 100 WHERE guild_id = ? AND company_id = ?").run(GUILD_A, both.companyId);
    const legacy = app.services.companies.detail(GUILD_A, both.companyId, USER_A);
    expect(legacy.issuedShares).toBe(100);
    expect(legacy.holdings[0]?.shares).toBe(100);
    const fresh = app.services.companies.detail(GUILD_A, app.services.companies.resolve(GUILD_A, "Free").id, USER_A);
    expect(fresh.issuedShares).toBe(1000);

    const migration = readFileSync(fileURLToPath(new URL("../migrations/0003_corporation_incorporation.sql", import.meta.url)), "utf8");
    expect(migration).not.toMatch(/UPDATE companies/i);
    expect(() => setCosts(app, Number.MAX_SAFE_INTEGER, 1)).toThrow(/too large/);
  });

  it("requotes when the fee changes and does not charge a cancelled draft", async () => {
    const app = open();
    fund(app, 100);
    setCosts(app, 10, 0);
    const draft = await app.services.companies.openDraft({ guildId: GUILD_A, founder: person(USER_A, "ada"), name: "Preview" });
    expect(renderFoundingPreview(draft.preview)).toContain("1,000");
    setCosts(app, 25, 0);
    expect(() =>
      app.services.companies.confirmDraft({ guildId: GUILD_A, userId: USER_A, draftId: draft.draftId, quoteHash: draft.preview.quoteHash }),
    ).toThrow(QuoteChangedError);
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(100);
    app.services.companies.cancelDraft({ guildId: GUILD_A, userId: USER_A, draftId: draft.draftId });
    expect(app.sqlite.prepare("SELECT COUNT(*) AS count FROM companies WHERE guild_id = ?").get(GUILD_A)).toEqual({ count: 0 });
    expect(() => app.services.companies.confirmDraft({ guildId: GUILD_B, userId: USER_B, draftId: draft.draftId, quoteHash: draft.preview.quoteHash })).toThrow();
  });

  it("lets the next chief executive edit and removes the previous one", async () => {
    const app = open();
    primeWork(app.services, GUILD_A, 1, 0);
    const created = app.services.companies.create({ guildId: GUILD_A, founder: person(USER_A, "ada"), name: "Acme", idempotencyKey: "acme" });
    app.services.economy.work({ guildId: GUILD_A, person: person(USER_B, "bea"), idempotencyKey: "bea" });
    const logo = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#ffffff" } }).png().toBuffer();
    await app.services.companies.updateProfile({ guildId: GUILD_A, actorUserId: USER_A, company: created.companyId, intro: "Hello", logo });
    expect(app.services.companies.detail(GUILD_A, created.companyId, USER_A).intro).toBe("Hello");
    expect(app.services.companies.readLogo(GUILD_A, created.companyId)?.contentType).toBe("image/png");
    app.sqlite.prepare("UPDATE companies SET ceo_user_id = ? WHERE guild_id = ? AND id = ?").run(USER_B, GUILD_A, created.companyId);
    await expect(app.services.companies.updateProfile({ guildId: GUILD_A, actorUserId: USER_A, company: "Acme", intro: "No" })).rejects.toThrow(/chief executive/);
    await app.services.companies.updateProfile({ guildId: GUILD_A, actorUserId: USER_B, company: "Acme", intro: "Successor" });
    expect(app.services.companies.detail(GUILD_A, created.companyId, USER_B).intro).toBe("Successor");
    expect(app.services.companies.list(GUILD_A, USER_A, "succ")).toEqual([]);
    expect(app.services.companies.list(GUILD_A, USER_A, "acm")).toHaveLength(1);
    await expect(validateLogo(Buffer.from("nope"))).rejects.toThrow(/Couldn't read that image/);
    await expect(validateLogo(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"))).rejects.toThrow(/64/);
  });

  it("edits only the supplied profile fields and republishes an existing listing", async () => {
    const app = open();
    primeWork(app.services, GUILD_A, 1, 0);
    const forum = "300000000000000021";
    setCosts(app, 0, 0, forum);
    const created = app.services.companies.create({ guildId: GUILD_A, founder: person(USER_A, "ada"), name: "Acme", idempotencyKey: "profile" });
    const red = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#ff0000" } }).png().toBuffer();
    const blue = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#0000ff" } }).png().toBuffer();
    await app.services.companies.updateProfile({ guildId: GUILD_A, actorUserId: USER_A, company: created.companyId, intro: "Hello", logo: red });
    const before = profileRow(app, created.companyId);
    expect(before.intro).toBe("Hello");
    expect(before.logo_id).toBeTruthy();

    await expect(app.services.companies.updateProfile({ guildId: GUILD_A, actorUserId: USER_A, company: created.companyId })).rejects.toThrow(
      /introduction or the logo/,
    );
    await expect(
      app.services.companies.updateProfile({ guildId: GUILD_A, actorUserId: USER_A, company: created.companyId, removeLogo: false }),
    ).rejects.toThrow(/introduction or the logo/);
    await expect(
      app.services.companies.updateProfile({
        guildId: GUILD_A,
        actorUserId: USER_A,
        company: created.companyId,
        logo: blue,
        removeLogo: true,
      }),
    ).rejects.toThrow(/new logo or remove/);
    expect(profileRow(app, created.companyId)).toEqual(before);

    await app.services.companies.updateProfile({ guildId: GUILD_A, actorUserId: USER_A, company: created.companyId, intro: "Updated" });
    expect(profileRow(app, created.companyId).intro).toBe("Updated");
    expect(profileRow(app, created.companyId).logo_id).toBe(before.logo_id);

    await app.services.companies.updateProfile({ guildId: GUILD_A, actorUserId: USER_A, company: created.companyId, logo: blue, removeLogo: false });
    const replaced = profileRow(app, created.companyId);
    expect(replaced.intro).toBe("Updated");
    expect(replaced.logo_id).not.toBe(before.logo_id);
    expect(app.services.companies.readLogo(GUILD_A, created.companyId)?.contentType).toBe("image/png");

    app.sqlite
      .prepare("UPDATE corporation_publications SET state = 'published', thread_id = '400', starter_message_id = '401' WHERE company_id = ?")
      .run(created.companyId);
    await expect(
      app.services.companies.updateProfile({ guildId: GUILD_A, actorUserId: USER_B, company: created.companyId, removeLogo: true }),
    ).rejects.toThrow(/chief executive/);
    expect(profileRow(app, created.companyId).logo_id).toBe(replaced.logo_id);

    await app.services.companies.updateProfile({ guildId: GUILD_A, actorUserId: USER_A, company: created.companyId, removeLogo: true });
    const removed = profileRow(app, created.companyId);
    expect(removed.intro).toBe("Updated");
    expect(removed.logo_id).toBeNull();
    expect(app.services.companies.readLogo(GUILD_A, created.companyId)).toBeNull();
    expect(publicationState(app, created.companyId)).toBe("pending");

    app.sqlite.prepare("UPDATE corporation_publications SET state = 'not_published' WHERE company_id = ?").run(created.companyId);
    await app.services.companies.updateProfile({ guildId: GUILD_A, actorUserId: USER_A, company: created.companyId, intro: "Still private" });
    expect(profileRow(app, created.companyId).intro).toBe("Still private");
    expect(profileRow(app, created.companyId).logo_id).toBeNull();
    expect(publicationState(app, created.companyId)).toBe("not_published");
  });
});

describe("publication recovery", () => {
  it("charges once, then links the post after an unknown create", async () => {
    const app = open();
    fund(app, 50);
    const forum = "300000000000000001";
    setCosts(app, 10, 0, forum);
    const created = app.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_A, "ada"),
      name: "Posted",
      idempotencyKey: "posted",
      expectedQuote: { fee: 10, deposit: 0, forumChannelId: forum },
    });
    const posts = new Map<string, ForumMessage>();
    const adapter = scriptedAdapter(posts, { create: new ForumError("timeout", "timed out") });
    const publisher = createPublisher(app.sqlite, adapter, { origin: "https://corpbot.test" });
    await publisher.sweep();
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(40);
    const row = app.sqlite.prepare("SELECT state FROM corporation_publications WHERE company_id = ?").get(created.companyId) as { state: string };
    expect(row.state).toBe("reconciling");
    posts.set("found", { title: "Posted", body: `https://corpbot.test/app/${GUILD_A}/corporations/${created.companyId}`, profileUrl: "", logo: null });
    adapter.findByProfile = async () => ({ threadId: "400000000000000001", messageId: "400000000000000002" });
    await publisher.sweep();
    const linked = app.sqlite.prepare("SELECT state, thread_id FROM corporation_publications WHERE company_id = ?").get(created.companyId) as {
      state: string;
      thread_id: string;
    };
    expect(linked.thread_id).toBe("400000000000000001");
    expect(["published", "pending"]).toContain(linked.state);
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(40);
    expect(adapter.creates).toBe(1);
  });

  it("stops on a missing permission and does not publish twice in parallel", async () => {
    const app = open();
    primeWork(app.services, GUILD_A, 1, 0);
    const forum = "300000000000000009";
    setCosts(app, 0, 0, forum);
    const created = app.services.companies.create({ guildId: GUILD_A, founder: person(USER_A, "ada"), name: "Locked", idempotencyKey: "locked" });
    const adapter = scriptedAdapter(new Map(), { create: new ForumError("forbidden", "missing permission") });
    const publisher = createPublisher(app.sqlite, adapter, { origin: "https://corpbot.test" });
    await Promise.all([publisher.sweep(), publisher.sweep()]);
    const row = app.sqlite.prepare("SELECT state, error_code FROM corporation_publications WHERE company_id = ?").get(created.companyId) as {
      state: string;
      error_code: string;
    };
    expect(row.state).toBe("repair_required");
    expect(row.error_code).toBe("forbidden");
    await publisher.sweep();
    expect(adapter.creates).toBe(1);
  });

  it("keeps the newest logo when an edit lands during publish, and resumes a crashed create", async () => {
    const app = open();
    primeWork(app.services, GUILD_A, 1, 0);
    const forum = "300000000000000010";
    setCosts(app, 0, 0, forum);
    const created = app.services.companies.create({ guildId: GUILD_A, founder: person(USER_A, "ada"), name: "Logos", idempotencyKey: "logos" });
    const red = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#ff0000" } }).png().toBuffer();
    const blue = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#0000ff" } }).png().toBuffer();
    await app.services.companies.updateProfile({ guildId: GUILD_A, actorUserId: USER_A, company: created.companyId, logo: red });
    const sent: Buffer[] = [];
    let replaced = false;
    const adapter = scriptedAdapter(new Map());
    adapter.createPost = async () => {
      adapter.creates += 1;
      if (!replaced) {
        replaced = true;
        await app.services.companies.updateProfile({ guildId: GUILD_A, actorUserId: USER_A, company: created.companyId, logo: blue });
      }
      return { threadId: "400000000000000030", messageId: "400000000000000031" };
    };
    adapter.editPost = async (_threadId, _messageId, message) => {
      if (message.logo) sent.push(message.logo.bytes);
    };
    const publisher = createPublisher(app.sqlite, adapter, { origin: "https://corpbot.test" });
    await publisher.sweep();
    await publisher.sweep();
    const profile = app.sqlite.prepare("SELECT logo_id, revision FROM corporation_profiles WHERE company_id = ?").get(created.companyId) as {
      logo_id: string;
      revision: number;
    };
    const publication = app.sqlite
      .prepare("SELECT state, published_revision, published_logo_id FROM corporation_publications WHERE company_id = ?")
      .get(created.companyId) as { state: string; published_revision: number; published_logo_id: string };
    expect(publication.state).toBe("published");
    expect(publication.published_revision).toBe(profile.revision);
    expect(publication.published_logo_id).toBe(profile.logo_id);
    expect(sent).toHaveLength(1);
    expect(adapter.creates).toBe(1);

    app.sqlite
      .prepare("UPDATE corporation_publications SET state = 'publishing', thread_id = NULL, starter_message_id = NULL, lease_owner = 'stuck' WHERE company_id = ?")
      .run(created.companyId);
    publisher.resume();
    const resumed = app.sqlite.prepare("SELECT state, lease_owner FROM corporation_publications WHERE company_id = ?").get(created.companyId) as {
      state: string;
      lease_owner: string | null;
    };
    expect(resumed.state).toBe("reconciling");
    expect(resumed.lease_owner).toBeNull();
    adapter.findByProfile = async () => ({ threadId: "400000000000000040", messageId: "400000000000000041" });
    const before = adapter.creates;
    await publisher.sweep();
    const linked = app.sqlite.prepare("SELECT thread_id, state FROM corporation_publications WHERE company_id = ?").get(created.companyId) as {
      thread_id: string;
      state: string;
    };
    expect(linked.thread_id).toBe("400000000000000040");
    expect(["published", "pending"]).toContain(linked.state);
    expect(adapter.creates).toBe(before);
  });
});

describe("command copy", () => {
  it("registers only /corporation and answers a cached /company", () => {
    const names = commandDefinitions.map((command) => command.name);
    expect(names).toContain("corporation");
    expect(names).not.toContain("company");
    const corporation = commandDefinitions.find((command) => command.name === "corporation");
    const encoded = JSON.stringify(corporation);
    expect(encoded).toContain("manage");
    expect(encoded).not.toContain("profile-edit");
    expect(encoded).not.toContain("remove-logo");
    expect(encoded).not.toContain("profile-remove-logo");
    expect(encoded).not.toContain("profile-publish");
    expect(encoded.toLowerCase()).not.toContain("company");
    const app = open();
    primeWork(app.services, GUILD_A, 1, 0);
    const reply = executeCommand(app.services, {
      name: "company",
      guildId: GUILD_A,
      user: person(USER_A, "ada"),
      options: {},
      idempotencyKey: "old",
      origin: "https://corpbot.test",
    });
    expect(reply.ephemeral).toBe(true);
    expect(reply.content).toContain("/corporation");
    const retiredLogo = executeCommand(app.services, {
      name: "corporation",
      subcommand: "profile-remove-logo",
      guildId: GUILD_A,
      user: person(USER_A, "ada"),
      options: { corporation: "Acme" },
      idempotencyKey: "old-logo",
      origin: "https://corpbot.test",
    });
    expect(retiredLogo.ephemeral).toBe(true);
    expect(retiredLogo.content).toBe("Remove a logo with /corporation manage.");
    const retiredPublish = executeCommand(app.services, {
      name: "corporation",
      subcommand: "profile-publish",
      guildId: GUILD_A,
      user: person(USER_A, "ada"),
      options: { corporation: "Acme" },
      idempotencyKey: "old-publish",
      origin: "https://corpbot.test",
    });
    expect(retiredPublish.ephemeral).toBe(true);
    expect(retiredPublish.content).toBe("Forum listings update when the profile changes.");
  });
});

function scriptedAdapter(posts: Map<string, ForumMessage>, fail: { create?: ForumError } = {}): ForumAdapter & { creates: number } {
  const adapter = {
    creates: 0,
    async listForums() {
      return [];
    },
    async getForum() {
      return null;
    },
    async createPost(_forumId: string, message: ForumMessage): Promise<ForumPostRef> {
      adapter.creates += 1;
      if (fail.create) throw fail.create;
      posts.set("created", message);
      return { threadId: "400000000000000010", messageId: "400000000000000011" };
    },
    async editPost() {
      return undefined;
    },
    async findByProfile(): Promise<ForumPostRef | "unknown" | null> {
      return null;
    },
    async inspectThread() {
      return null;
    },
    async readStarter() {
      return null;
    },
  };
  return adapter;
}

describe("corporation cap", () => {
  it("defaults to 100, blocks the next filing at the cap, and leaves extras open when the cap drops", async () => {
    const app = open();
    app.services.universe.ensureUniverse(GUILD_A, "Alpha");
    app.services.universe.ensureUniverse(GUILD_B, "Beta");
    expect(app.services.universe.getSettings(GUILD_A).corporationCap).toBe(100);
    app.services.universe.updateSettings(GUILD_A, USER_A, { corporationCap: 2 });

    const first = app.services.companies.create({ guildId: GUILD_A, founder: person(USER_A, "ada"), name: "One", idempotencyKey: "one" });
    app.services.companies.create({ guildId: GUILD_A, founder: person(USER_A, "ada"), name: "Two", idempotencyKey: "two" });
    expect(() => app.services.companies.create({ guildId: GUILD_A, founder: person(USER_A, "ada"), name: "Three", idempotencyKey: "three" })).toThrow(
      /under 2/,
    );
    await expect(app.services.companies.openDraft({ guildId: GUILD_A, founder: person(USER_A, "ada"), name: "Draft" })).rejects.toThrow(/under 2/);

    app.services.universe.updateSettings(GUILD_A, USER_A, { corporationCap: 1 });
    expect(app.sqlite.prepare("SELECT name, status FROM companies WHERE guild_id = ? ORDER BY name").all(GUILD_A)).toEqual([
      { name: "One", status: "active" },
      { name: "Two", status: "active" },
    ]);
    expect(() => app.services.companies.create({ guildId: GUILD_A, founder: person(USER_A, "ada"), name: "Four", idempotencyKey: "four" })).toThrow(
      /under 1/,
    );
    app.services.companies.create({ guildId: GUILD_B, founder: person(USER_B, "bea"), name: "Elsewhere", idempotencyKey: "elsewhere" });

    app.sqlite.prepare("UPDATE companies SET status = 'dissolved' WHERE guild_id = ? AND id = ?").run(GUILD_A, first.companyId);
    expect(() => app.services.companies.create({ guildId: GUILD_A, founder: person(USER_A, "ada"), name: "Five", idempotencyKey: "five" })).toThrow(
      /under 1/,
    );
    app.sqlite.prepare("UPDATE companies SET status = 'dissolved' WHERE guild_id = ? AND name = 'Two'").run(GUILD_A);
    expect(
      app.services.companies.create({ guildId: GUILD_A, founder: person(USER_A, "ada"), name: "Five", idempotencyKey: "five" }).name,
    ).toBe("Five");
    expect(
      (app.sqlite.prepare("SELECT COUNT(*) AS count FROM companies WHERE guild_id = ? AND status = 'active'").get(GUILD_A) as { count: number }).count,
    ).toBe(1);
  });

  it("does not charge a confirmation that arrives after the last slot is taken", async () => {
    const app = open();
    fund(app, 100);
    setCosts(app, 10, 0);
    app.services.universe.updateSettings(GUILD_A, USER_A, { corporationCap: 1 });
    const draft = await app.services.companies.openDraft({ guildId: GUILD_A, founder: person(USER_A, "ada"), name: "Pending" });
    app.services.economy.work({ guildId: GUILD_A, person: person(USER_B, "bea"), idempotencyKey: "bea-wage" });
    app.services.companies.create({ guildId: GUILD_A, founder: person(USER_B, "bea"), name: "Filled", idempotencyKey: "filled" });
    expect(() =>
      app.services.companies.confirmDraft({ guildId: GUILD_A, userId: USER_A, draftId: draft.draftId, quoteHash: draft.preview.quoteHash }),
    ).toThrow(/under 1/);
    expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(100);
    expect(app.sqlite.prepare("SELECT COUNT(*) AS count FROM companies WHERE guild_id = ? AND name = 'Pending'").get(GUILD_A)).toEqual({ count: 0 });
  });
});

describe("member cap", () => {
  it("defaults to 100, blocks a new member at the cap, and lets someone join after a seat opens", () => {
    const app = open();
    app.services.universe.ensureUniverse(GUILD_A, "Alpha");
    expect(app.services.universe.getSettings(GUILD_A).memberCap).toBe(100);
    app.services.universe.updateSettings(GUILD_A, USER_A, { memberCap: 2 });

    const company = app.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_A, "ada"),
      name: "Roster",
      idempotencyKey: "roster",
    });
    expect(
      app.services.companies.join({
        guildId: GUILD_A,
        person: person(USER_B, "bea"),
        company: company.companyId,
        idempotencyKey: "bea-joins",
      }).already,
    ).toBe(false);
    expect(() =>
      app.services.companies.join({
        guildId: GUILD_A,
        person: person(USER_C, "cam"),
        company: company.companyId,
        idempotencyKey: "cam-blocked",
      }),
    ).toThrow(/under 2/);
    expect(
      app.services.companies.join({
        guildId: GUILD_A,
        person: person(USER_B, "bea"),
        company: company.companyId,
        idempotencyKey: "bea-again",
      }).already,
    ).toBe(true);

    app.services.companies.leave({
      guildId: GUILD_A,
      person: person(USER_B, "bea"),
      company: company.companyId,
      idempotencyKey: "bea-leaves",
    });
    expect(
      app.services.companies.join({
        guildId: GUILD_A,
        person: person(USER_C, "cam"),
        company: company.companyId,
        idempotencyKey: "cam-after",
      }).name,
    ).toBe("Roster");

    app.services.universe.updateSettings(GUILD_A, USER_A, { memberCap: 1 });
    expect(
      (
        app.sqlite
          .prepare("SELECT COUNT(*) AS count FROM company_memberships WHERE guild_id = ? AND company_id = ? AND status = 'active'")
          .get(GUILD_A, company.companyId) as { count: number }
      ).count,
    ).toBe(2);
    expect(() =>
      app.services.companies.join({
        guildId: GUILD_A,
        person: person(USER_B, "bea"),
        company: company.companyId,
        idempotencyKey: "bea-over",
      }),
    ).toThrow(/under 1/);
  });
});

describe("concurrent incorporation", () => {
  it("confirms one request twice and rejects a second name", async () => {
    const app = tempApp();
    try {
      primeWork(app.services, GUILD_A, 300, 0);
      app.services.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: "seed" });
      app.services.universe.updateSettings(GUILD_A, USER_A, { filingFee: 40, minStartingCapital: 10 });
      const same = await Promise.all([
        incorporate(app.dbPath, "Same", "race-same"),
        incorporate(app.dbPath, "Same", "race-same"),
      ]);
      expect(same.every((result) => result.ok)).toBe(true);
      expect(new Set(same.map((result) => result.companyId)).size).toBe(1);
      const clash = await Promise.all([
        incorporate(app.dbPath, "Clash", "race-a"),
        incorporate(app.dbPath, "Clash", "race-b"),
      ]);
      expect(clash.filter((result) => result.ok)).toHaveLength(1);
      expect(clash.filter((result) => !result.ok).every((result) => result.code === "CONFLICT")).toBe(true);
      expect(app.sqlite.prepare("SELECT COUNT(*) AS count FROM companies WHERE normalized_name = 'clash'").get()).toEqual({ count: 1 });
      expect(app.services.economy.reconcile(GUILD_A).entrySum).toBe(0);
      expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(300 - 50 - 50);
    } finally {
      app.close();
    }
  });

  it("admits one incorporation when two race for the last slot", async () => {
    const app = tempApp();
    try {
      primeWork(app.services, GUILD_A, 200, 0);
      app.services.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: "seed" });
      app.services.universe.updateSettings(GUILD_A, USER_A, { filingFee: 40, minStartingCapital: 10, corporationCap: 1 });
      const raced = await Promise.all([incorporate(app.dbPath, "Alpha Co", "race-cap-a"), incorporate(app.dbPath, "Beta Co", "race-cap-b")]);
      expect(raced.filter((result) => result.ok)).toHaveLength(1);
      expect(raced.filter((result) => !result.ok).every((result) => result.code === "CONFLICT")).toBe(true);
      expect(app.sqlite.prepare("SELECT COUNT(*) AS count FROM companies WHERE guild_id = ?").get(GUILD_A)).toEqual({ count: 1 });
      expect(walletBalance(app.sqlite, GUILD_A, USER_A)).toBe(150);
      expect(app.services.economy.reconcile(GUILD_A).entrySum).toBe(0);
    } finally {
      app.close();
    }
  });
});

function incorporate(dbPath: string, name: string, idempotencyKey: string): Promise<{ ok: boolean; code?: string; companyId?: string }> {
  return new Promise((resolve, reject) => {
    let message: { ok: boolean; code?: string; companyId?: string } | undefined;
    const child = fork(fileURLToPath(new URL("./incorporate-worker.ts", import.meta.url)), [], {
      execArgv: ["--import", "tsx"],
      stdio: ["inherit", "inherit", "inherit", "ipc"],
    });
    child.on("message", (value: { ok: boolean; code?: string; companyId?: string }) => {
      message = value;
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (!message) reject(new Error(`worker exited ${code} without a result`));
      else resolve(message);
    });
    child.send({ dbPath, guildId: GUILD_A, user: person(USER_A, "ada"), name, idempotencyKey, fee: 40, deposit: 10 });
  });
}
