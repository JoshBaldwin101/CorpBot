import { afterEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { writeAccess } from "../src/domains/cargo/access.js";
import { withImmediate } from "../src/db/tx.js";
import { GUILD_A, USER_A, USER_B, primeWork, tempApp } from "./helpers.js";

vi.mock("../src/cargo/evidence-store.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/cargo/evidence-store.js")>();
  return { ...actual, diskAllowsUpload: (_root: string, _db: string, lossReport: boolean) => lossReport };
});

const apps: ReturnType<typeof tempApp>[] = [];

afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

describe("cargo storage limits", () => {
  it("blocks ordinary uploads when disk is low and still accepts a loss-report photo", async () => {
    const app = tempApp();
    apps.push(app);
    primeWork(app.services, GUILD_A, 10);
    withImmediate(app.sqlite, () => {
      app.services.universe.ensurePersonUnlocked(GUILD_A, USER_B, "Bea");
    });
    writeAccess(app.sqlite, { mode: "pilot", guildIds: [GUILD_A] });
    const settings = app.services.cargo.settings.get(GUILD_A);
    app.services.cargo.settings.update(GUILD_A, USER_A, settings.revision, { enabled: true, reviewerRoleId: "300000000000000001" });
    const from = app.services.cargo.settings.addPort(GUILD_A, "Oconomowoc", "OCO");
    const to = app.services.cargo.settings.addPort(GUILD_A, "Milwaukee", "MKE");
    const owner = { userId: USER_B, username: "Bea", capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: false } };
    const started = app.services.cargo.runs.start(GUILD_A, owner, {
      requestId: "start-disk",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: from.id,
      toPortId: to.id,
      cargo: ["coal"],
    });
    const bytes = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#ffffff" } }).png().toBuffer();
    await expect(
      app.services.cargo.evidence.upload(GUILD_A, started.run.id, owner, { requestId: "upload-disk-1", category: "before_loading", bytes }),
    ).rejects.toThrow(/can't be uploaded/);
    await expect(
      app.services.cargo.evidence.upload(GUILD_A, started.run.id, owner, { requestId: "upload-disk-loss-early", category: "loss", bytes }),
    ).rejects.toThrow(/can't be uploaded/);
    withImmediate(app.sqlite, () => {
      app.services.universe.ensurePersonUnlocked(GUILD_A, "200000000000000003", "Rae");
    });
    app.services.cargo.runs.reportLoss(GUILD_A, started.run.id, owner, "loss-disk-1", app.services.cargo.runs.load(GUILD_A, started.run.id).edit_version, "sunk");
    app.services.cargo.review.ask(
      GUILD_A,
      started.run.id,
      { userId: "200000000000000003", username: "Rae", capabilities: { owner: false, administrator: false, manageGuild: false, reviewer: true } },
      app.services.cargo.runs.load(GUILD_A, started.run.id).version,
      "Need the loss photo",
    );
    const loss = await app.services.cargo.evidence.upload(GUILD_A, started.run.id, owner, {
      requestId: "upload-disk-loss",
      category: "loss",
      bytes,
    });
    expect(loss.evidenceId).toMatch(/^ev/);
  });
});
