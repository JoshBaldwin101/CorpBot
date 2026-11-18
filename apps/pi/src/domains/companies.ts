import { ownershipPercent } from "@corpbot/shared";
import type { SqliteDatabase } from "../db/connection.js";
import { withImmediate } from "../db/tx.js";
import { AppError } from "../errors.js";
import { newId, nowIso, payloadHash } from "../ids.js";
import { accountBalance, postBalanced, readReceiptReplay, writeReceipt } from "./ledger.js";
import { displayUser, walletId, type UniverseDomain } from "./universe.js";

const RESERVED_NAMES = new Set(["corpbot", "corp inc", "corpinc", "system", "admin", "treasury", "corp"]);

export type CompanyCreated = {
  companyId: string;
  name: string;
  ceoUserId: string;
  treasury: number;
  issuedShares: number;
  founderShares: number;
};

type Person = { userId: string; username: string; globalName?: string | null; isBot?: boolean };

type CompanyRow = {
  guild_id: string;
  id: string;
  name: string;
  normalized_name: string;
  founder_user_id: string;
  ceo_user_id: string;
  status: string;
};

function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    if (character.charCodeAt(0) < 32) return true;
  }
  return false;
}

export function normalizeCompanyName(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

export function assertCompanyName(name: string): string {
  const display = name.trim().replace(/\s+/g, " ");
  if (display.length < 2 || display.length > 40 || hasControlCharacter(display)) {
    throw new AppError("INVALID", "Company names must be 2 to 40 characters.", 422);
  }
  if (RESERVED_NAMES.has(display.toLowerCase())) throw new AppError("INVALID", "That company name is reserved.", 422);
  return display;
}

export function createCompanies(sqlite: SqliteDatabase, universe: UniverseDomain) {
  function resolve(guildId: string, nameOrId: string): CompanyRow {
    const trimmed = nameOrId.trim().replace(/\s+/g, " ");
    const byId = sqlite.prepare("SELECT * FROM companies WHERE guild_id = ? AND id = ?").get(guildId, trimmed) as CompanyRow | undefined;
    if (byId) return byId;
    const byName = sqlite
      .prepare("SELECT * FROM companies WHERE guild_id = ? AND normalized_name = ?")
      .get(guildId, trimmed.toLowerCase()) as CompanyRow | undefined;
    if (!byName) throw new AppError("NOT_FOUND", "That company is not in this server.", 404);
    return byName;
  }

  function assertAmount(amount: number): void {
    if (!Number.isSafeInteger(amount) || amount < 1) {
      throw new AppError("INVALID", "Amount must be a positive whole number.", 422);
    }
  }

  function create(input: { guildId: string; founder: Person; name: string; idempotencyKey: string }): CompanyCreated {
    if (input.founder.isBot) throw new AppError("INVALID", "Bots cannot found a company.", 422);
    const display = assertCompanyName(input.name);
    const normalized = display.toLowerCase();
    const hash = payloadHash({
      op: "company.create",
      guildId: input.guildId,
      userId: input.founder.userId,
      normalized,
    });
    return withImmediate(sqlite, () => {
      const replay = readReceiptReplay(sqlite, input.guildId, input.idempotencyKey, hash);
      if (replay) return replay as CompanyCreated;
      universe.ensureUniverseUnlocked(input.guildId);
      universe.ensurePersonUnlocked(input.guildId, input.founder.userId, input.founder.username, input.founder.globalName);
      const settings = universe.getSettingsUnlocked(input.guildId);
      if (!settings.companiesEnabled) throw new AppError("FORBIDDEN", "Companies are turned off in this server.", 403);
      const companyId = newId("c");
      const timestamp = nowIso();
      try {
        sqlite
          .prepare(
            `INSERT INTO companies (
              guild_id, id, name, normalized_name, founder_user_id, ceo_user_id, status, listing_status, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, 'active', 'private', ?)`,
          )
          .run(input.guildId, companyId, display, normalized, input.founder.userId, input.founder.userId, timestamp);
      } catch (error) {
        if (isConstraint(error)) throw new AppError("CONFLICT", "A company with that name already exists.", 409);
        throw error;
      }
      sqlite
        .prepare(
          `INSERT INTO company_memberships (guild_id, id, company_id, user_id, status, joined_at, left_at)
           VALUES (?, ?, ?, ?, 'active', ?, NULL)`,
        )
        .run(input.guildId, newId("m"), companyId, input.founder.userId, timestamp);
      const shareClassId = newId("s");
      sqlite
        .prepare(
          `INSERT INTO company_share_classes (guild_id, id, company_id, class_name, issued, authorized_max)
           VALUES (?, ?, ?, 'common', 100, NULL)`,
        )
        .run(input.guildId, shareClassId, companyId);
      sqlite
        .prepare(
          `INSERT INTO share_holdings (
            guild_id, id, company_id, share_class_id, holder_type, holder_user_id, holder_company_id, shares
          ) VALUES (?, ?, ?, ?, 'user', ?, NULL, 100)`,
        )
        .run(input.guildId, newId("h"), companyId, shareClassId, input.founder.userId);
      sqlite
        .prepare(
          `INSERT INTO accounts (guild_id, id, kind, owner_user_id, owner_company_id, balance)
           VALUES (?, ?, 'company_treasury', NULL, ?, 0)`,
        )
        .run(input.guildId, treasuryId(companyId), companyId);
      const issued = (
        sqlite
          .prepare("SELECT issued FROM company_share_classes WHERE guild_id = ? AND company_id = ?")
          .get(input.guildId, companyId) as { issued: number }
      ).issued;
      const held = (
        sqlite.prepare("SELECT COALESCE(SUM(shares), 0) AS shares FROM share_holdings WHERE guild_id = ? AND company_id = ?").get(
          input.guildId,
          companyId,
        ) as { shares: number }
      ).shares;
      if (issued !== 100 || held !== 100) throw new AppError("INVALID", "Share issuance did not balance.", 422);
      const result: CompanyCreated = {
        companyId,
        name: display,
        ceoUserId: input.founder.userId,
        treasury: 0,
        issuedShares: 100,
        founderShares: 100,
      };
      sqlite
        .prepare(
          `INSERT INTO audit_events (guild_id, id, actor_user_id, action, subject_type, subject_id, detail_json, created_at)
           VALUES (?, ?, ?, 'company.create', 'company', ?, ?, ?)`,
        )
        .run(input.guildId, newId("a"), input.founder.userId, companyId, JSON.stringify(result), timestamp);
      writeReceipt(sqlite, input.guildId, input.idempotencyKey, hash, result);
      return result;
    });
  }

  function join(input: { guildId: string; person: Person; company: string; idempotencyKey: string }): {
    companyId: string;
    name: string;
    joined: boolean;
    already?: boolean;
  } {
    if (input.person.isBot) throw new AppError("INVALID", "Bots cannot join a company.", 422);
    const hash = payloadHash({ op: "company.join", guildId: input.guildId, userId: input.person.userId, company: normalizeCompanyName(input.company) });
    return withImmediate(sqlite, () => {
      const replay = readReceiptReplay(sqlite, input.guildId, input.idempotencyKey, hash);
      if (replay) return replay as { companyId: string; name: string; joined: boolean };
      universe.ensureUniverseUnlocked(input.guildId);
      universe.ensurePersonUnlocked(input.guildId, input.person.userId, input.person.username, input.person.globalName);
      const settings = universe.getSettingsUnlocked(input.guildId);
      if (!settings.companiesEnabled) throw new AppError("FORBIDDEN", "Companies are turned off in this server.", 403);
      const company = resolve(input.guildId, input.company);
      const active = sqlite
        .prepare(
          "SELECT id FROM company_memberships WHERE guild_id = ? AND company_id = ? AND user_id = ? AND status = 'active'",
        )
        .get(input.guildId, company.id, input.person.userId) as { id: string } | undefined;
      const result = { companyId: company.id, name: company.name, joined: true, already: Boolean(active) };
      if (!active) {
        sqlite
          .prepare(
            `INSERT INTO company_memberships (guild_id, id, company_id, user_id, status, joined_at, left_at)
             VALUES (?, ?, ?, ?, 'active', ?, NULL)`,
          )
          .run(input.guildId, newId("m"), company.id, input.person.userId, nowIso());
      }
      writeReceipt(sqlite, input.guildId, input.idempotencyKey, hash, result);
      return result;
    });
  }

  function leave(input: { guildId: string; person: Person; company: string; idempotencyKey: string }) {
    const hash = payloadHash({ op: "company.leave", guildId: input.guildId, userId: input.person.userId, company: normalizeCompanyName(input.company) });
    return withImmediate(sqlite, () => {
      const replay = readReceiptReplay(sqlite, input.guildId, input.idempotencyKey, hash);
      if (replay) return replay as { companyId: string; name: string; left: boolean };
      const company = resolve(input.guildId, input.company);
      if (company.ceo_user_id === input.person.userId) {
        throw new AppError("CONFLICT", "The CEO cannot leave. That office has to be transferred first.", 409);
      }
      const active = sqlite
        .prepare(
          "SELECT id FROM company_memberships WHERE guild_id = ? AND company_id = ? AND user_id = ? AND status = 'active'",
        )
        .get(input.guildId, company.id, input.person.userId) as { id: string } | undefined;
      if (!active) throw new AppError("NOT_FOUND", "You do not work at that company.", 404);
      sqlite
        .prepare("UPDATE company_memberships SET status = 'left', left_at = ? WHERE guild_id = ? AND id = ?")
        .run(nowIso(), input.guildId, active.id);
      const result = { companyId: company.id, name: company.name, left: true };
      writeReceipt(sqlite, input.guildId, input.idempotencyKey, hash, result);
      return result;
    });
  }

  function deposit(input: { guildId: string; person: Person; company: string; amount: number; idempotencyKey: string; now?: Date }) {
    if (input.person.isBot) throw new AppError("INVALID", "Bots cannot deposit.", 422);
    assertAmount(input.amount);
    const hash = payloadHash({
      op: "company.deposit",
      guildId: input.guildId,
      userId: input.person.userId,
      company: normalizeCompanyName(input.company),
      amount: input.amount,
    });
    const now = input.now ?? new Date();
    return withImmediate(sqlite, () => {
      universe.ensureUniverseUnlocked(input.guildId);
      universe.ensurePersonUnlocked(input.guildId, input.person.userId, input.person.username, input.person.globalName);
      const company = resolve(input.guildId, input.company);
      const wallet = walletId(input.person.userId);
      const treasury = treasuryId(company.id);
      return postBalanced(sqlite, {
        guildId: input.guildId,
        idempotencyKey: input.idempotencyKey,
        payloadHash: hash,
        actorUserId: input.person.userId,
        operationType: "company_deposit",
        createdAt: nowIso(now),
        context: { companyName: company.name, companyId: company.id },
        entries: [
          { accountId: wallet, delta: -input.amount },
          { accountId: treasury, delta: input.amount },
        ],
        result: {
          companyId: company.id,
          name: company.name,
          amount: input.amount,
          walletBalance: accountBalance(sqlite, input.guildId, wallet) - input.amount,
          treasuryBalance: accountBalance(sqlite, input.guildId, treasury) + input.amount,
        },
      });
    });
  }

  function pay(input: {
    guildId: string;
    actor: Person;
    recipient: Person;
    company: string;
    amount: number;
    idempotencyKey: string;
    now?: Date;
  }) {
    if (input.recipient.isBot) throw new AppError("INVALID", "Bots cannot be paid from a treasury.", 422);
    assertAmount(input.amount);
    const hash = payloadHash({
      op: "company.pay",
      guildId: input.guildId,
      actor: input.actor.userId,
      recipient: input.recipient.userId,
      company: normalizeCompanyName(input.company),
      amount: input.amount,
    });
    const now = input.now ?? new Date();
    return withImmediate(sqlite, () => {
      universe.ensurePersonUnlocked(input.guildId, input.recipient.userId, input.recipient.username, input.recipient.globalName);
      const company = resolve(input.guildId, input.company);
      if (company.ceo_user_id !== input.actor.userId) {
        throw new AppError("FORBIDDEN", "Only the CEO can pay from this treasury.", 403);
      }
      const treasury = treasuryId(company.id);
      const wallet = walletId(input.recipient.userId);
      return postBalanced(sqlite, {
        guildId: input.guildId,
        idempotencyKey: input.idempotencyKey,
        payloadHash: hash,
        actorUserId: input.actor.userId,
        operationType: "company_pay",
        createdAt: nowIso(now),
        context: { companyName: company.name, companyId: company.id },
        entries: [
          { accountId: treasury, delta: -input.amount },
          { accountId: wallet, delta: input.amount },
        ],
        result: {
          companyId: company.id,
          name: company.name,
          amount: input.amount,
          treasuryBalance: accountBalance(sqlite, input.guildId, treasury) - input.amount,
          walletBalance: accountBalance(sqlite, input.guildId, wallet) + input.amount,
        },
      });
    });
  }

  function listForViewer(guildId: string, userId: string) {
    const rows = sqlite
      .prepare(
        `SELECT c.id AS company_id, c.name AS name, c.ceo_user_id AS ceo_user_id,
                COALESCE(h.shares, 0) AS shares, sc.issued AS issued
         FROM companies c
         LEFT JOIN share_holdings h
           ON h.guild_id = c.guild_id AND h.company_id = c.id AND h.holder_type = 'user' AND h.holder_user_id = ?
         LEFT JOIN company_share_classes sc
           ON sc.guild_id = c.guild_id AND sc.company_id = c.id AND sc.class_name = 'common'
         WHERE c.guild_id = ? AND c.status = 'active'
           AND (c.ceo_user_id = ? OR COALESCE(h.shares, 0) > 0)`,
      )
      .all(userId, guildId, userId) as {
      company_id: string;
      name: string;
      ceo_user_id: string;
      shares: number;
      issued: number | null;
    }[];
    const ranked = rows
      .map((row) => ({
        companyId: row.company_id,
        name: row.name,
        isCeo: row.ceo_user_id === userId,
        shares: row.shares,
        issuedShares: typeof row.issued === "number" ? row.issued : null,
      }))
      .sort((left, right) => compareHoldings(left, right));
    return { status: "ok" as const, items: ranked.slice(0, 50), total: ranked.length };
  }

  function list(guildId: string, viewerUserId: string) {
    const rows = sqlite
      .prepare(
        `SELECT id, name, ceo_user_id, founder_user_id
         FROM companies WHERE guild_id = ? AND status = 'active' ORDER BY created_at, id`,
      )
      .all(guildId) as { id: string; name: string; ceo_user_id: string; founder_user_id: string }[];
    return rows.map((row) => summarize(guildId, row, viewerUserId));
  }

  function detail(guildId: string, companyId: string, viewerUserId: string) {
    const row = sqlite.prepare("SELECT * FROM companies WHERE guild_id = ? AND id = ?").get(guildId, companyId) as CompanyRow | undefined;
    if (!row || row.status !== "active") throw new AppError("NOT_FOUND", "That company is not in this server.", 404);
    const members = sqlite
      .prepare(
        `SELECT user_id, joined_at FROM company_memberships
         WHERE guild_id = ? AND company_id = ? AND status = 'active' ORDER BY joined_at LIMIT 50`,
      )
      .all(guildId, companyId) as { user_id: string; joined_at: string }[];
    const holdings = sqlite
      .prepare(
        `SELECT holder_type, holder_user_id, holder_company_id, shares
         FROM share_holdings WHERE guild_id = ? AND company_id = ? AND shares > 0 ORDER BY shares DESC`,
      )
      .all(guildId, companyId) as {
      holder_type: "user" | "company";
      holder_user_id: string | null;
      holder_company_id: string | null;
      shares: number;
    }[];
    const issued = sqlite
      .prepare("SELECT issued FROM company_share_classes WHERE guild_id = ? AND company_id = ? AND class_name = 'common'")
      .get(guildId, companyId) as { issued: number } | undefined;
    return {
      ...summarize(guildId, row, viewerUserId),
      founderUserId: row.founder_user_id,
      founderName: displayUser(sqlite, row.founder_user_id),
      issuedShares: issued?.issued ?? 0,
      members: members.map((member) => ({
        userId: member.user_id,
        name: displayUser(sqlite, member.user_id),
        joinedAt: member.joined_at,
      })),
      holdings: holdings.map((holding) => ({
        holderType: holding.holder_type,
        holderId: holding.holder_user_id ?? holding.holder_company_id ?? "",
        holderName:
          holding.holder_type === "user"
            ? displayUser(sqlite, holding.holder_user_id ?? "")
            : companyName(guildId, holding.holder_company_id ?? ""),
        shares: holding.shares,
      })),
    };
  }

  function members(guildId: string, companyName: string, page: number) {
    const company = resolve(guildId, companyName);
    const size = 15;
    const safePage = Number.isSafeInteger(page) && page > 0 ? page : 1;
    const total = (
      sqlite
        .prepare(
          "SELECT COUNT(*) AS count FROM company_memberships WHERE guild_id = ? AND company_id = ? AND status = 'active'",
        )
        .get(guildId, company.id) as { count: number }
    ).count;
    const rows = sqlite
      .prepare(
        `SELECT user_id, joined_at FROM company_memberships
         WHERE guild_id = ? AND company_id = ? AND status = 'active'
         ORDER BY joined_at LIMIT ? OFFSET ?`,
      )
      .all(guildId, company.id, size, (safePage - 1) * size) as { user_id: string; joined_at: string }[];
    return {
      companyId: company.id,
      name: company.name,
      page: safePage,
      pageCount: Math.max(1, Math.ceil(total / size)),
      members: rows.map((row) => ({ userId: row.user_id, name: displayUser(sqlite, row.user_id), joinedAt: row.joined_at })),
    };
  }

  function summarize(
    guildId: string,
    row: { id: string; name: string; ceo_user_id: string; founder_user_id: string },
    viewerUserId: string,
  ) {
    const treasury = sqlite
      .prepare("SELECT balance FROM accounts WHERE guild_id = ? AND id = ?")
      .get(guildId, treasuryId(row.id)) as { balance: number } | undefined;
    const memberCount = (
      sqlite
        .prepare(
          "SELECT COUNT(*) AS count FROM company_memberships WHERE guild_id = ? AND company_id = ? AND status = 'active'",
        )
        .get(guildId, row.id) as { count: number }
    ).count;
    const founderShares = sqlite
      .prepare("SELECT shares FROM share_holdings WHERE guild_id = ? AND company_id = ? AND holder_user_id = ?")
      .get(guildId, row.id, row.founder_user_id) as { shares: number } | undefined;
    const joined = Boolean(
      sqlite
        .prepare(
          "SELECT 1 AS ok FROM company_memberships WHERE guild_id = ? AND company_id = ? AND user_id = ? AND status = 'active'",
        )
        .get(guildId, row.id, viewerUserId),
    );
    return {
      id: row.id,
      name: row.name,
      ceoUserId: row.ceo_user_id,
      ceoName: displayUser(sqlite, row.ceo_user_id),
      treasury: treasury?.balance ?? 0,
      memberCount,
      joined,
      isCeo: row.ceo_user_id === viewerUserId,
      founderShares: founderShares?.shares ?? 0,
    };
  }

  function companyName(guildId: string, companyId: string): string {
    const row = sqlite.prepare("SELECT name FROM companies WHERE guild_id = ? AND id = ?").get(guildId, companyId) as
      | { name: string }
      | undefined;
    return row?.name ?? "Company";
  }

  return { create, join, leave, deposit, pay, list, listForViewer, detail, members, resolve };
}

function compareHoldings(
  left: { companyId: string; name: string; isCeo: boolean; shares: number; issuedShares: number | null },
  right: { companyId: string; name: string; isCeo: boolean; shares: number; issuedShares: number | null },
): number {
  if (left.isCeo !== right.isCeo) return left.isCeo ? -1 : 1;
  const leftPercent = ownershipPercent(left.shares, left.issuedShares);
  const rightPercent = ownershipPercent(right.shares, right.issuedShares);
  if (leftPercent === null && rightPercent !== null) return 1;
  if (rightPercent === null && leftPercent !== null) return -1;
  if (leftPercent !== null && rightPercent !== null && leftPercent !== rightPercent) return rightPercent - leftPercent;
  const name = left.name.localeCompare(right.name, "en");
  if (name !== 0) return name;
  return left.companyId < right.companyId ? -1 : left.companyId > right.companyId ? 1 : 0;
}

function treasuryId(companyId: string): string {
  return `t${companyId}`;
}

function isConstraint(error: unknown): boolean {
  return error instanceof Error && error.message.includes("UNIQUE");
}

export type CompaniesDomain = ReturnType<typeof createCompanies>;
