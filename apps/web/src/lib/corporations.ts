import { formatMoney, type MoneyUnit } from "@corpbot/shared";

export const PAGE_SIZE = 8;

export type OwnershipFilter = "all" | "private" | "public";
export type CorporationSort = "name" | "members-desc" | "members-asc";

export type RegistryCorporation = {
  name: string;
  listingStatus: "private" | "public";
  memberCount: number;
};

/** Up to four marks: a capital letter from each word, with "and" or "&" kept as "&". */
export function corporationInitials(name: string): string {
  const marks: string[] = [];
  for (const word of name.trim().split(/\s+/)) {
    if (!word || marks.length >= 4) continue;
    if (word === "&" || word.toLowerCase() === "and") {
      marks.push("&");
      continue;
    }
    const letter = firstCapital(word);
    if (letter) marks.push(letter);
  }
  if (marks.length > 0) return marks.join("");
  const fallback = name.match(/\p{L}|\p{N}/u);
  return fallback ? fallback[0].toLocaleUpperCase() : "C";
}

export function filterCorporations<T extends RegistryCorporation>(items: readonly T[], query: string, ownership: OwnershipFilter): T[] {
  const needle = query.trim().toLocaleLowerCase();
  return items.filter((item) => {
    if (ownership !== "all" && item.listingStatus !== ownership) return false;
    if (needle && !item.name.toLocaleLowerCase().includes(needle)) return false;
    return true;
  });
}

export function sortCorporations<T extends RegistryCorporation>(items: readonly T[], sort: CorporationSort): T[] {
  const byName = (left: T, right: T) => left.name.localeCompare(right.name, undefined, { sensitivity: "base" });
  return [...items].sort((left, right) => {
    if (sort === "members-desc" || sort === "members-asc") {
      const diff = sort === "members-desc" ? right.memberCount - left.memberCount : left.memberCount - right.memberCount;
      if (diff !== 0) return diff;
    }
    return byName(left, right);
  });
}

export function paginate<T>(items: readonly T[], page: number, pageSize = PAGE_SIZE): { items: T[]; page: number; pageCount: number } {
  const size = pageSize > 0 ? Math.floor(pageSize) : PAGE_SIZE;
  const pageCount = Math.max(1, Math.ceil(items.length / size));
  const requested = Number.isFinite(page) ? Math.floor(page) : 1;
  const safe = Math.min(Math.max(requested, 1), pageCount);
  const start = (safe - 1) * size;
  return { items: items.slice(start, start + size), page: safe, pageCount };
}

export function parseOwnership(value: string | null): OwnershipFilter {
  if (value === "private" || value === "public") return value;
  return "all";
}

export function parseSort(value: string | null): CorporationSort {
  if (value === "members-desc" || value === "members-asc") return value;
  return "name";
}

export function parsePage(value: string | null): number {
  if (!value || !/^[1-9][0-9]*$/.test(value)) return 1;
  return Number(value);
}

export function corporationCountLabel(count: number): string {
  return `${count.toLocaleString("en-US")} ${count === 1 ? "corporation" : "corporations"}`;
}

/**
 * A missing treasury is undisclosed to the registry, including for the viewer who runs it.
 * If treasury sorting is added later, treat a missing value as zero.
 */
export function treasuryLabel(treasury: number | null | undefined, unit: MoneyUnit, symbol: string): string {
  if (treasury == null) return "Undisclosed";
  return formatMoney(treasury, unit, symbol);
}

function firstCapital(word: string): string | null {
  for (const char of word) {
    if (/\p{Lu}/u.test(char)) return char;
  }
  return null;
}
