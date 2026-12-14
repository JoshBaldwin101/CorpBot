import { describe, expect, it } from "vitest";
import { governanceAction, isAllowed, toPiPath } from "./allowlist.js";

const GUILD = "100000000000000001";
const COMPANY = "c0123456789abcdef01234567";
const OFFER = "so0123456789abcdef01234567";

describe("governance routes", () => {
  it("allows the governance surface and keeps attestations out of the body", () => {
    const base = `/api/guilds/${GUILD}/corporations/${COMPANY}`;
    expect(isAllowed("GET", `${base}/governance`)).toBe(true);
    expect(isAllowed("POST", `${base}/share-offers`)).toBe(true);
    expect(isAllowed("POST", `${base}/share-offers/${OFFER}/rescind`)).toBe(true);
    expect(isAllowed("POST", `${base}/succession/start`)).toBe(true);
    expect(isAllowed("POST", `${base}/succession/vote`)).toBe(true);
    expect(isAllowed("POST", `${base}/resign`)).toBe(true);
    expect(isAllowed("GET", `${base}/member-search`)).toBe(true);
    expect(isAllowed("POST", `${base}/member-search`)).toBe(false);
    expect(toPiPath(`${base}/governance`, new URLSearchParams())).toBe(`/v1/guilds/${GUILD}/corporations/${COMPANY}/governance`);
    expect(toPiPath(`${base}/member-search`, new URLSearchParams({ q: "ada" }))).toBe(
      `/v1/guilds/${GUILD}/corporations/${COMPANY}/member-search?q=ada`,
    );
    expect(toPiPath(`${base}/member-search`, new URLSearchParams({ q: "ada_b" }))).toBe(
      `/v1/guilds/${GUILD}/corporations/${COMPANY}/member-search?q=ada_b`,
    );
    expect(toPiPath(`${base}/share-offers/${OFFER}/rescind`, new URLSearchParams())).toBe(
      `/v1/guilds/${GUILD}/corporations/${COMPANY}/share-offers/${OFFER}/rescind`,
    );
    expect(governanceAction({ requestId: "request-1", shares: 1, price: 0, recipientUserId: "200000000000000002" })).toEqual({
      requestId: "request-1",
      shares: 1,
      price: 0,
      recipientUserId: "200000000000000002",
    });
    expect(governanceAction({ requestId: "request-1", attestation: { status: "member" } })).toBeNull();
    expect(governanceAction({ requestId: "request-1", shares: 0 })).toBeNull();
    expect(governanceAction({ requestId: "short", price: -1 })).toBeNull();
  });
});
