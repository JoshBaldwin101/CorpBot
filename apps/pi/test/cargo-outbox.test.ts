import { afterEach, describe, expect, it } from "vitest";
import { writeAccess } from "../src/domains/cargo/access.js";
import { createCargoOutbox, enqueueCargoPost } from "../src/cargo/outbox.js";
import { GUILD_A, tempApp } from "./helpers.js";
import { withImmediate } from "../src/db/tx.js";

const apps: ReturnType<typeof tempApp>[] = [];

afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

describe("cargo outbox", () => {
  it("holds posts while access is off and retries a failed send", async () => {
    const app = tempApp();
    apps.push(app);
    withImmediate(app.sqlite, () => app.services.universe.ensureUniverse(GUILD_A, "A"));
    writeAccess(app.sqlite, { mode: "pilot", guildIds: [GUILD_A] });
    enqueueCargoPost(app.sqlite, GUILD_A, null, "announce", { channelId: "400000000000000001", content: "hello" });
    writeAccess(app.sqlite, { mode: "off" });
    let sends = 0;
    const outbox = createCargoOutbox(app.sqlite, async () => {
      sends += 1;
      if (sends === 1) throw new Error("discord down");
      return "msg-1";
    });
    await outbox.sweep();
    expect(sends).toBe(0);
    expect((app.sqlite.prepare("SELECT status FROM cargo_outbox").get() as { status: string }).status).toBe("held");
    writeAccess(app.sqlite, { mode: "pilot", guildIds: [GUILD_A] });
    await outbox.sweep();
    expect((app.sqlite.prepare("SELECT status FROM cargo_outbox").get() as { status: string }).status).toBe("pending");
    app.sqlite.prepare("UPDATE cargo_outbox SET lease_until = ?").run("2020-01-01T00:00:00.000Z");
    await outbox.sweep();
    expect((app.sqlite.prepare("SELECT status, discord_id FROM cargo_outbox").get() as { status: string; discord_id: string }).discord_id).toBe("msg-1");
  });
});
