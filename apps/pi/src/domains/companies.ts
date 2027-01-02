import { FOUNDING_SHARES, MAX_MONEY, corporateEfficiency, describeWageChange, formatMoney, moneyUnitFor, ownershipPercent } from "@corpbot/shared";
import { createHash } from "node:crypto";
import type { SqliteDatabase } from "../db/connection.js";
import { withImmediate } from "../db/tx.js";
import { AppError } from "../errors.js";
import { newId, nowIso, payloadHash } from "../ids.js";
import type { CreateNotification } from "../notifications/service.js";
import { profilePath, threadUrl } from "../publish/message.js";
import { accountBalance, postBalanced, readReceiptReplay, writeReceipt } from "./ledger.js";
import { validateLogo } from "./logo.js";
import { createMemberIdentityLookup, displayUser, walletId, type UniverseDomain } from "./universe.js";

const DRAFT_TTL_MS = 10 * 60 * 1000;

const RESERVED_NAMES = new Set(["corpbot", "corp inc", "corpinc", "system", "admin", "treasury", "corp"]);

export type CorporationSuggestScope = "all" | "member" | "ceo" | "join" | "employer";

export type CorporationSuggestion = {
  id: string;
  name: string;
};

const SUGGEST_LIMIT = 25;
const SUGGEST_NAME_LIMIT = 100;

export type CompanyCreated = {
  companyId: string;
  name: string;
  ceoUserId: string;
  treasury: number;
  issuedShares: number;
  founderShares: number;
  fee: number;
  deposit: number;
  profilePath: string;
  publication: "pending" | "not_published";
};

export type ExpectedQuote = {
  fee: number;
  deposit: number;
  forumChannelId: string | null;
};

export type FoundingPreview = {
  name: string;
  fee: number;
  deposit: number;
  total: number;
  balance: number;
  balanceAfter: number;
  shortfall: number;
  forumChannelId: string | null;
  quoteHash: string;
  currencySymbol: string;
  currencyName: string;
  foundingShares: number;
};

export class QuoteChangedError extends AppError {
  readonly preview: FoundingPreview;

  constructor(preview: FoundingPreview) {
    super("QUOTE_CHANGED", "The filing terms changed. Confirm the new total.", 409);
    this.name = "QuoteChangedError";
    this.preview = preview;
  }
}

type Person = { userId: string; username: string; globalName?: string | null; isBot?: boolean };

type CompanyRow = {
  guild_id: string;
  id: string;
  name: string;
  normalized_name: string;
  founder_user_id: string;
  ceo_user_id: string | null;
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

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}

export function assertCompanyName(name: string): string {
  const display = name.trim().replace(/\s+/g, " ");
  if (display.length < 2 || display.length > 40 || hasControlCharacter(display)) {
    throw new AppError("INVALID", "Corporation names must be 2 to 40 characters.", 422);
  }
  if (RESERVED_NAMES.has(display.toLowerCase())) throw new AppError("INVALID", "That corporation name is reserved.", 422);
  return display;
}

type NoticeBoard = {
  create(input: CreateNotification): { id: string; created: boolean };
};

export function createCompanies(sqlite: SqliteDatabase, universe: UniverseDomain, notices: NoticeBoard) {
  function nameOf(guildId: string): (userId: string) => string {
    const style = universe.getSettings(guildId).memberName;
    return (userId) => displayUser(sqlite, userId, { guildId, style });
  }

  function resolve(guildId: string, nameOrId: string): CompanyRow {
    const trimmed = nameOrId.trim().replace(/\s+/g, " ");
    const byId = sqlite.prepare("SELECT * FROM companies WHERE guild_id = ? AND id = ?").get(guildId, trimmed) as CompanyRow | undefined;
    if (byId) return byId;
    const byName = sqlite
      .prepare("SELECT * FROM companies WHERE guild_id = ? AND normalized_name = ?")
      .get(guildId, trimmed.toLowerCase()) as CompanyRow | undefined;
    if (!byName) throw new AppError("NOT_FOUND", "That corporation is not in this server.", 404);
    return byName;
  }

  function assertAmount(amount: number): void {
    if (!Number.isSafeInteger(amount) || amount < 1) {
      throw new AppError("INVALID", "Amount must be a positive whole number.", 422);
    }
  }

  function assertCorporationRoom(guildId: string, cap: number): void {
    const row = sqlite
      .prepare("SELECT COUNT(*) AS count FROM companies WHERE guild_id = ? AND status = 'active'")
      .get(guildId) as { count: number };
    if (row.count < cap) return;
    throw new AppError(
      "CONFLICT",
      `This server has ${row.count} corporations. The limit is ${cap}, so a new one can be created once the total is under ${cap}.`,
      409,
    );
  }

  function assertMemberRoom(guildId: string, companyId: string, cap: number): void {
    const row = sqlite
      .prepare(
        "SELECT COUNT(*) AS count FROM company_memberships WHERE guild_id = ? AND company_id = ? AND status = 'active'",
      )
      .get(guildId, companyId) as { count: number };
    if (row.count < cap) return;
    throw new AppError(
      "CONFLICT",
      `This corporation has ${row.count} members. The limit is ${cap}, so someone new can join once the total is under ${cap}.`,
      409,
    );
  }

  function create(input: {
    guildId: string;
    founder: Person;
    name: string;
    idempotencyKey: string;
    intro?: string;
    deposit?: number;
    logoId?: string | null;
    draftId?: string;
    expectedQuote?: ExpectedQuote;
  }): CompanyCreated {
    if (input.founder.isBot) throw new AppError("INVALID", "Bots cannot found a corporation.", 422);
    const display = assertCompanyName(input.name);
    const intro = assertIntro(input.intro ?? "");
    const normalized = display.toLowerCase();
    const hash = input.draftId
      ? payloadHash({ op: "company.create", guildId: input.guildId, userId: input.founder.userId, draftId: input.draftId })
      : payloadHash({ op: "company.create", guildId: input.guildId, userId: input.founder.userId, normalized });
    return withImmediate(sqlite, () => {
      const replay = readReceiptReplay(sqlite, input.guildId, input.idempotencyKey, hash);
      if (replay) return replay as CompanyCreated;
      universe.ensureUniverseUnlocked(input.guildId);
      universe.ensurePersonUnlocked(input.guildId, input.founder.userId, input.founder.username, input.founder.globalName);
      const settings = universe.getSettingsUnlocked(input.guildId);
      if (!settings.companiesEnabled) throw new AppError("FORBIDDEN", "Corporations are turned off in this server.", 403);
      assertCorporationRoom(input.guildId, settings.corporationCap);
      const deposit = input.deposit ?? settings.minStartingCapital;
      assertOpeningDeposit(deposit, settings.minStartingCapital);
      const fee = settings.filingFee;
      if (!Number.isSafeInteger(fee + deposit)) {
        throw new AppError("INVALID", "That filing fee and deposit are too large together.", 422);
      }
      const forumChannelId = settings.forumChannelId;
      if (
        input.expectedQuote &&
        (input.expectedQuote.fee !== fee || input.expectedQuote.deposit !== deposit || input.expectedQuote.forumChannelId !== forumChannelId)
      ) {
        throw new QuoteChangedError(buildPreview(input.guildId, input.founder.userId, display, fee, deposit, forumChannelId, settings));
      }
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
        if (isConstraint(error)) throw new AppError("CONFLICT", "A corporation with that name already exists.", 409);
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
           VALUES (?, ?, ?, 'common', ?, NULL)`,
        )
        .run(input.guildId, shareClassId, companyId, FOUNDING_SHARES);
      sqlite
        .prepare(
          `INSERT INTO share_holdings (
            guild_id, id, company_id, share_class_id, holder_type, holder_user_id, holder_company_id, shares
          ) VALUES (?, ?, ?, ?, 'user', ?, NULL, ?)`,
        )
        .run(input.guildId, newId("h"), companyId, shareClassId, input.founder.userId, FOUNDING_SHARES);
      sqlite
        .prepare(
          `INSERT INTO accounts (guild_id, id, kind, owner_user_id, owner_company_id, balance)
           VALUES (?, ?, 'company_treasury', NULL, ?, 0)`,
        )
        .run(input.guildId, treasuryId(companyId), companyId);
      if (input.logoId) {
        sqlite
          .prepare("UPDATE corporation_logos SET company_id = ? WHERE guild_id = ? AND id = ? AND company_id IS NULL")
          .run(companyId, input.guildId, input.logoId);
      }
      sqlite
        .prepare(
          `INSERT INTO corporation_profiles (guild_id, company_id, intro, logo_id, revision, updated_by, updated_at)
           VALUES (?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(input.guildId, companyId, intro, input.logoId ?? null, input.founder.userId, timestamp);
      const publication = forumChannelId ? "pending" : "not_published";
      if (forumChannelId) {
        sqlite
          .prepare(
            `INSERT INTO corporation_publications (
              guild_id, company_id, forum_channel_id, state, published_revision, attempts, updated_at
            ) VALUES (?, ?, ?, 'pending', 0, 0, ?)`,
          )
          .run(input.guildId, companyId, forumChannelId, timestamp);
      }
      const issued = (
        sqlite.prepare("SELECT issued FROM company_share_classes WHERE guild_id = ? AND company_id = ?").get(input.guildId, companyId) as {
          issued: number;
        }
      ).issued;
      const held = (
        sqlite.prepare("SELECT COALESCE(SUM(shares), 0) AS shares FROM share_holdings WHERE guild_id = ? AND company_id = ?").get(
          input.guildId,
          companyId,
        ) as { shares: number }
      ).shares;
      if (issued !== FOUNDING_SHARES || held !== FOUNDING_SHARES) {
        throw new AppError("INVALID", "The corporation could not be created. Nothing was charged.", 422);
      }
      const wallet = walletId(input.founder.userId);
      const total = fee + deposit;
      if (total > 0) {
        const entries = [{ accountId: wallet, delta: -total }];
        if (fee > 0) entries.push({ accountId: "sys_sink", delta: fee });
        if (deposit > 0) entries.push({ accountId: treasuryId(companyId), delta: deposit });
        try {
          postBalanced(sqlite, {
            guildId: input.guildId,
            idempotencyKey: input.idempotencyKey,
            payloadHash: hash,
            actorUserId: input.founder.userId,
            operationType: "corporation_founding",
            createdAt: timestamp,
            context: { companyName: display, companyId, fee, deposit },
            entries,
            result: { companyId, name: display, fee, deposit },
          });
        } catch (error) {
          if (error instanceof AppError && error.code === "INSUFFICIENT_FUNDS") {
            const balance = accountBalance(sqlite, input.guildId, wallet);
            const shortfall = total - balance;
            const unit = moneyUnitFor(settings.currencyName, settings.currencySymbol);
            throw new AppError(
              "INSUFFICIENT_FUNDS",
              `You are short ${formatMoney(shortfall, unit, settings.currencySymbol)}. Nothing was charged.`,
              409,
            );
          }
          throw error;
        }
      }
      const result: CompanyCreated = {
        companyId,
        name: display,
        ceoUserId: input.founder.userId,
        treasury: deposit,
        issuedShares: FOUNDING_SHARES,
        founderShares: FOUNDING_SHARES,
        fee,
        deposit,
        profilePath: profilePath(input.guildId, companyId),
        publication,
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
    if (input.person.isBot) throw new AppError("INVALID", "Bots cannot join a corporation.", 422);
    const hash = payloadHash({ op: "company.join", guildId: input.guildId, userId: input.person.userId, company: normalizeCompanyName(input.company) });
    return withImmediate(sqlite, () => {
      const replay = readReceiptReplay(sqlite, input.guildId, input.idempotencyKey, hash);
      if (replay) return replay as { companyId: string; name: string; joined: boolean };
      universe.ensureUniverseUnlocked(input.guildId);
      universe.ensurePersonUnlocked(input.guildId, input.person.userId, input.person.username, input.person.globalName);
      const settings = universe.getSettingsUnlocked(input.guildId);
      if (!settings.companiesEnabled) throw new AppError("FORBIDDEN", "Corporations are turned off in this server.", 403);
      const company = resolve(input.guildId, input.company);
      const active = sqlite
        .prepare(
          "SELECT id FROM company_memberships WHERE guild_id = ? AND company_id = ? AND user_id = ? AND status = 'active'",
        )
        .get(input.guildId, company.id, input.person.userId) as { id: string } | undefined;
      const result = { companyId: company.id, name: company.name, joined: true, already: Boolean(active) };
      if (!active) {
        assertMemberRoom(input.guildId, company.id, settings.memberCap);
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
        throw new AppError("CONFLICT", "The chief executive cannot leave. Resign first.", 409);
      }
      const active = sqlite
        .prepare(
          "SELECT id FROM company_memberships WHERE guild_id = ? AND company_id = ? AND user_id = ? AND status = 'active'",
        )
        .get(input.guildId, company.id, input.person.userId) as { id: string } | undefined;
      if (!active) throw new AppError("NOT_FOUND", "You do not work at that corporation.", 404);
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
        throw new AppError("FORBIDDEN", "Only the chief executive can pay from this treasury.", 403);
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

  function list(guildId: string, viewerUserId: string, query = "") {
    const trimmed = query.trim().replace(/\s+/g, " ").slice(0, 40).toLowerCase();
    const pattern = `%${trimmed.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
    const rows = sqlite
      .prepare(
        `SELECT id, name, ceo_user_id, founder_user_id, listing_status
         FROM companies
         WHERE guild_id = ? AND status = 'active'
           AND (? = '' OR normalized_name LIKE ? ESCAPE '\\')
         ORDER BY created_at, id`,
      )
      .all(guildId, trimmed, pattern) as {
      id: string;
      name: string;
      ceo_user_id: string;
      founder_user_id: string;
      listing_status: string;
    }[];
    const label = nameOf(guildId);
    return rows.map((row) => summarize(guildId, row, viewerUserId, label));
  }

  function detail(guildId: string, companyId: string, viewerUserId: string) {
    const row = sqlite.prepare("SELECT * FROM companies WHERE guild_id = ? AND id = ?").get(guildId, companyId) as CompanyRow | undefined;
    if (!row || row.status !== "active") throw new AppError("NOT_FOUND", "That corporation is not in this server.", 404);
    const members = sqlite
      .prepare(
        `SELECT m.user_id, m.joined_at, m.wage, u.avatar
         FROM company_memberships m
         LEFT JOIN discord_users u ON u.user_id = m.user_id
         WHERE m.guild_id = ? AND m.company_id = ? AND m.status = 'active'
         ORDER BY m.joined_at`,
      )
      .all(guildId, companyId) as { user_id: string; joined_at: string; wage: number; avatar: string | null }[];
    const holdings = sqlite
      .prepare(
        `SELECT h.holder_type, h.holder_user_id, h.holder_company_id, h.shares, u.avatar
         FROM share_holdings h
         LEFT JOIN discord_users u ON u.user_id = h.holder_user_id
         WHERE h.guild_id = ? AND h.company_id = ? AND h.shares > 0
         ORDER BY h.shares DESC`,
      )
      .all(guildId, companyId) as {
      holder_type: "user" | "company";
      holder_user_id: string | null;
      holder_company_id: string | null;
      shares: number;
      avatar: string | null;
    }[];
    const issued = sqlite
      .prepare("SELECT issued FROM company_share_classes WHERE guild_id = ? AND company_id = ? AND class_name = 'common'")
      .get(guildId, companyId) as { issued: number } | undefined;
    const label = nameOf(guildId);
    const summarized = summarize(guildId, row, viewerUserId, label);
    const lookup = createMemberIdentityLookup(sqlite, guildId);
    const viewerIsCeo = row.ceo_user_id === viewerUserId;
    const memberCap = universe.getSettings(guildId).memberCap;
    const pendingOffers = viewerIsCeo
      ? (sqlite
          .prepare(
            `SELECT o.id, o.recipient_user_id, o.wage, o.expires_at, u.avatar
             FROM job_offers o
             LEFT JOIN discord_users u ON u.user_id = o.recipient_user_id
             WHERE o.guild_id = ? AND o.company_id = ? AND o.status = 'pending' AND o.expires_at > ?
             ORDER BY o.created_at, o.id`,
          )
          .all(guildId, companyId, nowIso()) as {
          id: string;
          recipient_user_id: string;
          wage: number;
          expires_at: string;
          avatar: string | null;
        }[])
      : [];
    lookup.preload([
      row.ceo_user_id,
      row.founder_user_id,
      ...members.map((member) => member.user_id),
      ...pendingOffers.map((offer) => offer.recipient_user_id),
      ...holdings.filter((holding) => holding.holder_type === "user").map((holding) => holding.holder_user_id),
    ]);
    const ceoIdentity = row.ceo_user_id ? lookup.get(row.ceo_user_id) : null;
    return {
      ...summarized,
      corporateEfficiency: corporateEfficiency(memberCap, summarized.memberCount),
      founderUserId: row.founder_user_id,
      founderName: label(row.founder_user_id),
      ceoUsername: ceoIdentity?.username ?? null,
      ceoAvatar: ceoIdentity?.avatar ?? null,
      ceoGuildAvatar: ceoIdentity?.guildAvatar ?? null,
      issuedShares: issued?.issued ?? 0,
      members: members.map((member) => {
        const identity = lookup.get(member.user_id);
        return {
          userId: member.user_id,
          name: identity.name,
          joinedAt: member.joined_at,
          avatar: identity.avatar,
          username: identity.username,
          guildAvatar: identity.guildAvatar,
          wage: viewerIsCeo ? member.wage : null,
        };
      }),
      pendingOffers: pendingOffers.map((offer) => {
        const identity = lookup.get(offer.recipient_user_id);
        return {
          id: offer.id,
          recipientUserId: offer.recipient_user_id,
          name: identity.name,
          avatar: identity.avatar,
          username: identity.username,
          guildAvatar: identity.guildAvatar,
          wage: offer.wage,
          expiresAt: offer.expires_at,
        };
      }),
      succession: publicSuccession(guildId, companyId),
      holdings: holdings.map((holding) => {
        if (holding.holder_type !== "user") {
          return {
            holderType: holding.holder_type,
            holderId: holding.holder_company_id ?? "",
            holderName: companyName(guildId, holding.holder_company_id ?? ""),
            avatar: null,
            username: null,
            guildAvatar: null,
            shares: holding.shares,
          };
        }
        const identity = lookup.get(holding.holder_user_id ?? "");
        return {
          holderType: holding.holder_type,
          holderId: holding.holder_user_id ?? "",
          holderName: identity.name,
          avatar: identity.avatar,
          username: identity.username,
          guildAvatar: identity.guildAvatar,
          shares: holding.shares,
        };
      }),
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
    const label = nameOf(guildId);
    return {
      companyId: company.id,
      name: company.name,
      page: safePage,
      pageCount: Math.max(1, Math.ceil(total / size)),
      members: rows.map((row) => ({ userId: row.user_id, name: label(row.user_id), joinedAt: row.joined_at })),
    };
  }

  function summarize(
    guildId: string,
    row: { id: string; name: string; ceo_user_id: string | null; founder_user_id: string; listing_status?: string },
    viewerUserId: string,
    label: (userId: string) => string,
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
    const identity = identityOf(guildId, row.id);
    return {
      id: row.id,
      name: row.name,
      ceoUserId: row.ceo_user_id,
      ceoName: row.ceo_user_id ? label(row.ceo_user_id) : "Vacant",
      treasury: treasury?.balance ?? 0,
      memberCount,
      joined,
      isCeo: row.ceo_user_id !== null && row.ceo_user_id === viewerUserId,
      founderShares: founderShares?.shares ?? 0,
      intro: identity.intro,
      logoVersion: identity.logoVersion,
      threadUrl: identity.threadUrl,
      publicationState: identity.publicationState,
      publicationError: identity.publicationError,
      listingStatus: row.listing_status === "public" ? "public" : "private",
    };
  }

  function companyName(guildId: string, companyId: string): string {
    const row = sqlite.prepare("SELECT name FROM companies WHERE guild_id = ? AND id = ?").get(guildId, companyId) as
      | { name: string }
      | undefined;
    return row?.name ?? "Corporation";
  }

  function identityOf(guildId: string, companyId: string) {
    const profile = sqlite
      .prepare("SELECT intro, logo_id FROM corporation_profiles WHERE guild_id = ? AND company_id = ?")
      .get(guildId, companyId) as { intro: string; logo_id: string | null } | undefined;
    const publication = sqlite
      .prepare("SELECT state, thread_id, error_message FROM corporation_publications WHERE guild_id = ? AND company_id = ?")
      .get(guildId, companyId) as { state: string; thread_id: string | null; error_message: string | null } | undefined;
    return {
      intro: profile?.intro ?? "",
      logoVersion: profile?.logo_id ?? null,
      threadUrl: threadUrl(guildId, publication?.thread_id ?? null),
      publicationState: publication?.state ?? null,
      publicationError: publication?.error_message ?? null,
    };
  }

  function walletOrZero(guildId: string, userId: string): number {
    const row = sqlite.prepare("SELECT balance FROM accounts WHERE guild_id = ? AND id = ?").get(guildId, walletId(userId)) as
      | { balance: number }
      | undefined;
    return row?.balance ?? 0;
  }

  function buildPreview(
    guildId: string,
    userId: string,
    name: string,
    fee: number,
    deposit: number,
    forumChannelId: string | null,
    settings: { currencyName: string; currencySymbol: string },
  ): FoundingPreview {
    const total = fee + deposit;
    const balance = walletOrZero(guildId, userId);
    return {
      name,
      fee,
      deposit,
      total,
      balance,
      balanceAfter: balance - total,
      shortfall: balance >= total ? 0 : total - balance,
      forumChannelId,
      quoteHash: payloadHash({
        op: "corporation.quote",
        guildId,
        name: normalizeCompanyName(name),
        fee,
        deposit,
        forumChannelId,
      }),
      currencySymbol: settings.currencySymbol,
      currencyName: settings.currencyName,
      foundingShares: FOUNDING_SHARES,
    };
  }

  function quote(input: { guildId: string; userId: string; name: string; deposit?: number }): FoundingPreview {
    const display = assertCompanyName(input.name);
    const settings = universe.getSettings(input.guildId);
    const deposit = input.deposit ?? settings.minStartingCapital;
    assertOpeningDeposit(deposit, settings.minStartingCapital);
    if (!Number.isSafeInteger(settings.filingFee + deposit)) {
      throw new AppError("INVALID", "That filing fee and deposit are too large together.", 422);
    }
    return buildPreview(input.guildId, input.userId, display, settings.filingFee, deposit, settings.forumChannelId, settings);
  }

  function storeLogo(guildId: string, logo: { bytes: Buffer; contentType: string; width: number; height: number }, companyId: string | null): string {
    const id = newId("l");
    sqlite
      .prepare(
        `INSERT INTO corporation_logos (guild_id, id, company_id, bytes, content_type, width, height, sha256, size, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        guildId,
        id,
        companyId,
        logo.bytes,
        logo.contentType,
        logo.width,
        logo.height,
        createHash("sha256").update(logo.bytes).digest("hex"),
        logo.bytes.length,
        nowIso(),
      );
    return id;
  }

  async function openDraft(input: { guildId: string; founder: Person; name: string; intro?: string; deposit?: number; logo?: Buffer | null }) {
    if (input.founder.isBot) throw new AppError("INVALID", "Bots cannot found a corporation.", 422);
    const display = assertCompanyName(input.name);
    const intro = assertIntro(input.intro ?? "");
    const logo = input.logo && input.logo.length > 0 ? await validateLogo(input.logo) : null;
    return withImmediate(sqlite, () => {
      universe.ensureUniverseUnlocked(input.guildId);
      const settings = universe.getSettingsUnlocked(input.guildId);
      if (!settings.companiesEnabled) throw new AppError("FORBIDDEN", "Corporations are turned off in this server.", 403);
      assertCorporationRoom(input.guildId, settings.corporationCap);
      const deposit = input.deposit ?? settings.minStartingCapital;
      const preview = buildPreview(
        input.guildId,
        input.founder.userId,
        display,
        settings.filingFee,
        (() => {
          assertOpeningDeposit(deposit, settings.minStartingCapital);
          if (!Number.isSafeInteger(settings.filingFee + deposit)) {
            throw new AppError("INVALID", "That filing fee and deposit are too large together.", 422);
          }
          return deposit;
        })(),
        settings.forumChannelId,
        settings,
      );
      const previous = sqlite
        .prepare("SELECT id, logo_id FROM incorporation_drafts WHERE guild_id = ? AND user_id = ? AND status = 'open'")
        .all(input.guildId, input.founder.userId) as { id: string; logo_id: string | null }[];
      sqlite
        .prepare("UPDATE incorporation_drafts SET status = 'cancelled' WHERE guild_id = ? AND user_id = ? AND status = 'open'")
        .run(input.guildId, input.founder.userId);
      for (const draft of previous) {
        if (draft.logo_id) {
          sqlite.prepare("DELETE FROM corporation_logos WHERE guild_id = ? AND id = ? AND company_id IS NULL").run(input.guildId, draft.logo_id);
        }
      }
      const logoId = logo ? storeLogo(input.guildId, logo, null) : null;
      const draftId = newId("d");
      const timestamp = nowIso();
      const expiresAt = new Date(Date.now() + DRAFT_TTL_MS).toISOString();
      sqlite
        .prepare(
          `INSERT INTO incorporation_drafts (
            guild_id, id, user_id, username, global_name, name, intro, deposit, logo_id, quote_hash, status, created_at, expires_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
        )
        .run(
          input.guildId,
          draftId,
          input.founder.userId,
          input.founder.username,
          input.founder.globalName ?? null,
          display,
          intro,
          preview.deposit,
          logoId,
          preview.quoteHash,
          timestamp,
          expiresAt,
        );
      return { draftId, expiresAt, preview };
    });
  }

  function cancelDraft(input: { guildId: string; userId: string; draftId: string }) {
    return withImmediate(sqlite, () => {
      const draft = loadDraft(input.guildId, input.draftId);
      if (draft.user_id !== input.userId) throw new AppError("FORBIDDEN", "That confirmation belongs to someone else.", 403);
      if (draft.status === "confirmed") throw new AppError("CONFLICT", "That corporation is already incorporated.", 409);
      if (draft.status !== "cancelled") {
        sqlite.prepare("UPDATE incorporation_drafts SET status = 'cancelled' WHERE guild_id = ? AND id = ?").run(input.guildId, input.draftId);
        if (draft.logo_id) {
          sqlite.prepare("DELETE FROM corporation_logos WHERE guild_id = ? AND id = ? AND company_id IS NULL").run(input.guildId, draft.logo_id);
        }
      }
      return { cancelled: true };
    });
  }

  function confirmDraft(input: { guildId: string; userId: string; draftId: string; quoteHash: string }): CompanyCreated {
    const outcome = withImmediate(sqlite, () => {
      const draft = loadDraft(input.guildId, input.draftId);
      if (draft.user_id !== input.userId) throw new AppError("FORBIDDEN", "That confirmation belongs to someone else.", 403);
      const hash = payloadHash({ op: "company.create", guildId: input.guildId, userId: draft.user_id, draftId: draft.id });
      const replay = readReceiptReplay(sqlite, input.guildId, `incorporate:${draft.id}`, hash);
      if (replay) return { kind: "created" as const, created: replay as CompanyCreated };
      if (draft.status === "cancelled") throw new AppError("CONFLICT", "Incorporation was cancelled. Nothing was charged.", 409);
      if (Date.parse(draft.expires_at) <= Date.now()) {
        throw new AppError("CONFLICT", "That preview expired. Nothing was charged.", 409);
      }
      universe.ensureUniverseUnlocked(input.guildId);
      const settings = universe.getSettingsUnlocked(input.guildId);
      if (!settings.companiesEnabled) throw new AppError("FORBIDDEN", "Corporations are turned off in this server.", 403);
      let deposit = draft.deposit;
      if (deposit < settings.minStartingCapital) deposit = settings.minStartingCapital;
      const preview = buildPreview(input.guildId, draft.user_id, draft.name, settings.filingFee, deposit, settings.forumChannelId, settings);
      if (preview.quoteHash !== input.quoteHash) {
        sqlite
          .prepare("UPDATE incorporation_drafts SET deposit = ?, quote_hash = ? WHERE guild_id = ? AND id = ?")
          .run(deposit, preview.quoteHash, input.guildId, draft.id);
        return { kind: "requote" as const, preview };
      }
      const created = create({
        guildId: input.guildId,
        founder: { userId: draft.user_id, username: draft.username, globalName: draft.global_name },
        name: draft.name,
        intro: draft.intro,
        deposit: draft.deposit,
        logoId: draft.logo_id,
        draftId: draft.id,
        idempotencyKey: `incorporate:${draft.id}`,
        expectedQuote: { fee: settings.filingFee, deposit: draft.deposit, forumChannelId: settings.forumChannelId },
      });
      sqlite.prepare("UPDATE incorporation_drafts SET status = 'confirmed' WHERE guild_id = ? AND id = ?").run(input.guildId, draft.id);
      return { kind: "created" as const, created };
    });
    if (outcome.kind === "requote") throw new QuoteChangedError(outcome.preview);
    return outcome.created;
  }

  function loadDraft(guildId: string, draftId: string) {
    const draft = sqlite.prepare("SELECT * FROM incorporation_drafts WHERE guild_id = ? AND id = ?").get(guildId, draftId) as
      | {
          id: string;
          user_id: string;
          username: string;
          global_name: string | null;
          name: string;
          intro: string;
          deposit: number;
          logo_id: string | null;
          quote_hash: string;
          status: string;
          expires_at: string;
        }
      | undefined;
    if (!draft) throw new AppError("NOT_FOUND", "That preview expired. Nothing was charged.", 404);
    return draft;
  }

  async function updateProfile(input: {
    guildId: string;
    actorUserId: string;
    company: string;
    intro?: string;
    logo?: Buffer | null;
    removeLogo?: boolean;
  }) {
    const removeLogo = input.removeLogo === true;
    const suppliedLogo = input.logo && input.logo.length > 0 ? input.logo : null;
    if (removeLogo && suppliedLogo) throw new AppError("INVALID", "Upload a new logo or remove the current one.", 422);
    const logo = suppliedLogo ? await validateLogo(suppliedLogo) : null;
    const intro = input.intro === undefined ? undefined : assertIntro(input.intro);
    if (intro === undefined && !logo && !removeLogo) throw new AppError("INVALID", "Change the introduction or the logo.", 422);
    return withImmediate(sqlite, () => {
      const company = resolve(input.guildId, input.company);
      assertCeo(company, input.actorUserId);
      const timestamp = nowIso();
      const logoId = logo ? storeLogo(input.guildId, logo, company.id) : null;
      const existing = sqlite
        .prepare("SELECT revision FROM corporation_profiles WHERE guild_id = ? AND company_id = ?")
        .get(input.guildId, company.id) as { revision: number } | undefined;
      if (!existing) {
        sqlite
          .prepare(
            `INSERT INTO corporation_profiles (guild_id, company_id, intro, logo_id, revision, updated_by, updated_at)
             VALUES (?, ?, ?, ?, 1, ?, ?)`,
          )
          .run(input.guildId, company.id, intro ?? "", logoId, input.actorUserId, timestamp);
      } else if (logoId) {
        sqlite
          .prepare(
            `UPDATE corporation_profiles
             SET intro = COALESCE(?, intro), logo_id = ?, revision = revision + 1, updated_by = ?, updated_at = ?
             WHERE guild_id = ? AND company_id = ?`,
          )
          .run(intro ?? null, logoId, input.actorUserId, timestamp, input.guildId, company.id);
      } else if (removeLogo) {
        sqlite
          .prepare(
            `UPDATE corporation_profiles
             SET intro = COALESCE(?, intro), logo_id = NULL, revision = revision + 1, updated_by = ?, updated_at = ?
             WHERE guild_id = ? AND company_id = ?`,
          )
          .run(intro ?? null, input.actorUserId, timestamp, input.guildId, company.id);
      } else {
        sqlite
          .prepare(
            `UPDATE corporation_profiles
             SET intro = ?, revision = revision + 1, updated_by = ?, updated_at = ?
             WHERE guild_id = ? AND company_id = ?`,
          )
          .run(intro ?? "", input.actorUserId, timestamp, input.guildId, company.id);
      }
      enqueueProfile(input.guildId, company.id, timestamp);
      return { companyId: company.id, name: company.name, revision: (existing?.revision ?? 0) + 1 };
    });
  }

  function setWage(input: { guildId: string; actorUserId: string; companyId: string; userId: string; wage: number }) {
    if (!Number.isSafeInteger(input.wage) || input.wage < 0 || input.wage > MAX_MONEY) {
      throw new AppError("INVALID", "A wage must be a whole amount.", 422);
    }
    return withImmediate(sqlite, () => {
      const company = sqlite.prepare("SELECT * FROM companies WHERE guild_id = ? AND id = ?").get(input.guildId, input.companyId) as
        | CompanyRow
        | undefined;
      if (!company || company.status !== "active") throw new AppError("NOT_FOUND", "That corporation is not in this server.", 404);
      assertCeo(company, input.actorUserId);
      const membership = sqlite
        .prepare(
          `SELECT id, wage FROM company_memberships
           WHERE guild_id = ? AND company_id = ? AND user_id = ? AND status = 'active'`,
        )
        .get(input.guildId, company.id, input.userId) as { id: string; wage: number } | undefined;
      if (!membership) throw new AppError("NOT_FOUND", "That member is not in this corporation.", 404);
      const previous = membership.wage;
      const updated = sqlite
        .prepare(
          `UPDATE company_memberships SET wage = ?
           WHERE guild_id = ? AND id = ? AND status = 'active'`,
        )
        .run(input.wage, input.guildId, membership.id);
      if (updated.changes !== 1) throw new AppError("NOT_FOUND", "That member is not in this corporation.", 404);
      if (previous !== input.wage && input.userId !== input.actorUserId) {
        notifyWageChange({
          guildId: input.guildId,
          companyId: company.id,
          companyName: company.name,
          membershipId: membership.id,
          userId: input.userId,
          previous,
          next: input.wage,
        });
      }
      return { companyId: company.id, userId: input.userId, wage: input.wage };
    });
  }

  function notifyWageChange(input: {
    guildId: string;
    companyId: string;
    companyName: string;
    membershipId: string;
    userId: string;
    previous: number;
    next: number;
  }): void {
    const settings = universe.getSettingsUnlocked(input.guildId);
    const unit = moneyUnitFor(settings.currencyName, settings.currencySymbol);
    const money = (amount: number) => formatMoney(amount, unit, settings.currencySymbol);
    const previousLabel = money(input.previous);
    const nextLabel = money(input.next);
    const change = describeWageChange(input.previous, input.next, money);
    const changeClause = change ? ` (${change.label})` : "";
    const timestamp = nowIso();
    notices.create({
      guildId: input.guildId,
      recipientUserId: input.userId,
      kind: "wage_changed",
      interactive: false,
      title: "Wage changed",
      summary: `Your daily wage at ${input.companyName} changed from ${previousLabel} to ${nextLabel}${changeClause}.`,
      icon: "info",
      subjectType: "company_membership",
      subjectId: input.membershipId,
      dedupeKey: `wage_changed:${input.membershipId}:${timestamp}:${input.previous}:${input.next}`,
      createdAt: timestamp,
      payload: {
        source: input.companyName,
        body: `The chief executive changed your daily wage at ${input.companyName}.`,
        details: [
          { label: "Corporation", type: "text", value: input.companyName, companyId: input.companyId },
          { label: "Previous daily wage", type: "money", value: String(input.previous) },
          { label: "New daily wage", type: "money", value: String(input.next) },
          ...(change ? [{ label: "Change", type: "text" as const, value: change.label }] : []),
        ],
      },
    });
  }

  function fire(input: { guildId: string; actorUserId: string; companyId: string; userId: string }) {
    return withImmediate(sqlite, () => {
      const company = sqlite.prepare("SELECT * FROM companies WHERE guild_id = ? AND id = ?").get(input.guildId, input.companyId) as
        | CompanyRow
        | undefined;
      if (!company || company.status !== "active") throw new AppError("NOT_FOUND", "That corporation is not in this server.", 404);
      assertCeo(company, input.actorUserId);
      if (company.ceo_user_id === input.userId) {
        throw new AppError("CONFLICT", "The chief executive cannot be fired. Resign first.", 409);
      }
      const active = sqlite
        .prepare(
          "SELECT id FROM company_memberships WHERE guild_id = ? AND company_id = ? AND user_id = ? AND status = 'active'",
        )
        .get(input.guildId, company.id, input.userId) as { id: string } | undefined;
      if (!active) throw new AppError("NOT_FOUND", "That member is not in this corporation.", 404);
      const timestamp = nowIso();
      const updated = sqlite
        .prepare("UPDATE company_memberships SET status = 'left', left_at = ? WHERE guild_id = ? AND id = ? AND status = 'active'")
        .run(timestamp, input.guildId, active.id);
      if (updated.changes !== 1) throw new AppError("NOT_FOUND", "That member is not in this corporation.", 404);
      notices.create({
        guildId: input.guildId,
        recipientUserId: input.userId,
        kind: "membership_ended",
        interactive: false,
        title: "You were fired",
        summary: `You no longer work at ${company.name}.`,
        icon: "info",
        subjectType: "company_membership",
        subjectId: active.id,
        dedupeKey: `membership_fired:${active.id}`,
        createdAt: timestamp,
        payload: {
          source: company.name,
          body: `The chief executive removed you from ${company.name}.`,
          details: [
            { label: "Corporation", type: "text", value: company.name, companyId: company.id },
            { label: "Removed by", type: "user", value: input.actorUserId },
          ],
        },
      });
      return { companyId: company.id, userId: input.userId, name: company.name };
    });
  }

  function assertCeo(company: CompanyRow, userId: string): void {
    if (!company.ceo_user_id) throw new AppError("FORBIDDEN", "This corporation currently has no CEO.", 403);
    if (company.ceo_user_id !== userId) {
      throw new AppError("FORBIDDEN", "Only the chief executive can change this corporation.", 403);
    }
  }

  function noteLeadershipChange(guildId: string, companyId: string, timestamp: string): void {
    sqlite.prepare("UPDATE corporation_profiles SET revision = revision + 1 WHERE guild_id = ? AND company_id = ?").run(guildId, companyId);
    enqueueProfile(guildId, companyId, timestamp);
  }

  function publicSuccession(guildId: string, companyId: string): { inProgress: boolean; publicOutcome: string | null } {
    const active = sqlite
      .prepare("SELECT 1 AS ok FROM succession_processes WHERE guild_id = ? AND company_id = ? AND status = 'active' LIMIT 1")
      .get(guildId, companyId);
    const last = sqlite
      .prepare(
        `SELECT public_outcome FROM succession_processes
         WHERE guild_id = ? AND company_id = ? AND status = 'closed'
         ORDER BY ended_at DESC, id DESC LIMIT 1`,
      )
      .get(guildId, companyId) as { public_outcome: string | null } | undefined;
    return { inProgress: Boolean(active), publicOutcome: last?.public_outcome ?? null };
  }

  function enqueueProfile(guildId: string, companyId: string, timestamp: string): void {
    const publication = sqlite
      .prepare("SELECT state, thread_id FROM corporation_publications WHERE guild_id = ? AND company_id = ?")
      .get(guildId, companyId) as { state: string; thread_id: string | null } | undefined;
    if (!publication || publication.state === "repair_required" || publication.state === "not_published") return;
    if (publication.state === "published") {
      sqlite
        .prepare(
          `UPDATE corporation_publications
           SET state = 'pending', error_code = NULL, error_message = NULL, next_attempt_at = NULL, updated_at = ?
           WHERE guild_id = ? AND company_id = ?`,
        )
        .run(timestamp, guildId, companyId);
    }
  }

  function requestPublish(input: { guildId: string; actorUserId: string; company: string; asAdmin: boolean }) {
    return withImmediate(sqlite, () => {
      const company = resolve(input.guildId, input.company);
      if (!input.asAdmin) assertCeo(company, input.actorUserId);
      const settings = universe.getSettingsUnlocked(input.guildId);
      if (!settings.forumChannelId) throw new AppError("INVALID", "Set a forum before publishing this corporation.", 422);
      const timestamp = nowIso();
      const existing = sqlite
        .prepare("SELECT state, thread_id, forum_channel_id FROM corporation_publications WHERE guild_id = ? AND company_id = ?")
        .get(input.guildId, company.id) as { state: string; thread_id: string | null; forum_channel_id: string | null } | undefined;
      if (!existing) {
        sqlite
          .prepare(
            `INSERT INTO corporation_publications (
              guild_id, company_id, forum_channel_id, state, published_revision, attempts, updated_at
            ) VALUES (?, ?, ?, 'pending', 0, 0, ?)`,
          )
          .run(input.guildId, company.id, settings.forumChannelId, timestamp);
        return { companyId: company.id, name: company.name, state: "pending" as const };
      }
      const forum = existing.thread_id ? existing.forum_channel_id : settings.forumChannelId;
      const state = !existing.thread_id && (existing.state === "publishing" || existing.state === "reconciling") ? "reconciling" : "pending";
      sqlite
        .prepare(
          `UPDATE corporation_publications
           SET forum_channel_id = ?, state = ?, error_code = NULL, error_message = NULL,
               lease_owner = NULL, lease_expires_at = NULL, next_attempt_at = NULL, updated_at = ?
           WHERE guild_id = ? AND company_id = ?`,
        )
        .run(forum, state, timestamp, input.guildId, company.id);
      return { companyId: company.id, name: company.name, state };
    });
  }

  function linkPublication(input: { guildId: string; companyId: string; threadId: string; messageId: string; forumChannelId: string }) {
    return withImmediate(sqlite, () => {
      const company = resolve(input.guildId, input.companyId);
      const profile = sqlite
        .prepare("SELECT revision, logo_id FROM corporation_profiles WHERE guild_id = ? AND company_id = ?")
        .get(input.guildId, company.id) as { revision: number; logo_id: string | null } | undefined;
      const timestamp = nowIso();
      const revision = profile?.revision ?? 0;
      sqlite
        .prepare(
          `INSERT INTO corporation_publications (
            guild_id, company_id, forum_channel_id, state, thread_id, starter_message_id, published_revision, published_logo_id, attempts, updated_at
          ) VALUES (?, ?, ?, 'published', ?, ?, ?, ?, 0, ?)
          ON CONFLICT(guild_id, company_id) DO UPDATE SET
            forum_channel_id = excluded.forum_channel_id,
            state = 'published',
            thread_id = excluded.thread_id,
            starter_message_id = excluded.starter_message_id,
            published_revision = excluded.published_revision,
            published_logo_id = excluded.published_logo_id,
            error_code = NULL,
            error_message = NULL,
            lease_owner = NULL,
            lease_expires_at = NULL,
            next_attempt_at = NULL,
            updated_at = excluded.updated_at`,
        )
        .run(input.guildId, company.id, input.forumChannelId, input.threadId, input.messageId, revision, profile?.logo_id ?? null, timestamp);
      return { companyId: company.id, name: company.name, state: "published" as const };
    });
  }

  function readLogo(guildId: string, companyId: string): { bytes: Buffer; contentType: string } | null {
    const row = sqlite
      .prepare(
        `SELECT l.bytes AS bytes, l.content_type AS content_type
         FROM corporation_profiles p
         JOIN corporation_logos l ON l.guild_id = p.guild_id AND l.id = p.logo_id
         WHERE p.guild_id = ? AND p.company_id = ?`,
      )
      .get(guildId, companyId) as { bytes: Buffer; content_type: string } | undefined;
    if (!row) return null;
    return { bytes: row.bytes, contentType: row.content_type };
  }

  function listPublications(guildId: string) {
    const rows = sqlite
      .prepare(
        `SELECT c.id AS company_id, c.name AS name,
                COALESCE(pub.state, 'not_published') AS state,
                pub.thread_id AS thread_id,
                pub.error_message AS error_message
         FROM companies c
         LEFT JOIN corporation_publications pub ON pub.guild_id = c.guild_id AND pub.company_id = c.id
         WHERE c.guild_id = ? AND c.status = 'active'
         ORDER BY c.name, c.id`,
      )
      .all(guildId) as { company_id: string; name: string; state: string; thread_id: string | null; error_message: string | null }[];
    return rows.map((row) => ({
      companyId: row.company_id,
      name: row.name,
      state: row.state,
      threadUrl: threadUrl(guildId, row.thread_id),
      errorMessage: row.error_message,
    }));
  }

  function suggest(input: {
    guildId: string | null | undefined;
    query: string;
    userId?: string | null;
    scope?: CorporationSuggestScope;
  }): CorporationSuggestion[] {
    const guildId = typeof input.guildId === "string" ? input.guildId.trim() : "";
    if (!guildId) return [];
    const scope = input.scope ?? "all";
    const userId = input.userId?.trim() ?? "";
    if ((scope === "member" || scope === "ceo" || scope === "employer") && !userId) return [];

    const escaped = escapeLike(normalizeCompanyName(input.query ?? ""));
    const filters = ["c.guild_id = ?", "c.status = 'active'", "c.normalized_name LIKE ? ESCAPE '\\'"];
    const params: Array<string | number> = [guildId, `%${escaped}%`];
    if (scope === "member") {
      filters.push(
        `EXISTS (
          SELECT 1 FROM company_memberships m
          WHERE m.guild_id = c.guild_id AND m.company_id = c.id AND m.user_id = ? AND m.status = 'active'
        )`,
      );
      params.push(userId);
    } else if (scope === "ceo") {
      filters.push("c.ceo_user_id = ?");
      params.push(userId);
    } else if (scope === "join" && userId) {
      filters.push(
        `NOT EXISTS (
          SELECT 1 FROM company_memberships m
          WHERE m.guild_id = c.guild_id AND m.company_id = c.id AND m.user_id = ? AND m.status = 'active'
        )`,
      );
      params.push(userId);
    } else if (scope === "employer") {
      filters.push(
        `(c.ceo_user_id = ? OR EXISTS (
          SELECT 1 FROM company_memberships m
          WHERE m.guild_id = c.guild_id AND m.company_id = c.id AND m.user_id = ? AND m.status = 'active'
        ))`,
      );
      params.push(userId, userId);
    }
    const rankCeo = scope === "employer";
    if (rankCeo) params.push(userId);
    params.push(`${escaped}%`, SUGGEST_LIMIT);
    const rows = sqlite
      .prepare(
        `SELECT c.id AS id, c.name AS name
         FROM companies c
         WHERE ${filters.join(" AND ")}
         ORDER BY ${rankCeo ? "CASE WHEN c.ceo_user_id = ? THEN 0 ELSE 1 END, " : ""}CASE WHEN c.normalized_name LIKE ? ESCAPE '\\' THEN 0 ELSE 1 END, c.name, c.id
         LIMIT ?`,
      )
      .all(...params) as { id: string; name: string }[];
    return rows.flatMap((row) => {
      const name = row.name.slice(0, SUGGEST_NAME_LIMIT);
      if (!name || !row.id || row.id.length > SUGGEST_NAME_LIMIT) return [];
      return [{ id: row.id, name }];
    });
  }

  return {
    create,
    join,
    leave,
    deposit,
    pay,
    list,
    listForViewer,
    detail,
    members,
    setWage,
    fire,
    suggest,
    resolve,
    quote,
    openDraft,
    cancelDraft,
    confirmDraft,
    updateProfile,
    requestPublish,
    noteLeadershipChange,
    linkPublication,
    readLogo,
    listPublications,
  };
}

function assertIntro(intro: string): string {
  const display = intro.trim().replace(/\s+/g, " ");
  if (display.length > 300 || hasControlCharacter(display)) {
    throw new AppError("INVALID", "The introduction must be 300 characters or fewer.", 422);
  }
  return display;
}

function assertOpeningDeposit(deposit: number, minimum: number): void {
  if (!Number.isSafeInteger(deposit) || deposit < 0) {
    throw new AppError("INVALID", "The opening deposit must be a whole amount.", 422);
  }
  if (deposit < minimum) {
    throw new AppError("INVALID", `The opening deposit must be at least ${minimum}.`, 422);
  }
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

export function treasuryId(companyId: string): string {
  return `t${companyId}`;
}

function isConstraint(error: unknown): boolean {
  return error instanceof Error && error.message.includes("UNIQUE");
}

export type CompaniesDomain = ReturnType<typeof createCompanies>;
