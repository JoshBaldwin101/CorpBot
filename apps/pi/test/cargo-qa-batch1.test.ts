import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/connection.js";
import { defaultMigrationsDir, migrate } from "../src/db/migrate.js";
import { GUILD_A, USER_B, plantEvidenceFile, plantRequiredPhotos } from "./helpers.js";
import { REVIEWER, createCargoHarness } from "./cargo-harness.js";

const harnesses: Awaited<ReturnType<typeof createCargoHarness>>[] = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function setup() {
  const harness = await createCargoHarness();
  harnesses.push(harness);
  return harness;
}

async function start(harness: Awaited<ReturnType<typeof createCargoHarness>>) {
  const started = await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs`, {
    requestId: crypto.randomUUID(),
    vesselName: "Kestrel",
    propulsion: "steam",
    registrationStatus: "registered",
    fromPortId: harness.from.id,
    toPortId: harness.to.id,
    cargo: ["coal"],
  });
  expect(started.status).toBe(200);
  return (started.body.run as { id: string }).id;
}

async function submitted(harness: Awaited<ReturnType<typeof createCargoHarness>>, declarations: string[] = []) {
  const runId = await start(harness);
  let run = harness.app.services.cargo.runs.load(GUILD_A, runId);
  expect((await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/finish`, { requestId: crypto.randomUUID(), expectedEditVersion: run.edit_version })).status).toBe(200);
  run = harness.app.services.cargo.runs.load(GUILD_A, runId);
  expect(
    (
      await harness.call("player", "PATCH", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/draft`, {
        requestId: crypto.randomUUID(),
        expectedEditVersion: run.edit_version,
        travelledMetres: 37_400,
        maxSpeedHundredths: 1_410,
        lines: [{ type: "coal", loaded: 150_262, delivered: 150_262, lost: 0 }],
        declarations,
      })
    ).status,
  ).toBe(200);
  run = harness.app.services.cargo.runs.load(GUILD_A, runId);
  expect(
    (
      await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/submit`, {
        requestId: crypto.randomUUID(),
        expectedEditVersion: run.edit_version,
        statement: "",
        declarations,
      })
    ).status,
  ).toBe(200);
  plantRequiredPhotos(harness.app.sqlite, harness.app.dir, GUILD_A, runId, USER_B);
  await harness.app.services.cargo.evidence.validateCalculator(GUILD_A, runId);
  await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/verify-attendance`, {
    requestId: crypto.randomUUID(),
    expectedVersion: harness.app.services.cargo.runs.load(GUILD_A, runId).version,
    how: "Checked the recording",
  });
  return runId;
}

function calculatorId(harness: Awaited<ReturnType<typeof createCargoHarness>>, runId: string): string {
  return (harness.app.sqlite.prepare("SELECT id FROM cargo_evidence WHERE run_id = ? AND category = 'distance_calculator' AND removed = 0").get(runId) as { id: string }).id;
}

describe("cargo QA batch 1", () => {
  it("lets a reviewer verify a failed calculator scan without changing readings, then pay", async () => {
    const harness = await setup();
    const runId = await submitted(harness);
    const evidenceId = calculatorId(harness, runId);
    harness.app.sqlite.prepare("UPDATE cargo_evidence SET reading_status = 'failed' WHERE id = ?").run(evidenceId);
    harness.app.services.cargo.runs.refreshDerived(GUILD_A, runId);
    const before = await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`);
    expect(before.status).toBe(200);
    const view = before.body.run as { calculatorStatus: string; quoteHash: string; version: number; findings: { ruleId: string; status: string }[]; playerStatement: string | null };
    expect(view.calculatorStatus).toBe("scan_failed");
    expect(view.playerStatement).toBeNull();
    expect(view.findings.some((finding) => finding.ruleId === "calculator_missing" && finding.status === "open")).toBe(false);

    const blocked = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, {
      requestId: crypto.randomUUID(),
      expectedVersion: view.version,
      quoteHash: view.quoteHash,
    });
    expect(blocked.status).toBe(409);

    const verified = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/verify-calculator`, {
      requestId: crypto.randomUUID(),
      expectedVersion: view.version,
      evidenceId,
    });
    expect(verified.status).toBe(200);
    const after = verified.body as { calculatorStatus: string; calculatorVerification: { actorUserId: string; evidenceId: string }; quoteHash: string; version: number; travelledMetres: number };
    expect(after.calculatorStatus).toBe("verified");
    expect(after.calculatorVerification.actorUserId).toBe(REVIEWER);
    expect(after.calculatorVerification.evidenceId).toBe(evidenceId);
    expect(after.travelledMetres).toBe(37_400);
    expect(after.quoteHash).not.toBe(view.quoteHash);

    const reloaded = await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`);
    expect((reloaded.body.run as { calculatorStatus: string }).calculatorStatus).toBe("verified");

    const paid = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, {
      requestId: crypto.randomUUID(),
      expectedVersion: after.version,
      quoteHash: after.quoteHash,
    });
    expect(paid.status).toBe(200);
  });

  it("keeps missing or corrupt calculator evidence ineligible for verification and payment", async () => {
    const harness = await setup();
    const runId = await submitted(harness);
    const evidenceId = calculatorId(harness, runId);
    harness.app.sqlite.prepare("UPDATE cargo_evidence SET decoded_ok = 0, reading_status = 'failed' WHERE id = ?").run(evidenceId);
    harness.app.services.cargo.runs.refreshDerived(GUILD_A, runId);
    const view = (await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).body.run as { version: number; calculatorStatus: string };
    expect(view.calculatorStatus).toBe("corrupt");
    const refused = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/verify-calculator`, {
      requestId: crypto.randomUUID(),
      expectedVersion: view.version,
      evidenceId,
    });
    expect(refused.status).toBe(422);
  });

  it("invalidates verification when the calculator evidence is replaced", async () => {
    const harness = await setup();
    const runId = await submitted(harness);
    const evidenceId = calculatorId(harness, runId);
    harness.app.sqlite.prepare("UPDATE cargo_evidence SET reading_status = 'failed' WHERE id = ?").run(evidenceId);
    const run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/verify-calculator`, {
          requestId: crypto.randomUUID(),
          expectedVersion: run.version,
          evidenceId,
        })
      ).status,
    ).toBe(200);
    harness.app.sqlite.prepare("UPDATE cargo_evidence SET removed = 1 WHERE id = ?").run(evidenceId);
    const replacement = `ev${"a".repeat(24)}`;
    harness.app.sqlite
      .prepare(
        `INSERT INTO cargo_evidence (
          guild_id, id, run_id, path, thumb_path, source_hash, byte_size, width, height, category, uploader_user_id,
          finding_id, evidence_request_id, reviewer_only, resized, removed, reading_status, reading_attempts, purge_at, created_at, decoded_ok
        ) VALUES (?, ?, ?, ?, 'y', 'hash-new', 10, 10, 10, 'distance_calculator', ?, NULL, NULL, 0, 0, 0, 'failed', 0, NULL, ?, 1)`,
      )
      .run(GUILD_A, replacement, runId, plantEvidenceFile(harness.app.dir, `${replacement}.png`), USER_B, new Date().toISOString());
    const reloaded = (await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).body.run as { calculatorStatus: string };
    expect(reloaded.calculatorStatus).toBe("scan_failed");
  });

  it("does not let a verified calculator hide an unrelated blocking finding", async () => {
    const harness = await setup();
    const runId = await submitted(harness, ["component_mods"]);
    const evidenceId = calculatorId(harness, runId);
    harness.app.sqlite.prepare("UPDATE cargo_evidence SET reading_status = 'failed' WHERE id = ?").run(evidenceId);
    const view = (await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).body.run as {
      version: number;
      findings: { id: string; ruleId: string; status: string }[];
    };
    expect(view.findings.some((finding) => finding.ruleId === "component_mods" && finding.status === "open")).toBe(true);
    expect(view.findings.some((finding) => finding.ruleId === "declared_exception" && finding.status === "open")).toBe(false);
    const verified = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/verify-calculator`, {
      requestId: crypto.randomUUID(),
      expectedVersion: view.version,
      evidenceId,
    });
    expect(verified.status).toBe(200);
    const after = verified.body as { findings: { ruleId: string; status: string }[]; quoteHash: string; version: number };
    expect(after.findings.some((finding) => finding.ruleId === "component_mods" && finding.status === "open")).toBe(true);
    const paid = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, {
      requestId: crypto.randomUUID(),
      expectedVersion: after.version,
      quoteHash: after.quoteHash,
    });
    expect(paid.status).toBe(409);
  });

  it("does not raise a redundant declared-exception finding for mapped declarations", async () => {
    const harness = await setup();
    const runId = await submitted(harness, ["component_mods", "seed_or_host", "infinite_fuel", "map_aids", "noclip_teleport"]);
    const view = (await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).body.run as {
      findings: { ruleId: string; status: string }[];
      declarations: string[];
      playerStatement: string | null;
    };
    expect(view.declarations).toHaveLength(5);
    expect(view.playerStatement).toBeNull();
    expect(view.findings.filter((finding) => finding.status === "open").map((finding) => finding.ruleId).sort()).toEqual(
      ["component_mods", "infinite_fuel", "map_aids", "noclip_teleport", "seed_or_host"].sort(),
    );
  });

  it("rejects non-integer cargo quantities and keeps quote integrity after a correction", async () => {
    const harness = await setup();
    const runId = await submitted(harness);
    const run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    const invalid = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/correct`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      lines: [{ type: "coal", loaded: 10.5, delivered: 10.5, lost: 0 }],
    });
    expect(invalid.status).toBe(422);
    const before = (await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).body.run as { quoteHash: string; version: number; payout: number };
    const corrected = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/correct`, {
      requestId: crypto.randomUUID(),
      expectedVersion: before.version,
      travelledMetres: 40_000,
    });
    expect(corrected.status).toBe(200);
    const after = corrected.body as { quoteHash: string; payout: number };
    expect(after.quoteHash).not.toBe(before.quoteHash);
    expect(after.payout).not.toBe(before.payout);
  });

  it("refuses direct API approval while a failed calculator scan is unverified", async () => {
    const harness = await setup();
    const runId = await submitted(harness);
    const evidenceId = calculatorId(harness, runId);
    harness.app.sqlite.prepare("UPDATE cargo_evidence SET reading_status = 'failed' WHERE id = ?").run(evidenceId);
    const view = (await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).body.run as { version: number; quoteHash: string };
    const blocked = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, {
      requestId: crypto.randomUUID(),
      expectedVersion: view.version,
      quoteHash: view.quoteHash,
    });
    expect(blocked.status).toBe(409);
    expect(harness.app.services.cargo.runs.load(GUILD_A, runId).state).toBe("submitted");
  });

  it("invalidates verification after a later calculator reading correction or evidence reassignment", async () => {
    const harness = await setup();
    const runId = await submitted(harness);
    const evidenceId = calculatorId(harness, runId);
    harness.app.sqlite.prepare("UPDATE cargo_evidence SET reading_status = 'failed' WHERE id = ?").run(evidenceId);
    let view = (await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).body.run as { version: number };
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/verify-calculator`, {
          requestId: crypto.randomUUID(),
          expectedVersion: view.version,
          evidenceId,
        })
      ).status,
    ).toBe(200);
    view = (await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).body.run as { version: number };
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/correct`, {
          requestId: crypto.randomUUID(),
          expectedVersion: view.version,
          travelledMetres: 38_000,
        })
      ).status,
    ).toBe(200);
    const afterCorrect = (await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).body.run as {
      calculatorStatus: string;
      version: number;
      quoteHash: string;
    };
    expect(afterCorrect.calculatorStatus).toBe("scan_failed");
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, {
          requestId: crypto.randomUUID(),
          expectedVersion: afterCorrect.version,
          quoteHash: afterCorrect.quoteHash,
        })
      ).status,
    ).toBe(409);

    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/verify-calculator`, {
          requestId: crypto.randomUUID(),
          expectedVersion: afterCorrect.version,
          evidenceId,
        })
      ).status,
    ).toBe(200);
    harness.app.sqlite.prepare("UPDATE cargo_evidence SET category = 'other' WHERE id = ?").run(evidenceId);
    const afterReassign = (await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).body.run as { calculatorStatus: string };
    expect(afterReassign.calculatorStatus).toBe("missing");
  });

  it("presents redundant declaration findings without mutating queue or voyage reads", async () => {
    const harness = await setup();
    const runId = await submitted(harness, ["component_mods"]);
    harness.app.sqlite
      .prepare(
        `INSERT INTO cargo_findings (
          guild_id, id, run_id, rule_id, class, source, status, internal_note, player_message, resolver_user_id, reason, values_hash, created_at, updated_at
        ) VALUES (?, 'fd0123456789abcdef0123abcd', ?, 'declared_exception', 'blocking', 'automatic', 'open', NULL, NULL, NULL, NULL, 'legacy', ?, ?)`,
      )
      .run(GUILD_A, runId, new Date().toISOString(), new Date().toISOString());
    harness.app.sqlite.prepare("UPDATE cargo_runs SET payout = 1, departure = 'unknown' WHERE id = ?").run(runId);
    const before = harness.app.sqlite
      .prepare("SELECT payout, departure, version, edit_version FROM cargo_runs WHERE id = ?")
      .get(runId) as { payout: number; departure: string; version: number; edit_version: number };

    const queue = await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=flagged`);
    expect(queue.status).toBe(200);
    const viewed = await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`);
    expect(viewed.status).toBe(200);
    const presented = viewed.body.run as { findings: { id: string; ruleId: string; status: string }[]; payout: number };
    expect(presented.findings.find((finding) => finding.id === "fd0123456789abcdef0123abcd")?.status).toBe("superseded");
    expect(presented.findings.some((finding) => finding.ruleId === "component_mods" && finding.status === "open")).toBe(true);
    expect(presented.payout).toBe(1);
    expect(
      harness.app.sqlite.prepare("SELECT status FROM cargo_findings WHERE id = 'fd0123456789abcdef0123abcd'").get() as { status: string },
    ).toEqual({ status: "open" });
    expect(harness.app.sqlite.prepare("SELECT payout, departure, version, edit_version FROM cargo_runs WHERE id = ?").get(runId)).toEqual(before);

    const finding = presented.findings.find((item) => item.ruleId === "component_mods");
    expect(finding).toBeTruthy();
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/findings/${finding!.id}/dismiss`, {
          requestId: crypto.randomUUID(),
          expectedVersion: before.version,
          reason: "Not present",
        })
      ).status,
    ).toBe(200);
    expect(
      (harness.app.sqlite.prepare("SELECT status FROM cargo_findings WHERE id = 'fd0123456789abcdef0123abcd'").get() as { status: string }).status,
    ).toBe("superseded");
    expect((harness.app.sqlite.prepare("SELECT payout FROM cargo_runs WHERE id = ?").get(runId) as { payout: number }).payout).not.toBe(1);
  });

  it("preserves confirmed declaration decisions and closed historical findings on read", async () => {
    const harness = await setup();
    const runId = await submitted(harness, ["component_mods"]);
    harness.app.sqlite
      .prepare(
        `INSERT INTO cargo_findings (
          guild_id, id, run_id, rule_id, class, source, status, internal_note, player_message, resolver_user_id, reason, values_hash, created_at, updated_at
        ) VALUES (?, 'fd0123456789abcdef0123abcd', ?, 'declared_exception', 'blocking', 'automatic', 'confirmed', NULL, NULL, ?, 'Confirmed during review', 'legacy', ?, ?)`,
      )
      .run(GUILD_A, runId, REVIEWER, new Date().toISOString(), new Date().toISOString());
    const viewed = await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`);
    expect((viewed.body.run as { findings: { id: string; status: string }[] }).findings.find((finding) => finding.id === "fd0123456789abcdef0123abcd")?.status).toBe(
      "confirmed",
    );
    expect(
      harness.app.sqlite.prepare("SELECT status, reason, resolver_user_id FROM cargo_findings WHERE id = 'fd0123456789abcdef0123abcd'").get(),
    ).toEqual({ status: "confirmed", reason: "Confirmed during review", resolver_user_id: REVIEWER });

    harness.app.sqlite.prepare("UPDATE cargo_runs SET state = 'denied', closed_at = ? WHERE id = ?").run(new Date().toISOString(), runId);
    harness.app.sqlite
      .prepare("UPDATE cargo_findings SET status = 'open', reason = NULL, resolver_user_id = NULL WHERE id = 'fd0123456789abcdef0123abcd'")
      .run();
    await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs?scope=history`);
    const closed = await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`);
    expect((closed.body.run as { findings: { id: string; status: string }[] }).findings.find((finding) => finding.id === "fd0123456789abcdef0123abcd")?.status).toBe(
      "open",
    );
    expect(
      (harness.app.sqlite.prepare("SELECT status FROM cargo_findings WHERE id = 'fd0123456789abcdef0123abcd'").get() as { status: string }).status,
    ).toBe("open");
  });

  it("pays an otherwise eligible voyage after authoritative reconciliation of a leftover declared-exception finding", async () => {
    const harness = await setup();
    const runId = await submitted(harness, ["component_mods"]);
    const finding = harness.app.sqlite
      .prepare(
        "SELECT cargo_findings.id AS id, cargo_runs.version AS version FROM cargo_findings JOIN cargo_runs ON cargo_runs.guild_id = cargo_findings.guild_id AND cargo_runs.id = cargo_findings.run_id WHERE cargo_findings.run_id = ? AND cargo_findings.rule_id = 'component_mods'",
      )
      .get(runId) as { id: string; version: number };
    expect(
      (
        await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/findings/${finding.id}/dismiss`, {
          requestId: crypto.randomUUID(),
          expectedVersion: finding.version,
          reason: "Not present",
        })
      ).status,
    ).toBe(200);
    harness.app.sqlite
      .prepare(
        `INSERT INTO cargo_findings (
          guild_id, id, run_id, rule_id, class, source, status, internal_note, player_message, resolver_user_id, reason, values_hash, created_at, updated_at
        ) VALUES (?, 'fd0123456789abcdef0123abcd', ?, 'declared_exception', 'blocking', 'automatic', 'open', NULL, NULL, NULL, NULL, 'legacy', ?, ?)`,
      )
      .run(GUILD_A, runId, new Date().toISOString(), new Date().toISOString());
    const viewed = (await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).body.run as {
      queue: string;
      version: number;
      quoteHash: string;
      findings: { ruleId: string; status: string }[];
    };
    expect(viewed.findings.some((item) => item.ruleId === "declared_exception" && item.status === "open")).toBe(false);
    expect(viewed.queue).toBe("review");
    expect(
      (harness.app.sqlite.prepare("SELECT status FROM cargo_findings WHERE id = 'fd0123456789abcdef0123abcd'").get() as { status: string }).status,
    ).toBe("open");
    const paid = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/approve`, {
      requestId: crypto.randomUUID(),
      expectedVersion: viewed.version,
      quoteHash: viewed.quoteHash,
    });
    expect(paid.status).toBe(200);
    expect(
      (harness.app.sqlite.prepare("SELECT status FROM cargo_findings WHERE id = 'fd0123456789abcdef0123abcd'").get() as { status: string }).status,
    ).toBe("superseded");
  });

  it("makes an existing failed-scan voyage manually verifiable without another upload", async () => {
    const harness = await setup();
    const runId = await submitted(harness);
    const evidenceId = calculatorId(harness, runId);
    harness.app.sqlite.prepare("UPDATE cargo_evidence SET reading_status = 'failed', decoded_ok = 1 WHERE id = ?").run(evidenceId);
    const view = (await harness.call("reviewer", "GET", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}`)).body.run as {
      calculatorStatus: string;
      calculatorEvidenceId: string | null;
      version: number;
    };
    expect(view.calculatorStatus).toBe("scan_failed");
    expect(view.calculatorEvidenceId).toBe(evidenceId);
    const verified = await harness.call("reviewer", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/verify-calculator`, {
      requestId: crypto.randomUUID(),
      expectedVersion: view.version,
      evidenceId,
    });
    expect(verified.status).toBe(200);
    expect((verified.body as { calculatorStatus: string }).calculatorStatus).toBe("verified");
  });

  it("refuses self-review of calculator verification", async () => {
    const harness = await setup();
    const runId = await submitted(harness);
    const run = harness.app.services.cargo.runs.load(GUILD_A, runId);
    const refused = await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/verify-calculator`, {
      requestId: crypto.randomUUID(),
      expectedVersion: run.version,
      evidenceId: calculatorId(harness, runId),
    });
    expect(refused.status).toBe(403);
  });

  it("applies migration 0022 to a populated cargo database without rewriting existing rows", async () => {
    const harness = await setup();
    const runId = await submitted(harness);
    const before = harness.app.sqlite.prepare("SELECT id, state, payout, travelled_metres, player_statement FROM cargo_runs WHERE id = ?").get(runId);
    const findingsBefore = harness.app.sqlite.prepare("SELECT id, rule_id, status FROM cargo_findings WHERE run_id = ? ORDER BY id").all(runId);

    const dir = mkdtempSync(join(tmpdir(), "corpbot-qa-mig-"));
    dirs.push(dir);
    const dbPath = join(dir, "corpbot.sqlite");
    await harness.app.sqlite.backup(dbPath);

    const sqlite = openDatabase(dbPath);
    sqlite.prepare("DELETE FROM schema_migrations WHERE id = '0022_cargo_calculator_verification.sql'").run();
    sqlite.exec("DROP TABLE cargo_calculator_verifications");
    const ran = migrate(sqlite, defaultMigrationsDir());
    expect(ran).toEqual(["0022_cargo_calculator_verification.sql"]);
    expect(sqlite.prepare("SELECT id, state, payout, travelled_metres, player_statement FROM cargo_runs WHERE id = ?").get(runId)).toEqual(before);
    expect(sqlite.prepare("SELECT id, rule_id, status FROM cargo_findings WHERE run_id = ? ORDER BY id").all(runId)).toEqual(findingsBefore);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM cargo_calculator_verifications").get()).toEqual({ n: 0 });
    sqlite.close();
  });
});
