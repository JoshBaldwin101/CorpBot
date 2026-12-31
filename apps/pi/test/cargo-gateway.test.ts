import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { GUILD_A, USER_B } from "./helpers.js";
import { createCargoHarness } from "./cargo-harness.js";

const harnesses: Array<Awaited<ReturnType<typeof createCargoHarness>> & { url: string }> = [];

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.close();
});

const handlerUrl = pathToFileURL(join(process.cwd(), "..", "web", "src", "bff", "handler.ts")).href;
const { handleApi } = (await import(handlerUrl)) as {
  handleApi: (request: Request, deps: { env: Record<string, unknown>; fetchImpl: typeof fetch; now: () => number }) => Promise<Response>;
};

const env = {
  piBaseUrl: "http://127.0.0.1",
  piToken: "pi-test-token",
  cfId: "",
  cfSecret: "",
  discordClientId: "100000000000000001",
  discordClientSecret: "oauth-secret",
  sessionSecret: "session-secret",
  origins: ["https://corpbot.app"],
  privacyContact: "",
};

describe("cargo dashboard gateway", () => {
  it("starts a voyage through the BFF into the real Pi server", async () => {
    const harness = await createCargoHarness();
    const address = await harness.server.listen({ host: "127.0.0.1", port: 0 });
    const url = typeof address === "string" ? address : `http://127.0.0.1:${(harness.server.addresses()[0] as { port: number }).port}`;
    harnesses.push({ ...harness, url });
    const session = "raw-player-session";
    await harness.server.inject({
      method: "POST",
      url: "/v1/sessions",
      headers: { authorization: "Bearer pi-test-token" },
      payload: {
        tokenHash: createHash("sha256").update(session).digest("hex"),
        userId: USER_B,
        username: "Bea",
        globalName: "Bea",
        avatar: null,
        expiresAt: "2099-01-01T00:00:00.000Z",
        guilds: [{ id: GUILD_A, name: "A", icon: null, owner: false, permissions: "0" }],
      },
    });
    const deps = {
      env: { ...env, piBaseUrl: url },
      now: () => Date.now(),
      fetchImpl: async (input: RequestInfo | URL, init?: RequestInit) => fetch(String(input), init),
    };
    const started = await handleApi(
      new Request(`https://corpbot.app/api/guilds/${GUILD_A}/cargo/runs`, {
        method: "POST",
        headers: {
          cookie: `corpbot_session=${session}; corpbot_csrf=csrf-1`,
          origin: "https://corpbot.app",
          "x-csrf-token": "csrf-1",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          requestId: crypto.randomUUID(),
          vesselName: "Kestrel",
          propulsion: "steam",
          registrationStatus: "registered",
          fromPortId: harness.from.id,
          toPortId: harness.to.id,
          cargo: ["coal"],
        }),
      }),
      deps,
    );
    expect(started.status).toBe(200);
    const body = (await started.json()) as { run: { id: string; state: string } };
    expect(body.run.state).toBe("active");
    const me = await handleApi(
      new Request(`https://corpbot.app/api/guilds/${GUILD_A}/cargo/runs/${body.run.id}`, {
        headers: { cookie: `corpbot_session=${session}` },
      }),
      deps,
    );
    expect(me.status).toBe(200);
    const view = (await me.json()) as { run: { vesselName: string } };
    expect(view.run.vesselName).toBe("Kestrel");
  });
});
