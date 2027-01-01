import { afterEach, describe, expect, it } from "vitest";
import type { ButtonInteraction, Interaction, ModalSubmitInteraction, StringSelectMenuInteraction, UserSelectMenuInteraction } from "discord.js";
import { commandDefinitions } from "../src/bot/definitions.js";
import { executeCommand } from "../src/bot/execute.js";
import {
  expireManageSessions,
  handleManageInteraction,
  manageReplyPayload,
  openManageSession,
  parseManageCustomId,
  parseWholeInput,
  resetManageSessions,
} from "../src/bot/manage.js";
import { relationshipLabel } from "../src/domains/manage.js";
import { newId } from "../src/ids.js";
import { GUILD_A, USER_A, USER_B, person, primeWork, tempApp } from "./helpers.js";
import { USER_C, attest, found as foundGoverned, openGoverned, setShares } from "./governance-fixture.js";

const apps: { close(): void }[] = [];
afterEach(() => {
  resetManageSessions();
  for (const app of apps.splice(0)) app.close();
});

function open() {
  const app = tempApp();
  apps.push(app);
  primeWork(app.services, GUILD_A, 1, 0);
  return app;
}

function found(app: ReturnType<typeof open>, userId: string, username: string, name: string) {
  return app.services.companies.create({
    guildId: GUILD_A,
    founder: person(userId, username),
    name,
    idempotencyKey: `${userId}:${name}`,
  });
}

function labels(view: ReturnType<typeof manageReplyPayload>): string[] {
  return view.components.flatMap((row) =>
    row.components.map((component) => {
      const data = component.toJSON() as { label?: string; placeholder?: string };
      return data.label ?? data.placeholder ?? "";
    }),
  );
}

function customIds(view: ReturnType<typeof manageReplyPayload>): string[] {
  return view.components.flatMap((row) =>
    row.components.map((component) => {
      const data = component.toJSON() as { custom_id?: string; url?: string };
      return data.custom_id ?? data.url ?? "";
    }),
  );
}

type Captured = {
  content?: string | null;
  embeds?: { title?: string; description?: string; color?: number }[];
  components?: unknown[];
  modal?: boolean;
  ephemeral?: boolean;
};

function buttonInteraction(input: {
  customId: string;
  userId?: string;
  captured: Captured;
}): ButtonInteraction {
  const captured = input.captured;
  return {
    customId: input.customId,
    guildId: GUILD_A,
    user: { id: input.userId ?? USER_A, username: "ada", globalName: "Ada", bot: false },
    replied: false,
    deferred: false,
    isButton: () => true,
    isStringSelectMenu: () => false,
    isUserSelectMenu: () => false,
    isModalSubmit: () => false,
    isRepliable: () => true,
    update: async (payload: Captured) => {
      Object.assign(captured, payload);
    },
    reply: async (payload: Captured) => {
      Object.assign(captured, payload);
    },
    followUp: async (payload: Captured) => {
      Object.assign(captured, payload);
    },
    showModal: async () => {
      captured.modal = true;
    },
  } as unknown as ButtonInteraction;
}

function selectInteraction(input: { customId: string; values: string[]; userId?: string; captured: Captured }): StringSelectMenuInteraction {
  const captured = input.captured;
  return {
    customId: input.customId,
    guildId: GUILD_A,
    user: { id: input.userId ?? USER_A, username: "ada", globalName: "Ada", bot: false },
    values: input.values,
    replied: false,
    deferred: false,
    isButton: () => false,
    isStringSelectMenu: () => true,
    isUserSelectMenu: () => false,
    isModalSubmit: () => false,
    isRepliable: () => true,
    update: async (payload: Captured) => {
      Object.assign(captured, payload);
    },
    reply: async (payload: Captured) => {
      Object.assign(captured, payload);
    },
    followUp: async (payload: Captured) => {
      Object.assign(captured, payload);
    },
  } as unknown as StringSelectMenuInteraction;
}

function userSelectInteraction(input: {
  customId: string;
  targetId: string;
  username: string;
  userId?: string;
  captured: Captured;
}): UserSelectMenuInteraction {
  const captured = input.captured;
  const target = { id: input.targetId, username: input.username, globalName: input.username, bot: false };
  return {
    customId: input.customId,
    guildId: GUILD_A,
    user: { id: input.userId ?? USER_A, username: "ada", globalName: "Ada", bot: false },
    users: { first: () => target },
    replied: false,
    deferred: false,
    isButton: () => false,
    isStringSelectMenu: () => false,
    isUserSelectMenu: () => true,
    isModalSubmit: () => false,
    isRepliable: () => true,
    showModal: async () => {
      captured.modal = true;
    },
    reply: async (payload: Captured) => {
      Object.assign(captured, payload);
    },
    followUp: async (payload: Captured) => {
      Object.assign(captured, payload);
    },
  } as unknown as UserSelectMenuInteraction;
}

function modalInteraction(input: {
  customId: string;
  fields: Record<string, string>;
  userId?: string;
  captured: Captured;
}): ModalSubmitInteraction {
  const captured = input.captured;
  return {
    customId: input.customId,
    guildId: GUILD_A,
    user: { id: input.userId ?? USER_A, username: "ada", globalName: "Ada", bot: false },
    replied: false,
    deferred: false,
    isButton: () => false,
    isStringSelectMenu: () => false,
    isUserSelectMenu: () => false,
    isModalSubmit: () => true,
    isFromMessage: () => true,
    isRepliable: () => true,
    fields: {
      getTextInputValue: (id: string) => input.fields[id] ?? "",
    },
    update: async (payload: Captured) => {
      Object.assign(captured, payload);
    },
    reply: async (payload: Captured) => {
      Object.assign(captured, payload);
    },
    followUp: async (payload: Captured) => {
      Object.assign(captured, payload);
    },
  } as unknown as ModalSubmitInteraction;
}

async function click(app: { services: ReturnType<typeof open>["services"] }, customId: string, userId = USER_A) {
  const captured: Captured = {};
  await handleManageInteraction(
    buttonInteraction({ customId, userId, captured }) as unknown as Interaction,
    app.services,
    "https://corpbot.test",
    async (_guildId, targetId) => ({ status: "member", username: targetId, isBot: false }),
  );
  return captured;
}

describe("corporation manage command", () => {
  it("registers manage and retires leave, employment, and profile slash commands", () => {
    const corporation = commandDefinitions.find((command) => command.name === "corporation") as {
      options?: { name: string; description?: string; options?: { name: string; required?: boolean }[] }[];
    };
    expect(corporation.options?.map((option) => option.name)).toEqual(["create", "info", "manage", "members"]);
    const manage = corporation.options?.find((option) => option.name === "manage");
    expect(manage?.description).toBe("Manage your employment, offer shares, and corporate responsibilities.");
    expect(manage?.options?.[0]).toMatchObject({ name: "corporation", required: false });
    const app = open();
    for (const subcommand of ["leave", "offer-employment", "profile-edit"]) {
      const reply = executeCommand(app.services, {
        name: "corporation",
        subcommand,
        guildId: GUILD_A,
        user: person(USER_A, "ada"),
        options: { corporation: "Acme" },
        idempotencyKey: `retired-${subcommand}`,
        origin: "https://corpbot.test",
      });
      expect(reply.content).toContain("/corporation manage");
    }
  });

  it("shows an empty state for a new player and opens the only relevant corporation immediately", () => {
    const app = open();
    const empty = openManageSession(app.services, { guildId: GUILD_A, userId: USER_A });
    const emptyView = manageReplyPayload(app.services, empty, "https://corpbot.test");
    expect(empty.step).toBe("empty");
    expect(labels(emptyView)).toEqual(["Create Corporation", "Open Dashboard"]);
    expect(customIds(emptyView).some((id) => id.includes("/app/100000000000000001/corporations"))).toBe(true);

    const company = found(app, USER_A, "ada", "Josh Corp");
    const session = openManageSession(app.services, { guildId: GUILD_A, userId: USER_A });
    const view = manageReplyPayload(app.services, session, "https://corpbot.test");
    expect(session.companyId).toBe(company.companyId);
    expect(view.embeds[0]?.title).toBe("Josh Corp");
    expect(view.embeds[0]?.description).toBe("Chief Executive • 1,000 shares");
    expect(view.embeds[0]?.color).toBe(0xff8665);
    expect(labels(view)).toEqual(["Open Dashboard", "Offer Employment", "Edit Profile"]);
  });

  it("adapts buttons for employees, shareholders, and a CEO with zero shares", () => {
    const gov = openGoverned();
    apps.push(gov);
    const company = foundGoverned(gov, "Josh Corp");
    gov.services.economy.work({ guildId: GUILD_A, person: person(USER_C, "cam"), idempotencyKey: "fund-c" });
    gov.services.companies.join({ guildId: GUILD_A, person: person(USER_B, "bea"), company: company.companyId, idempotencyKey: "join-b" });
    const employee = gov.services.manage.context(GUILD_A, USER_B, company.companyId);
    expect(relationshipLabel(employee)).toBe("Employee • 0 shares");
    const employeeSession = openManageSession(gov.services, { guildId: GUILD_A, userId: USER_B, corporation: company.companyId });
    expect(labels(manageReplyPayload(gov.services, employeeSession, "https://corpbot.test"))).toEqual(["Open Dashboard", "Leave Corporation"]);

    setShares(gov.sqlite, company.companyId, [
      { userId: USER_A, shares: 900 },
      { userId: USER_B, shares: 25 },
      { userId: USER_C, shares: 75 },
    ]);
    const employeeShares = openManageSession(gov.services, { guildId: GUILD_A, userId: USER_B, corporation: "Josh Corp" });
    expect(manageReplyPayload(gov.services, employeeShares, "https://corpbot.test").embeds[0]?.description).toBe("Employee • 25 shares");
    expect(labels(manageReplyPayload(gov.services, employeeShares, "https://corpbot.test"))).toEqual([
      "Open Dashboard",
      "Manage Shares",
      "Leave Corporation",
    ]);

    const shareholder = openManageSession(gov.services, { guildId: GUILD_A, userId: USER_C, corporation: company.companyId });
    expect(manageReplyPayload(gov.services, shareholder, "https://corpbot.test").embeds[0]?.description).toBe("Shareholder • 75 shares");
    expect(labels(manageReplyPayload(gov.services, shareholder, "https://corpbot.test"))).toEqual(["Open Dashboard", "Manage Shares"]);

    setShares(gov.sqlite, company.companyId, [
      { userId: USER_B, shares: 250 },
      { userId: USER_C, shares: 750 },
    ]);
    const ceo = gov.services.manage.context(GUILD_A, USER_A, company.companyId);
    expect(ceo.isCeo).toBe(true);
    expect(ceo.personalShares).toBe(0);
    expect(relationshipLabel(ceo)).toBe("Chief Executive • 0 shares");
    expect(labels(manageReplyPayload(gov.services, openManageSession(gov.services, { guildId: GUILD_A, userId: USER_A }), "https://corpbot.test"))).toEqual([
      "Open Dashboard",
      "Offer Employment",
      "Edit Profile",
    ]);
  });

  it("lists every relevant corporation once and includes corporate holdings a CEO controls", () => {
    const gov = openGoverned();
    apps.push(gov);
    const first = foundGoverned(gov, "Alpha");
    const second = gov.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_B, "bea"),
      name: "Beta",
      idempotencyKey: "found-beta",
    });
    gov.services.companies.join({ guildId: GUILD_A, person: person(USER_A, "ada"), company: second.companyId, idempotencyKey: "join-beta" });
    const listed = gov.services.manage.listRelevant(GUILD_A, USER_A);
    expect(listed.map((item) => item.name).sort()).toEqual(["Alpha", "Beta"]);
    const picker = openManageSession(gov.services, { guildId: GUILD_A, userId: USER_A });
    expect(picker.step).toBe("pick");
    expect(labels(manageReplyPayload(gov.services, picker, "https://corpbot.test"))).toEqual(["Choose a corporation"]);

    const holder = gov.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_C, "cam"),
      name: "Westwind",
      idempotencyKey: "found-west",
    });
    const shareClass = gov.sqlite.prepare("SELECT id FROM company_share_classes WHERE guild_id = ? AND company_id = ?").get(GUILD_A, first.companyId) as {
      id: string;
    };
    gov.sqlite.prepare("UPDATE share_holdings SET shares = 900 WHERE guild_id = ? AND company_id = ? AND holder_user_id = ?").run(GUILD_A, first.companyId, USER_A);
    gov.sqlite
      .prepare(
        `INSERT INTO share_holdings (guild_id, id, company_id, share_class_id, holder_type, holder_user_id, holder_company_id, shares)
         VALUES (?, ?, ?, ?, 'company', NULL, ?, 100)`,
      )
      .run(GUILD_A, newId("h"), first.companyId, shareClass.id, holder.companyId);
    const holdings = gov.services.manage.context(GUILD_A, USER_C, first.companyId);
    expect(holdings.corporateHoldings).toEqual([{ companyId: holder.companyId, name: "Westwind", shares: 100 }]);
    expect(relationshipLabel(holdings)).toBe("Westwind holdings • 100 shares");
    expect(holdings.canCreateShareOffer).toBe(false);
    expect(labels(manageReplyPayload(gov.services, openManageSession(gov.services, { guildId: GUILD_A, userId: USER_C, corporation: first.companyId }), "https://corpbot.test"))).toEqual([
      "Open Dashboard",
      "Switch corporation",
    ]);
  });

  it("rejects blank prices, confirms gifts, and keeps share offers pending until accepted", async () => {
    expect(() => parseWholeInput("", { allowZero: true, label: "total price" })).toThrow(/whole total price/);
    expect(() => parseWholeInput("1.5", { allowZero: false, label: "share count" })).toThrow(/whole number/);
    expect(parseWholeInput("0", { allowZero: true, label: "total price" })).toBe(0);

    const gov = openGoverned();
    apps.push(gov);
    const company = foundGoverned(gov, "Josh Corp");
    const session = openManageSession(gov.services, { guildId: GUILD_A, userId: USER_A, corporation: company.companyId });
    const home = manageReplyPayload(gov.services, session, "https://corpbot.test");
    expect(labels(home)).toContain("Manage Shares");
    expect(labels(home)).not.toContain("Offer Shares");
    const sharesId = customIds(home).find((id) => parseManageCustomId(id)?.action === "shares");
    expect(sharesId).toBeTruthy();
    await click(gov, sharesId!);
    const afterShares = manageReplyPayload(gov.services, session, "https://corpbot.test");
    expect(labels(afterShares)).toContain("Offer Shares");
    const newIdButton = customIds(afterShares).find((id) => parseManageCustomId(id)?.action === "shares:new");
    await click(gov, newIdButton!);

    const recipientMenu = manageReplyPayload(gov.services, session, "https://corpbot.test");
    const userCustom = customIds(recipientMenu).find((id) => parseManageCustomId(id)?.action === "shares:user");
    const captured: Captured = {};
    await handleManageInteraction(
      userSelectInteraction({ customId: userCustom!, targetId: USER_B, username: "bea", captured }) as unknown as Interaction,
      gov.services,
      "https://corpbot.test",
      async () => ({ status: "member", username: "bea", isBot: false }),
    );
    expect(captured.modal).toBe(true);

    const termsId = `mg:${session.id}:${session.nonce}:shares:terms`;
    const blank: Captured = {};
    await handleManageInteraction(
      modalInteraction({ customId: termsId, fields: { shares: "10", price: "" }, captured: blank }) as unknown as Interaction,
      gov.services,
      "https://corpbot.test",
      async () => ({ status: "member", username: "bea", isBot: false }),
    );
    expect(blank.content).toMatch(/total price/i);

    const excessive: Captured = {};
    await handleManageInteraction(
      modalInteraction({ customId: termsId, fields: { shares: "5000", price: "0" }, captured: excessive }) as unknown as Interaction,
      gov.services,
      "https://corpbot.test",
      async () => ({ status: "member", username: "bea", isBot: false }),
    );
    expect(excessive.content).toMatch(/do not hold/);

    const reviewed: Captured = {};
    await handleManageInteraction(
      modalInteraction({ customId: termsId, fields: { shares: "10", price: "0" }, captured: reviewed }) as unknown as Interaction,
      gov.services,
      "https://corpbot.test",
      async () => ({ status: "member", username: "bea", isBot: false }),
    );
    expect(reviewed.embeds?.[0]?.description).toContain("receive these shares for free");
    const confirmId = `mg:${session.id}:${session.nonce}:shares:ok`;
    const sent = await click(gov, confirmId);
    expect(sent.embeds?.[0]?.title).toBe("Josh Corp");
    const pending = gov.sqlite.prepare("SELECT status, shares, price FROM share_offers WHERE guild_id = ? AND seller_user_id = ?").get(GUILD_A, USER_A) as {
      status: string;
      shares: number;
      price: number;
    };
    expect(pending).toEqual({ status: "pending", shares: 10, price: 0 });
    expect((gov.sqlite.prepare("SELECT shares FROM share_holdings WHERE guild_id = ? AND holder_user_id = ?").get(GUILD_A, USER_A) as { shares: number }).shares).toBe(1000);

    const replay = await click(gov, confirmId);
    expect(replay.content).toMatch(/already updated|expired/);
    expect((gov.sqlite.prepare("SELECT COUNT(*) AS count FROM share_offers WHERE guild_id = ?").get(GUILD_A) as { count: number }).count).toBe(1);

    const offerId = (gov.sqlite.prepare("SELECT id FROM share_offers WHERE guild_id = ?").get(GUILD_A) as { id: string }).id;
    const notificationId = (gov.sqlite.prepare("SELECT notification_id AS id FROM share_offers WHERE id = ?").get(offerId) as { id: string }).id;
    gov.services.notifications.respond({
      guildId: GUILD_A,
      userId: USER_B,
      id: notificationId,
      action: "decline",
      via: "discord",
      now: gov.now(),
    });
    expect((gov.sqlite.prepare("SELECT status FROM share_offers WHERE id = ?").get(offerId) as { status: string }).status).toBe("declined");
  });

  it("lets a seller rescind from Discord and a buyer accept a paid website-visible offer", async () => {
    const gov = openGoverned();
    apps.push(gov);
    primeWork(gov.services, GUILD_A, 500, 0);
    gov.services.economy.work({ guildId: GUILD_A, person: person(USER_B, "bea"), idempotencyKey: "fund-b" });
    const company = foundGoverned(gov, "Josh Corp");
    const created = gov.services.governance.createShareOffer({
      guildId: GUILD_A,
      sellerUserId: USER_A,
      companyId: company.companyId,
      recipient: attest(gov, USER_B, "share_recipient"),
      shares: 20,
      price: 40,
      requestId: "web-offer",
    });
    setShares(gov.sqlite, company.companyId, [{ userId: USER_B, shares: 1000 }]);
    const session = openManageSession(gov.services, { guildId: GUILD_A, userId: USER_A, corporation: company.companyId });
    const view = manageReplyPayload(gov.services, session, "https://corpbot.test");
    expect(labels(view)).toContain("Manage Shares");
    await click(gov, customIds(view).find((id) => parseManageCustomId(id)?.action === "shares")!);
    const pendingView = manageReplyPayload(gov.services, session, "https://corpbot.test");
    expect(JSON.stringify(pendingView.components.map((row) => row.toJSON()))).toContain("Rescind an offer");
    expect(JSON.stringify(pendingView.components.map((row) => row.toJSON()))).toContain("20 shares");
    expect(JSON.stringify(pendingView.components.map((row) => row.toJSON()))).toContain("40 CR");
    const rescindId = customIds(pendingView).find((id) => parseManageCustomId(id)?.action === "shares:rescind");
    const captured: Captured = {};
    await handleManageInteraction(
      selectInteraction({ customId: rescindId!, values: [created.offerId], captured }) as unknown as Interaction,
      gov.services,
      "https://corpbot.test",
      async () => ({ status: "member", username: "ada", isBot: false }),
    );
    expect((gov.sqlite.prepare("SELECT status FROM share_offers WHERE id = ?").get(created.offerId) as { status: string }).status).toBe("rescinded");

    setShares(gov.sqlite, company.companyId, [
      { userId: USER_A, shares: 1000 },
    ]);
    const paid = gov.services.governance.createShareOffer({
      guildId: GUILD_A,
      sellerUserId: USER_A,
      companyId: company.companyId,
      recipient: attest(gov, USER_B, "share_recipient"),
      shares: 5,
      price: 25,
      requestId: "paid-offer",
    });
    const listed = gov.services.governance.listShareOffers(GUILD_A, company.companyId, USER_B);
    expect(listed.offers.some((offer) => offer.id === paid.offerId && offer.price === 25)).toBe(true);
    const notificationId = (gov.sqlite.prepare("SELECT notification_id AS id FROM share_offers WHERE id = ?").get(paid.offerId) as { id: string }).id;
    gov.services.notifications.respond({
      guildId: GUILD_A,
      userId: USER_B,
      id: notificationId,
      action: "accept",
      via: "web",
      now: gov.now(),
      attestation: attest(gov, USER_B, "share_buyer"),
    });
    expect((gov.sqlite.prepare("SELECT shares FROM share_holdings WHERE guild_id = ? AND holder_user_id = ?").get(GUILD_A, USER_B) as { shares: number }).shares).toBe(5);
  });

  it("revalidates leave, employment, and profile permissions after the menu is open", async () => {
    const app = open();
    const company = found(app, USER_A, "ada", "Josh Corp");
    app.services.companies.join({ guildId: GUILD_A, person: person(USER_B, "bea"), company: company.companyId, idempotencyKey: "join-b" });
    const session = openManageSession(app.services, { guildId: GUILD_A, userId: USER_B, corporation: company.companyId });
    const leaveId = customIds(manageReplyPayload(app.services, session, "https://corpbot.test")).find((id) => parseManageCustomId(id)?.action === "leave");
    await click(app, leaveId!, USER_B);
    app.sqlite.prepare("UPDATE companies SET ceo_user_id = ? WHERE guild_id = ? AND id = ?").run(USER_B, GUILD_A, company.companyId);
    const confirm = await click(app, `mg:${session.id}:${session.nonce}:leave:ok`, USER_B);
    expect(confirm.content).toMatch(/cannot leave|chief executive/i);

    const ceoSession = openManageSession(app.services, { guildId: GUILD_A, userId: USER_A, corporation: company.companyId });
    app.sqlite.prepare("UPDATE companies SET ceo_user_id = ? WHERE guild_id = ? AND id = ?").run(USER_B, GUILD_A, company.companyId);
    const hire = await click(app, `mg:${ceoSession.id}:${ceoSession.nonce}:hire`);
    expect(hire.content).toMatch(/management relationship|chief executive|cannot/i);

    const intro = await app.services.companies.updateProfile({
      guildId: GUILD_A,
      actorUserId: USER_B,
      company: company.companyId,
      intro: "Updated by the new CEO",
    });
    expect(intro.name).toBe("Josh Corp");
    await expect(
      app.services.companies.updateProfile({ guildId: GUILD_A, actorUserId: USER_A, company: company.companyId, intro: "Nope" }),
    ).rejects.toThrow(/chief executive/);
  });

  it("sends an employment offer only after confirmation and can rescind it", async () => {
    const app = open();
    const company = found(app, USER_A, "ada", "Josh Corp");
    const session = openManageSession(app.services, { guildId: GUILD_A, userId: USER_A, corporation: company.companyId });
    await click(app, customIds(manageReplyPayload(app.services, session, "https://corpbot.test")).find((id) => parseManageCustomId(id)?.action === "hire")!);
    const hireView = manageReplyPayload(app.services, session, "https://corpbot.test");
    const userCustom = customIds(hireView).find((id) => parseManageCustomId(id)?.action === "hire:user");
    const captured: Captured = {};
    await handleManageInteraction(
      userSelectInteraction({ customId: userCustom!, targetId: USER_B, username: "bea", captured }) as unknown as Interaction,
      app.services,
      "https://corpbot.test",
      async () => ({ status: "member", username: "bea", isBot: false }),
    );
    expect(captured.modal).toBe(true);
    const wage: Captured = {};
    await handleManageInteraction(
      modalInteraction({ customId: `mg:${session.id}:${session.nonce}:hire:wage`, fields: { wage: "12" }, captured: wage }) as unknown as Interaction,
      app.services,
      "https://corpbot.test",
      async () => ({ status: "member", username: "bea", isBot: false }),
    );
    expect(wage.embeds?.[0]?.description).toContain("Daily wage: 12 CR");
    expect((app.sqlite.prepare("SELECT COUNT(*) AS count FROM job_offers WHERE guild_id = ?").get(GUILD_A) as { count: number }).count).toBe(0);
    await click(app, `mg:${session.id}:${session.nonce}:hire:ok`);
    const offer = app.sqlite.prepare("SELECT id, status, wage FROM job_offers WHERE guild_id = ?").get(GUILD_A) as { id: string; status: string; wage: number };
    expect(offer).toMatchObject({ status: "pending", wage: 12 });
    const home = manageReplyPayload(app.services, session, "https://corpbot.test");
    await click(app, customIds(home).find((id) => parseManageCustomId(id)?.action === "hire")!);
    const pendingHome = manageReplyPayload(app.services, session, "https://corpbot.test");
    expect(labels(pendingHome)).toContain("Pending Offers");
    await click(app, customIds(pendingHome).find((id) => parseManageCustomId(id)?.action === "hire:pending")!);
    const pendingView = manageReplyPayload(app.services, session, "https://corpbot.test");
    expect(pendingView.embeds[0]?.description).toContain("Pending employment offers");
    expect(JSON.stringify(pendingView.components.map((row) => row.toJSON()))).toContain("12 CR a day");
    const rescind = customIds(pendingView).find((id) => parseManageCustomId(id)?.action === "hire:rescind");
    const rescinded: Captured = {};
    await handleManageInteraction(
      selectInteraction({ customId: rescind!, values: [offer.id], captured: rescinded }) as unknown as Interaction,
      app.services,
      "https://corpbot.test",
      async () => ({ status: "member", username: "ada", isBot: false }),
    );
    expect((app.sqlite.prepare("SELECT status FROM job_offers WHERE id = ?").get(offer.id) as { status: string }).status).toBe("rescinded");
  });

  it("lets a user switch corporations from the open management menu", async () => {
    const app = open();
    const alpha = found(app, USER_A, "ada", "Alpha");
    const beta = found(app, USER_B, "bea", "Beta");
    app.services.companies.join({ guildId: GUILD_A, person: person(USER_A, "ada"), company: beta.companyId, idempotencyKey: "join-beta" });
    const session = openManageSession(app.services, { guildId: GUILD_A, userId: USER_A, corporation: alpha.companyId });
    const home = manageReplyPayload(app.services, session, "https://corpbot.test");
    expect(home.embeds[0]?.title).toBe("Alpha");
    expect(labels(home)).toContain("Switch corporation");
    const switchId = customIds(home).find((id) => parseManageCustomId(id)?.action === "switch");
    const captured: Captured = {};
    await handleManageInteraction(
      selectInteraction({ customId: switchId!, values: [beta.companyId], captured }) as unknown as Interaction,
      app.services,
      "https://corpbot.test",
      async () => ({ status: "member", username: "ada", isBot: false }),
    );
    expect(captured.embeds?.[0]?.title).toBe("Beta");
    expect(session.companyId).toBe(beta.companyId);
  });

  it("asks the user to rerun /corporation manage after a session expires or the bot restarts", async () => {
    const app = open();
    found(app, USER_A, "ada", "Josh Corp");
    const session = openManageSession(app.services, { guildId: GUILD_A, userId: USER_A });
    const backId = `mg:${session.id}:${session.nonce}:back`;
    expireManageSessions();
    const expired = await click(app, backId);
    expect(expired.content).toBe("That management menu expired. Run /corporation manage again.");

    const restarted = openManageSession(app.services, { guildId: GUILD_A, userId: USER_A });
    const staleId = `mg:${restarted.id}:${restarted.nonce}:back`;
    resetManageSessions();
    const missing = await click(app, staleId);
    expect(missing.content).toBe("That management menu expired. Run /corporation manage again.");
  });
});
