import { isOverviewRange, snowflakeSchema } from "@corpbot/shared";
import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import type { SqliteDatabase } from "../db/connection.js";
import type { Services } from "../domains/services.js";
import { AppError, errorBody } from "../errors.js";
import { safeEqual } from "../ids.js";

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

export type ServerDeps = {
  services: Services;
  sqlite: SqliteDatabase;
  internalToken: string;
  resolveAdmin: (guildId: string, userId: string) => Promise<boolean>;
  botStatus?: () => "ready" | "connecting" | "offline";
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
    const settings = deps.services.universe.updateSettings(guildId, session.userId, patch);
    const guild = deps.services.universe.getGuild(guildId);
    return { guildId, status: guild?.status ?? "active", settings };
  });

  app.get("/v1/guilds/:guildId/companies", async (request) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    const guildId = guildParam(request.params);
    const overview = deps.services.overview(session, guildId);
    return {
      moneyUnit: overview.moneyUnit,
      currencySymbol: overview.currencySymbol,
      companies: deps.services.companies.list(guildId, session.userId),
    };
  });

  app.get("/v1/guilds/:guildId/companies/:companyId", async (request) => {
    const session = requireSession(deps, request.headers["x-session-hash"]);
    const guildId = guildParam(request.params);
    const overview = deps.services.overview(session, guildId);
    const params = request.params as { companyId?: string };
    if (!params.companyId || !/^c[0-9a-f]{24}$/.test(params.companyId)) {
      throw new AppError("NOT_FOUND", "That company is not in this server.", 404);
    }
    return {
      ...deps.services.companies.detail(guildId, params.companyId, session.userId),
      moneyUnit: overview.moneyUnit,
      currencySymbol: overview.currencySymbol,
    };
  });

  return app;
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

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new AppError("INVALID", parsed.error.issues[0]?.message ?? "That request is not valid.", 422);
  return parsed.data;
}
