import { describe, expect, it } from "vitest";
import { governanceAction, isAllowed, jobOfferCreate, profilePatch, toPiPath } from "./allowlist.js";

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
    expect(isAllowed("PATCH", `${base}/profile`)).toBe(true);
    expect(isAllowed("POST", `${base}/offers`)).toBe(true);
    expect(isAllowed("GET", `${base}/people-search`)).toBe(true);
    expect(toPiPath(`${base}/profile`, new URLSearchParams())).toBe(`/v1/guilds/${GUILD}/corporations/${COMPANY}/profile`);
    expect(toPiPath(`${base}/offers`, new URLSearchParams())).toBe(`/v1/guilds/${GUILD}/corporations/${COMPANY}/offers`);
    expect(toPiPath(`${base}/people-search`, new URLSearchParams({ q: "ada" }))).toBe(
      `/v1/guilds/${GUILD}/corporations/${COMPANY}/people-search?q=ada`,
    );
    expect(toPiPath(`${base}/governance`, new URLSearchParams())).toBe(`/v1/guilds/${GUILD}/corporations/${COMPANY}/governance`);
    expect(toPiPath(`${base}/member-search`, new URLSearchParams({ q: "ada" }))).toBe(
      `/v1/guilds/${GUILD}/corporations/${COMPANY}/member-search?q=ada`,
    );
    expect(toPiPath(`${base}/member-search`, new URLSearchParams({ q: "ada_b" }))).toBe(
      `/v1/guilds/${GUILD}/corporations/${COMPANY}/member-search?q=ada_b`,
    );
    expect(toPiPath(`${base}/member-search`, new URLSearchParams({ q: "@ada" }))).toBe(
      `/v1/guilds/${GUILD}/corporations/${COMPANY}/member-search?q=%40ada`,
    );
    expect(toPiPath(`${base}/people-search`, new URLSearchParams({ q: "<@200000000000000002>" }))).toBe(
      `/v1/guilds/${GUILD}/corporations/${COMPANY}/people-search?q=%3C%40200000000000000002%3E`,
    );
    expect(toPiPath(`${base}/member-search`, new URLSearchParams({ q: "José" }))).toBe(
      `/v1/guilds/${GUILD}/corporations/${COMPANY}/member-search?q=Jos%C3%A9`,
    );
    expect(toPiPath(`${base}/member-search`, new URLSearchParams({ q: "O'Brien" }))).toBe(
      `/v1/guilds/${GUILD}/corporations/${COMPANY}/member-search?q=O'Brien`,
    );
    expect(toPiPath(`${base}/member-search`, new URLSearchParams({ q: "Ada!" }))).toBe(
      `/v1/guilds/${GUILD}/corporations/${COMPANY}/member-search?q=Ada!`,
    );
    expect(toPiPath(`${base}/member-search`, new URLSearchParams({ q: "東京" }))).toBe(
      `/v1/guilds/${GUILD}/corporations/${COMPANY}/member-search?q=%E6%9D%B1%E4%BA%AC`,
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
    expect(profilePatch({ intro: "Harbor lights" })).toEqual({ intro: "Harbor lights" });
    expect(profilePatch({ logo: "abc", removeLogo: true })).toBeNull();
    expect(profilePatch({})).toBeNull();
    expect(jobOfferCreate({ recipientUserId: "200000000000000002", wage: 4, requestId: "offer-web-1" })).toEqual({
      recipientUserId: "200000000000000002",
      wage: 4,
      requestId: "offer-web-1",
    });
    expect(jobOfferCreate({ recipientUserId: "200000000000000002", wage: -1, requestId: "offer-web-1" })).toBeNull();
  });
});
