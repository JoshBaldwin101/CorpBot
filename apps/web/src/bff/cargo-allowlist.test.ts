import { describe, expect, it } from "vitest";
import { isAllowed, toPiPath } from "./allowlist.js";

const guild = "100000000000000001";
const run = "v0123456789abcdef01234567";
const evidence = "ev0123456789abcdef01234567";

describe("cargo allowlist", () => {
  it("forwards cargo routes and image queries", () => {
    expect(isAllowed("GET", `/api/guilds/${guild}/cargo/me`)).toBe(true);
    expect(isAllowed("GET", `/api/guilds/${guild}/cargo/roles`)).toBe(true);
    expect(isAllowed("GET", `/api/guilds/${guild}/cargo/members`)).toBe(true);
    expect(isAllowed("GET", `/api/guilds/${guild}/cargo/ready`)).toBe(true);
    expect(isAllowed("POST", `/api/guilds/${guild}/cargo/runs/${run}/evidence`)).toBe(true);
    expect(isAllowed("POST", `/api/guilds/${guild}/cargo/runs/${run}/verify-calculator`)).toBe(true);
    expect(isAllowed("PATCH", `/api/guilds/${guild}/cargo/runs/${run}/evidence/${evidence}`)).toBe(true);
    expect(isAllowed("GET", `/api/guilds/${guild}/cargo/runs/${run}/evidence/${evidence}`)).toBe(true);
    expect(isAllowed("GET", `/api/guilds/${guild}/cargo/delivery`)).toBe(true);
    expect(isAllowed("POST", `/api/guilds/${guild}/cargo/delivery/k0123456789abcdef01234567/retry`)).toBe(true);
    expect(isAllowed("POST", `/api/guilds/${guild}/cargo/admin`)).toBe(false);
    expect(toPiPath(`/api/guilds/${guild}/cargo/runs/${run}/evidence/${evidence}`, new URLSearchParams("size=thumb"))).toBe(
      `/v1/guilds/${guild}/cargo/runs/${run}/evidence/${evidence}?size=thumb`,
    );
  });
});
