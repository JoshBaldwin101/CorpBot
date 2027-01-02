import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createServices } from "../src/domains/services.js";
import { openDatabase } from "../src/db/connection.js";
import { assertBuildCompatible, decideRollback, releaseActivation } from "../src/db/compat.js";
import { defaultMigrationsDir } from "../src/db/migrate.js";
import { installMigratedDatabase } from "./migrated-db.js";
import { starterBody } from "../src/publish/message.js";
import { createAttestation, type AttestationPurpose } from "../src/governance/attestation.js";
import { APP_GENERATION, GOVERNANCE_COMPLETE } from "../src/governance/generation.js";
import { GUILD_A, USER_A, USER_B, person, primeWork } from "./helpers.js";

const USER_C = "200000000000000003";
const apps: { close(): void }[] = [];

afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

function governed() {
  const dir = mkdtempSync(join(tmpdir(), "corpbot-gov-"));
  const dbPath = join(dir, "corpbot.sqlite");
  installMigratedDatabase(dbPath);
  const sqlite = openDatabase(dbPath);
  let now = new Date("2026-06-01T00:00:00.000Z");
  const services = createServices(sqlite, { governanceEnabled: true, clock: () => now });
  const app = {
    sqlite,
    services,
    now: () => now,
    advance(ms: number) {
      now = new Date(now.getTime() + ms);
    },
    close() {
      sqlite.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
  apps.push(app);
  return app;
}

function attest(app: ReturnType<typeof governed>, userId: string, purpose: AttestationPurpose) {
  return createAttestation({
    guildId: GUILD_A,
    subjectUserId: userId,
    purpose,
    lookup: { status: "member", username: userId, isBot: false },
    lookedUpAt: app.now(),
  });
}

describe("build compatibility", () => {
  it("lets only a complete build satisfy an activated floor", () => {
    expect(GOVERNANCE_COMPLETE).toBe(APP_GENERATION >= 2);
    expect(readFileSync(new URL("../APP_GENERATION", import.meta.url), "utf8").trim()).toBe(String(APP_GENERATION));
    expect(decideRollback({ previousGeneration: 2, floor: 2, floorReadable: true })).toBe("rollback");
    expect(decideRollback({ previousGeneration: 1, floor: 2, floorReadable: true })).toBe("stay");
    expect(decideRollback({ previousGeneration: 0, floor: 0, floorReadable: true })).toBe("rollback");
    expect(decideRollback({ previousGeneration: 0, floor: 1, floorReadable: true })).toBe("stay");
    expect(decideRollback({ previousGeneration: 2, floor: null, floorReadable: false })).toBe("stay");
  });
});

describe("share offers and succession", () => {
  it("trades shares, retains or replaces the CEO, and keeps an earlier job offer", () => {
    const app = governed();
    primeWork(app.services, GUILD_A, 500, 0);
    app.services.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: "seed" });
    const company = app.services.companies.create({
      guildId: GUILD_A,
      founder: person(USER_A, "ada"),
      name: "Harbor",
      idempotencyKey: "found",
    });
    const job = app.services.jobOffers.send({
      guildId: GUILD_A,
      actor: person(USER_A, "ada"),
      company: company.companyId,
      recipient: person(USER_C, "cam"),
      wage: 12,
      idempotencyKey: "job",
    });
    const sale = app.services.governance.createShareOffer({
      guildId: GUILD_A,
      sellerUserId: USER_A,
      companyId: company.companyId,
      recipient: attest(app, USER_B, "share_recipient"),
      shares: 100,
      price: 0,
      requestId: "offer-1",
    });
    expect(
      app.services.governance.createShareOffer({
        guildId: GUILD_A,
        sellerUserId: USER_A,
        companyId: company.companyId,
        recipient: attest(app, USER_B, "share_recipient"),
        shares: 100,
        price: 0,
        requestId: "offer-1",
      }).offerId,
    ).toBe(sale.offerId);
    const notificationId = (app.sqlite.prepare("SELECT notification_id AS id FROM share_offers WHERE id = ?").get(sale.offerId) as { id: string }).id;
    app.services.notifications.respond({
      guildId: GUILD_A,
      userId: USER_B,
      id: notificationId,
      action: "accept",
      via: "web",
      now: app.now(),
      attestation: attest(app, USER_B, "share_buyer"),
    });
    expect((app.sqlite.prepare("SELECT shares FROM share_holdings WHERE guild_id = ? AND holder_user_id = ?").get(GUILD_A, USER_B) as { shares: number }).shares).toBe(100);

    const before = app.services.governance.view(GUILD_A, company.companyId, USER_A);
    const started = app.services.governance.start({
      guildId: GUILD_A,
      actorUserId: USER_A,
      companyId: company.companyId,
      requestId: "start-1",
      basisProcessId: before.restricted?.basisProcessId ?? null,
      initiator: attest(app, USER_A, "initiator"),
    });
    expect(app.services.governance.view(GUILD_A, company.companyId, USER_A).restricted?.candidates).toContainEqual(
      expect.objectContaining({
        userId: USER_A,
        name: "ada",
        weight: 0,
      }),
    );
    expect(
      app.services.governance.vote({
        guildId: GUILD_A,
        voterUserId: USER_A,
        companyId: company.companyId,
        processId: started.processId,
        roundId: started.roundId,
        candidateUserId: USER_A,
        requestId: "vote-keep",
        voter: attest(app, USER_A, "voter"),
      }).closed,
    ).toBe(true);
    expect(app.sqlite.prepare("SELECT id FROM ceo_offers").get()).toBeUndefined();

    app.advance(25 * 60 * 60 * 1000);
    const basis = app.services.governance.view(GUILD_A, company.companyId, USER_A).restricted?.basisProcessId ?? null;
    const next = app.services.governance.start({
      guildId: GUILD_A,
      actorUserId: USER_A,
      companyId: company.companyId,
      requestId: "start-2",
      basisProcessId: basis,
      initiator: attest(app, USER_A, "initiator"),
    });
    expect(() =>
      app.services.governance.vote({
        guildId: GUILD_A,
        voterUserId: USER_A,
        companyId: company.companyId,
        processId: started.processId,
        roundId: started.roundId,
        candidateUserId: USER_B,
        requestId: "stale-vote",
        voter: attest(app, USER_A, "voter"),
        candidate: attest(app, USER_B, "candidate"),
      }),
    ).toThrow(/no longer open/);
    app.services.governance.vote({
      guildId: GUILD_A,
      voterUserId: USER_A,
      companyId: company.companyId,
      processId: next.processId,
      roundId: next.roundId,
      candidateUserId: USER_B,
      requestId: "vote-b",
      voter: attest(app, USER_A, "voter"),
      candidate: attest(app, USER_B, "candidate"),
    });
    const ceoOffer = app.sqlite.prepare("SELECT notification_id AS id FROM ceo_offers WHERE status = 'pending'").get() as { id: string };
    app.services.notifications.respond({
      guildId: GUILD_A,
      userId: USER_B,
      id: ceoOffer.id,
      action: "accept",
      via: "discord",
      now: app.now(),
      attestation: attest(app, USER_B, "ceo_recipient"),
    });
    expect((app.sqlite.prepare("SELECT ceo_user_id AS id FROM companies WHERE id = ?").get(company.companyId) as { id: string }).id).toBe(USER_B);
    expect((app.sqlite.prepare("SELECT wage FROM company_memberships WHERE guild_id = ? AND user_id = ? AND status = 'active'").get(GUILD_A, USER_B) as { wage: number }).wage).toBe(0);
    expect((app.sqlite.prepare("SELECT status, offered_by_user_id FROM job_offers WHERE id = ?").get(job.offerId) as { status: string; offered_by_user_id: string })).toEqual({
      status: "pending",
      offered_by_user_id: USER_A,
    });
    expect(() =>
      app.services.jobOffers.send({
        guildId: GUILD_A,
        actor: person(USER_A, "ada"),
        company: company.companyId,
        recipient: person(USER_C, "cam"),
        wage: 8,
        idempotencyKey: "stale-exec",
      }),
    ).toThrow(/chief executive/);
    app.services.notifications.respond({
      guildId: GUILD_A,
      userId: USER_C,
      id: job.notificationId,
      action: "accept",
      via: "web",
      now: new Date(),
      attestation: createAttestation({
        guildId: GUILD_A,
        subjectUserId: USER_C,
        purpose: "job_recipient",
        lookup: { status: "member", username: USER_C, isBot: false },
      }),
    });
    expect((app.sqlite.prepare("SELECT status FROM job_offers WHERE id = ?").get(job.offerId) as { status: string }).status).toBe("accepted");
    const version = app.services.governance.view(GUILD_A, company.companyId, USER_B).restricted?.leadershipVersion ?? 0;
    app.services.governance.resign({
      guildId: GUILD_A,
      actorUserId: USER_B,
      companyId: company.companyId,
      requestId: "resign-1",
      leadershipVersion: version,
    });
    expect((app.sqlite.prepare("SELECT ceo_user_id AS id FROM companies WHERE id = ?").get(company.companyId) as { id: string | null }).id).toBeNull();
    expect(app.services.companies.detail(GUILD_A, company.companyId, USER_A).ceoName).toBe("Vacant");
    expect(app.services.companies.detail(GUILD_A, company.companyId, USER_A).succession.inProgress).toBe(true);
    expect(starterBody({ intro: "Harbor", ceoName: "Vacant", founderName: "ada", profileUrl: "https://example.test/c", ceoUserId: null, founderUserId: USER_A })).toContain("Chief executive: Vacant");
  });

  it("resumes a vacancy without the declined candidate and bypasses the member cap", () => {
    const app = governed();
    primeWork(app.services, GUILD_A, 500, 0);
    app.services.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: "seed" });
    const company = app.services.companies.create({ guildId: GUILD_A, founder: person(USER_A, "ada"), name: "Harbor", idempotencyKey: "found" });
    app.services.universe.updateSettings(GUILD_A, USER_A, { memberCap: 1 });
    expect(() => app.services.companies.join({ guildId: GUILD_A, person: person(USER_B, "bea"), company: company.companyId, idempotencyKey: "join-b" })).toThrow(/member/i);
    const version = app.services.governance.view(GUILD_A, company.companyId, USER_A).restricted?.leadershipVersion ?? 0;
    const resigned = app.services.governance.resign({
      guildId: GUILD_A,
      actorUserId: USER_A,
      companyId: company.companyId,
      requestId: "resign-vacancy",
      leadershipVersion: version,
    });
    const round = app.sqlite.prepare("SELECT id FROM succession_rounds WHERE process_id = ? AND closed_at IS NULL").get(resigned.processId) as { id: string };
    app.services.governance.vote({
      guildId: GUILD_A,
      voterUserId: USER_A,
      companyId: company.companyId,
      processId: resigned.processId,
      roundId: round.id,
      candidateUserId: USER_B,
      requestId: "vote-vacancy",
      voter: attest(app, USER_A, "voter"),
      candidate: attest(app, USER_B, "candidate"),
    });
    const offer = app.sqlite.prepare("SELECT notification_id AS id FROM ceo_offers WHERE status = 'pending'").get() as { id: string };
    app.services.notifications.respond({ guildId: GUILD_A, userId: USER_B, id: offer.id, action: "decline", via: "web", now: app.now() });
    expect(app.sqlite.prepare("SELECT user_id FROM succession_exclusions WHERE process_id = ?").get(resigned.processId)).toEqual({ user_id: USER_B });
    const resumed = app.sqlite.prepare("SELECT id FROM succession_rounds WHERE process_id = ? AND closed_at IS NULL").get(resigned.processId) as { id: string };
    expect(resumed.id).not.toBe(round.id);
    expect(() =>
      app.services.governance.vote({
        guildId: GUILD_A,
        voterUserId: USER_A,
        companyId: company.companyId,
        processId: resigned.processId,
        roundId: resumed.id,
        candidateUserId: USER_B,
        requestId: "vote-excluded",
        voter: attest(app, USER_A, "voter"),
        candidate: attest(app, USER_B, "candidate"),
      }),
    ).toThrow(/not eligible/);
    app.services.governance.vote({
      guildId: GUILD_A,
      voterUserId: USER_A,
      companyId: company.companyId,
      processId: resigned.processId,
      roundId: resumed.id,
      candidateUserId: USER_C,
      requestId: "vote-c",
      voter: attest(app, USER_A, "voter"),
      candidate: attest(app, USER_C, "candidate"),
    });
    const next = app.sqlite.prepare("SELECT notification_id AS id FROM ceo_offers WHERE status = 'pending'").get() as { id: string };
    app.services.notifications.respond({
      guildId: GUILD_A,
      userId: USER_C,
      id: next.id,
      action: "accept",
      via: "web",
      now: app.now(),
      attestation: attest(app, USER_C, "ceo_recipient"),
    });
    expect((app.sqlite.prepare("SELECT ceo_user_id AS id FROM companies WHERE id = ?").get(company.companyId) as { id: string }).id).toBe(USER_C);
    expect((app.sqlite.prepare("SELECT COUNT(*) AS count FROM company_memberships WHERE guild_id = ? AND company_id = ? AND status = 'active'").get(GUILD_A, company.companyId) as { count: number }).count).toBe(2);
  });

  it("rejects a bad quantity, a mismatched attestation, a dark read, and a paused write", () => {
    const app = governed();
    primeWork(app.services, GUILD_A, 500, 0);
    app.services.economy.work({ guildId: GUILD_A, person: person(USER_A, "ada"), idempotencyKey: "seed" });
    const company = app.services.companies.create({ guildId: GUILD_A, founder: person(USER_A, "ada"), name: "Harbor", idempotencyKey: "found" });
    expect(() =>
      app.services.governance.createShareOffer({
        guildId: GUILD_A,
        sellerUserId: USER_A,
        companyId: company.companyId,
        recipient: attest(app, USER_B, "share_recipient"),
        shares: 0,
        price: 0,
        requestId: "zero",
      }),
    ).toThrow(/positive/);
    expect(() =>
      app.services.governance.start({
        guildId: GUILD_A,
        actorUserId: USER_A,
        companyId: company.companyId,
        requestId: "bad-attest",
        basisProcessId: null,
        initiator: attest(app, USER_A, "voter"),
      }),
    ).toThrow(/could not be verified/);
    app.services.governance.createShareOffer({
      guildId: GUILD_A,
      sellerUserId: USER_A,
      companyId: company.companyId,
      recipient: attest(app, USER_B, "share_recipient"),
      shares: 1,
      price: 0,
      requestId: "one-share",
    });
    const migrations = app.sqlite.prepare("SELECT COUNT(*) AS count FROM schema_migrations").get();
    expect(() => assertBuildCompatible(app.sqlite, defaultMigrationsDir(), 0)).toThrow(/cannot run/);
    expect(() => assertBuildCompatible(app.sqlite, defaultMigrationsDir(), 1)).toThrow(/cannot run/);
    assertBuildCompatible(app.sqlite, defaultMigrationsDir(), 2);
    expect(app.sqlite.prepare("SELECT COUNT(*) AS count FROM schema_migrations").get()).toEqual(migrations);
    expect(() => releaseActivation(app.sqlite)).toThrow(/governance state/);
    const paused = createServices(app.sqlite, { clock: () => app.now() });
    expect(paused.governance.view(GUILD_A, company.companyId, USER_A).state).toBe("paused");
    expect(paused.governance.view(GUILD_A, company.companyId, USER_A).canMutate).toBe(false);
    expect(() =>
      paused.governance.resign({ guildId: GUILD_A, actorUserId: USER_A, companyId: company.companyId, requestId: "paused", leadershipVersion: 0 }),
    ).toThrow(/operational pause/);
    const darkDir = mkdtempSync(join(tmpdir(), "corpbot-dark-"));
    const darkPath = join(darkDir, "corpbot.sqlite");
    installMigratedDatabase(darkPath);
    const darkSqlite = openDatabase(darkPath);
    const dark = createServices(darkSqlite);
    apps.push({
      close() {
        darkSqlite.close();
        rmSync(darkDir, { recursive: true, force: true });
      },
    });
    expect(() => dark.governance.view(GUILD_A, company.companyId, USER_A)).toThrow(/Not found/);
  });
});
