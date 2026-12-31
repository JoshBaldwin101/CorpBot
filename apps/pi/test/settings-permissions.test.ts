import { afterEach, describe, expect, it } from "vitest";
import { GUILD_A } from "./helpers.js";
import { ADMIN, MANAGE, createCargoHarness } from "./cargo-harness.js";

const harnesses: Awaited<ReturnType<typeof createCargoHarness>>[] = [];

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.close();
});

describe("server settings permissions", () => {
  it("lets owners and Administrators open settings and refuses Manage Guild alone", async () => {
    const harness = await createCargoHarness();
    harnesses.push(harness);
    expect((await harness.call("owner", "GET", `/v1/guilds/${GUILD_A}/settings`)).status).toBe(200);
    expect((await harness.call("admin", "GET", `/v1/guilds/${GUILD_A}/settings`)).status).toBe(200);
    expect((await harness.call("manage", "GET", `/v1/guilds/${GUILD_A}/settings`)).status).toBe(403);
    expect((await harness.call("player", "GET", `/v1/guilds/${GUILD_A}/settings`)).status).toBe(403);
    expect((await harness.call("manage", "PATCH", `/v1/guilds/${GUILD_A}/settings`, { workMin: 3 })).status).toBe(403);
    expect((await harness.call("manage", "GET", `/v1/guilds/${GUILD_A}/cargo/settings`)).status).toBe(403);
    expect((await harness.call("admin", "GET", `/v1/guilds/${GUILD_A}/cargo/settings`)).status).toBe(200);
    expect((await harness.call("manage", "GET", `/v1/guilds/${GUILD_A}/forums`)).status).toBe(403);
    void ADMIN;
    void MANAGE;
  });
});
