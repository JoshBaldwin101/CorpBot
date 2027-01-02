import { afterEach, describe, expect, it } from "vitest";
import { writeAccess } from "../src/domains/cargo/access.js";
import { createMemberIdentityLookup, readMemberIdentity } from "../src/domains/universe.js";
import { withImmediate } from "../src/db/tx.js";
import { GUILD_A, GUILD_B, USER_A, USER_B, plantRequiredPhotos, primeWork, tempApp } from "./helpers.js";
import { REVIEWER, createCargoHarness } from "./cargo-harness.js";
import { USER_C, castVote, ensurePeople, found, openElection, openGoverned, setShares } from "./governance-fixture.js";

const apps: Array<{ close(): void }> = [];
const harnesses: Awaited<ReturnType<typeof createCargoHarness>>[] = [];
const governed: ReturnType<typeof openGoverned>[] = [];

afterEach(async () => {
  for (const app of apps.splice(0)) app.close();
  for (const harness of harnesses.splice(0)) await harness.close();
  for (const gov of governed.splice(0)) gov.close();
});

describe("member identity cache", () => {
  it("refreshes usernames and global names from complete Discord payloads", () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 4);
    app.services.universe.rememberUsers([{ userId: USER_B, username: "bea", globalName: "Bea", avatar: "c1b2c3d4e5f6789012345678abcdef01" }]);
    app.services.universe.rememberUsers([{ userId: USER_B, username: "beatrix", globalName: "Bea Prime", avatar: "c1b2c3d4e5f6789012345678abcdef01" }]);
    expect(app.sqlite.prepare("SELECT username, global_name AS globalName FROM discord_users WHERE user_id = ?").get(USER_B)).toEqual({
      username: "beatrix",
      globalName: "Bea Prime",
    });
    expect(readMemberIdentity(app.sqlite, USER_B, GUILD_A).username).toBe("beatrix");
  });

  it("preserves cached names when a payload is incomplete and clears an explicit global-name removal", () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 4);
    app.services.universe.rememberUsers([{ userId: USER_B, username: "bea", globalName: "Bea", avatar: "c1b2c3d4e5f6789012345678abcdef01" }]);
    app.services.universe.rememberUsers([{ userId: USER_B, username: "   ", avatar: undefined }]);
    expect(app.sqlite.prepare("SELECT username, global_name AS globalName, avatar FROM discord_users WHERE user_id = ?").get(USER_B)).toEqual({
      username: "bea",
      globalName: "Bea",
      avatar: "c1b2c3d4e5f6789012345678abcdef01",
    });
    app.services.universe.rememberUsers([{ userId: USER_B, username: "bea", globalName: null }]);
    expect(app.sqlite.prepare("SELECT username, global_name AS globalName FROM discord_users WHERE user_id = ?").get(USER_B)).toEqual({
      username: "bea",
      globalName: null,
    });
  });

  it("keeps guild avatars isolated to the guild that stored them", () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 4);
    primeWork(app.services, GUILD_B, 4);
    withImmediate(app.sqlite, () => {
      app.services.universe.ensurePersonUnlocked(GUILD_A, USER_B, "bea", "Bea");
      app.services.universe.ensurePersonUnlocked(GUILD_B, USER_B, "bea", "Bea");
    });
    app.sqlite.prepare("UPDATE universe_members SET guild_avatar = ? WHERE guild_id = ? AND user_id = ?").run("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", GUILD_A, USER_B);
    app.sqlite.prepare("UPDATE universe_members SET guild_avatar = ? WHERE guild_id = ? AND user_id = ?").run("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", GUILD_B, USER_B);
    expect(readMemberIdentity(app.sqlite, USER_B, GUILD_A).guildAvatar).toBe("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    expect(readMemberIdentity(app.sqlite, USER_B, GUILD_B).guildAvatar).toBe("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
  });

  it("resolves a repeated identity with one batched SQLite read", () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 4);
    let identityQueries = 0;
    const original = app.sqlite.prepare.bind(app.sqlite);
    app.sqlite.prepare = ((sql: string) => {
      if (sql.includes("m.guild_avatar")) identityQueries += 1;
      return original(sql);
    }) as typeof app.sqlite.prepare;
    const lookup = createMemberIdentityLookup(app.sqlite, GUILD_A);
    lookup.preload([USER_A, USER_B, USER_A]);
    lookup.get(USER_A);
    lookup.get(USER_B);
    lookup.get(USER_A);
    expect(identityQueries).toBe(1);
  });
});

describe("member identity visibility", () => {
  it("hides ballot identities from a non-shareholding CEO", () => {
    const gov = openGoverned();
    governed.push(gov);
    const companyId = found(gov).companyId;
    ensurePeople(gov, [USER_B, USER_C]);
    setShares(gov.sqlite, companyId, [
      { userId: USER_B, shares: 1000 },
    ]);
    openElection(gov, companyId, USER_B, "ceo-zero");
    castVote(gov, companyId, USER_B, USER_C, "ceo-zero-vote");
    const ceo = gov.services.governance.view(GUILD_A, companyId, USER_A);
    expect(ceo.restricted?.viewerShares).toBe(0);
    expect(ceo.restricted?.ballots).toBeNull();
    expect(JSON.stringify(ceo)).not.toContain("voterUsername");
    expect(JSON.stringify(ceo)).not.toContain("voterAvatar");
    const holder = gov.services.governance.view(GUILD_A, companyId, USER_B);
    expect(holder.restricted?.ballots?.[0]).toEqual(
      expect.objectContaining({
        voterUserId: USER_B,
        candidateUserId: USER_C,
      }),
    );
  });

  it("omits calculator verifier identity from player voyage payloads", async () => {
    const harness = await createCargoHarness();
    harnesses.push(harness);
    const started = await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs`, {
      requestId: crypto.randomUUID(),
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: harness.from.id,
      toPortId: harness.to.id,
      cargo: ["coal"],
    });
    const runId = (started.body.run as { id: string }).id;
    let run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/finish`, {
      requestId: crypto.randomUUID(),
      expectedEditVersion: run.edit_version,
    });
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    await harness.call("player", "PATCH", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/draft`, {
      requestId: crypto.randomUUID(),
      expectedEditVersion: run.edit_version,
      travelledMetres: 37_400,
      maxSpeedHundredths: 1_410,
      lines: [{ type: "coal", loaded: 150_262, delivered: 150_262, lost: 0 }],
    });
    run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/submit`, {
      requestId: crypto.randomUUID(),
      expectedEditVersion: run.edit_version,
      statement: "",
    });
    plantRequiredPhotos(harness.app.sqlite, harness.app.dir, GUILD_A, runId, USER_B);
    await harness.app.services.cargo.evidence.validateCalculator(GUILD_A, runId);
    const evidenceId = (harness.app.sqlite.prepare("SELECT id FROM cargo_evidence WHERE run_id = ? AND category = 'distance_calculator' AND removed = 0").get(runId) as { id: string }).id;
    harness.app.sqlite.prepare("UPDATE cargo_evidence SET reading_status = 'failed' WHERE id = ?").run(evidenceId);
    harness.app.services.cargo.runs.refreshDerived(GUILD_A, runId);
    const verified = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/verify-calculator`, {
      requestId: crypto.randomUUID(),
      expectedVersion: harness.app.services.cargo.runs.load(GUILD_A, runId).version,
      evidenceId,
    });
    expect(verified.status).toBe(200);
    const player = await harness.call("player", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`);
    const reviewer = await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`);
    const playerVerification = (player.body.run as { calculatorVerification: Record<string, unknown> | null }).calculatorVerification;
    const reviewerVerification = (reviewer.body.run as { calculatorVerification: Record<string, unknown> | null }).calculatorVerification;
    expect(playerVerification).toEqual(
      expect.objectContaining({
        evidenceId,
        verifiedAt: expect.any(String),
      }),
    );
    expect(playerVerification).not.toHaveProperty("actorUserId");
    expect(playerVerification).not.toHaveProperty("actorName");
    expect(playerVerification).not.toHaveProperty("actorUsername");
    expect(playerVerification).not.toHaveProperty("actorAvatar");
    expect(playerVerification).not.toHaveProperty("actorGuildAvatar");
    expect(reviewerVerification).toEqual(
      expect.objectContaining({
        actorUserId: REVIEWER,
        evidenceId,
      }),
    );
  });

  it("does not attach identity chips to notification list payloads", () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 20, 0);
    writeAccess(app.sqlite, { mode: "pilot", guildIds: [GUILD_A] });
    const created = app.services.companies.create({
      guildId: GUILD_A,
      founder: { userId: USER_A, username: "ada", globalName: "Ada" },
      name: "Harbor",
      idempotencyKey: "identity-notice",
    });
    app.services.jobOffers.send({
      guildId: GUILD_A,
      actor: { userId: USER_A, username: "ada", globalName: "Ada" },
      company: created.companyId,
      recipient: { userId: USER_B, username: "bea", globalName: "Bea", isBot: false },
      wage: 4,
      idempotencyKey: "identity-offer",
    });
    const listed = app.services.notifications.list({ guildId: GUILD_A, userId: USER_B }).notifications[0];
    const detailUser = listed?.details.find((detail) => detail.type === "user");
    expect(detailUser?.username).toBeUndefined();
    expect(detailUser?.avatar).toBeUndefined();
    const opened = app.services.notifications.get(GUILD_A, USER_B, listed!.id);
    const openedUser = opened.details.find((detail) => detail.type === "user");
    expect(openedUser?.username === undefined || openedUser?.username === null || typeof openedUser?.username === "string").toBe(true);
    expect(openedUser).toEqual(expect.objectContaining({ type: "user" }));
    expect("avatar" in (openedUser ?? {})).toBe(true);
  });
});
