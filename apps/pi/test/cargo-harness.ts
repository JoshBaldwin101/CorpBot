import { createHash } from "node:crypto";
import { buildServer } from "../src/api/server.js";
import { writeAccess } from "../src/domains/cargo/access.js";
import { withImmediate } from "../src/db/tx.js";
import { GUILD_A, USER_A, USER_B, eligibleLookup, primeWork, tempApp } from "./helpers.js";

export const REVIEWER = "200000000000000003";
export const ADMIN = "200000000000000004";
export const MANAGE = "200000000000000005";
export const ADMIN_REVIEWER = "200000000000000006";
export const FORMER = "200000000000000011";
export const OUTSIDER = "200000000000000012";

const hashes = {
  owner: createHash("sha256").update("session-owner").digest("hex"),
  player: createHash("sha256").update("session-player").digest("hex"),
  reviewer: createHash("sha256").update("session-reviewer").digest("hex"),
  admin: createHash("sha256").update("session-admin").digest("hex"),
  manage: createHash("sha256").update("session-manage").digest("hex"),
  adminReviewer: createHash("sha256").update("session-admin-reviewer").digest("hex"),
  former: createHash("sha256").update("session-former").digest("hex"),
  outsider: createHash("sha256").update("session-outsider").digest("hex"),
};

export type CargoHarness = Awaited<ReturnType<typeof createCargoHarness>>;

export async function createCargoHarness(options: {
  clock?: () => Date;
  inspectCargoChannel?: (guildId: string, channelId: string) => Promise<{
    id: string;
    guildId: string;
    name: string;
    type: number;
    tags: { id: string; name: string }[];
    requiresTag: boolean;
    canView: boolean;
    canPost: boolean;
    canReadHistory: boolean;
    canSendInThreads: boolean;
    canManageThreads: boolean;
    canEmbed: boolean;
  } | null>;
} = {}) {
  const app = tempApp(options.clock ? { clock: options.clock } : {});
  primeWork(app.services, GUILD_A, 10);
  withImmediate(app.sqlite, () => {
    app.services.universe.ensurePersonUnlocked(GUILD_A, USER_B, "Bea", "Bea");
    app.services.universe.ensurePersonUnlocked(GUILD_A, REVIEWER, "Rae", "Rae");
    app.services.universe.ensurePersonUnlocked(GUILD_A, ADMIN, "Ada", "Ada");
    app.services.universe.ensurePersonUnlocked(GUILD_A, MANAGE, "Mo", "Mo");
    app.services.universe.ensurePersonUnlocked(GUILD_A, ADMIN_REVIEWER, "Ari", "Ari");
    app.services.universe.ensurePersonUnlocked(GUILD_A, FORMER, "Fay", "Fay");
  });
  writeAccess(app.sqlite, { mode: "pilot", guildIds: [GUILD_A] });
  const settings = app.services.cargo.settings.get(GUILD_A);
  app.services.cargo.settings.update(GUILD_A, USER_A, settings.revision, { enabled: true, reviewerRoleId: "300000000000000001" });
  const from = app.services.cargo.settings.addPort(GUILD_A, "Oconomowoc", "OCO");
  const to = app.services.cargo.settings.addPort(GUILD_A, "Milwaukee", "MKE");
  let discordDown = false;
  const roles = new Map<string, { owner: boolean; administrator: boolean; manageGuild: boolean; reviewer: boolean }>([
    [USER_A, { owner: true, administrator: true, manageGuild: true, reviewer: false }],
    [USER_B, { owner: false, administrator: false, manageGuild: false, reviewer: false }],
    [REVIEWER, { owner: false, administrator: false, manageGuild: false, reviewer: true }],
    [ADMIN, { owner: false, administrator: true, manageGuild: true, reviewer: false }],
    [MANAGE, { owner: false, administrator: false, manageGuild: true, reviewer: false }],
    [ADMIN_REVIEWER, { owner: false, administrator: true, manageGuild: true, reviewer: true }],
  ]);
  const server = buildServer({
    services: app.services,
    sqlite: app.sqlite,
    internalToken: "pi-test-token",
    resolveAdmin: async (_guild, userId) => {
      const caps = roles.get(userId);
      return Boolean(caps?.owner || caps?.administrator);
    },
    resolveCargoCapabilities: async (_guild, userId) => {
      if (discordDown) return "unavailable";
      if (userId === FORMER) return "absent";
      return roles.get(userId) ?? { owner: false, administrator: false, manageGuild: false, reviewer: false };
    },
    lookupMember: eligibleLookup({ [FORMER]: { status: "absent" } }),
    inspectCargoChannel:
      options.inspectCargoChannel ??
      (async (_guild, channelId) => ({
        id: channelId,
        guildId: GUILD_A,
        name: channelId === "400000000000000002" ? "mission-submissions" : "cargo-announcement",
        type: channelId === "400000000000000002" ? 15 : 0,
        tags: channelId === "400000000000000002" ? [{ id: "500000000000000001", name: "Cargo" }] : [],
        requiresTag: false,
        canView: true,
        canPost: true,
        canReadHistory: true,
        canSendInThreads: true,
        canManageThreads: true,
        canEmbed: true,
      })),
    listCargoMembers: async (_guild, query = "") => {
      const roster = [
        { id: USER_B, name: "Bea" },
        { id: "200000000000000007", name: "Samantha" },
        { id: "200000000000000008", name: "Witness" },
      ];
      const needle = query.trim().toLowerCase();
      return needle.length >= 2 ? roster.filter((member) => member.name.toLowerCase().includes(needle)) : [];
    },
  });
  const auth = { authorization: "Bearer pi-test-token" };
  async function session(hash: string, userId: string, username: string) {
    await server.inject({
      method: "POST",
      url: "/v1/sessions",
      headers: auth,
      payload: {
        tokenHash: hash,
        userId,
        username,
        globalName: username,
        avatar: null,
        expiresAt: "2099-01-01T00:00:00.000Z",
        guilds: [{ id: GUILD_A, name: "A", icon: null, owner: userId === USER_A, permissions: userId === USER_A ? "8" : "0" }],
      },
    });
  }
  await session(hashes.owner, USER_A, "Owner");
  await session(hashes.player, USER_B, "Bea");
  await session(hashes.reviewer, REVIEWER, "Rae");
  await session(hashes.admin, ADMIN, "Ada");
  await session(hashes.manage, MANAGE, "Mo");
  await session(hashes.adminReviewer, ADMIN_REVIEWER, "Ari");
  await session(hashes.former, FORMER, "Fay");
  await session(hashes.outsider, OUTSIDER, "Out");

  async function call(who: keyof typeof hashes, method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown) {
    const response = await server.inject({
      method,
      url,
      headers: { ...auth, "x-session-hash": hashes[who], ...(payload !== undefined && !(payload instanceof Buffer) ? { "content-type": "application/json" } : {}) },
      payload: payload as never,
    });
    return { status: response.statusCode, body: response.json() as Record<string, unknown>, raw: response };
  }

  return {
    app,
    server,
    from,
    to,
    roles,
    setDiscordDown(value: boolean) {
      discordDown = value;
    },
    call,
    async close() {
      await server.close();
      app.close();
    },
  };
}
