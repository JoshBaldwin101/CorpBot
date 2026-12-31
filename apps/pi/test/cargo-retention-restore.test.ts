import { existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import sharp from "sharp";
import { writeAccess } from "../src/domains/cargo/access.js";
import { openDatabase } from "../src/db/connection.js";
import { defaultMigrationsDir, migrate } from "../src/db/migrate.js";
import { createServices } from "../src/domains/services.js";
import { withImmediate } from "../src/db/tx.js";
import { GUILD_A, USER_A, USER_B, primeWork, tempApp } from "./helpers.js";

const apps: ReturnType<typeof tempApp>[] = [];

afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

describe("cargo retention restore", () => {
  it("marks missing evidence after a restore and does not revive private attendance", async () => {
    const app = tempApp();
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
      requestId: "start-restore1",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: from.id,
      toPortId: to.id,
      cargo: ["coal"],
    });
    const bytes = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 1, g: 2, b: 3 } } }).jpeg().toBuffer();
    const uploaded = await app.services.cargo.evidence.upload(GUILD_A, started.run.id, owner, {
      requestId: "upload-restore1",
      category: "departure",
      bytes,
    });
    const path = (app.sqlite.prepare("SELECT path FROM cargo_evidence WHERE id = ?").get(uploaded.evidenceId) as { path: string }).path;
    expect(existsSync(path)).toBe(true);
    const backup = join(app.dir, "backup.sqlite");
    await app.sqlite.backup(backup);
    unlinkSync(path);
    app.services.cargo.attendance.purgeRun(GUILD_A, started.run.id);
    expect(app.services.cargo.attendance.intervals(GUILD_A, started.run.id)).toHaveLength(0);

    const restoredSqlite = openDatabase(backup);
    migrate(restoredSqlite, defaultMigrationsDir());
    const restored = createServices(restoredSqlite, {
      cargo: {
        fetchImpl: async () => {
          throw new Error("Tests must not call external APIs.");
        },
      },
    });
    restored.cargo.retention.markMissingFiles();
    const row = restoredSqlite.prepare("SELECT removed FROM cargo_evidence WHERE id = ?").get(uploaded.evidenceId) as { removed: number };
    expect(row.removed).toBe(1);
    expect(restored.cargo.attendance.intervals(GUILD_A, started.run.id)).toHaveLength(0);
    restored.cargo.close();
    restoredSqlite.close();
  });
});
