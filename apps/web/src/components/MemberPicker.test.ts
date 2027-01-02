import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MemberPicker } from "./MemberPicker.js";

const ensign = { userId: "200000000000000002", username: "ensign", globalName: "Ensign", avatar: null };

describe("member picker", () => {
  it("shows the search field before a person is chosen", () => {
    const html = renderToStaticMarkup(
      createElement(MemberPicker, {
        label: "Recipient",
        labelId: "job-offer-recipient-label",
        query: "ens",
        selected: null,
        hits: [ensign],
        resultsLabel: "Recipient search results",
        onQueryChange: () => undefined,
        onChoose: () => undefined,
        onClear: () => undefined,
      }),
    );
    expect(html).toContain("Recipient");
    expect(html).toContain("Search by name or username");
    expect(html).not.toContain("Name or user ID");
    expect(html).toContain("Recipient search results");
    expect(html).toContain("Ensign");
    expect(html).toContain("ensign");
    expect(html).toContain("Clear search");
  });

  it("shows the selected person with a clear control", () => {
    const html = renderToStaticMarkup(
      createElement(MemberPicker, {
        label: "Candidate",
        labelId: "vote-candidate-label",
        query: "Ensign",
        selected: ensign,
        hits: [],
        resultsLabel: "Candidate search results",
        onQueryChange: () => undefined,
        onChoose: () => undefined,
        onClear: () => undefined,
      }),
    );
    expect(html).toContain("Candidate");
    expect(html).toContain("Ensign");
    expect(html).toContain("ensign");
    expect(html).toContain("Clear candidate");
    expect(html).not.toContain("Name or user ID");
  });

  it("shows loading, empty and error states", () => {
    const loading = renderToStaticMarkup(
      createElement(MemberPicker, {
        label: "Recipient",
        labelId: "job-offer-recipient-label",
        query: "ens",
        selected: null,
        hits: [],
        status: "loading",
        resultsLabel: "Recipient search results",
        onQueryChange: () => undefined,
        onChoose: () => undefined,
        onClear: () => undefined,
      }),
    );
    expect(loading).toContain("Searching…");
    const empty = renderToStaticMarkup(
      createElement(MemberPicker, {
        label: "Recipient",
        labelId: "job-offer-recipient-label",
        query: "zz",
        selected: null,
        hits: [],
        status: "empty",
        resultsLabel: "Recipient search results",
        onQueryChange: () => undefined,
        onChoose: () => undefined,
        onClear: () => undefined,
      }),
    );
    expect(empty).toContain("No matching members.");
    const failed = renderToStaticMarkup(
      createElement(MemberPicker, {
        label: "Recipient",
        labelId: "job-offer-recipient-label",
        query: "ens",
        selected: null,
        hits: [],
        status: "error",
        error: "Discord could not search members. Try again.",
        resultsLabel: "Recipient search results",
        onQueryChange: () => undefined,
        onChoose: () => undefined,
        onClear: () => undefined,
      }),
    );
    expect(failed).toContain("Discord could not search members. Try again.");
  });
});
