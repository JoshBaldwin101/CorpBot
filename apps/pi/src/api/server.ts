import { discordAvatarHash, isNotificationFilter, isOverviewRange, MAX_MONEY, snowflakeSchema } from "@corpbot/shared";
import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import type { SqliteDatabase } from "../db/connection.js";
import type { Services } from "../domains/services.js";
import type { DiscordProfile, GuildNickname } from "../domains/universe.js";
import { AppError, errorBody } from "../errors.js";
import { newId, safeEqual } from "../ids.js";
import { forumBlocker, type ForumAdapter } from "../publish/forum.js";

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
  forums?: ForumAdapter;
  onPublicationQueued?: () => void;
  onNotificationQueued?: () => void;
  botStatus?: () => "ready" | "connecting" | "offline";
  lookupUsers?: (userIds: string[]) => Promise<DiscordProfile[]>;
  lookupNicknames?: (guildId: string, userIds: string[]) => Promise<GuildNickname[]>;
  logger?: boolean;
};

export function buildServer(deps: ServerDeps): FastifyInstance {
  const app = Fastify({
    bodyLimit: 65_536,
    requestTimeout: 10_000,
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
    if (error instanceof AppError) return reply.code(error.status).send(errorBody(error));
    if (!deps.logger) request.log.error({ err: error });
    return reply.code(500).send(errorBody(new AppError("INTERNAL", "Something went wrong.", 500)));
  });

  app.setNotFoundHandler((_request, reply) => {
    reply.code(404).send(errorBody(new AppError("NOT_FOUND", "Not found.", 404)));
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
    return { guilds: deps.services.sessions.visibleGuilds(session) };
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
    const view = deps.services.notifications.respond({
      guildId,
      userId: session.userId,
      id: notificationParam(request.params),
      action: body.action,
      via: "web",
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
    const pendingOffers = await withFreshAvatars(
      deps,
      detail.pendingOffers.map((offer) => ({ ...offer, userId: offer.recipientUserId })),
    );
    return {
      ...detail,
      members: await withFreshAvatars(deps, detail.members),
      pendingOffers: pendingOffers.map((offer) => ({
        id: offer.id,
        recipientUserId: offer.recipientUserId,
        name: offer.name,
        avatar: offer.avatar,
        wage: offer.wage,
        expiresAt: offer.expiresAt,
      })),
      moneyUnit: overview.moneyUnit,
      currencySymbol: overview.currencySymbol,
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

function namedUserIds(detail: {
  ceoUserId: string;
  founderUserId: string;
  members: { userId: string }[];
  pendingOffers: { recipientUserId: string }[];
  holdings: { holderType: string; holderId: string }[];
}): string[] {
  return [
    detail.ceoUserId,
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
  if (!allowed) throw new AppError("FORBIDDEN", "A server admin has to do that.", 403);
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
