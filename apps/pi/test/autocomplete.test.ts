import { afterEach, describe, expect, it } from "vitest";
import type { AutocompleteInteraction, Client } from "discord.js";
import { commandDefinitions } from "../src/bot/definitions.js";
import { SELF_EMPLOYMENT_NAME, SELF_EMPLOYMENT_VALUE } from "../src/domains/economy.js";
import { PAY_FROM_WALLET_NAME, PAY_FROM_WALLET_VALUE } from "../src/domains/payments.js";
import { corporationSuggestScope, replyToAutocomplete, wireBot } from "../src/bot/client.js";
import type { SqliteDatabase } from "../src/db/connection.js";
import { GUILD_A, GUILD_B, USER_A, USER_B, person, primeWork, tempApp } from "./helpers.js";

const apps: { close(): void }[] = [];
afterEach(() => {
  for (const app of apps.splice(0)) app.close();
});

function open() {
  const app = tempApp();
  apps.push(app);
  primeWork(app.services, GUILD_A, 1, 0);
  primeWork(app.services, GUILD_B, 1, 0);
  return app;
}

function found(app: ReturnType<typeof open>, guildId: string, userId: string, username: string, name: string) {
  return app.services.companies.create({
    guildId,
    founder: person(userId, username),
    name,
    idempotencyKey: `${guildId}:${userId}:${name}`,
  });
}

function names(rows: { name: string }[]): string[] {
  return rows.map((row) => row.name);
}

function hasGuildNameIndex(sqlite: SqliteDatabase): boolean {
  const indexes = sqlite.prepare("PRAGMA index_list(companies)").all() as { name: string }[];
  return indexes.some((index) => {
    if (!/^[\w]+$/.test(index.name)) return false;
    const columns = sqlite.prepare(`PRAGMA index_info("${index.name}")`).all() as { seqno: number; name: string }[];
    const ordered = [...columns].sort((left, right) => left.seqno - right.seqno).map((column) => column.name);
    return ordered[0] === "guild_id" && ordered[1] === "normalized_name";
  });
}

type Choice = { name: string; value: string };

function autocomplete(input: {
  commandName?: string;
  guildId?: string | null;
  userId?: string;
  subcommand?: string | null;
  focusedName?: string;
  focusedValue?: string;
  respond?: (choices: Choice[]) => void;
} = {}) {
  const captured: { choices: Choice[] | null } = { choices: null };
  const interaction = {
    commandName: input.commandName ?? "corporation",
    guildId: input.guildId === undefined ? GUILD_A : input.guildId,
    user: { id: input.userId ?? USER_A },
    isButton: () => false,
    isAnySelectMenu: () => false,
    isModalSubmit: () => false,
    isAutocomplete: () => true,
    isChatInputCommand: () => false,
    options: {
      getSubcommand: () => (input.subcommand === undefined ? "info" : input.subcommand),
      getFocused: () => ({
        name: input.focusedName ?? "corporation",
        value: input.focusedValue ?? "",
        focused: true as const,
        type: 3,
      }),
    },
    respond: async (choices: readonly Choice[]) => {
      captured.choices = [...choices];
      input.respond?.([...choices]);
    },
  };
  return { interaction: interaction as unknown as AutocompleteInteraction, captured };
}

describe("corporation suggestions", () => {
  it("uses the existing guild and normalized-name index", () => {
    const app = open();
    expect(hasGuildNameIndex(app.sqlite)).toBe(true);
  });

  it("returns only the requested guild, ranks prefixes first, and ignores wildcard characters", () => {
    const app = open();
    const north = found(app, GUILD_A, USER_A, "ada", "Northwind");
    found(app, GUILD_B, USER_B, "bea", "Northwind");
    found(app, GUILD_A, USER_A, "ada", "Harbor");
    found(app, GUILD_A, USER_A, "ada", "A Harbor");
    found(app, GUILD_A, USER_A, "ada", "100%");
    found(app, GUILD_A, USER_A, "ada", "100x");
    found(app, GUILD_A, USER_A, "ada", "A_B");
    found(app, GUILD_A, USER_A, "ada", "AXB");
    const gone = found(app, GUILD_A, USER_A, "ada", "Gone Co");
    app.sqlite.prepare("UPDATE companies SET status = 'dissolved' WHERE guild_id = ? AND id = ?").run(GUILD_A, gone.companyId);

    const guildA = app.services.companies.suggest({ guildId: GUILD_A, query: "north" });
    expect(guildA).toEqual([{ id: north.companyId, name: "Northwind" }]);
    const guildB = app.services.companies.suggest({ guildId: GUILD_B, query: "north" });
    expect(guildB).toHaveLength(1);
    expect(guildB[0]?.id).not.toBe(north.companyId);

    expect(names(app.services.companies.suggest({ guildId: GUILD_A, query: "harbor" }))).toEqual(["Harbor", "A Harbor"]);
    expect(names(app.services.companies.suggest({ guildId: GUILD_A, query: "100%" }))).toEqual(["100%"]);
    expect(names(app.services.companies.suggest({ guildId: GUILD_A, query: "a_b" }))).toEqual(["A_B"]);
    expect(names(app.services.companies.suggest({ guildId: GUILD_A, query: "" }))).not.toContain("Gone Co");
    expect(names(app.services.companies.suggest({ guildId: GUILD_A, query: "  North  " }))).toEqual(["Northwind"]);
    expect(app.services.companies.suggest({ guildId: null, query: "north" })).toEqual([]);
    expect(app.services.companies.suggest({ guildId: "   ", query: "north" })).toEqual([]);
    expect(app.services.companies.resolve(GUILD_A, north.companyId).name).toBe("Northwind");
  });

  it("caps results at 25 and truncates a display name to Discord's choice limit", () => {
    const app = open();
    for (let index = 0; index < 26; index += 1) {
      found(app, GUILD_A, USER_A, "ada", `Corp ${String(index).padStart(2, "0")}`);
    }
    const page = app.services.companies.suggest({ guildId: GUILD_A, query: "" });
    expect(page).toHaveLength(25);
    expect(names(page)).not.toContain("Corp 25");
    expect(names(page).at(-1)).toBe("Corp 24");

    const long = "N".repeat(120);
    app.sqlite
      .prepare("UPDATE companies SET name = ?, normalized_name = ? WHERE guild_id = ? AND name = ?")
      .run(long, long.toLowerCase(), GUILD_A, "Corp 00");
    const truncated = app.services.companies.suggest({ guildId: GUILD_A, query: "n" });
    expect(truncated).toHaveLength(1);
    expect(truncated[0]?.name).toHaveLength(100);
    expect(truncated[0]?.id.length).toBeLessThanOrEqual(100);
  });

  it("filters by membership, chief executive, and corporations the user has not joined", () => {
    const app = open();
    const alpha = found(app, GUILD_A, USER_A, "ada", "Alpha");
    found(app, GUILD_A, USER_A, "ada", "Alpine");
    const beta = found(app, GUILD_B, USER_A, "ada", "Beta");
    const gamma = found(app, GUILD_A, USER_B, "bea", "Gamma");
    app.services.companies.join({
      guildId: GUILD_A,
      person: person(USER_A, "ada"),
      company: gamma.companyId,
      idempotencyKey: "ada-joins-gamma",
    });

    expect(names(app.services.companies.suggest({ guildId: GUILD_A, query: "", userId: USER_A, scope: "member" }))).toEqual([
      "Alpha",
      "Alpine",
      "Gamma",
    ]);
    expect(names(app.services.companies.suggest({ guildId: GUILD_A, query: "", userId: USER_B, scope: "member" }))).toEqual(["Gamma"]);
    expect(names(app.services.companies.suggest({ guildId: GUILD_B, query: "", userId: USER_A, scope: "member" }))).toEqual(["Beta"]);
    expect(app.services.companies.suggest({ guildId: GUILD_A, query: "", scope: "member" })).toEqual([]);

    expect(names(app.services.companies.suggest({ guildId: GUILD_A, query: "", userId: USER_A, scope: "ceo" }))).toEqual(["Alpha", "Alpine"]);
    expect(names(app.services.companies.suggest({ guildId: GUILD_A, query: "", userId: USER_B, scope: "ceo" }))).toEqual(["Gamma"]);
    expect(app.services.companies.suggest({ guildId: GUILD_A, query: "", scope: "ceo" })).toEqual([]);

    expect(names(app.services.companies.suggest({ guildId: GUILD_A, query: "", userId: USER_A, scope: "join" }))).toEqual([]);
    expect(names(app.services.companies.suggest({ guildId: GUILD_A, query: "", userId: USER_B, scope: "join" }))).toEqual(["Alpha", "Alpine"]);

    app.services.companies.leave({
      guildId: GUILD_A,
      person: person(USER_A, "ada"),
      company: gamma.companyId,
      idempotencyKey: "ada-leaves-gamma",
    });
    expect(names(app.services.companies.suggest({ guildId: GUILD_A, query: "", userId: USER_A, scope: "member" }))).toEqual(["Alpha", "Alpine"]);
    expect(names(app.services.companies.suggest({ guildId: GUILD_A, query: "", userId: USER_A, scope: "join" }))).toEqual(["Gamma"]);

    app.sqlite.prepare("UPDATE companies SET ceo_user_id = ? WHERE guild_id = ? AND id = ?").run(USER_B, GUILD_A, alpha.companyId);
    expect(names(app.services.companies.suggest({ guildId: GUILD_A, query: "", userId: USER_A, scope: "ceo" }))).toEqual(["Alpine"]);
    expect(names(app.services.companies.suggest({ guildId: GUILD_A, query: "", userId: USER_B, scope: "ceo" }))).toEqual(["Alpha", "Gamma"]);
    expect(beta.name).toBe("Beta");
  });
});

describe("autocomplete interactions", () => {
  it("maps each corporation subcommand onto a guild-scoped suggestion set", () => {
    expect(corporationSuggestScope("info")).toBe("all");
    expect(corporationSuggestScope("members")).toBe("all");
    expect(corporationSuggestScope("join")).toBeNull();
    expect(corporationSuggestScope("leave")).toBeNull();
    expect(corporationSuggestScope("deposit")).toBeNull();
    expect(corporationSuggestScope("pay")).toBeNull();
    expect(corporationSuggestScope("profile-edit")).toBeNull();
    expect(corporationSuggestScope("manage")).toBeNull();
    expect(corporationSuggestScope("profile-remove-logo")).toBeNull();
    expect(corporationSuggestScope("profile-publish")).toBeNull();
    expect(corporationSuggestScope("offer-employment")).toBeNull();
    expect(corporationSuggestScope("create")).toBeNull();
    expect(corporationSuggestScope(null)).toBeNull();
  });

  it("answers through the interaction listener with ids from that guild only", async () => {
    const app = open();
    const local = found(app, GUILD_A, USER_A, "ada", "Local Mills");
    found(app, GUILD_B, USER_B, "bea", "Local Mills");
    const other = found(app, GUILD_A, USER_B, "bea", "Other Mills");
    let handler: ((interaction: unknown) => void) | undefined;
    const client = {
      once() {},
      on(event: string, listener: (interaction: unknown) => void) {
        if (event === "interactionCreate") handler = listener;
      },
      guilds: { cache: { values: () => [] } },
    };
    wireBot(client as unknown as Client, app.services, "https://corpbot.test");
    const { interaction, captured } = autocomplete({ focusedValue: "local", userId: USER_A, subcommand: "info" });
    handler?.(interaction);
    await viWait();
    expect(captured.choices).toEqual([{ name: "Local Mills", value: local.companyId }]);
    expect(captured.choices?.some((choice) => choice.value === other.companyId)).toBe(false);

    const direct = autocomplete({ guildId: null, focusedValue: "local" });
    await replyToAutocomplete(direct.interaction, app.services);
    expect(direct.captured.choices).toEqual([]);

    const otherOption = autocomplete({ focusedName: "name", focusedValue: "local" });
    await replyToAutocomplete(otherOption.interaction, app.services);
    expect(otherOption.captured.choices).toEqual([]);

    const otherCommand = autocomplete({ commandName: "balance", focusedValue: "local" });
    await replyToAutocomplete(otherCommand.interaction, app.services);
    expect(otherCommand.captured.choices).toEqual([]);
  });

  it("restricts manage suggestions and answers with nothing when lookup fails", async () => {
    const app = open();
    const alpha = found(app, GUILD_A, USER_A, "ada", "Alpha");
    const gamma = found(app, GUILD_A, USER_B, "bea", "Gamma");

    const manage = autocomplete({ subcommand: "manage", userId: USER_A });
    await replyToAutocomplete(manage.interaction, app.services);
    expect(manage.captured.choices).toEqual([{ name: "Alpha", value: alpha.companyId }]);

    const join = autocomplete({ subcommand: "join", userId: USER_A });
    await replyToAutocomplete(join.interaction, app.services);
    expect(join.captured.choices).toEqual([]);

    const outsider = autocomplete({ subcommand: "manage", userId: USER_B });
    await replyToAutocomplete(outsider.interaction, app.services);
    expect(outsider.captured.choices).toEqual([{ name: "Gamma", value: gamma.companyId }]);

    const companies = app.services.companies as { suggest: typeof app.services.companies.suggest };
    const original = companies.suggest;
    companies.suggest = () => {
      throw new Error("database unavailable");
    };
    const failed = autocomplete();
    await replyToAutocomplete(failed.interaction, app.services);
    expect(failed.captured.choices).toEqual([]);
    companies.suggest = original;

    let attempts = 0;
    const rejected = autocomplete({
      respond() {
        attempts += 1;
        throw new Error("discord rejected the response");
      },
    });
    await expect(replyToAutocomplete(rejected.interaction, app.services)).resolves.toBeUndefined();
    expect(attempts).toBe(2);
  });

  it("scopes pay suggestions by universe and eligibility before the result cap", async () => {
    const app = open();
    const outsider = found(app, GUILD_A, USER_B, "bea", "Alpha");
    const dissolved = found(app, GUILD_A, USER_A, "ada", "Aaa");
    app.sqlite.prepare("UPDATE companies SET status = 'dissolved' WHERE guild_id = ? AND id = ?").run(GUILD_A, dissolved.companyId);
    found(app, GUILD_B, USER_A, "ada", "Abroad");
    for (let index = 0; index < 26; index += 1) {
      found(app, GUILD_A, USER_A, "ada", `Corp ${String(index).padStart(2, "0")}`);
    }

    const corporation = autocomplete({ commandName: "pay", focusedName: "corporation", focusedValue: "", userId: USER_A });
    await replyToAutocomplete(corporation.interaction, app.services);
    const corporationNames = corporation.captured.choices?.map((choice) => choice.name) ?? [];
    expect(corporation.captured.choices).toHaveLength(25);
    expect(corporationNames).toContain("Alpha");
    expect(corporationNames).not.toContain("Aaa");
    expect(corporationNames).not.toContain("Abroad");
    expect(corporationNames).not.toContain("Corp 25");
    expect(corporation.captured.choices?.find((choice) => choice.name === "Alpha")?.value).toBe(outsider.companyId);

    const treasury = autocomplete({ commandName: "pay", focusedName: "from", focusedValue: "", userId: USER_A });
    await replyToAutocomplete(treasury.interaction, app.services);
    const treasuryNames = treasury.captured.choices?.map((choice) => choice.name) ?? [];
    expect(treasury.captured.choices).toHaveLength(25);
    expect(treasury.captured.choices?.[0]).toEqual({ name: PAY_FROM_WALLET_NAME, value: PAY_FROM_WALLET_VALUE });
    expect(treasuryNames).not.toContain("Alpha");
    expect(treasuryNames).not.toContain("Aaa");
    expect(treasuryNames).not.toContain("Abroad");
    expect(treasuryNames).not.toContain("Corp 24");

    const searching = autocomplete({ commandName: "pay", focusedName: "from", focusedValue: "Corp 25", userId: USER_A });
    await replyToAutocomplete(searching.interaction, app.services);
    expect(searching.captured.choices?.map((choice) => choice.name)).toEqual(["Corp 25"]);

    const account = autocomplete({ commandName: "pay", focusedName: "from", focusedValue: "my", userId: USER_A });
    await replyToAutocomplete(account.interaction, app.services);
    expect(account.captured.choices?.[0]).toEqual({ name: PAY_FROM_WALLET_NAME, value: PAY_FROM_WALLET_VALUE });
    expect(account.captured.choices?.length).toBeLessThanOrEqual(25);
  });

  it("offers self employment first, then corporations the member runs or belongs to", async () => {
    const app = open();
    const led = found(app, GUILD_A, USER_A, "ada", "Zulu");
    const joined = found(app, GUILD_A, USER_B, "bea", "Aaa");
    found(app, GUILD_A, USER_B, "bea", "Gamma");
    app.services.companies.join({
      guildId: GUILD_A,
      person: person(USER_A, "ada"),
      company: joined.companyId,
      idempotencyKey: "ada-joins",
    });

    const employer = autocomplete({ commandName: "work", focusedName: "employer", focusedValue: "", userId: USER_A });
    await replyToAutocomplete(employer.interaction, app.services);
    const employerNames = employer.captured.choices?.map((choice) => choice.name) ?? [];
    expect(employer.captured.choices?.[0]).toEqual({ name: SELF_EMPLOYMENT_NAME, value: SELF_EMPLOYMENT_VALUE });
    expect(employerNames).not.toContain("Gamma");
    expect(employerNames.indexOf("Zulu")).toBeGreaterThan(0);
    expect(employerNames.indexOf("Aaa")).toBeGreaterThan(employerNames.indexOf("Zulu"));
    expect(employer.captured.choices?.find((choice) => choice.name === "Zulu")?.value).toBe(led.companyId);

    for (let index = 0; index < 30; index += 1) {
      found(app, GUILD_A, USER_A, "ada", `Corp ${String(index).padStart(2, "0")}`);
    }
    const capped = autocomplete({ commandName: "work", focusedName: "employer", focusedValue: "", userId: USER_A });
    await replyToAutocomplete(capped.interaction, app.services);
    expect(capped.captured.choices).toHaveLength(25);
    expect(capped.captured.choices?.[0]).toEqual({ name: SELF_EMPLOYMENT_NAME, value: SELF_EMPLOYMENT_VALUE });

    const typed = autocomplete({ commandName: "work", focusedName: "employer", focusedValue: "self", userId: USER_A });
    await replyToAutocomplete(typed.interaction, app.services);
    expect(typed.captured.choices?.[0]).toEqual({ name: SELF_EMPLOYMENT_NAME, value: SELF_EMPLOYMENT_VALUE });

    const short = autocomplete({ commandName: "w", focusedName: "employer", focusedValue: "", userId: USER_A });
    await replyToAutocomplete(short.interaction, app.services);
    expect(short.captured.choices).toEqual([]);

    const named = autocomplete({ commandName: "work", focusedName: "employer", focusedValue: "aaa", userId: USER_A });
    await replyToAutocomplete(named.interaction, app.services);
    expect(named.captured.choices?.map((choice) => choice.name)).toEqual(["Aaa"]);
  });
});

describe("corporation command payload", () => {
  it("turns on autocomplete for every existing corporation option and leaves create as free text", () => {
    const corporation = commandDefinitions.find((command) => command.name === "corporation") as {
      options?: { type: number; name: string; options?: { type: number; name: string; required?: boolean; autocomplete?: boolean }[] }[];
    };
    const lookup = new Set(["info", "manage", "members"]);
    const seen = new Set<string>();
    for (const sub of corporation.options ?? []) {
      expect(sub.type).toBe(1);
      const corporationOption = sub.options?.find((option) => option.name === "corporation");
      if (sub.name === "create") {
        expect(corporationOption).toBeUndefined();
        const name = sub.options?.find((option) => option.name === "name");
        expect(name?.autocomplete).not.toBe(true);
        expect(sub.options?.some((option) => option.name === "deposit")).toBe(true);
        continue;
      }
      seen.add(sub.name);
      if (sub.name === "manage") {
        expect(corporationOption).toMatchObject({ type: 3, required: false, autocomplete: true });
        continue;
      }
      expect(corporationOption).toMatchObject({ type: 3, required: true, autocomplete: true });
    }
    expect(seen).toEqual(lookup);
  });
});

function viWait(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
