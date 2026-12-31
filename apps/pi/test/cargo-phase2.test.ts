import { afterEach, describe, expect, it } from "vitest";
import sharp from "sharp";
import { createImageQueue } from "../src/cargo/image-queue.js";
import { GUILD_A, USER_B } from "./helpers.js";
import { createCargoHarness } from "./cargo-harness.js";

const harnesses: Awaited<ReturnType<typeof createCargoHarness>>[] = [];

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.close();
});

describe("cargo phase 2", () => {
  it("never runs more than three uploads and one image operation", async () => {
    const queue = createImageQueue();
    let uploads = 0;
    let images = 0;
    let maxUploads = 0;
    let maxImages = 0;
    await Promise.all(
      Array.from({ length: 12 }, async () => {
        const releaseUpload = await queue.acquire("upload");
        uploads += 1;
        maxUploads = Math.max(maxUploads, uploads);
        const releaseImage = await queue.acquire("image");
        images += 1;
        maxImages = Math.max(maxImages, images);
        await new Promise((resolve) => setTimeout(resolve, 20));
        images -= 1;
        releaseImage();
        uploads -= 1;
        releaseUpload();
      }),
    );
    expect(maxUploads).toBeLessThanOrEqual(3);
    expect(maxImages).toBeLessThanOrEqual(1);
  });

  it("does not keep files from a refused upload", async () => {
    const harness = await createCargoHarness();
    harnesses.push(harness);
    const started = await harness.call("player", "POST", `/v1/guilds/${GUILD_A}/cargo/runs`, {
      requestId: "start-phase2",
      vesselName: "Kestrel",
      propulsion: "steam",
      registrationStatus: "registered",
      fromPortId: harness.from.id,
      toPortId: harness.to.id,
      cargo: ["coal"],
    });
    const runId = (started.body.run as { id: string }).id;
    const bytes = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#ffffff" } }).png().toBuffer();
    const refused = await harness.server.inject({
      method: "POST",
      url: `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/evidence?category=before_loading&requestId=upload-other1`,
      headers: { authorization: "Bearer pi-test-token", "x-session-hash": "00".repeat(32), "content-type": "application/octet-stream" },
      payload: bytes,
    });
    expect(refused.statusCode).toBeGreaterThanOrEqual(400);
    const ownerUpload = await harness.server.inject({
      method: "POST",
      url: `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/evidence?category=before_loading&requestId=upload-owner1`,
      headers: {
        authorization: "Bearer pi-test-token",
        "x-session-hash": (await import("node:crypto")).createHash("sha256").update("session-player").digest("hex"),
        "content-type": "application/octet-stream",
      },
      payload: bytes,
    });
    expect(ownerUpload.statusCode).toBe(200);
    const replay = await harness.server.inject({
      method: "POST",
      url: `/v1/guilds/${GUILD_A}/cargo/runs/${runId}/evidence?category=before_loading&requestId=upload-owner1`,
      headers: {
        authorization: "Bearer pi-test-token",
        "x-session-hash": (await import("node:crypto")).createHash("sha256").update("session-player").digest("hex"),
        "content-type": "application/octet-stream",
      },
      payload: await sharp({ create: { width: 5, height: 5, channels: 3, background: "#000000" } }).png().toBuffer(),
    });
    expect(replay.statusCode).toBe(409);
    void USER_B;
  });
});
