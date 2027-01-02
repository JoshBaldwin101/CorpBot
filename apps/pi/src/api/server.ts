import { discordAvatarHash, isNotificationFilter, isOverviewRange, MAX_MONEY, snowflakeSchema } from "@corpbot/shared";
import { MEMBER_SEARCH_LIMIT, parseMemberSearchQuery, type MemberHit } from "../discord/member-search.js";
import { createAttestation, type AttestationPurpose, type MemberLookup } from "../governance/attestation.js";
import { requireEligibleMembers } from "../discord/membership.js";
import { createRateLimit } from "../governance/limit.js";
import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import type { SqliteDatabase } from "../db/connection.js";
import type { Services } from "../domains/services.js";
import type { DiscordProfile, GuildNickname } from "../domains/universe.js";
import { AppError, errorBody } from "../errors.js";
import { newId, safeEqual } from "../ids.js";
import { forumBlocker, type ForumAdapter } from "../publish/forum.js";
import { registerCargoRoutes } from "./cargo-routes.js";
import type { CargoCapability } from "@corpbot/shared";

const sessionBody = z.object({
  tokenHash: z.string().regex(/^[a-f0-9]{64}$/),
  userId: snowflakeSchema,
  username: z.string().min(1).max(64),
  globalName: z.string().max(64).nullable(),
  avatar: z
    .string()
    .regex(/^(a_)?[0-9a-f]{32}$/i)
    .nullable()
    .optional(),
  expiresAt: z.string().datetime(),
  guilds: z
    .array(
      z.object({
        id: snowflakeSchema,
        name: z.string().max(100),
        icon: z.string().nullable(),
        owner: z.boolean(),
        permissions: z.string().regex(/^[0-9]+$/),
      }),
    )
    .max(200),
});

const settingsPatch = z.record(z.unknown());

const notificationRespondBody = z.object({
  action: z.enum(["accept", "decline"]),
});

const publicationBody = z.object({
  action: z.enum(["publish", "retry", "link"]),
  threadId: snowflakeSchema.optional(),
  messageId: snowflakeSchema.optional(),
});

export type ServerDeps = {
  services: Services;
  sqlite: SqliteDatabase;
  internalToken: string;
  resolveAdmin: (guildId: string, userId: string) => Promise<boolean>;
  resolveCargoCapabilities?: (
    guildId: string,
    userId: string,
    reviewerRoleId: string | null,
    fresh: boolean,
  ) => Promise<CargoCapability | "unavailable" | "absent">;
  forums?: ForumAdapter;
  onPublicationQueued?: () => void;
  onNotificationQueued?: () => void;
  botStatus?: () => "ready" | "connecting" | "offline";
  lookupUsers?: (userIds: string[]) => Promise<DiscordProfile[]>;
  lookupMember?: (guildId: string, userId: string) => Promise<MemberLookup>;
  lookupNicknames?: (guildId: string, userIds: string[]) => Promise<GuildNickname[]>;
  listCargoChannels?: (guildId: string) => Promise<{ id: string; name: string; type: number; tags?: { id: string; name: string }[] }[]>;
  listCargoRoles?: (guildId: string) => Promise<{ id: string; name: string }[]>;
  listCargoMembers?: (
    guildId: string,
    query?: string,
  ) => Promise<{ id: string; name: string; username?: string | null; avatar?: string | null; guildAvatar?: string | null }[]>;
  searchMembers?: (guildId: string, query: string, limit?: number) => Promise<MemberHit[]>;
  readCargoReady?: (guildId: string, userId: string) => Promise<{ voiceChannel: string | null; streaming: boolean | null }>;
  logger?: boolean;
};

export function buildServer(deps: ServerDeps): FastifyInstance {
  const app = Fastify({
    bodyLimit: 65_536,
    requestTimeout: 30_000,
    logger: deps.logger
      ? {
          level: "info",
          redact: ["req.headers.authorization", "req.headers.cookie", "req.headers.cf-access-client-secret"],
        }
      : false,
  });

  app.addHook("onRequest", async (request, reply) => {
    const path = request.url.split("?")[0] ?? "";
    if (path === "/healthz" || path === "/readyz") return;
    const header = request.headers.authorization;
    const token = typeof header === "string" && header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
    if (!safeEqual(token, deps.internalToken)) {
      return reply.code(401).send(errorBody(new AppError("UNAUTHENTICATED", "Unauthorized.", 401)));
    }
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      if (error.status === 503 && error.details?.retryAfter) reply.header("Retry-After", String(error.details.retryAfter));
      return reply.code(error.status).send(errorBody(error));
    }
    if (!deps.logger) request.log.error({ err: error });
    return reply.code(500).send(errorBody(new AppError("INTERNAL", "Something went wrong.", 500)));
  });

  app.setNotFoundHandler((_request, reply) => {
    reply.code(404).send(errorBody(new AppError("NOT_FOUND", "Not found.", 404)));
  });

  app.addContentTypeParser("application/octet-stream", { parseAs: "buffer", bodyLimit: 4_100_000 }, (_request, body, done) => {
    done(null, body);
  });

  app.get("/healthz", async () => ({ ok: true }));
  app.get("/readyz", async () => ({ ok: true, bot: deps.botStatus?.() ?? "offline" }));

  app.post("/v1/sessions", async (request) => {
    const body = parseBody(sessionBody, request.body);
    return deps.services.sessions.create(body);
  });

  app.delete("/v1/sessions/current", async (request) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    deps.services.sessions.revoke(session.tokenHash);
    return { ok: true };
  });

  app.get("/v1/me", async (request) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    return { user: { id: session.userId, username: session.username, globalName: session.globalName, avatar: session.avatar } };
  });

  app.get("/v1/guilds", async (request) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    return {
      guilds: deps.services.sessions.visibleGuilds(session).map((guild) => ({
        ...guild,
        cargoVisible: guild.botInstalled ? deps.services.cargo.runs.visible(guild.id, session.userId) : false,
      })),
    };
  });

  app.get("/v1/guilds/:guildId/overview", async (request) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    return deps.services.overview(session, guildParam(request.params));
  });

  app.get("/v1/guilds/:guildId/overview/history", async (request) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    const range = (request.query as { range?: string }).range ?? "";
    if (!isOverviewRange(range)) throw new AppError("INVALID", "That range is not valid.", 422);
    return deps.services.overviewHistory(session, guildParam(request.params), range);
  });

  app.get("/v1/guilds/:guildId/notifications/summary", async (request) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    const guildId = guildParam(request.params);
    deps.services.overview(session, guildId);
    const summary = deps.services.notifications.summary(guildId, session.userId);
    deps.onNotificationQueued?.();
    return summary;
  });

  app.get("/v1/guilds/:guildId/notifications", async (request) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    const guildId = guildParam(request.params);
    deps.services.overview(session, guildId);
    const query = request.query as { filter?: unknown; limit?: unknown; cursor?: unknown };
    const filter = typeof query.filter === "string" ? query.filter : "all";
    if (!isNotificationFilter(filter)) throw new AppError("INVALID", "That notification filter is not available.", 422);
    const limit = query.limit === undefined ? undefined : Number(query.limit);
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 50)) {
      throw new AppError("INVALID", "Ask for between 1 and 50 notifications.", 422);
    }
    const cursor = typeof query.cursor === "string" ? query.cursor : undefined;
    const page = deps.services.notifications.list({ guildId, userId: session.userId, filter, limit, cursor });
    deps.onNotificationQueued?.();
    return page;
  });

  app.get("/v1/guilds/:guildId/notifications/:notificationId", async (request) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    const guildId = guildParam(request.params);
    deps.services.overview(session, guildId);
    const view = deps.services.notifications.get(guildId, session.userId, notificationParam(request.params));
    deps.onNotificationQueued?.();
    return view;
  });

  app.post("/v1/guilds/:guildId/notifications/:notificationId/read", async (request) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    const guildId = guildParam(request.params);
    deps.services.overview(session, guildId);
    return deps.services.notifications.markRead(guildId, session.userId, notificationParam(request.params));
  });

  app.post("/v1/guilds/:guildId/notifications/:notificationId/respond", async (request) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    const guildId = guildParam(request.params);
    deps.services.overview(session, guildId);
    const body = parseBody(notificationRespondBody, request.body);
    const notificationId = notificationParam(request.params);
    const existing = deps.services.notifications.presentById(guildId, notificationId);
    const attestation =
      body.action === "accept" && existing?.kind === "share_offer"
        ? await attest(deps, guildId, session.userId, "share_buyer")
        : body.action === "accept" && existing?.kind === "ceo_offer"
          ? await attest(deps, guildId, session.userId, "ceo_recipient")
          : body.action === "accept" && existing?.kind === "job_offer"
            ? await attest(deps, guildId, session.userId, "job_recipient")
            : undefined;
    const view = deps.services.notifications.respond({
      guildId,
      userId: session.userId,
      id: notificationId,
      action: body.action,
      via: "web",
      attestation,
    });
    deps.onNotificationQueued?.();
    return view;
  });

  app.get("/v1/guilds/:guildId/transactions", async (request) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    const limit = Number((request.query as { limit?: string }).limit ?? "20");
    return { transactions: deps.services.transactions(session, guildParam(request.params), limit) };
  });

  app.get("/v1/guilds/:guildId/settings", async (request) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    const guildId = guildParam(request.params);
    await assertAdmin(deps, session.userId, guildId);
    const guild = deps.services.universe.getGuild(guildId);
    if (!guild || guild.status === "removed") throw new AppError("NOT_FOUND", "CorpBot is not in this server.", 404);
    return { guildId, status: guild.status, settings: deps.services.universe.getSettings(guildId) };
  });

  app.patch("/v1/guilds/:guildId/settings", async (request) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    const guildId = guildParam(request.params);
    await assertAdmin(deps, session.userId, guildId);
    const patch = parseBody(settingsPatch, request.body);
    await assertForumChange(deps, guildId, patch);
    const settings = deps.services.universe.updateSettings(guildId, session.userId, patch);
    const guild = deps.services.universe.getGuild(guildId);
    return { guildId, status: guild?.status ?? "active", settings };
  });

  app.get("/v1/guilds/:guildId/forums", async (request) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    const guildId = guildParam(request.params);
    await assertAdmin(deps, session.userId, guildId);
    if (!deps.forums) return { forums: [] };
    const forums = await deps.forums.listForums(guildId);
    return {
      forums: forums.map((forum) => {
        const reason = forumBlocker(forum, guildId);
        return { id: forum.id, name: forum.name, suitable: reason === null, reason };
      }),
    };
  });

  app.get("/v1/guilds/:guildId/publications", async (request) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    const guildId = guildParam(request.params);
    await assertAdmin(deps, session.userId, guildId);
    deps.services.overview(session, guildId);
    return { publications: deps.services.companies.listPublications(guildId) };
  });

  registerCompanyRoutes(app, deps, "companies");
  registerCompanyRoutes(app, deps, "corporations");
  registerGovernanceRoutes(app, deps);
  registerCargoRoutes(app, {
    services: deps.services,
    requireSession: (header) => requireSession(deps, header),
    guildParam,
    parseBody,
    resolveCargoCapabilities: deps.resolveCargoCapabilities,
    listChannels: deps.listCargoChannels,
    listRoles: deps.listCargoRoles,
    listMembers: deps.listCargoMembers,
    readReady: deps.readCargoReady,
    lookupMember: deps.lookupMember,
  });

  app.get("/v1/guilds/:guildId/corporations/:companyId/logo", async (request, reply) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    const guildId = guildParam(request.params);
    const companyId = companyParam(request.params);
    deps.services.overview(session, guildId);
    const logo = deps.services.companies.readLogo(guildId, companyId);
    if (!logo) throw new AppError("NOT_FOUND", "That corporation has no logo.", 404);
    return reply
      .header("content-type", logo.contentType)
      .header("cache-control", "private, max-age=31536000, immutable")
      .header("x-content-type-options", "nosniff")
      .send(logo.bytes);
  });

  app.post("/v1/guilds/:guildId/corporations/:companyId/publication", async (request) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    const guildId = guildParam(request.params);
    const companyId = companyParam(request.params);
    await assertAdmin(deps, session.userId, guildId);
    const body = parseBody(publicationBody, request.body);
    if (body.action === "link") {
      if (!body.threadId || !body.messageId) throw new AppError("INVALID", "Name the thread and the starter message.", 422);
      if (!deps.forums) throw new AppError("UNAVAILABLE", "CorpBot can't reach Discord right now.", 503);
      const settings = deps.services.universe.getSettings(guildId);
      const thread = await deps.forums.inspectThread(body.threadId);
      const starter = await deps.forums.readStarter(body.threadId, body.messageId);
      const marker = `/app/${guildId}/corporations/${companyId}`;
      if (!thread || thread.locked || !settings.forumChannelId || thread.parentId !== settings.forumChannelId) {
        throw new AppError("INVALID", "That post is not an open thread in this server's forum.", 422);
      }
      if (!starter?.authorIsBot || !starter.content.includes(marker)) {
        throw new AppError("INVALID", "That post is not this corporation's bot listing.", 422);
      }
      return deps.services.companies.linkPublication({
        guildId,
        companyId,
        threadId: body.threadId,
        messageId: body.messageId,
        forumChannelId: settings.forumChannelId,
      });
    }
    const result = deps.services.companies.requestPublish({
      guildId,
      actorUserId: session.userId,
      company: companyId,
      asAdmin: true,
    });
    deps.onPublicationQueued?.();
    return result;
  });

  return app;
}

function registerCompanyRoutes(app: FastifyInstance, deps: ServerDeps, prefix: "companies" | "corporations"): void {
  app.get(`/v1/guilds/:guildId/${prefix}`, async (request) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    const guildId = guildParam(request.params);
    const overview = deps.services.overview(session, guildId);
    const query = (request.query as { q?: string }).q ?? "";
    if (query.length > 40) throw new AppError("INVALID", "Search for a shorter name.", 422);
    return {
      moneyUnit: overview.moneyUnit,
      currencySymbol: overview.currencySymbol,
      companies: deps.services.companies.list(guildId, session.userId, query),
    };
  });

  app.get(`/v1/guilds/:guildId/${prefix}/:companyId`, async (request) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    const guildId = guildParam(request.params);
    const overview = deps.services.overview(session, guildId);
    const companyId = companyParam(request.params);
    let detail = deps.services.companies.detail(guildId, companyId, session.userId);
    if (await refreshNicknames(deps, guildId, namedUserIds(detail))) {
      detail = deps.services.companies.detail(guildId, companyId, session.userId);
    }
    const fresh = await withFreshCompanyAvatars(deps, detail);
    return {
      ...fresh,
      moneyUnit: overview.moneyUnit,
      currencySymbol: overview.currencySymbol,
      capabilities: { governance: deps.services.governanceGate.capabilities() },
    };
  });

  app.patch(`/v1/guilds/:guildId/${prefix}/:companyId/members/:userId/wage`, async (request) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    const guildId = guildParam(request.params);
    deps.services.overview(session, guildId);
    const companyId = companyParam(request.params);
    const userId = memberParam(request.params);
    const body = parseBody(z.object({ wage: z.number().int().min(0).max(MAX_MONEY) }), request.body);
    return deps.services.companies.setWage({
      guildId,
      actorUserId: session.userId,
      companyId,
      userId,
      wage: body.wage,
    });
  });

  app.post(`/v1/guilds/:guildId/${prefix}/:companyId/members/:userId/fire`, async (request) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    const guildId = guildParam(request.params);
    deps.services.overview(session, guildId);
    const companyId = companyParam(request.params);
    const userId = memberParam(request.params);
    parseBody(z.object({}), request.body ?? {});
    const fired = deps.services.companies.fire({
      guildId,
      actorUserId: session.userId,
      companyId,
      userId,
    });
    deps.onNotificationQueued?.();
    return fired;
  });

  app.post(`/v1/guilds/:guildId/${prefix}/:companyId/members/:userId/leave`, async (request) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    const guildId = guildParam(request.params);
    deps.services.overview(session, guildId);
    const companyId = companyParam(request.params);
    const userId = memberParam(request.params);
    if (userId !== session.userId) throw new AppError("FORBIDDEN", "You can only leave a corporation yourself.", 403);
    parseBody(z.object({}), request.body ?? {});
    return deps.services.companies.leave({
      guildId,
      person: { userId: session.userId, username: session.username, globalName: session.globalName },
      company: companyId,
      idempotencyKey: newId("web-leave"),
    });
  });

  app.post(`/v1/guilds/:guildId/${prefix}/:companyId/offers/:offerId/rescind`, async (request) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    const guildId = guildParam(request.params);
    deps.services.overview(session, guildId);
    const companyId = companyParam(request.params);
    const offerId = offerParam(request.params);
    parseBody(z.object({}), request.body ?? {});
    const rescinded = deps.services.jobOffers.rescind({
      guildId,
      actorUserId: session.userId,
      companyId,
      offerId,
    });
    deps.onNotificationQueued?.();
    return rescinded;
  });

  app.post(`/v1/guilds/:guildId/${prefix}/:companyId/offers`, async (request) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    const guildId = guildParam(request.params);
    deps.services.overview(session, guildId);
    const companyId = companyParam(request.params);
    const body = parseBody(
      z.object({
        recipientUserId: snowflakeSchema,
        wage: z.number().int().min(0).max(MAX_MONEY),
        requestId: z.string().min(8).max(80),
      }),
      request.body,
    );
    const checked = await requireEligibleMembers(deps.lookupMember, guildId, [
      { userId: session.userId, role: "actor" },
      { userId: body.recipientUserId, role: "recipient" },
    ]);
    const recipientLookup = checked.get(body.recipientUserId);
    if (!recipientLookup) throw new AppError("UNAVAILABLE", "Discord could not confirm that member. Try again.", 503);
    const recipient = {
      userId: body.recipientUserId,
      username: recipientLookup.username?.trim() || "Member",
      globalName: recipientLookup.globalName ?? null,
      isBot: false,
    };
    const sent = deps.services.jobOffers.send({
      guildId,
      actor: { userId: session.userId, username: session.username, globalName: session.globalName },
      company: companyId,
      recipient,
      wage: body.wage,
      idempotencyKey: body.requestId,
    });
    deps.onNotificationQueued?.();
    return sent;
  });

  app.patch(`/v1/guilds/:guildId/${prefix}/:companyId/profile`, { bodyLimit: 36_000_000 }, async (request) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    const guildId = guildParam(request.params);
    deps.services.overview(session, guildId);
    const companyId = companyParam(request.params);
    const body = parseBody(
      z.object({
        intro: z.string().max(300).optional(),
        removeLogo: z.boolean().optional(),
        logo: z.string().min(1).max(34_000_000).optional(),
      }),
      request.body,
    );
    const updated = await deps.services.companies.updateProfile({
      guildId,
      actorUserId: session.userId,
      company: companyId,
      intro: body.intro,
      logo: body.logo ? decodeLogo(body.logo) : null,
      removeLogo: body.removeLogo === true,
    });
    deps.onPublicationQueued?.();
    return updated;
  });

  app.get(`/v1/guilds/:guildId/${prefix}/:companyId/people-search`, async (request) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    const guildId = guildParam(request.params);
    deps.services.overview(session, guildId);
    const companyId = companyParam(request.params);
    const company = deps.services.companies.detail(guildId, companyId, session.userId);
    if (!company.isCeo) throw new AppError("FORBIDDEN", "Only the chief executive can change this corporation.", 403);
    const query = ((request.query as { q?: string }).q ?? "").trim();
    if (!parseMemberSearchQuery(query).query) throw new AppError("INVALID", "Enter at least two characters.", 422);
    governanceLooks.hit(`people:${session.userId}:${guildId}`);
    return { members: await searchGuildPeople(deps, guildId, query, MEMBER_SEARCH_LIMIT) };
  });
}

const AVATAR_LOOKUP_MS = 2500;

async function withFreshAvatars<T extends { userId: string; avatar: string | null }>(deps: ServerDeps, members: T[]): Promise<T[]> {
  if (!deps.lookupUsers || members.length === 0) return members;
  const unknown = deps.services.universe.unknownAvatarIds(members.map((member) => member.userId));
  if (unknown.length === 0) return members;
  const found = await lookupProfiles(deps.services.universe.rememberUsers, deps.lookupUsers, unknown);
  if (found.length === 0) return members;
  const hashes = new Map(found.map((user) => [user.userId, discordAvatarHash(user.avatar)]));
  return members.map((member) => (hashes.has(member.userId) ? { ...member, avatar: hashes.get(member.userId) ?? null } : member));
}

async function withFreshCompanyAvatars<
  T extends {
    ceoUserId: string | null;
    ceoAvatar?: string | null;
    members: { userId: string; avatar: string | null }[];
    pendingOffers: { recipientUserId: string; avatar: string | null }[];
    holdings: { holderType: string; holderId: string; avatar: string | null }[];
  },
>(deps: ServerDeps, detail: T): Promise<T> {
  const refreshed = await withFreshAvatars(deps, [
    ...detail.members,
    ...detail.pendingOffers.map((offer) => ({ userId: offer.recipientUserId, avatar: offer.avatar })),
    ...detail.holdings
      .filter((holding) => holding.holderType === "user")
      .map((holding) => ({ userId: holding.holderId, avatar: holding.avatar })),
    ...(detail.ceoUserId ? [{ userId: detail.ceoUserId, avatar: detail.ceoAvatar ?? null }] : []),
  ]);
  const hashes = new Map(refreshed.map((person) => [person.userId, person.avatar]));
  return {
    ...detail,
    ceoAvatar: detail.ceoUserId && hashes.has(detail.ceoUserId) ? (hashes.get(detail.ceoUserId) ?? null) : detail.ceoAvatar,
    members: detail.members.map((member) => (hashes.has(member.userId) ? { ...member, avatar: hashes.get(member.userId) ?? null } : member)),
    pendingOffers: detail.pendingOffers.map((offer) =>
      hashes.has(offer.recipientUserId) ? { ...offer, avatar: hashes.get(offer.recipientUserId) ?? null } : offer,
    ),
    holdings: detail.holdings.map((holding) =>
      holding.holderType === "user" && hashes.has(holding.holderId) ? { ...holding, avatar: hashes.get(holding.holderId) ?? null } : holding,
    ),
  };
}

const governanceLooks = createRateLimit();
const governanceRequest = z.object({ requestId: z.string().min(8).max(80) });

function registerGovernanceRoutes(app: FastifyInstance, deps: ServerDeps): void {
  const base = "/v1/guilds/:guildId/corporations/:companyId";
  app.get(`${base}/governance`, async (request) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    const guildId = guildParam(request.params);
    deps.services.overview(session, guildId);
    const companyId = companyParam(request.params);
    let view = deps.services.governance.view(guildId, companyId, session.userId);
    if (await refreshNicknames(deps, guildId, governanceUserIds(view))) {
      view = deps.services.governance.view(guildId, companyId, session.userId);
    }
    return view;
  });
  app.get(`${base}/share-offers`, async (request) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    const guildId = guildParam(request.params);
    deps.services.overview(session, guildId);
    const companyId = companyParam(request.params);
    let offers = deps.services.governance.listShareOffers(guildId, companyId, session.userId);
    const userIds = offers.offers.flatMap((offer) => [offer.recipientUserId, offer.sellerUserId]);
    if (await refreshNicknames(deps, guildId, userIds)) {
      offers = deps.services.governance.listShareOffers(guildId, companyId, session.userId);
    }
    return offers;
  });
  app.post(`${base}/share-offers`, async (request) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    const guildId = guildParam(request.params);
    deps.services.overview(session, guildId);
    const body = parseBody(governanceRequest.extend({ recipientUserId: snowflakeSchema, shares: z.number().int().positive(), price: z.number().int().nonnegative() }), request.body);
    governanceLooks.hit(`${session.userId}:${guildId}`);
    await requireEligibleMembers(deps.lookupMember, guildId, [{ userId: session.userId, role: "actor" }]);
    const created = deps.services.governance.createShareOffer({
      guildId,
      sellerUserId: session.userId,
      companyId: companyParam(request.params),
      recipient: await attest(deps, guildId, body.recipientUserId, "share_recipient"),
      shares: body.shares,
      price: body.price,
      requestId: body.requestId,
    });
    deps.onNotificationQueued?.();
    return created;
  });
  app.post(`${base}/share-offers/:offerId/rescind`, async (request) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    const guildId = guildParam(request.params);
    deps.services.overview(session, guildId);
    const offerId = (request.params as { offerId?: string }).offerId ?? "";
    if (!/^so[0-9a-f]{24}$/.test(offerId)) throw new AppError("NOT_FOUND", "That offer is not in this server.", 404);
    return deps.services.governance.rescindShareOffer({ guildId, sellerUserId: session.userId, companyId: companyParam(request.params), offerId });
  });
  app.post(`${base}/succession/start`, async (request) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    const guildId = guildParam(request.params);
    deps.services.overview(session, guildId);
    const body = parseBody(governanceRequest.extend({ basisProcessId: z.string().nullable() }), request.body);
    governanceLooks.hit(`${session.userId}:${guildId}`);
    const started = deps.services.governance.start({
      guildId,
      actorUserId: session.userId,
      companyId: companyParam(request.params),
      requestId: body.requestId,
      basisProcessId: body.basisProcessId,
      initiator: await attest(deps, guildId, session.userId, "initiator"),
    });
    deps.onNotificationQueued?.();
    return started;
  });
  app.post(`${base}/succession/vote`, async (request) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    const guildId = guildParam(request.params);
    deps.services.overview(session, guildId);
    const body = parseBody(
      governanceRequest.extend({ processId: z.string().min(1), roundId: z.string().min(1), candidateUserId: snowflakeSchema.optional(), clear: z.boolean().optional() }),
      request.body,
    );
    governanceLooks.hit(`${session.userId}:${guildId}`);
    const voter = await attest(deps, guildId, session.userId, "voter");
    if (body.clear) {
      return deps.services.governance.clearBallot({
        guildId,
        voterUserId: session.userId,
        companyId: companyParam(request.params),
        processId: body.processId,
        roundId: body.roundId,
        requestId: body.requestId,
        voter,
      });
    }
    if (!body.candidateUserId) throw new AppError("INVALID", "Choose a candidate.", 422);
    const voted = deps.services.governance.vote({
      guildId,
      voterUserId: session.userId,
      companyId: companyParam(request.params),
      processId: body.processId,
      roundId: body.roundId,
      candidateUserId: body.candidateUserId,
      requestId: body.requestId,
      voter,
      candidate: await attest(deps, guildId, body.candidateUserId, "candidate"),
    });
    deps.onNotificationQueued?.();
    return voted;
  });
  app.post(`${base}/resign`, async (request) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    const guildId = guildParam(request.params);
    deps.services.overview(session, guildId);
    const body = parseBody(governanceRequest.extend({ leadershipVersion: z.number().int().nonnegative() }), request.body);
    const resigned = deps.services.governance.resign({
      guildId,
      actorUserId: session.userId,
      companyId: companyParam(request.params),
      requestId: body.requestId,
      leadershipVersion: body.leadershipVersion,
    });
    deps.onNotificationQueued?.();
    deps.onPublicationQueued?.();
    return resigned;
  });
  app.get(`${base}/member-search`, async (request) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    const guildId = guildParam(request.params);
    deps.services.overview(session, guildId);
    deps.services.governanceGate.assertOpen();
    const query = ((request.query as { q?: string }).q ?? "").trim();
    if (!parseMemberSearchQuery(query).query) throw new AppError("INVALID", "Enter at least two characters.", 422);
    governanceLooks.hit(`search:${session.userId}:${guildId}`);
    return { members: await searchGuildPeople(deps, guildId, query, MEMBER_SEARCH_LIMIT) };
  });
}

async function attest(deps: ServerDeps, guildId: string, userId: string, purpose: AttestationPurpose) {
  if (!deps.lookupMember) throw new AppError("UNAVAILABLE", "Discord could not confirm that member. Try again.", 503);
  try {
    return createAttestation({ guildId, subjectUserId: userId, purpose, lookup: await deps.lookupMember(guildId, userId) });
  } catch {
    return createAttestation({ guildId, subjectUserId: userId, purpose, lookup: { status: "unknown" } });
  }
}

async function searchGuildPeople(deps: ServerDeps, guildId: string, query: string, limit: number) {
  if (!deps.searchMembers) throw new AppError("UNAVAILABLE", "Discord could not search members. Try again.", 503);
  return deps.searchMembers(guildId, query, limit);
}

function decodeLogo(value: string): Buffer {
  const trimmed = value.trim();
  const comma = trimmed.indexOf(",");
  const raw = trimmed.startsWith("data:") && comma >= 0 ? trimmed.slice(comma + 1) : trimmed;
  if (!raw || raw.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) {
    throw new AppError("INVALID", "That logo could not be read.", 422);
  }
  const bytes = Buffer.from(raw, "base64");
  if (bytes.length === 0) throw new AppError("INVALID", "That logo could not be read.", 422);
  return bytes;
}

function governanceUserIds(view: {
  ceoUserId: string | null;
  restricted: null | {
    candidates: { userId: string }[];
    ballots: { voterUserId: string; candidateUserId: string }[] | null;
    pendingOffer: { recipientUserId: string } | null;
    history: { winnerUserId: string | null }[];
  };
}): string[] {
  const ids = [view.ceoUserId ?? ""];
  const restricted = view.restricted;
  if (!restricted) return ids;
  ids.push(...restricted.candidates.map((candidate) => candidate.userId));
  if (restricted.ballots) {
    for (const ballot of restricted.ballots) ids.push(ballot.voterUserId, ballot.candidateUserId);
  }
  if (restricted.pendingOffer) ids.push(restricted.pendingOffer.recipientUserId);
  for (const round of restricted.history) {
    if (round.winnerUserId) ids.push(round.winnerUserId);
  }
  return ids;
}

function namedUserIds(detail: {
  ceoUserId: string | null;
  founderUserId: string;
  members: { userId: string }[];
  pendingOffers: { recipientUserId: string }[];
  holdings: { holderType: string; holderId: string }[];
}): string[] {
  return [
    detail.ceoUserId ?? "",
    detail.founderUserId,
    ...detail.members.map((member) => member.userId),
    ...detail.pendingOffers.map((offer) => offer.recipientUserId),
    ...detail.holdings.filter((holding) => holding.holderType === "user").map((holding) => holding.holderId),
  ];
}

async function refreshNicknames(deps: ServerDeps, guildId: string, userIds: string[]): Promise<boolean> {
  if (!deps.lookupNicknames) return false;
  if (deps.services.universe.getSettings(guildId).memberName !== "nickname") return false;
  const ids = [...new Set(userIds)].filter((userId) => snowflakeSchema.safeParse(userId).success).slice(0, 50);
  if (ids.length === 0) return false;
  const found = await lookupWithin(AVATAR_LOOKUP_MS, deps.lookupNicknames(guildId, ids), [] as GuildNickname[]);
  if (found.length === 0) return false;
  try {
    deps.services.universe.rememberNicknames(guildId, found);
  } catch {
    return false;
  }
  return true;
}

function lookupWithin<T>(ms: number, work: Promise<T>, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      settled = true;
      resolve(fallback);
    }, ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        if (!settled) resolve(value);
      },
      () => {
        clearTimeout(timer);
        if (!settled) resolve(fallback);
      },
    );
  });
}

function lookupProfiles(
  remember: (users: DiscordProfile[]) => void,
  lookup: (userIds: string[]) => Promise<DiscordProfile[]>,
  userIds: string[],
): Promise<DiscordProfile[]> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      settled = true;
      resolve([]);
    }, AVATAR_LOOKUP_MS);
    lookup(userIds).then(
      (users) => {
        clearTimeout(timer);
        const profiles = Array.isArray(users) ? users : [];
        try {
          if (profiles.length > 0) remember(profiles);
        } catch {
          // The page can still show the pictures from this response.
        }
        if (!settled) resolve(profiles);
      },
      () => {
        clearTimeout(timer);
        if (!settled) resolve([]);
      },
    );
  });
}

async function assertForumChange(deps: ServerDeps, guildId: string, patch: Record<string, unknown>): Promise<void> {
  if (!Object.prototype.hasOwnProperty.call(patch, "forumChannelId") || patch.forumChannelId === null) return;
  const forumId = snowflakeSchema.safeParse(patch.forumChannelId);
  if (!forumId.success) throw new AppError("INVALID", "That forum is not in this server.", 422);
  if (!deps.forums) throw new AppError("UNAVAILABLE", "CorpBot can't reach Discord right now.", 503);
  const forum = await deps.forums.getForum(guildId, forumId.data);
  const blocker = forumBlocker(forum, guildId);
  if (blocker) throw new AppError("INVALID", blocker, 422);
}

function requireSession(deps: ServerDeps, header: string | string[] | undefined) {
  const hash = Array.isArray(header) ? header[0] : header;
  if (!hash || !/^[a-f0-9]{64}$/.test(hash)) throw new AppError("UNAUTHENTICATED", "Sign in required.", 401);
  const session = deps.services.sessions.resolve(hash);
  if (!session) throw new AppError("UNAUTHENTICATED", "Sign in required.", 401);
  return session;
}

async function assertAdmin(deps: ServerDeps, userId: string, guildId: string): Promise<void> {
  const allowed = await deps.resolveAdmin(guildId, userId);
  if (!allowed) throw new AppError("FORBIDDEN", "The server owner or an Administrator has to do that.", 403);
}

function guildParam(params: unknown): string {
  const guildId = (params as { guildId?: string }).guildId ?? "";
  if (!snowflakeSchema.safeParse(guildId).success) throw new AppError("NOT_FOUND", "That server is not available.", 404);
  return guildId;
}

function companyParam(params: unknown): string {
  const companyId = (params as { companyId?: string }).companyId ?? "";
  if (!/^c[0-9a-f]{24}$/.test(companyId)) throw new AppError("NOT_FOUND", "That corporation is not in this server.", 404);
  return companyId;
}

function notificationParam(params: unknown): string {
  const id = (params as { notificationId?: string }).notificationId ?? "";
  if (!/^n[0-9a-f]{24}$/.test(id)) throw new AppError("NOT_FOUND", "That notification is not in this server.", 404);
  return id;
}

function memberParam(params: unknown): string {
  const userId = (params as { userId?: string }).userId ?? "";
  if (!snowflakeSchema.safeParse(userId).success) throw new AppError("NOT_FOUND", "That member is not in this corporation.", 404);
  return userId;
}

function offerParam(params: unknown): string {
  const offerId = (params as { offerId?: string }).offerId ?? "";
  if (!/^o[0-9a-f]{24}$/.test(offerId)) throw new AppError("NOT_FOUND", "That offer is not in this server.", 404);
  return offerId;
}

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new AppError("INVALID", parsed.error.issues[0]?.message ?? "That request is not valid.", 422);
  return parsed.data;
}
