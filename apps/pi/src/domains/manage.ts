import type { SqliteDatabase } from "../db/connection.js";
import { AppError } from "../errors.js";
import type { GovernanceGate } from "../governance/gate.js";
import type { UniverseDomain } from "./universe.js";

const SUGGEST_LIMIT = 25;
const SUGGEST_NAME_LIMIT = 100;

export type ManageCorporateHolding = {
  companyId: string;
  name: string;
  shares: number;
};

export type ManageCorporation = {
  companyId: string;
  name: string;
  isCeo: boolean;
  isEmployee: boolean;
  personalShares: number;
  corporateHoldings: ManageCorporateHolding[];
};

export type ManageContext = ManageCorporation & {
  intro: string;
  hasLogo: boolean;
  canLeave: boolean;
  canOfferEmployment: boolean;
  canEditProfile: boolean;
  canCreateShareOffer: boolean;
  canReviewShareOffers: boolean;
  pendingShareOffers: number;
  pendingJobOffers: number;
};

export type ManageSuggestion = {
  id: string;
  name: string;
};

type CompanyManageRow = {
  id: string;
  name: string;
  ceo_user_id: string | null;
  employed: number;
  personal_shares: number;
};

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}

function normalizeQuery(query: string): string {
  return query.trim().replace(/\s+/g, " ").toLowerCase();
}

export function relationshipLabel(context: Pick<ManageCorporation, "isCeo" | "isEmployee" | "personalShares" | "corporateHoldings">): string {
  const shares = `${context.personalShares.toLocaleString("en-US")} ${context.personalShares === 1 ? "share" : "shares"}`;
  if (context.isCeo) return `Chief Executive • ${shares}`;
  if (context.isEmployee) return `Employee • ${shares}`;
  if (context.personalShares > 0) return `Shareholder • ${shares}`;
  const holding = context.corporateHoldings[0];
  if (holding && context.corporateHoldings.length === 1) {
    const held = `${holding.shares.toLocaleString("en-US")} ${holding.shares === 1 ? "share" : "shares"}`;
    return `${holding.name} holdings • ${held}`;
  }
  if (context.corporateHoldings.length > 1) {
    const total = context.corporateHoldings.reduce((sum, item) => sum + item.shares, 0);
    return `Corporate holdings • ${total.toLocaleString("en-US")} shares`;
  }
  return "No current relationship";
}

export function createManage(sqlite: SqliteDatabase, universe: UniverseDomain, gate: GovernanceGate, clock: () => Date = () => new Date()) {
  function corporateHoldings(guildId: string, companyId: string, userId: string): ManageCorporateHolding[] {
    return sqlite
      .prepare(
        `SELECT holder.id AS company_id, holder.name AS name, h.shares AS shares
         FROM share_holdings h
         JOIN companies holder
           ON holder.guild_id = h.guild_id AND holder.id = h.holder_company_id
         WHERE h.guild_id = ? AND h.company_id = ? AND h.holder_type = 'company' AND h.shares > 0
           AND holder.status = 'active' AND holder.ceo_user_id = ?
         ORDER BY holder.name, holder.id`,
      )
      .all(guildId, companyId, userId)
      .map((row) => {
        const holding = row as { company_id: string; name: string; shares: number };
        return { companyId: holding.company_id, name: holding.name, shares: holding.shares };
      });
  }

  function toCorporation(guildId: string, userId: string, row: CompanyManageRow): ManageCorporation {
    return {
      companyId: row.id,
      name: row.name,
      isCeo: row.ceo_user_id === userId,
      isEmployee: row.employed === 1,
      personalShares: row.personal_shares,
      corporateHoldings: corporateHoldings(guildId, row.id, userId),
    };
  }

  function relevantRows(guildId: string, userId: string, query = ""): CompanyManageRow[] {
    const escaped = escapeLike(normalizeQuery(query));
    return sqlite
      .prepare(
        `SELECT c.id AS id, c.name AS name, c.ceo_user_id AS ceo_user_id,
                CASE WHEN EXISTS (
                  SELECT 1 FROM company_memberships m
                  WHERE m.guild_id = c.guild_id AND m.company_id = c.id AND m.user_id = ? AND m.status = 'active'
                ) THEN 1 ELSE 0 END AS employed,
                COALESCE((
                  SELECT h.shares FROM share_holdings h
                  WHERE h.guild_id = c.guild_id AND h.company_id = c.id AND h.holder_type = 'user' AND h.holder_user_id = ?
                ), 0) AS personal_shares
         FROM companies c
         WHERE c.guild_id = ? AND c.status = 'active' AND c.normalized_name LIKE ? ESCAPE '\\'
           AND (
             c.ceo_user_id = ?
             OR EXISTS (
               SELECT 1 FROM company_memberships m
               WHERE m.guild_id = c.guild_id AND m.company_id = c.id AND m.user_id = ? AND m.status = 'active'
             )
             OR EXISTS (
               SELECT 1 FROM share_holdings h
               WHERE h.guild_id = c.guild_id AND h.company_id = c.id AND h.holder_type = 'user'
                 AND h.holder_user_id = ? AND h.shares > 0
             )
             OR EXISTS (
               SELECT 1 FROM share_holdings h
               JOIN companies holder
                 ON holder.guild_id = h.guild_id AND holder.id = h.holder_company_id
               WHERE h.guild_id = c.guild_id AND h.company_id = c.id AND h.holder_type = 'company' AND h.shares > 0
                 AND holder.status = 'active' AND holder.ceo_user_id = ?
             )
           )
         ORDER BY CASE WHEN c.ceo_user_id = ? THEN 0 ELSE 1 END,
                  CASE WHEN c.normalized_name LIKE ? ESCAPE '\\' THEN 0 ELSE 1 END,
                  c.name, c.id`,
      )
      .all(userId, userId, guildId, `%${escaped}%`, userId, userId, userId, userId, userId, `${escaped}%`) as CompanyManageRow[];
  }

  function listRelevant(guildId: string, userId: string): ManageCorporation[] {
    const seen = new Set<string>();
    const items: ManageCorporation[] = [];
    for (const row of relevantRows(guildId, userId)) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      items.push(toCorporation(guildId, userId, row));
    }
    return items;
  }

  function suggest(input: { guildId: string | null | undefined; query: string; userId?: string | null }): ManageSuggestion[] {
    const guildId = typeof input.guildId === "string" ? input.guildId.trim() : "";
    const userId = input.userId?.trim() ?? "";
    if (!guildId || !userId) return [];
    return relevantRows(guildId, userId, input.query)
      .slice(0, SUGGEST_LIMIT)
      .flatMap((row) => {
        const name = row.name.slice(0, SUGGEST_NAME_LIMIT);
        if (!name || !row.id || row.id.length > SUGGEST_NAME_LIMIT) return [];
        return [{ id: row.id, name }];
      });
  }

  function resolveCompany(guildId: string, nameOrId: string): { id: string; name: string; ceo_user_id: string | null } {
    const trimmed = nameOrId.trim().replace(/\s+/g, " ");
    const byId = sqlite.prepare("SELECT id, name, ceo_user_id, status FROM companies WHERE guild_id = ? AND id = ?").get(guildId, trimmed) as
      | { id: string; name: string; ceo_user_id: string | null; status: string }
      | undefined;
    if (byId) {
      if (byId.status !== "active") throw new AppError("NOT_FOUND", "That corporation is not in this server.", 404);
      return byId;
    }
    const byName = sqlite
      .prepare("SELECT id, name, ceo_user_id, status FROM companies WHERE guild_id = ? AND normalized_name = ?")
      .get(guildId, trimmed.toLowerCase()) as { id: string; name: string; ceo_user_id: string | null; status: string } | undefined;
    if (!byName || byName.status !== "active") throw new AppError("NOT_FOUND", "That corporation is not in this server.", 404);
    return byName;
  }

  function pendingShareOffers(guildId: string, companyId: string, userId: string): number {
    if (!gate.canRead()) return 0;
    const row = sqlite
      .prepare(
        `SELECT COUNT(*) AS count FROM share_offers
         WHERE guild_id = ? AND company_id = ? AND seller_user_id = ? AND status = 'pending' AND expires_at > ?`,
      )
      .get(guildId, companyId, userId, clock().toISOString()) as { count: number };
    return row.count;
  }

  function pendingJobOffers(guildId: string, companyId: string): number {
    const row = sqlite
      .prepare(
        `SELECT COUNT(*) AS count FROM job_offers
         WHERE guild_id = ? AND company_id = ? AND status = 'pending' AND expires_at > ?`,
      )
      .get(guildId, companyId, clock().toISOString()) as { count: number };
    return row.count;
  }

  function context(guildId: string, userId: string, nameOrId: string): ManageContext {
    universe.getSettings(guildId);
    const company = resolveCompany(guildId, nameOrId);
    const rows = relevantRows(guildId, userId).filter((row) => row.id === company.id);
    const row = rows[0];
    if (!row) {
      throw new AppError("FORBIDDEN", "You do not have a management relationship with that corporation.", 403);
    }
    const corporation = toCorporation(guildId, userId, row);
    const profile = sqlite
      .prepare("SELECT intro, logo_id FROM corporation_profiles WHERE guild_id = ? AND company_id = ?")
      .get(guildId, company.id) as { intro: string; logo_id: string | null } | undefined;
    const pendingShares = pendingShareOffers(guildId, company.id, userId);
    const pendingJobs = corporation.isCeo ? pendingJobOffers(guildId, company.id) : 0;
    return {
      ...corporation,
      intro: profile?.intro ?? "",
      hasLogo: Boolean(profile?.logo_id),
      canLeave: corporation.isEmployee && !corporation.isCeo,
      canOfferEmployment: corporation.isCeo,
      canEditProfile: corporation.isCeo,
      canCreateShareOffer: gate.canMutate() && corporation.personalShares > 0,
      canReviewShareOffers: pendingShares > 0 && gate.canRead(),
      pendingShareOffers: pendingShares,
      pendingJobOffers: pendingJobs,
    };
  }

  return { listRelevant, suggest, context, relationshipLabel };
}

export type ManageDomain = ReturnType<typeof createManage>;
