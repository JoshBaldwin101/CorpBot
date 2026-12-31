import { afterEach, describe, expect, it } from "vitest";
import sharp from "sharp";
import { createExtraction, knotsAgree, loadExtractionConfig } from "../src/cargo/extraction.js";
import { writeAccess } from "../src/domains/cargo/access.js";
import { withImmediate } from "../src/db/tx.js";
import { GUILD_A, USER_A, USER_B, primeWork, tempApp } from "./helpers.js";

const apps: ReturnType<typeof tempApp>[] = [];

afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

async function jpeg(): Promise<Buffer> {
  return sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 20, g: 40, b: 60 } } }).jpeg().toBuffer();
}

function readingJson() {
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
  };
}

async function setup(fetchImpl: typeof fetch, key: string | null = "test-key") {
  const app = tempApp({ cargo: { fetchImpl } });
  apps.push(app);
  primeWork(app.services, GUILD_A, 10);
  withImmediate(app.sqlite, () => app.services.universe.ensurePersonUnlocked(GUILD_A, USER_B, "Bea"));
  writeAccess(app.sqlite, { mode: "pilot", guildIds: [GUILD_A] });
  const settings = app.services.cargo.settings.get(GUILD_A);
  app.services.cargo.settings.update(GUILD_A, USER_A, settings.revision, { enabled: true, reviewerRoleId: "300000000000000001" });
  const from = app.services.cargo.settings.addPort(GUILD_A, "Oconomowoc", "OCO");
  const to = app.services.cargo.settings.addPort(GUILD_A, "Milwaukee", "MKE");
  const owner = { userId: USER_B, username: "Bea", capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: false } };
  const started = app.services.cargo.runs.start(GUILD_A, owner, {
    requestId: "start-extract1",
    vesselName: "Kestrel",
    propulsion: "steam",
    registrationStatus: "registered",
    fromPortId: from.id,
    toPortId: to.id,
    cargo: ["coal"],
  });
  const uploaded = await app.services.cargo.evidence.upload(GUILD_A, started.run.id, owner, {
    requestId: "upload-extract1",
    category: "distance_calculator",
    bytes: await jpeg(),
  });
  const extraction = createExtraction(
    app.sqlite,
    { apiKey: key, model: "gpt-6-luna" },
    (guildId, runId, evidenceId, reading) => {
      void guildId;
      void runId;
      void evidenceId;
      void reading;
    },
    fetchImpl,
  );
  return { app, owner, runId: started.run.id, evidenceId: uploaded.evidenceId, extraction };
}

describe("cargo extraction", () => {
  it("does nothing without a key and never stores provider details", async () => {
    const app = tempApp();
    apps.push(app);
    const extraction = createExtraction(app.sqlite, { apiKey: null, model: "gpt-6-luna" }, () => undefined);
    expect(extraction.enabled).toBe(false);
    await extraction.readPhoto({
      guildId: "100000000000000001",
      runId: "v0123456789abcdef01234567",
      evidenceId: "ev0123456789abcdef01234567",
      ownerUserId: "200000000000000001",
      bytes: Buffer.from("not-an-image"),
      category: "distance_calculator",
    });
    expect(JSON.stringify(extraction)).not.toContain("gpt-6-luna");
  });

  it("treats disagreeing speed units as uncertain", () => {
    expect(knotsAgree(14.1, 7.3, 26.0)).toBe(true);
    expect(knotsAgree(14.1, 20, 26.0)).toBe(false);
  });

  it("loads the default cargo model name without exposing a key", () => {
    const config = loadExtractionConfig({ OPENAI_CARGO_MODEL: "gpt-6-luna" });
    expect(config.apiKey).toBeNull();
    expect(config.model).toBe("gpt-6-luna");
  });

  it("sends a stored calculator photo when consent, access and state allow it", async () => {
    const calls: { url: string; body: string }[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), body: String(init?.body ?? "") });
      return new Response(JSON.stringify({ output_text: JSON.stringify(readingJson()) }), { status: 200 });
    };
    const { app, owner, runId, evidenceId, extraction } = await setup(fetchImpl);
    app.services.cargo.acceptConsent(USER_B, GUILD_A);
    const result = await extraction.readPhoto({
      guildId: GUILD_A,
      runId,
      evidenceId,
      ownerUserId: owner.userId,
      bytes: Buffer.from("ignored-request-bytes"),
      category: "distance_calculator",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.openai.com/v1/responses");
    expect(calls[0]?.body).toContain("\"store\":false");
    expect(calls[0]?.body).toContain("\"max_output_tokens\":400");
    expect(calls[0]?.body).toContain("data:image/jpeg;base64,");
    expect(calls[0]?.body).not.toContain("ignored-request-bytes");
    expect(result?.travelledKm).toBe(37.4);
  });

  it("never calls OpenAI when reading is prohibited", async () => {
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      return new Response("{}", { status: 200 });
    };
    const { app, owner, runId, evidenceId, extraction } = await setup(fetchImpl);
    await extraction.readPhoto({
      guildId: GUILD_A,
      runId,
      evidenceId,
      ownerUserId: owner.userId,
      bytes: Buffer.from("x"),
      category: "distance_calculator",
    });
    expect(calls).toBe(0);

    app.services.cargo.acceptConsent(USER_B, GUILD_A);
    await extraction.readPhoto({
      guildId: GUILD_A,
      runId,
      evidenceId,
      ownerUserId: owner.userId,
      bytes: Buffer.from("x"),
      category: "arrival",
    });
    expect(calls).toBe(0);

    await extraction.readPhoto({
      guildId: GUILD_A,
      runId,
      evidenceId,
      ownerUserId: owner.userId,
      bytes: Buffer.from("x"),
      category: "distance_calculator",
      reviewerOnly: true,
    });
    expect(calls).toBe(0);

    writeAccess(app.sqlite, { mode: "off" });
    await extraction.readPhoto({
      guildId: GUILD_A,
      runId,
      evidenceId,
      ownerUserId: owner.userId,
      bytes: Buffer.from("x"),
      category: "distance_calculator",
    });
    expect(calls).toBe(0);

    writeAccess(app.sqlite, { mode: "pilot", guildIds: [GUILD_A] });
    app.sqlite.prepare("UPDATE cargo_runs SET state = 'submitted', submitted_at = ? WHERE guild_id = ? AND id = ?").run(new Date().toISOString(), GUILD_A, runId);
    await extraction.readPhoto({
      guildId: GUILD_A,
      runId,
      evidenceId,
      ownerUserId: owner.userId,
      bytes: Buffer.from("x"),
      category: "distance_calculator",
    });
    expect(calls).toBe(0);
  });

  it("retries once after a 429 and still uses stored bytes", async () => {
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      if (calls === 1) return new Response("slow down", { status: 429 });
      return new Response(JSON.stringify({ output_text: JSON.stringify(readingJson()) }), { status: 200 });
    };
    const { app, owner, runId, evidenceId, extraction } = await setup(fetchImpl);
    app.services.cargo.acceptConsent(USER_B, GUILD_A);
    const result = await extraction.readPhoto({
      guildId: GUILD_A,
      runId,
      evidenceId,
      ownerUserId: owner.userId,
      bytes: Buffer.from("x"),
      category: "distance_calculator",
    });
    expect(calls).toBe(2);
    expect(result?.maxSpeedKn).toBe(14.1);
  });
});
