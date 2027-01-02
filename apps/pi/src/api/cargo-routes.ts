import {
  cargoActionBodySchema,
  cargoDraftBodySchema,
  cargoEvidenceIdSchema,
  cargoEvidenceRequestIdSchema,
  cargoFindingIdSchema,
  cargoPortIdSchema,
  cargoRecategorizeBodySchema,
  cargoRequestIdSchema,
  cargoReviewActionBodySchema,
  cargoRunIdSchema,
  cargoStartBodySchema,
  cargoVesselIdSchema,
  snowflakeSchema,
} from "@corpbot/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Services } from "../domains/services.js";
import { hasCargoReviewerAccess } from "@corpbot/shared";
import type { Actor } from "../domains/cargo/runs.js";
import { parseMemberSearchQuery } from "../discord/member-search.js";
import { requireEligibleMembers, type MembershipLookup } from "../discord/membership.js";
import { AppError } from "../errors.js";
import { cargoAnnouncementBlocker, cargoForumSettingsBlocker, type CargoChannelInspection } from "../cargo/channel-inspect.js";
import { createRateLimit } from "../governance/limit.js";
import type { SessionView } from "../domains/sessions.js";

type Caps = Actor["capabilities"];

export type CargoRouteDeps = {
  services: Services;
  requireSession: (header: string | string[] | undefined) => SessionView;
  guildParam: (params: unknown) => string;
  parseBody: <T>(schema: z.ZodType<T>, body: unknown) => T;
  resolveCargoCapabilities?: (guildId: string, userId: string, reviewerRoleId: string | null, fresh: boolean) => Promise<Caps>;
  listChannels?: (guildId: string) => Promise<{ id: string; name: string; type: number; tags?: { id: string; name: string }[] }[]>;
  inspectChannel?: (guildId: string, channelId: string) => Promise<CargoChannelInspection | null>;
  listRoles?: (guildId: string) => Promise<{ id: string; name: string }[]>;
  listMembers?: (
    guildId: string,
    query?: string,
  ) => Promise<
    | { id: string; name: string; username?: string | null; avatar?: string | null; guildAvatar?: string | null }[]
    | {
        members: { id: string; name: string; username?: string | null; avatar?: string | null; guildAvatar?: string | null }[];
        notice: string | null;
      }
  >;
  readReady?: (guildId: string, userId: string) => Promise<{ voiceChannel: string | null; streaming: boolean | null }>;
  lookupMember?: MembershipLookup;
};

function runParam(params: unknown): string {
  const id = (params as { runId?: string }).runId ?? "";
  if (!cargoRunIdSchema.safeParse(id).success) throw new AppError("NOT_FOUND", "That voyage is not in this server.", 404);
  return id;
}

const cargoMemberLooks = createRateLimit();

export function registerCargoRoutes(app: FastifyInstance, deps: CargoRouteDeps): void {
  async function actor(session: SessionView, guildId: string, fresh: boolean): Promise<Actor> {
    deps.services.overview(session, guildId);
    const settings = deps.services.cargo.settings.get(guildId);
    const capabilities = deps.resolveCargoCapabilities
      ? await deps.resolveCargoCapabilities(guildId, session.userId, settings.reviewerRoleId, fresh)
      : "unavailable";
    if (capabilities !== "unavailable" && capabilities !== "absent" && hasCargoReviewerAccess(capabilities) && !capabilities.reviewer) {
      return {
        userId: session.userId,
        username: session.username,
        globalName: session.globalName,
        capabilities: { ...capabilities, reviewer: true },
      };
    }
    return { userId: session.userId, username: session.username, globalName: session.globalName, capabilities };
  }

  function requireAvailable(who: Actor): asserts who is Actor & { capabilities: Exclude<Caps, "unavailable" | "absent"> } {
    if (who.capabilities === "unavailable") throw new AppError("UNAVAILABLE", "CorpBot can't reach Discord right now.", 503);
    if (who.capabilities === "absent") throw new AppError("FORBIDDEN", "You are not in this server.", 403);
  }

  function requireReviewer(who: Actor): void {
    requireAvailable(who);
    if (!hasCargoReviewerAccess(who.capabilities)) throw new AppError("FORBIDDEN", "A cargo reviewer has to do that.", 403);
  }

  function requireSettings(who: Actor): void {
    requireAvailable(who);
    if (!who.capabilities.owner && !who.capabilities.administrator) {
      throw new AppError("FORBIDDEN", "The server owner or an Administrator has to do that.", 403);
    }
  }

  async function inspectChannelOrUnavailable(deps: CargoRouteDeps, guildId: string, channelId: string): Promise<CargoChannelInspection | null> {
    if (!deps.inspectChannel) return null;
    try {
      return await deps.inspectChannel(guildId, channelId);
    } catch {
      throw new AppError("UNAVAILABLE", "CorpBot can't reach Discord right now.", 503);
    }
  }

  app.get("/v1/guilds/:guildId/cargo/me", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, false);
    requireAvailable(who);
    const timeZone = String((request.query as { timeZone?: string }).timeZone ?? "").trim();
    return deps.services.cargo.me(guildId, who, timeZone || undefined);
  });

  app.get("/v1/guilds/:guildId/cargo/ports", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, false);
    requireAvailable(who);
    return { ports: deps.services.cargo.settings.listPorts(guildId) };
  });

  app.get("/v1/guilds/:guildId/cargo/vessels", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, false);
    requireAvailable(who);
    const vessels = deps.services.cargo.runs.listVessels(guildId, session.userId) as {
      id: string;
      name: string;
      propulsion: string;
      auxiliary_engine: number;
      company_id: string | null;
      registration_status: string;
      navigation_aids: number;
      archived: number;
      revision: number;
    }[];
    return {
      vessels: vessels.map((vessel) => ({
        id: vessel.id,
        name: vessel.name,
        propulsion: vessel.propulsion,
        auxiliaryEngine: vessel.auxiliary_engine === 1,
        companyId: vessel.company_id,
        registrationStatus: vessel.registration_status,
        navigationAids: vessel.navigation_aids === 1,
        archived: vessel.archived === 1,
        revision: vessel.revision,
      })),
    };
  });

  app.post("/v1/guilds/:guildId/cargo/vessels", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, true);
    requireAvailable(who);
    const body = deps.parseBody(
      z.object({
        name: z.string().trim().min(1).max(64),
        propulsion: z.enum(["diesel", "steam", "sail"]),
        auxiliaryEngine: z.boolean(),
        registrationStatus: z.enum(["registered", "pending", "unregistered"]),
        navigationAids: z.boolean().optional(),
      }),
      request.body,
    );
    return deps.services.cargo.runs.createVessel(guildId, who, body);
  });

  app.patch("/v1/guilds/:guildId/cargo/vessels/:vesselId", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, true);
    requireAvailable(who);
    const vesselId = (request.params as { vesselId?: string }).vesselId ?? "";
    if (!cargoVesselIdSchema.safeParse(vesselId).success) throw new AppError("NOT_FOUND", "That ship is not in this server.", 404);
    const body = deps.parseBody(
      z.object({
        expectedRevision: z.number().int().positive(),
        name: z.string().trim().min(1).max(64).optional(),
        propulsion: z.enum(["diesel", "steam", "sail"]).optional(),
        auxiliaryEngine: z.boolean().optional(),
        registrationStatus: z.enum(["registered", "pending", "unregistered"]).optional(),
        navigationAids: z.boolean().optional(),
      }),
      request.body,
    );
    const { expectedRevision, ...patch } = body;
    return deps.services.cargo.runs.patchVessel(guildId, vesselId, who, expectedRevision, patch);
  });

  app.post("/v1/guilds/:guildId/cargo/vessels/:vesselId/archive", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, true);
    requireAvailable(who);
    const vesselId = (request.params as { vesselId?: string }).vesselId ?? "";
    if (!cargoVesselIdSchema.safeParse(vesselId).success) throw new AppError("NOT_FOUND", "That ship is not in this server.", 404);
    const body = deps.parseBody(z.object({ expectedRevision: z.number().int().positive() }), request.body);
    return deps.services.cargo.runs.archiveVessel(guildId, vesselId, who, body.expectedRevision);
  });

  app.post("/v1/guilds/:guildId/cargo/runs", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, true);
    requireAvailable(who);
    const body = deps.parseBody(cargoStartBodySchema, request.body);
    await requireEligibleMembers(deps.lookupMember, guildId, [
      { userId: session.userId, role: "actor" },
      { userId: body.streamerUserId ?? session.userId, role: "streamer" },
    ]);
    const started = deps.services.cargo.runs.start(guildId, who, body);
    await deps.services.cargo.tracker.begin(guildId, started.run.id);
    deps.services.cargo.wakeDelivery();
    return { ...started, run: deps.services.cargo.runs.playerView(deps.services.cargo.runs.load(guildId, started.run.id)) };
  });

  app.get("/v1/guilds/:guildId/cargo/runs", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, false);
    requireAvailable(who);
    const query = request.query as { scope?: string; limit?: string; offset?: string; q?: string; status?: string; month?: string; timeZone?: string };
    const scope = (query.scope ?? "mine").trim();
    if (scope === "history") {
      requireAvailable(who);
      if (!who.capabilities.reviewer && !who.capabilities.owner && !who.capabilities.administrator) {
        throw new AppError("FORBIDDEN", "A cargo reviewer has to do that.", 403);
      }
    } else if (scope !== "mine") requireReviewer(who);
    const limit = query.limit ? Number(query.limit) : undefined;
    const offset = query.offset ? Number(query.offset) : undefined;
    return deps.services.cargo.runs.listPage(guildId, who, scope, {
      limit: Number.isFinite(limit) ? limit : undefined,
      offset: Number.isFinite(offset) ? offset : undefined,
      q: query.q,
      status: query.status,
      month: query.month,
      timeZone: query.timeZone,
    });
  });

  app.get("/v1/guilds/:guildId/cargo/runs/:runId", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, false);
    requireAvailable(who);
    return deps.services.cargo.runs.getForViewer(
      guildId,
      runParam(request.params),
      who,
      Boolean(who.capabilities !== "unavailable" && who.capabilities !== "absent" && hasCargoReviewerAccess(who.capabilities)),
    );
  });

  app.post("/v1/guilds/:guildId/cargo/runs/:runId/streamer", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, true);
    requireAvailable(who);
    const body = deps.parseBody(
      cargoActionBodySchema.extend({ streamerUserId: snowflakeSchema.nullable().optional(), streamLink: z.string().nullable().optional() }),
      request.body,
    );
    await requireEligibleMembers(deps.lookupMember, guildId, [
      { userId: session.userId, role: "actor" },
      ...(body.streamerUserId ? [{ userId: body.streamerUserId, role: "streamer" as const }] : []),
    ]);
    const previous = deps.services.cargo.attendance.streamer(guildId, runParam(request.params));
    deps.services.cargo.runs.setStreamer(guildId, runParam(request.params), who, body.expectedEditVersion, body.streamerUserId ?? null, body.streamLink ?? null);
    await deps.services.cargo.tracker.streamerChanged(guildId, runParam(request.params), previous?.userId ?? null);
    return deps.services.cargo.runs.playerView(deps.services.cargo.runs.load(guildId, runParam(request.params)));
  });

  app.post("/v1/guilds/:guildId/cargo/runs/:runId/pause", async (request) => playerAction(request, "pause"));
  app.post("/v1/guilds/:guildId/cargo/runs/:runId/resume", async (request) => playerAction(request, "resume"));
  app.post("/v1/guilds/:guildId/cargo/runs/:runId/finish", async (request) => playerAction(request, "finish"));

  async function playerAction(request: { headers: Record<string, unknown>; params: unknown; body: unknown }, action: "pause" | "resume" | "finish") {
    const session = deps.requireSession(request.headers["x-session-hash"] as string | string[] | undefined);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, true);
    requireAvailable(who);
    const body = deps.parseBody(cargoActionBodySchema, request.body);
    const result = deps.services.cargo.runs[action](guildId, runParam(request.params), who, body.requestId, body.expectedEditVersion);
    if (action === "resume") await deps.services.cargo.tracker.resume(guildId, runParam(request.params));
    deps.services.cargo.wakeDelivery();
    return result;
  }

  app.patch("/v1/guilds/:guildId/cargo/runs/:runId/draft", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, true);
    requireAvailable(who);
    return deps.services.cargo.runs.draft(guildId, runParam(request.params), who, deps.parseBody(cargoDraftBodySchema, request.body));
  });

  app.post("/v1/guilds/:guildId/cargo/runs/:runId/submit", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, true);
    requireAvailable(who);
    const body = deps.parseBody(
      cargoActionBodySchema.extend({ statement: z.string().trim().max(200).optional().default(""), declarations: z.array(z.string()).default([]) }),
      request.body,
    );
    const submitted = await deps.services.cargo.runs.submit(guildId, runParam(request.params), who, body.requestId, body.expectedEditVersion, body.statement ?? "", body.declarations ?? []);
    deps.services.cargo.wakeDelivery();
    return submitted;
  });

  app.post("/v1/guilds/:guildId/cargo/runs/:runId/loss", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, true);
    requireAvailable(who);
    const body = deps.parseBody(
      cargoActionBodySchema.extend({
        outcome: z.enum(["sunk", "abandoned", "cargo_lost"]),
        reason: z.string().trim().max(300).optional(),
        lines: z.array(z.object({ type: z.string(), loaded: z.number().int().nonnegative().nullable(), delivered: z.number().int().nonnegative().nullable(), lost: z.number().int().nonnegative().nullable() })).optional(),
      }),
      request.body,
    );
    const reported = deps.services.cargo.runs.reportLoss(guildId, runParam(request.params), who, body.requestId, body.expectedEditVersion, body.outcome, body.lines as never, body.reason);
    deps.services.cargo.wakeDelivery();
    return reported;
  });

  app.post("/v1/guilds/:guildId/cargo/runs/:runId/cancel", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, true);
    requireAvailable(who);
    const body = deps.parseBody(cargoActionBodySchema.extend({ reason: z.string().trim().min(1).max(300), statement: z.string().trim().min(1).max(200) }), request.body);
    const cancelled = deps.services.cargo.runs.cancel(guildId, runParam(request.params), who, body.requestId, body.expectedEditVersion, body.reason, body.statement);
    deps.services.cargo.wakeDelivery();
    return cancelled;
  });

  app.post("/v1/guilds/:guildId/cargo/runs/:runId/evidence", { bodyLimit: 4_100_000 }, async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, true);
    requireAvailable(who);
    const query = request.query as { category?: string; requestId?: string; evidenceRequestId?: string; resized?: string; cargoType?: string };
    if (!query.category || !query.requestId || !cargoRequestIdSchema.safeParse(query.requestId).success) throw new AppError("INVALID", "That request is not valid.", 422);
    const bytes = Buffer.isBuffer(request.body) ? request.body : Buffer.from([]);
    const uploaded = await deps.services.cargo.evidence.upload(guildId, runParam(request.params), who, {
      requestId: query.requestId,
      category: query.category,
      bytes,
      evidenceRequestId: query.evidenceRequestId ?? null,
      resized: query.resized === "1",
      cargoType: query.cargoType ?? null,
    });
    const stored = deps.services.cargo.evidence.read(guildId, runParam(request.params), uploaded.evidenceId, who, "full", false);
    void deps.services.cargo.extraction.readPhoto({
      guildId,
      runId: runParam(request.params),
      evidenceId: uploaded.evidenceId,
      ownerUserId: uploaded.ownerUserId ?? who.userId,
      bytes: stored.bytes,
      category: uploaded.category ?? query.category,
    });
    return { evidenceId: uploaded.evidenceId, version: uploaded.version, editVersion: uploaded.editVersion };
  });

  app.post("/v1/guilds/:guildId/cargo/runs/:runId/evidence/:evidenceId/read", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, true);
    requireAvailable(who);
    const evidenceId = (request.params as { evidenceId?: string }).evidenceId ?? "";
    if (!cargoEvidenceIdSchema.safeParse(evidenceId).success) throw new AppError("NOT_FOUND", "That photo is not in this server.", 404);
    const runId = runParam(request.params);
    const file = deps.services.cargo.evidence.read(guildId, runId, evidenceId, who, "full", false);
    const row = deps.services.cargo.runs.load(guildId, runId);
    const photo = deps.services.cargo.runs.playerView(row).evidence.find((item) => item.id === evidenceId);
    void deps.services.cargo.extraction.readPhoto({
      guildId,
      runId,
      evidenceId,
      ownerUserId: row.owner_user_id,
      bytes: file.bytes,
      category: photo?.category ?? "distance_calculator",
    });
    return { ok: true };
  });

  app.patch("/v1/guilds/:guildId/cargo/runs/:runId/evidence/:evidenceId", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, true);
    requireAvailable(who);
    const evidenceId = (request.params as { evidenceId?: string }).evidenceId ?? "";
    if (!cargoEvidenceIdSchema.safeParse(evidenceId).success) throw new AppError("NOT_FOUND", "That photo is not in this server.", 404);
    const body = deps.parseBody(cargoRecategorizeBodySchema, request.body);
    const runId = runParam(request.params);
    const updated = deps.services.cargo.evidence.recategorize(guildId, runId, evidenceId, who, body);
    if (updated.shouldRead) {
      const file = deps.services.cargo.evidence.read(guildId, runId, evidenceId, who, "full", false);
      void deps.services.cargo.extraction.readPhoto({
        guildId,
        runId,
        evidenceId,
        ownerUserId: updated.ownerUserId ?? who.userId,
        bytes: file.bytes,
        category: updated.category,
      });
    }
    return { evidenceId: updated.evidenceId, version: updated.version, editVersion: updated.editVersion, category: updated.category, cargoType: updated.cargoType };
  });

  app.delete("/v1/guilds/:guildId/cargo/runs/:runId/evidence/:evidenceId", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, true);
    requireAvailable(who);
    const evidenceId = (request.params as { evidenceId?: string }).evidenceId ?? "";
    if (!cargoEvidenceIdSchema.safeParse(evidenceId).success) throw new AppError("NOT_FOUND", "That photo is not in this server.", 404);
    return deps.services.cargo.evidence.remove(guildId, runParam(request.params), evidenceId, who);
  });

  app.get("/v1/guilds/:guildId/cargo/runs/:runId/evidence/:evidenceId", async (request, reply) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, false);
    requireAvailable(who);
    const evidenceId = (request.params as { evidenceId?: string }).evidenceId ?? "";
    if (!cargoEvidenceIdSchema.safeParse(evidenceId).success) throw new AppError("NOT_FOUND", "Image unavailable.", 404);
    const size = ((request.query as { size?: string }).size ?? "full") === "thumb" ? "thumb" : "full";
    const reviewer = hasCargoReviewerAccess(who.capabilities);
    const file = deps.services.cargo.evidence.read(guildId, runParam(request.params), evidenceId, who, size, reviewer);
    return reply.header("content-type", file.contentType).header("cache-control", "private, no-store").header("x-content-type-options", "nosniff").send(file.bytes);
  });

  app.post("/v1/guilds/:guildId/cargo/runs/:runId/evidence-requests/:evidenceRequestId/reply", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, true);
    requireAvailable(who);
    const requestId = (request.params as { evidenceRequestId?: string }).evidenceRequestId ?? "";
    if (!cargoEvidenceRequestIdSchema.safeParse(requestId).success) throw new AppError("NOT_FOUND", "That request is not in this server.", 404);
    const body = deps.parseBody(z.object({ requestId: cargoRequestIdSchema.min(8).max(80), message: z.string().max(500).default("") }), request.body);
    return deps.services.cargo.runs.reply(guildId, runParam(request.params), requestId, who, { requestId: body.requestId, message: body.message ?? "" });
  });

  app.get("/v1/guilds/:guildId/cargo/runs/:runId/attendance", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, false);
    requireReviewer(who);
    const run = deps.services.cargo.runs.load(guildId, runParam(request.params));
    if (run.owner_user_id === who.userId) throw new AppError("FORBIDDEN", "You cannot review your own voyage.", 403);
    const intervals = deps.services.cargo.attendance.intervals(guildId, run.id);
    if (intervals.length === 0) {
      const stored = deps.services.cargo.runs.attendanceReview(guildId, run.id);
      return {
        summary: {
          row: stored.row,
          totals: stored.totals ?? undefined,
          verificationRequired: stored.verificationRequired,
        },
        intervals: [],
      };
    }
    return {
      summary: deps.services.cargo.attendance.summary(guildId, run.id),
      intervals,
    };
  });

  app.post("/v1/guilds/:guildId/cargo/runs/:runId/findings", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, true);
    const body = deps.parseBody(z.object({ requestId: cargoRequestIdSchema, expectedVersion: z.number().int().positive(), ruleId: z.string(), note: z.string().nullable().optional() }), request.body);
    const replayed = deps.services.cargo.runs.replay(guildId, "finding", runParam(request.params), who.userId, body.requestId, {
      expectedVersion: body.expectedVersion,
      ruleId: body.ruleId,
      note: body.note ?? null,
    });
    if (replayed) return replayed;
    requireReviewer(who);
    return deps.services.cargo.review.raise(guildId, runParam(request.params), who, body.expectedVersion, body.ruleId, body.note ?? null, body.requestId);
  });

  for (const action of ["dismiss", "confirm", "except", "reopen"] as const) {
    app.post(`/v1/guilds/:guildId/cargo/runs/:runId/findings/:findingId/${action}`, async (request) => {
      const session = deps.requireSession(request.headers["x-session-hash"]);
      const guildId = deps.guildParam(request.params);
      const who = await actor(session, guildId, true);
      const findingId = (request.params as { findingId?: string }).findingId ?? "";
      if (!cargoFindingIdSchema.safeParse(findingId).success) throw new AppError("NOT_FOUND", "That finding is not in this server.", 404);
      const body = deps.parseBody(
        z.object({ requestId: cargoRequestIdSchema, expectedVersion: z.number().int().positive(), reason: z.string().max(300).optional() }),
        request.body,
      );
      const reason = body.reason ?? "";
      const replayed = deps.services.cargo.runs.replay(guildId, action, runParam(request.params), who.userId, body.requestId, {
        findingId,
        expectedVersion: body.expectedVersion,
        reason,
      });
      if (replayed) return replayed;
      requireReviewer(who);
      return deps.services.cargo.review.resolveFinding(guildId, runParam(request.params), findingId, who, body.expectedVersion, action, reason, body.requestId);
    });
  }

  app.post("/v1/guilds/:guildId/cargo/runs/:runId/findings/:findingId/attachments", { bodyLimit: 4_100_000 }, async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, true);
    requireReviewer(who);
    const findingId = (request.params as { findingId?: string }).findingId ?? "";
    const query = request.query as { requestId?: string };
    if (!cargoFindingIdSchema.safeParse(findingId).success || !query.requestId || !cargoRequestIdSchema.safeParse(query.requestId).success) {
      throw new AppError("INVALID", "That request is not valid.", 422);
    }
    const bytes = Buffer.isBuffer(request.body) ? request.body : Buffer.from([]);
    return deps.services.cargo.evidence.upload(guildId, runParam(request.params), who, {
      requestId: query.requestId,
      category: "other",
      bytes,
      reviewerOnly: true,
      findingId,
    });
  });

  app.post("/v1/guilds/:guildId/cargo/runs/:runId/evidence-requests", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, true);
    const body = deps.parseBody(z.object({ requestId: cargoRequestIdSchema, expectedVersion: z.number().int().positive(), question: z.string() }), request.body);
    const replayed = deps.services.cargo.runs.replay(guildId, "ask", runParam(request.params), who.userId, body.requestId, {
      expectedVersion: body.expectedVersion,
      question: body.question,
    });
    if (replayed) return replayed;
    requireReviewer(who);
    const asked = deps.services.cargo.review.ask(guildId, runParam(request.params), who, body.expectedVersion, body.question, body.requestId);
    deps.services.cargo.wakeDelivery();
    return asked;
  });

  for (const action of ["clarify", "resolve", "withdraw"] as const) {
    app.post(`/v1/guilds/:guildId/cargo/runs/:runId/evidence-requests/:evidenceRequestId/${action}`, async (request) => {
      const session = deps.requireSession(request.headers["x-session-hash"]);
      const guildId = deps.guildParam(request.params);
      const who = await actor(session, guildId, true);
      const evidenceRequestId = (request.params as { evidenceRequestId?: string }).evidenceRequestId ?? "";
      const body = deps.parseBody(z.object({ requestId: cargoRequestIdSchema, expectedVersion: z.number().int().positive(), message: z.string().optional() }), request.body);
      const replayed = deps.services.cargo.runs.replay(guildId, action, runParam(request.params), who.userId, body.requestId, {
        requestIdValue: evidenceRequestId,
        expectedVersion: body.expectedVersion,
        message: body.message,
      });
      if (replayed) return replayed;
      requireReviewer(who);
      const updated = deps.services.cargo.review.requestAction(guildId, runParam(request.params), evidenceRequestId, who, body.expectedVersion, action, body.message, body.requestId);
      deps.services.cargo.wakeDelivery();
      return updated;
    });
  }

  app.post("/v1/guilds/:guildId/cargo/runs/:runId/correct", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, true);
    const body = deps.parseBody(
      z.object({
        requestId: cargoRequestIdSchema,
        expectedVersion: z.number().int().positive(),
        travelledMetres: z.number().int().nonnegative().optional(),
        directMetres: z.number().int().nonnegative().optional(),
        maxSpeedHundredths: z.number().int().nonnegative().optional(),
        outcome: z.enum(["delivered", "sunk", "abandoned", "cargo_lost", "cancel_request"]).optional(),
        departure: z.enum(["yes", "no", "unknown"]).optional(),
        lines: z
          .array(
            z.object({
              type: z.enum(["coal", "oil", "large_crate", "small_crate", "car", "log_10m", "log_5m"]),
              loaded: z.number().int().nonnegative().nullable(),
              delivered: z.number().int().nonnegative().nullable(),
              lost: z.number().int().nonnegative().nullable(),
            }),
          )
          .optional(),
      }),
      request.body,
    );
    const replayed = deps.services.cargo.runs.replay(guildId, "correct", runParam(request.params), who.userId, body.requestId, {
      expectedVersion: body.expectedVersion,
      patch: body,
    });
    if (replayed) return replayed;
    requireReviewer(who);
    return deps.services.cargo.review.correct(guildId, runParam(request.params), who, body.expectedVersion, body, body.requestId);
  });

  app.post("/v1/guilds/:guildId/cargo/runs/:runId/distance-bonus", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, true);
    const body = deps.parseBody(z.object({ requestId: cargoRequestIdSchema, expectedVersion: z.number().int().positive(), remove: z.boolean(), reason: z.string() }), request.body);
    const replayed = deps.services.cargo.runs.replay(guildId, "distance-bonus", runParam(request.params), who.userId, body.requestId, {
      expectedVersion: body.expectedVersion,
      remove: body.remove,
      reason: body.reason,
    });
    if (replayed) return replayed;
    requireReviewer(who);
    return deps.services.cargo.review.distanceBonus(guildId, runParam(request.params), who, body.expectedVersion, body.remove, body.reason, body.requestId);
  });

  app.post("/v1/guilds/:guildId/cargo/runs/:runId/verify-calculator", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, true);
    const body = deps.parseBody(
      z.object({
        requestId: cargoRequestIdSchema,
        expectedVersion: z.number().int().positive(),
        evidenceId: cargoEvidenceIdSchema,
        travelledMetres: z.number().int().nonnegative().optional(),
        directMetres: z.number().int().nonnegative().optional(),
        maxSpeedHundredths: z.number().int().nonnegative().optional(),
      }),
      request.body,
    );
    const replayed = deps.services.cargo.runs.replay(guildId, "verify-calculator", runParam(request.params), who.userId, body.requestId, {
      expectedVersion: body.expectedVersion,
      evidenceId: body.evidenceId,
      travelledMetres: body.travelledMetres,
      directMetres: body.directMetres,
      maxSpeedHundredths: body.maxSpeedHundredths,
    });
    if (replayed) return replayed;
    requireReviewer(who);
    return await deps.services.cargo.review.verifyCalculator(
      guildId,
      runParam(request.params),
      who,
      body.expectedVersion,
      {
        evidenceId: body.evidenceId,
        travelledMetres: body.travelledMetres,
        directMetres: body.directMetres,
        maxSpeedHundredths: body.maxSpeedHundredths,
      },
      body.requestId,
    );
  });

  app.post("/v1/guilds/:guildId/cargo/runs/:runId/verify-attendance", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, true);
    const body = deps.parseBody(z.object({ requestId: cargoRequestIdSchema, expectedVersion: z.number().int().positive(), how: z.string() }), request.body);
    const replayed = deps.services.cargo.runs.replay(guildId, "verify-attendance", runParam(request.params), who.userId, body.requestId, {
      expectedVersion: body.expectedVersion,
      how: body.how,
    });
    if (replayed) return replayed;
    requireReviewer(who);
    return deps.services.cargo.review.verifyAttendance(guildId, runParam(request.params), who, body.expectedVersion, body.how, body.requestId);
  });

  app.post("/v1/guilds/:guildId/cargo/runs/:runId/notes", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, true);
    const body = deps.parseBody(z.object({ requestId: cargoRequestIdSchema, expectedVersion: z.number().int().positive(), text: z.string() }), request.body);
    const replayed = deps.services.cargo.runs.replay(guildId, "note", runParam(request.params), who.userId, body.requestId, {
      expectedVersion: body.expectedVersion,
      text: body.text,
    });
    if (replayed) return replayed;
    requireReviewer(who);
    return deps.services.cargo.review.note(guildId, runParam(request.params), who, body.expectedVersion, body.text, body.requestId);
  });

  app.post("/v1/guilds/:guildId/cargo/runs/:runId/approve", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, true);
    const body = deps.parseBody(cargoReviewActionBodySchema.extend({ quoteHash: z.string() }), request.body);
    const replayed = deps.services.cargo.runs.replay(guildId, "approve", runParam(request.params), who.userId, body.requestId, {
      expectedVersion: body.expectedVersion,
      quoteHash: body.quoteHash,
    });
    if (replayed) return replayed;
    requireReviewer(who);
    const approved = deps.services.cargo.review.approve(guildId, runParam(request.params), who, body.requestId, body.expectedVersion, body.quoteHash);
    deps.services.cargo.wakeDelivery();
    return approved;
  });

  for (const action of ["deny", "record-loss", "close"] as const) {
    app.post(`/v1/guilds/:guildId/cargo/runs/:runId/${action}`, async (request) => {
      const session = deps.requireSession(request.headers["x-session-hash"]);
      const guildId = deps.guildParam(request.params);
      const who = await actor(session, guildId, true);
      const body = deps.parseBody(cargoReviewActionBodySchema.extend({ reason: z.string() }), request.body);
      const replayed = deps.services.cargo.runs.replay(guildId, action, runParam(request.params), who.userId, body.requestId, {
        expectedVersion: body.expectedVersion,
        reason: body.reason,
      });
      if (replayed) return replayed;
      requireReviewer(who);
      const decided =
        action === "deny"
          ? deps.services.cargo.review.deny(guildId, runParam(request.params), who, body.requestId, body.expectedVersion, body.reason)
          : action === "record-loss"
            ? deps.services.cargo.review.recordLoss(guildId, runParam(request.params), who, body.requestId, body.expectedVersion, body.reason)
            : deps.services.cargo.review.close(guildId, runParam(request.params), who, body.requestId, body.expectedVersion, body.reason);
      deps.services.cargo.wakeDelivery();
      return decided;
    });
  }

  app.get("/v1/guilds/:guildId/cargo/runs/:runId/reversal", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, true);
    requireAvailable(who);
    return deps.services.cargo.review.reversalPreview(guildId, runParam(request.params), who);
  });

  app.post("/v1/guilds/:guildId/cargo/runs/:runId/reverse", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, true);
    const body = deps.parseBody(
      z.object({ requestId: cargoRequestIdSchema, expectedVersion: z.number().int().positive(), balance: z.number().int(), reason: z.string() }),
      request.body,
    );
    const replayed = deps.services.cargo.runs.replay(guildId, "reverse", runParam(request.params), who.userId, body.requestId, {
      expectedVersion: body.expectedVersion,
      shownBalance: body.balance,
      reason: body.reason,
    });
    if (replayed) return replayed;
    requireAvailable(who);
    const reversed = deps.services.cargo.review.reverse(guildId, runParam(request.params), who, body.requestId, body.expectedVersion, body.balance, body.reason);
    deps.services.cargo.wakeDelivery();
    return reversed;
  });

  app.get("/v1/guilds/:guildId/cargo/channels", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, false);
    requireSettings(who);
    const channels = deps.listChannels ? await deps.listChannels(guildId) : [];
    return { channels };
  });

  app.get("/v1/guilds/:guildId/cargo/roles", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, false);
    requireSettings(who);
    const roles = deps.listRoles ? await deps.listRoles(guildId) : [];
    return { roles };
  });

  app.get("/v1/guilds/:guildId/cargo/members", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, false);
    requireAvailable(who);
    const query = String((request.query as { query?: string }).query ?? "").trim();
    if (query && !parseMemberSearchQuery(query).query) return { members: [], notice: null };
    cargoMemberLooks.hit(`cargo-members:${session.userId}:${guildId}`);
    const found = deps.listMembers ? await deps.listMembers(guildId, query) : [];
    if (Array.isArray(found)) return { members: found, notice: null };
    return { members: found.members, notice: found.notice };
  });

  app.get("/v1/guilds/:guildId/cargo/ready", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, false);
    requireAvailable(who);
    if (!deps.readReady) return { voiceChannel: null, streaming: null };
    return deps.readReady(guildId, session.userId);
  });

  app.get("/v1/guilds/:guildId/cargo/settings", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, false);
    requireSettings(who);
    if (!deps.services.cargo.accessOn(guildId)) throw new AppError("UNAVAILABLE", "Cargo runs are temporarily unavailable.", 503);
    const current = deps.services.cargo.settings.get(guildId);
    const rules = current.currentRulesetId ? deps.services.cargo.settings.ruleset(guildId, current.currentRulesetId) : null;
    return {
      ...current,
      rates: rules
        ? {
            coalMillionths: rules.rates.coalMillionths.toString(),
            oilMillionths: rules.rates.oilMillionths.toString(),
            largeCrateMillionths: rules.rates.largeCrateMillionths.toString(),
            smallCrateMillionths: rules.rates.smallCrateMillionths.toString(),
            carMillionths: rules.rates.carMillionths.toString(),
            log10mMillionths: rules.rates.log10mMillionths.toString(),
            log5mMillionths: rules.rates.log5mMillionths.toString(),
          }
        : null,
      bonuses: rules?.bonuses ?? null,
      limits: rules?.limits ?? null,
    };
  });

  app.patch("/v1/guilds/:guildId/cargo/settings", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, true);
    requireSettings(who);
    const body = deps.parseBody(
      z.object({
        expectedRevision: z.number().int().positive(),
        enabled: z.boolean().optional(),
        reviewerRoleId: snowflakeSchema.nullable().optional(),
        announcementChannelId: snowflakeSchema.nullable().optional(),
        forumChannelId: snowflakeSchema.nullable().optional(),
        forumTagIds: z.array(snowflakeSchema).optional(),
        voiceChannelMode: z.enum(["all", "listed"]).optional(),
        voiceChannelIds: z.array(snowflakeSchema).optional(),
      }),
      request.body,
    );
    const { expectedRevision, ...patch } = body;
    if (patch.forumTagIds && patch.forumTagIds.length > 5) throw new AppError("INVALID", "Choose at most five forum tags.", 422);
    if (deps.inspectChannel && (patch.announcementChannelId !== undefined || patch.forumChannelId !== undefined || patch.forumTagIds !== undefined)) {
      const current = deps.services.cargo.settings.get(guildId);
      const announcementId = patch.announcementChannelId === undefined ? current.announcementChannelId : patch.announcementChannelId;
      const forumId = patch.forumChannelId === undefined ? current.forumChannelId : patch.forumChannelId;
      const forumChanged = patch.forumChannelId !== undefined && patch.forumChannelId !== current.forumChannelId;
      const tagIds = patch.forumTagIds ?? (forumChanged ? [] : current.forumTagIds);
      if (announcementId) {
        const announcement = await inspectChannelOrUnavailable(deps, guildId, announcementId);
        if (!announcement) throw new AppError("INVALID", "That announcement channel is not in this server.", 422);
        const blocker = cargoAnnouncementBlocker(announcement, guildId);
        if (blocker) throw new AppError("INVALID", blocker, 422);
      }
      if (forumId) {
        const forum = await inspectChannelOrUnavailable(deps, guildId, forumId);
        if (!forum) throw new AppError("INVALID", "That forum is not in this server.", 422);
        const blocker = cargoForumSettingsBlocker(forum, guildId, tagIds);
        if (blocker) throw new AppError("INVALID", blocker, 422);
      }
      if (forumChanged && patch.forumTagIds === undefined) patch.forumTagIds = [];
    }
    return deps.services.cargo.settings.update(guildId, who.userId, expectedRevision, patch);
  });

  app.get("/v1/guilds/:guildId/cargo/delivery", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, false);
    requireSettings(who);
    return { jobs: deps.services.cargo.listDelivery(guildId) };
  });

  app.post("/v1/guilds/:guildId/cargo/delivery/:jobId/retry", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, true);
    requireSettings(who);
    const jobId = (request.params as { jobId?: string }).jobId ?? "";
    if (!/^k[0-9a-f]{24}$/.test(jobId)) throw new AppError("NOT_FOUND", "That delivery job is not in this server.", 404);
    return deps.services.cargo.retryDelivery(guildId, jobId);
  });

  app.post("/v1/guilds/:guildId/cargo/ports", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, true);
    requireSettings(who);
    const body = deps.parseBody(z.object({ name: z.string(), abbreviation: z.string() }), request.body);
    return deps.services.cargo.settings.addPort(guildId, body.name, body.abbreviation);
  });

  app.patch("/v1/guilds/:guildId/cargo/ports/:portId", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, true);
    requireSettings(who);
    const portId = (request.params as { portId?: string }).portId ?? "";
    if (!cargoPortIdSchema.safeParse(portId).success) throw new AppError("NOT_FOUND", "That port is not in this server.", 404);
    const body = deps.parseBody(z.object({ expectedRevision: z.number().int().positive(), name: z.string().optional(), abbreviation: z.string().optional(), active: z.boolean().optional() }), request.body);
    return deps.services.cargo.settings.patchPort(guildId, portId, body.expectedRevision, body);
  });

  app.post("/v1/guilds/:guildId/cargo/rulesets", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, true);
    requireSettings(who);
    const body = deps.parseBody(
      z.object({
        label: z.string().trim().min(1).max(80),
        rates: z.record(z.string()).optional(),
        bonuses: z
          .object({
            distanceBpsPer20km: z.number().int().nonnegative(),
            speedBps: z.number().int().nonnegative(),
            steamBps: z.number().int().nonnegative(),
            sailBps: z.number().int().nonnegative(),
          })
          .optional(),
      }),
      request.body,
    );
    const current = deps.services.cargo.settings.get(guildId);
    const rules = current.currentRulesetId ? deps.services.cargo.settings.ruleset(guildId, current.currentRulesetId) : null;
    if (!rules) throw new AppError("INVALID", "That ruleset is not in this server.", 422);
    const rates = {
      coalMillionths: BigInt(body.rates?.coalMillionths ?? rules.rates.coalMillionths),
      oilMillionths: BigInt(body.rates?.oilMillionths ?? rules.rates.oilMillionths),
      largeCrateMillionths: BigInt(body.rates?.largeCrateMillionths ?? rules.rates.largeCrateMillionths),
      smallCrateMillionths: BigInt(body.rates?.smallCrateMillionths ?? rules.rates.smallCrateMillionths),
      carMillionths: BigInt(body.rates?.carMillionths ?? rules.rates.carMillionths),
      log10mMillionths: BigInt(body.rates?.log10mMillionths ?? rules.rates.log10mMillionths),
      log5mMillionths: BigInt(body.rates?.log5mMillionths ?? rules.rates.log5mMillionths),
    };
    return deps.services.cargo.settings.addRuleset(guildId, who.userId, body.label, rates, body.bonuses ?? rules.bonuses, rules.limits);
  });

  app.post("/v1/guilds/:guildId/cargo/settings/repair", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, true);
    requireSettings(who);
    if (!deps.services.cargo.accessOn(guildId)) throw new AppError("UNAVAILABLE", "Cargo runs are temporarily unavailable.", 503);
    deps.services.cargo.settings.saveCommand(guildId, null, null);
    return deps.services.cargo.settings.get(guildId);
  });

  app.post("/v1/guilds/:guildId/cargo/consent", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, true);
    requireAvailable(who);
    return deps.services.cargo.acceptConsent(session.userId, guildId);
  });

  app.delete("/v1/guilds/:guildId/cargo/consent", async (request) => {
    const session = deps.requireSession(request.headers["x-session-hash"]);
    const guildId = deps.guildParam(request.params);
    const who = await actor(session, guildId, true);
    requireAvailable(who);
    return deps.services.cargo.withdrawConsent(session.userId);
  });

}
