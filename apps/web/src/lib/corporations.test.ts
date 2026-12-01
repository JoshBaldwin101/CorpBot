import { describe, expect, it } from "vitest";
import {
  corporationCountLabel,
  corporationInitials,
  filterCorporations,
  paginate,
  parseOwnership,
  parsePage,
  parseSort,
  sortCorporations,
  treasuryLabel,
  type RegistryCorporation,
} from "./corporations";

const roster: RegistryCorporation[] = [
  { name: "beta works", listingStatus: "public", memberCount: 5 },
  { name: "Alpha", listingStatus: "private", memberCount: 5 },
  { name: "Northline Logistics", listingStatus: "private", memberCount: 1 },
  { name: "Meridian Group", listingStatus: "public", memberCount: 12 },
];

describe("corporationInitials", () => {
  it("takes one capital per word, up to four", () => {
    expect(corporationInitials("Resources Development Administration")).toBe("RDA");
    expect(corporationInitials("Northline Logistics")).toBe("NL");
    expect(corporationInitials("Meridian Group")).toBe("MG");
    expect(corporationInitials("Atreides")).toBe("A");
    expect(corporationInitials("Alpha Beta Gamma Delta Epsilon")).toBe("ABGD");
  });

  it("turns and into an ampersand and keeps a literal one", () => {
    expect(corporationInitials("Smith and Sons Ltd")).toBe("S&SL");
    expect(corporationInitials("Smith & Sons")).toBe("S&S");
    expect(corporationInitials("AND Corp")).toBe("&C");
  });

  it("skips words with no capital, then falls back", () => {
    expect(corporationInitials("Bank of the North")).toBe("BN");
    expect(corporationInitials("of the")).toBe("O");
    expect(corporationInitials("iPhone Inc")).toBe("PI");
    expect(corporationInitials("")).toBe("C");
    expect(corporationInitials("   ")).toBe("C");
    expect(corporationInitials("!!!")).toBe("C");
  });
});

describe("filterCorporations", () => {
  it("matches a trimmed case-insensitive name and an ownership", () => {
    expect(filterCorporations(roster, "  GROUP ", "all").map((item) => item.name)).toEqual(["Meridian Group"]);
    expect(filterCorporations(roster, "", "private").map((item) => item.name)).toEqual(["Alpha", "Northline Logistics"]);
    expect(filterCorporations(roster, "alpha", "public")).toEqual([]);
  });
});

describe("sortCorporations", () => {
  it("sorts by name without regard to case and does not mutate the input", () => {
    const original = roster.map((item) => item.name);
    expect(sortCorporations(roster, "name").map((item) => item.name)).toEqual([
      "Alpha",
      "beta works",
      "Meridian Group",
      "Northline Logistics",
    ]);
    expect(roster.map((item) => item.name)).toEqual(original);
  });

  it("sorts by member count and breaks ties by name", () => {
    expect(sortCorporations(roster, "members-desc").map((item) => item.name)).toEqual([
      "Meridian Group",
      "Alpha",
      "beta works",
      "Northline Logistics",
    ]);
    expect(sortCorporations(roster, "members-asc").map((item) => item.name)).toEqual([
      "Northline Logistics",
      "Alpha",
      "beta works",
      "Meridian Group",
    ]);
  });
});

describe("paginate", () => {
  const items = ["a", "b", "c", "d", "e", "f", "g", "h", "i"];

  it("shows eight per page and clamps an out-of-range page", () => {
    expect(paginate(items, 1)).toEqual({ items: items.slice(0, 8), page: 1, pageCount: 2 });
    expect(paginate(items, 2).items).toEqual(["i"]);
    expect(paginate(items, 99).page).toBe(2);
    expect(paginate(items, 0).page).toBe(1);
    expect(paginate([], 4)).toEqual({ items: [], page: 1, pageCount: 1 });
  });
});

describe("query parsing", () => {
  it("falls back to the defaults", () => {
    expect(parseOwnership("public")).toBe("public");
    expect(parseOwnership("listed")).toBe("all");
    expect(parseSort("members-asc")).toBe("members-asc");
    expect(parseSort("treasury")).toBe("name");
    expect(parsePage("3")).toBe(3);
    expect(parsePage("0")).toBe(1);
    expect(parsePage("1.5")).toBe(1);
    expect(parsePage(null)).toBe(1);
  });
});

describe("labels", () => {
  it("pluralizes the count", () => {
    expect(corporationCountLabel(1)).toBe("1 corporation");
    expect(corporationCountLabel(6)).toBe("6 corporations");
  });

  it("prints a treasury and treats a missing one as undisclosed", () => {
    expect(treasuryLabel(17, "custom", "$SMH")).toBe("17 $SMH");
    expect(treasuryLabel(48200, "custom", "$SMH")).toBe("48,200 $SMH");
    expect(treasuryLabel(null, "custom", "$SMH")).toBe("Undisclosed");
    expect(treasuryLabel(undefined, "usd", "$")).toBe("Undisclosed");
  });
});
