import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import sharp from "sharp";
import { requiredPhotoCategories, type CargoType } from "@corpbot/shared";
import { replyToCargoComponent, replyToCargoSlash } from "../src/bot/cargo.js";
import { cargoHash } from "../src/domains/cargo/hash.js";
import { cargoDiscordPreview, createCargoDiscordSender, type CargoDiscordAdapter } from "../src/cargo/discord-posts.js";
import { createCargoOutbox } from "../src/cargo/outbox.js";
import { createCommandSync } from "../src/cargo/command-sync.js";
import { checkCargo } from "../src/cargo/check.js";
import { writeAccess } from "../src/domains/cargo/access.js";
import { openDatabase } from "../src/db/connection.js";
import { defaultMigrationsDir, migrate } from "../src/db/migrate.js";
import { createServices } from "../src/domains/services.js";
import { installMigratedDatabase } from "./migrated-db.js";
import { withImmediate } from "../src/db/tx.js";
import { buildServer } from "../src/api/server.js";
import { GUILD_A, GUILD_B, USER_A, USER_B, eligibleLookup, primeWork } from "./helpers.js";

export const REVIEWER = "200000000000000003";
export const REVIEWER_B = "200000000000000009";
export const ADMIN = "200000000000000004";
export const PLAYER_B = "200000000000000010";

const TOKEN = "pi-test-token";
const ORIGIN = "https://corpbot.app";
const CSRF = "csrf-batch5";

const sessions = {
  owner: "session-owner-batch5",
  player: "session-player-batch5",
  reviewer: "session-reviewer-batch5",
  reviewerB: "session-reviewer-b-batch5",
  admin: "session-admin-batch5",
  playerB: "session-player-b-batch5",
} as const;

export type AppWho = keyof typeof sessions;

type Caps = { owner: boolean; administrator: boolean; manageGuild: boolean; reviewer: boolean };

const handlerUrl = pathToFileURL(join(process.cwd(), "..", "web", "src", "bff", "handler.ts")).href;
const { handleApi } = (await import(handlerUrl)) as {
  handleApi: (request: Request, deps: { env: Record<string, unknown>; fetchImpl: typeof fetch; now: () => number }) => Promise<Response>;
};

function hashSession(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

export async function jpeg(color = { r: 30, g: 80, b: 120 }): Promise<Buffer> {
  return sharp({ create: { width: 16, height: 16, channels: 3, background: color } }).jpeg().toBuffer();
}

function readingPayload(overrides: Record<string, unknown> = {}) {
  return {
    travelledKm: 37.4,
    directKm: 22.5,
    maxSpeedKn: 14.1,
    avgSpeedKn: 12,
    maxSpeedMs: 7.3,
    maxSpeedKmh: 26.1,
    cargoAmount: 150262,
    destinationStatus: "arrived",
    inGameMinutes: 40,
    uncertain: false,
    ...overrides,
  };
}

export type CargoAppHarness = Awaited<ReturnType<typeof createCargoAppHarness>>;

export async function createCargoAppHarness(options: { openai?: boolean; reading?: Record<string, unknown> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "corpbot-app-"));
  const dbPath = join(dir, "corpbot.sqlite");
  let nowMs = Date.parse("2026-12-28T12:00:00.000Z");
  const clock = () => new Date(nowMs);
  const openaiCalls: string[] = [];
  const discordPosts: { guildId: string; kind: string; content: string }[] = [];
  const previousKey = process.env.OPENAI_API_KEY;
  if (options.openai) process.env.OPENAI_API_KEY = "test-openai-key";
  else process.env.OPENAI_API_KEY = "";

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith("https://api.openai.com/")) {
      openaiCalls.push(url);
      return new Response(JSON.stringify({ output_text: JSON.stringify(readingPayload(options.reading)) }), { status: 200 });
    }
    if (url.startsWith("http://127.0.0.1")) return fetch(url, init);
    throw new Error(`Tests must not call external APIs: ${url}`);
  };

  const directory = {
    member: (_guildId: string, userId: string) => ({
      channelId: "400000000000000003",
      channelName: "The Lounge",
      streaming: userId === USER_B || userId === PLAYER_B,
      bot: false,
    }),
    channelMembers: () => [
      { userId: USER_B, bot: false },
      { userId: PLAYER_B, bot: false },
    ],
    afkChannelId: () => null,
  };

  installMigratedDatabase(dbPath);
  let sqlite = openDatabase(dbPath);
  let services = createServices(sqlite, { clock, cargo: { fetchImpl, directory } });
  primeWork(services, GUILD_A, 10);
  primeWork(services, GUILD_B, 10);
  withImmediate(sqlite, () => {
    services.universe.ensurePersonUnlocked(GUILD_A, USER_B, "Bea", "Bea");
    services.universe.ensurePersonUnlocked(GUILD_A, REVIEWER, "Rae", "Rae");
    services.universe.ensurePersonUnlocked(GUILD_A, REVIEWER_B, "Ren", "Ren");
    services.universe.ensurePersonUnlocked(GUILD_A, ADMIN, "Ada", "Ada");
    services.universe.ensurePersonUnlocked(GUILD_B, PLAYER_B, "Cal", "Cal");
    services.universe.ensurePersonUnlocked(GUILD_B, REVIEWER, "Rae", "Rae");
  });
  writeAccess(sqlite, { mode: "pilot", guildIds: [GUILD_A, GUILD_B] });

  function enableGuild(guildId: string, ownerId: string) {
    const settings = services.cargo.settings.get(guildId);
    services.cargo.settings.update(guildId, ownerId, settings.revision, {
      enabled: true,
      reviewerRoleId: "300000000000000001",
      announcementChannelId: "400000000000000001",
      forumChannelId: "400000000000000002",
      forumTagIds: ["500000000000000001"],
    });
    return {
      from: services.cargo.settings.addPort(guildId, "Oconomowoc", "OCO"),
      to: services.cargo.settings.addPort(guildId, "Milwaukee", "MKE"),
    };
  }

  const portsA = enableGuild(GUILD_A, USER_A);
  const portsB = enableGuild(GUILD_B, USER_A);

  const roles = new Map<string, Caps>([
    [`${GUILD_A}:${USER_A}`, { owner: true, administrator: true, manageGuild: true, reviewer: false }],
    [`${GUILD_A}:${USER_B}`, { owner: false, administrator: false, manageGuild: false, reviewer: false }],
    [`${GUILD_A}:${REVIEWER}`, { owner: false, administrator: false, manageGuild: false, reviewer: true }],
    [`${GUILD_A}:${REVIEWER_B}`, { owner: false, administrator: false, manageGuild: false, reviewer: true }],
    [`${GUILD_A}:${ADMIN}`, { owner: false, administrator: true, manageGuild: true, reviewer: false }],
    [`${GUILD_B}:${USER_A}`, { owner: true, administrator: true, manageGuild: true, reviewer: false }],
    [`${GUILD_B}:${PLAYER_B}`, { owner: false, administrator: false, manageGuild: false, reviewer: false }],
    [`${GUILD_B}:${REVIEWER}`, { owner: false, administrator: false, manageGuild: false, reviewer: true }],
  ]);

  const adapter: CargoDiscordAdapter = {
    async sendAnnouncement(_channelId, message) {
      discordPosts.push({ guildId: GUILD_A, kind: "announce", content: cargoDiscordPreview(message) });
      return `msg-${discordPosts.length}`;
    },
    async editMessage(_channelId, messageId, message) {
      discordPosts.push({ guildId: GUILD_A, kind: "announce_edit", content: cargoDiscordPreview(message) });
      return Boolean(messageId);
    },
    async reply(_channelId, _messageId, content) {
      discordPosts.push({ guildId: GUILD_A, kind: "announce_reply", content });
      return `reply-${discordPosts.length}`;
    },
    async createForumThread(_channelId, _name, content) {
      discordPosts.push({ guildId: GUILD_A, kind: "forum", content });
      return `thread-${discordPosts.length}`;
    },
    async replyThread(_threadId, content) {
      discordPosts.push({ guildId: GUILD_A, kind: "forum_reply", content });
      return `thread-reply-${discordPosts.length}`;
    },
  };

  let server = makeServer();
  let outbox = createCargoOutbox(sqlite, createCargoDiscordSender(sqlite, services.cargo.settings, adapter));
  let commands = createCommandSync(sqlite, services.cargo.settings, "discord-test-token", "100000000000000099", {
    post: async () => ({ id: "cmd-1" }),
    delete: async () => undefined,
    get: async () => ({ id: "cmd-1" }),
  });
  const address = await server.listen({ host: "127.0.0.1", port: 0 });
  const piUrl = typeof address === "string" ? address : `http://127.0.0.1:${(server.addresses()[0] as { port: number }).port}`;

  function makeServer() {
    return buildServer({
      services,
      sqlite,
      internalToken: TOKEN,
      resolveAdmin: async (guildId, userId) => {
        const caps = roles.get(`${guildId}:${userId}`);
        return Boolean(caps?.owner || caps?.administrator);
      },
      resolveCargoCapabilities: async (guildId, userId) =>
        roles.get(`${guildId}:${userId}`) ?? { owner: false, administrator: false, manageGuild: false, reviewer: false },
      lookupMember: eligibleLookup(),
      listCargoMembers: async () => [
        { id: USER_B, name: "Bea" },
        { id: PLAYER_B, name: "Cal" },
      ],
      listCargoChannels: async () => [
        { id: "400000000000000001", name: "cargo-announcement", type: 0 },
        { id: "400000000000000002", name: "mission-submissions", type: 15, tags: [{ id: "500000000000000001", name: "Cargo" }] },
      ],
      listCargoRoles: async () => [{ id: "300000000000000001", name: "Cargomaster" }],
      readCargoReady: async () => ({ voiceChannel: "The Lounge", streaming: true }),
      botStatus: () => "ready",
    });
  }

  async function seedSessions() {
    const people: Array<[AppWho, string, string, string, boolean]> = [
      ["owner", USER_A, "Owner", GUILD_A, true],
      ["player", USER_B, "Bea", GUILD_A, false],
      ["reviewer", REVIEWER, "Rae", GUILD_A, false],
      ["reviewerB", REVIEWER_B, "Ren", GUILD_A, false],
      ["admin", ADMIN, "Ada", GUILD_A, false],
      ["playerB", PLAYER_B, "Cal", GUILD_B, false],
    ];
    for (const [who, userId, username, guildId, owner] of people) {
      await server.inject({
        method: "POST",
        url: "/v1/sessions",
        headers: { authorization: `Bearer ${TOKEN}` },
        payload: {
          tokenHash: hashSession(sessions[who]),
          userId,
          username,
          globalName: username,
          avatar: null,
          expiresAt: "2099-01-01T00:00:00.000Z",
          guilds: [
            { id: GUILD_A, name: "A", icon: null, owner: owner && guildId === GUILD_A, permissions: owner ? "8" : "0" },
            { id: GUILD_B, name: "B", icon: null, owner: false, permissions: "0" },
          ],
        },
      });
    }
  }
  await seedSessions();

  const bffDeps = {
    env: {
      piBaseUrl: piUrl,
      piToken: TOKEN,
      cfId: "",
      cfSecret: "",
      discordClientId: "100000000000000001",
      discordClientSecret: "oauth-secret",
      sessionSecret: "session-secret",
      origins: [ORIGIN],
      privacyContact: "privacy@corpbot.app",
    },
    now: () => nowMs,
    fetchImpl: async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!url.startsWith(piUrl) && !url.startsWith("http://127.0.0.1")) {
        throw new Error(`BFF must not call external APIs: ${url}`);
      }
      return fetch(url, init);
    },
  };

  async function bff(who: AppWho, method: string, path: string, body?: unknown) {
    const headers: Record<string, string> = {
      cookie: `corpbot_session=${sessions[who]}; corpbot_csrf=${CSRF}`,
    };
    if (method !== "GET") {
      headers.origin = ORIGIN;
      headers["x-csrf-token"] = CSRF;
    }
    let payload: BodyInit | undefined;
    if (body instanceof Buffer) {
      headers["content-type"] = "application/octet-stream";
      payload = new Uint8Array(body);
    } else if (body !== undefined) {
      headers["content-type"] = "application/json";
      payload = JSON.stringify(body);
    }
    const response = await handleApi(new Request(`${ORIGIN}${path}`, { method, headers, body: payload }), bffDeps);
    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.startsWith("image/")) {
      return { status: response.status, body: {} as Record<string, unknown>, bytes: Buffer.from(await response.arrayBuffer()) };
    }
    const text = await response.text();
    return { status: response.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {}, bytes: Buffer.from(text) };
  }

  async function sweep() {
    await outbox.sweep();
    await commands.sweep();
    services.cargo.tracker.heartbeat();
    await services.cargo.extraction.resumePending();
    services.cargo.retention.sweep();
    services.cargo.runs.sweepOverdue();
  }

  function advance(ms: number) {
    nowMs += ms;
  }

  async function uploadRequired(who: AppWho, guildId: string, runId: string, cargo: CargoType[], customCar = false) {
    for (const category of requiredPhotoCategories(cargo, customCar)) {
      const uploaded = await bff(
        who,
        "POST",
        `/api/guilds/${guildId}/cargo/runs/${runId}/evidence?category=${category}&requestId=${crypto.randomUUID()}${category === "cargo_amount" ? `&cargoType=${cargo.includes("oil") && !cargo.includes("coal") ? "oil" : "coal"}` : ""}`,
        await jpeg({ r: category.length * 10, g: 40, b: 80 }),
      );
      if (uploaded.status !== 200) throw new Error(`upload ${category} failed: ${uploaded.status} ${JSON.stringify(uploaded.body)}`);
    }
    await services.cargo.extraction.resumePending();
  }

  function interaction(customId: string, extras: Record<string, unknown> = {}) {
    const replies: unknown[] = [];
    const modals: unknown[] = [];
    return {
      replies,
      modals,
      interaction: {
        id: `ix-${customId}-${Math.random().toString(16).slice(2)}`,
        customId,
        guildId: extras.guildId ?? GUILD_A,
        guild: extras.guild ?? { id: extras.guildId ?? GUILD_A },
        user: extras.user ?? { id: USER_B, username: "Bea" },
        values: extras.values ?? [],
        isStringSelectMenu: () => extras.kind === "select",
        isButton: () => extras.kind === "button",
        isModalSubmit: () => extras.kind === "modal",
        isUserSelectMenu: () => extras.kind === "user",
        fields: {
          getTextInputValue: (id: string) => String((extras.fields as Record<string, string> | undefined)?.[id] ?? ""),
          getCheckbox: (id: string) => Boolean((extras.checks as Record<string, boolean> | undefined)?.[id]),
          getUploadedFiles: () => extras.files ?? new Map(),
        },
        reply: async (payload: unknown) => {
          replies.push(payload);
        },
        update: async (payload: unknown) => {
          replies.push(payload);
        },
        showModal: async (payload: unknown) => {
          modals.push(payload);
        },
        followUp: async (payload: unknown) => {
          replies.push(payload);
        },
        deferReply: async () => undefined,
        editReply: async (payload: unknown) => {
          replies.push(payload);
        },
      },
    };
  }

  async function discordStart(guildId: string, userId: string, username: string, fromId: string, toId: string, cargo = "coal") {
    const replies: unknown[] = [];
    const slash = {
      guildId,
      user: { id: userId, username },
      options: {
        getSubcommand: () => "start",
        getString: (name: string) => ({ vessel: "Kestrel", from: fromId, to: toId, cargo })[name] ?? null,
        getUser: () => null,
      },
      reply: async (payload: unknown) => {
        replies.push(payload);
      },
    };
    await replyToCargoSlash(slash as never, services, ORIGIN, eligibleLookup());
    const preview = replies[0] as { components?: { toJSON?: () => { components?: { custom_id?: string }[] }; components?: { custom_id?: string }[] }[] };
    const raw = preview.components?.[0];
    const json = raw && typeof raw === "object" && "toJSON" in raw && typeof raw.toJSON === "function" ? raw.toJSON() : raw;
    const goId = json?.components?.[0]?.custom_id;
    if (!goId) throw new Error(`Discord start preview missing button: ${JSON.stringify(replies[0])}`);
    const go = interaction(goId, { kind: "button", guildId, user: { id: userId, username } });
    await replyToCargoComponent(go.interaction as never, services, ORIGIN, eligibleLookup());
    if (go.modals.length > 0) {
      const modal = go.modals[0] as { toJSON?: () => { custom_id?: string }; custom_id?: string };
      const customId = modal.toJSON?.().custom_id ?? modal.custom_id;
      if (!customId) throw new Error("Discord ship modal missing custom id");
      const ship = interaction(customId, {
        kind: "modal",
        guildId,
        user: { id: userId, username },
        fields: { propulsion: "steam", registration: "registered", auxiliary: "no", navigation: "no" },
      });
      await replyToCargoComponent(ship.interaction as never, services, ORIGIN, eligibleLookup());
    }
    const owner = { userId, username, capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: false } };
    const active = services.cargo.runs.list(guildId, owner, "mine").find((run) => run.state === "active");
    if (!active) throw new Error("Discord start did not create an active voyage");
    return active.id;
  }

  async function discordFinish(guildId: string, runId: string, userId = USER_B, username = "Bea") {
    const run = services.cargo.runs.load(guildId, runId);
    const finish = interaction(`cg:finish:${runId}:${run.edit_version}`, { kind: "button", guildId, user: { id: userId, username } });
    await replyToCargoComponent(finish.interaction as never, services, ORIGIN, eligibleLookup());
  }

  async function discordDraft(guildId: string, runId: string, cargoType: string, values: { travelled: string; speed: string; delivered: string; loaded?: string }, userId = USER_B) {
    const lost = values.loaded !== undefined;
    const modal = interaction(`cg:values:${runId}:${cargoType}:${lost ? "1" : "0"}`, {
      kind: "modal",
      guildId,
      user: { id: userId, username: "Bea" },
      fields: { travelled: values.travelled, speed: values.speed, delivered: values.delivered, loaded: values.loaded ?? values.delivered },
    });
    await replyToCargoComponent(modal.interaction as never, services, ORIGIN, eligibleLookup());
  }

  async function discordSubmit(guildId: string, runId: string, userId = USER_B) {
    const view = services.cargo.runs.playerView(services.cargo.runs.load(guildId, runId));
    const hash = cargoHash({
      lines: view.lines.map((line) => ({ type: line.type, delivered: line.delivered })),
      travelledMetres: view.travelledMetres,
      maxSpeedHundredths: view.maxSpeedHundredths,
    }).slice(0, 8);
    const submit = interaction(`cg:submit:${runId}:${view.editVersion}:${hash}`, { kind: "button", guildId, user: { id: userId, username: "Bea" } });
    await replyToCargoComponent(submit.interaction as never, services, ORIGIN, eligibleLookup());
  }

  async function restart() {
    await server.close();
    services.cargo.close();
    sqlite.close();
    sqlite = openDatabase(dbPath);
    migrate(sqlite, defaultMigrationsDir());
    services = createServices(sqlite, { clock, cargo: { fetchImpl, directory } });
    server = makeServer();
    outbox = createCargoOutbox(sqlite, createCargoDiscordSender(sqlite, services.cargo.settings, adapter));
    commands = createCommandSync(sqlite, services.cargo.settings, "discord-test-token", "100000000000000099", {
      post: async () => ({ id: "cmd-1" }),
      delete: async () => undefined,
      get: async () => ({ id: "cmd-1" }),
    });
    const next = await server.listen({ host: "127.0.0.1", port: 0 });
    const url = typeof next === "string" ? next : `http://127.0.0.1:${(server.addresses()[0] as { port: number }).port}`;
    bffDeps.env.piBaseUrl = url;
    bffDeps.fetchImpl = async (input: RequestInfo | URL, init?: RequestInit) => {
      const target = String(input);
      if (!target.startsWith(url) && !target.startsWith("http://127.0.0.1")) {
        throw new Error(`BFF must not call external APIs: ${target}`);
      }
      return fetch(target, init);
    };
    await seedSessions();
    services.cargo.tracker.setDirectory(directory);
    await services.cargo.tracker.directoryReady([GUILD_A, GUILD_B]);
  }

  async function readBody(req: IncomingMessage): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    return Buffer.concat(chunks);
  }

  async function listenHttp(port = 0, origin = "http://127.0.0.1:5174") {
    bffDeps.env.origins = [origin, ORIGIN];
    const http = createServer((req: IncomingMessage, res: ServerResponse) => {
      void (async () => {
        const host = req.headers.host ?? "127.0.0.1";
        const url = new URL(req.url ?? "/", `http://${host}`);
        if (url.pathname === "/__test/health") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        if (url.pathname === "/__test/module") {
          const enabled = url.searchParams.get("enabled") !== "0";
          const guildId = url.searchParams.get("guild") === GUILD_B ? GUILD_B : GUILD_A;
          const current = services.cargo.settings.get(guildId);
          services.cargo.settings.update(guildId, USER_A, current.revision, { enabled });
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ enabled }));
          return;
        }
        if (url.pathname === "/__test/login") {
          const who = (url.searchParams.get("as") ?? "player") as AppWho;
          const raw = sessions[who] ?? sessions.player;
          res.writeHead(302, {
            location: url.searchParams.get("next") ?? `/app/${who === "playerB" ? GUILD_B : GUILD_A}/cargo`,
            "set-cookie": [`corpbot_session=${raw}; Path=/; SameSite=Lax`, `corpbot_csrf=${CSRF}; Path=/; SameSite=Lax`],
          });
          res.end();
          return;
        }
        const body = await readBody(req);
        const headers = new Headers();
        for (const [key, value] of Object.entries(req.headers)) {
          if (typeof value === "string") headers.set(key, value);
          else if (Array.isArray(value)) headers.set(key, value.join(", "));
        }
        const request = new Request(url.toString().replace(`http://${host}`, origin), {
          method: req.method,
          headers,
          body: req.method === "GET" || req.method === "HEAD" ? undefined : new Uint8Array(body),
        });
        const response = await handleApi(request, bffDeps);
        res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
        res.end(Buffer.from(await response.arrayBuffer()));
      })().catch((error: unknown) => {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: error instanceof Error ? error.message : "error" } }));
      });
    });
    await new Promise<void>((resolve) => http.listen(port, "127.0.0.1", resolve));
    const address = http.address();
    const bound = typeof address === "object" && address ? address.port : port;
    return {
      url: `http://127.0.0.1:${bound}`,
      close: () => new Promise<void>((resolve, reject) => http.close((error) => (error ? reject(error) : resolve()))),
    };
  }

  return {
    dir,
    dbPath,
    get sqlite() {
      return sqlite;
    },
    get services() {
      return services;
    },
    portsA,
    portsB,
    openaiCalls,
    discordPosts,
    bff,
    sweep,
    advance,
    uploadRequired,
    discordStart,
    discordFinish,
    discordDraft,
    discordSubmit,
    restart,
    listenHttp,
    check: () => checkCargo(sqlite, dbPath),
    clock,
    async close() {
      await server.close();
      services.cargo.close();
      sqlite.close();
      if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = previousKey;
      for (let attempt = 0; attempt < 8; attempt += 1) {
        try {
          rmSync(dir, { recursive: true, force: true });
          return;
        } catch (error) {
          if (attempt === 7) throw error;
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
        }
      }
    },
  };
}
