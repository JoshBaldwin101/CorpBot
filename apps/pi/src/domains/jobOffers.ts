import { MAX_MONEY, formatMoney, moneyUnitFor } from "@corpbot/shared";
import type { SqliteDatabase } from "../db/connection.js";
import { withImmediate } from "../db/tx.js";
import { AppError } from "../errors.js";
import { newId, nowIso, payloadHash } from "../ids.js";
import type { KindHandler } from "../notifications/kinds.js";
import type { NotificationDomain } from "../notifications/service.js";
import { readReceiptReplay, writeReceipt } from "./ledger.js";
import { requireMember } from "../governance/attestation.js";
import { displayUser, type UniverseDomain } from "./universe.js";

const OFFER_MS = 7 * 24 * 60 * 60 * 1000;

type Person = { userId: string; username: string; globalName?: string | null; isBot?: boolean };

type CompanyRow = { id: string; name: string; ceo_user_id: string; status: string };

type OfferRow = {
  id: string;
  company_id: string;
  offered_by_user_id: string;
  recipient_user_id: string;
  wage: number;
  status: string;
  expires_at: string;
  notification_id: string;
};

export type JobOfferSent = {
  offerId: string;
  notificationId: string;
  companyId: string;
  name: string;
  wage: number;
  expiresAt: string;
};

export function createJobOffers(sqlite: SqliteDatabase, universe: UniverseDomain, notifications: NotificationDomain) {
  function resolveCompany(guildId: string, nameOrId: string): CompanyRow {
    const trimmed = nameOrId.trim().replace(/\s+/g, " ");
    const byId = sqlite
      .prepare("SELECT id, name, ceo_user_id, status FROM companies WHERE guild_id = ? AND id = ?")
      .get(guildId, trimmed) as CompanyRow | undefined;
    if (byId) return byId;
    const byName = sqlite
      .prepare("SELECT id, name, ceo_user_id, status FROM companies WHERE guild_id = ? AND normalized_name = ?")
      .get(guildId, trimmed.toLowerCase()) as CompanyRow | undefined;
    if (!byName) throw new AppError("NOT_FOUND", "That corporation is not in this server.", 404);
    return byName;
  }

  function activeMember(guildId: string, companyId: string, userId: string): boolean {
    const row = sqlite
      .prepare("SELECT id FROM company_memberships WHERE guild_id = ? AND company_id = ? AND user_id = ? AND status = 'active'")
      .get(guildId, companyId, userId) as { id: string } | undefined;
    return Boolean(row);
  }

  function assertRoom(guildId: string, companyId: string): void {
    const cap = universe.getSettings(guildId).memberCap;
    const row = sqlite
      .prepare("SELECT COUNT(*) AS count FROM company_memberships WHERE guild_id = ? AND company_id = ? AND status = 'active'")
      .get(guildId, companyId) as { count: number };
    if (row.count < cap) return;
    throw new AppError(
      "CONFLICT",
      `This corporation has ${row.count} members. The limit is ${cap}, so someone new can join once the total is under ${cap}.`,
      409,
    );
  }

  function loadOffer(guildId: string, offerId: string | null): OfferRow | undefined {
    if (!offerId) return undefined;
    return sqlite.prepare("SELECT * FROM job_offers WHERE guild_id = ? AND id = ?").get(guildId, offerId) as OfferRow | undefined;
  }

  function companyName(guildId: string, companyId: string): string {
    const row = sqlite.prepare("SELECT name FROM companies WHERE guild_id = ? AND id = ?").get(guildId, companyId) as { name: string } | undefined;
    return row?.name ?? "that corporation";
  }

  function assertWage(wage: number): void {
    if (!Number.isSafeInteger(wage) || wage < 0 || wage > MAX_MONEY) {
      throw new AppError("INVALID", "A wage must be a whole amount.", 422);
    }
  }

  function notifySender(input: { guildId: string; offer: OfferRow; outcome: "accepted" | "declined" | "expired"; now: string }): void {
    const name = companyName(input.guildId, input.offer.company_id);
    const recipient = displayUser(sqlite, input.offer.recipient_user_id, { guildId: input.guildId });
    const copy = outcomeCopy(input.outcome, recipient, name);
    notifications.create({
      guildId: input.guildId,
      recipientUserId: input.offer.offered_by_user_id,
      kind: "job_offer_outcome",
      interactive: false,
      title: copy.title,
      summary: copy.summary,
      icon: "info",
      subjectType: "job_offer",
      subjectId: input.offer.id,
      dedupeKey: `job_offer_outcome:${input.offer.id}`,
      payload: {
        source: name,
        body: copy.body,
        details: [
          { label: "Corporation", type: "text", value: name, companyId: input.offer.company_id },
          { label: "Recipient", type: "user", value: input.offer.recipient_user_id },
          { label: "Daily wage", type: "money", value: String(input.offer.wage) },
          { label: "Outcome", type: "text", value: copy.outcomeText },
        ],
      },
      createdAt: input.now,
    });
  }

  function send(input: { guildId: string; actor: Person; company: string; recipient: Person; wage: number; idempotencyKey: string; now?: Date }): JobOfferSent {
    if (input.actor.isBot) throw new AppError("INVALID", "Bots cannot offer a job.", 422);
    if (input.recipient.isBot) throw new AppError("INVALID", "Bots cannot take a job.", 422);
    assertWage(input.wage);
    const companyKey = input.company.trim();
    if (!companyKey) throw new AppError("INVALID", "Name the corporation.", 422);
    const hash = payloadHash({
      op: "job_offer.send",
      guildId: input.guildId,
      userId: input.actor.userId,
      company: companyKey,
      recipientId: input.recipient.userId,
      wage: input.wage,
    });
    return withImmediate(sqlite, () => {
      const replay = readReceiptReplay(sqlite, input.guildId, input.idempotencyKey, hash);
      if (replay) return replay as JobOfferSent;
      universe.ensureUniverseUnlocked(input.guildId);
      universe.ensurePersonUnlocked(input.guildId, input.actor.userId, input.actor.username, input.actor.globalName);
      universe.ensurePersonUnlocked(input.guildId, input.recipient.userId, input.recipient.username, input.recipient.globalName);
      const settings = universe.getSettingsUnlocked(input.guildId);
      if (!settings.companiesEnabled) throw new AppError("FORBIDDEN", "Corporations are turned off in this server.", 403);
      const company = resolveCompany(input.guildId, companyKey);
      if (company.status !== "active") throw new AppError("CONFLICT", "That corporation is no longer active.", 409);
      if (company.ceo_user_id !== input.actor.userId) {
        throw new AppError("FORBIDDEN", "Only the chief executive can change this corporation.", 403);
      }
      if (input.recipient.userId === company.ceo_user_id) {
        throw new AppError("CONFLICT", "The chief executive already runs that corporation.", 409);
      }
      if (activeMember(input.guildId, company.id, input.recipient.userId)) {
        throw new AppError("CONFLICT", "They already work at that corporation.", 409);
      }
      const pending = sqlite
        .prepare(
          "SELECT id FROM job_offers WHERE guild_id = ? AND company_id = ? AND recipient_user_id = ? AND status = 'pending'",
        )
        .get(input.guildId, company.id, input.recipient.userId) as { id: string } | undefined;
      if (pending) throw new AppError("CONFLICT", "They already have an open offer from that corporation.", 409);
      assertRoom(input.guildId, company.id);
      const timestamp = nowIso(input.now);
      const expiresAt = new Date(Date.parse(timestamp) + OFFER_MS).toISOString();
      const offerId = newId("o");
      const unit = moneyUnitFor(settings.currencyName, settings.currencySymbol);
      const wageLabel = formatMoney(input.wage, unit, settings.currencySymbol);
      const notification = notifications.create({
        guildId: input.guildId,
        recipientUserId: input.recipient.userId,
        kind: "job_offer",
        interactive: true,
        title: "Job Offer",
        summary: `Job offer from ${company.name}: ${wageLabel} per day.`,
        icon: "briefcase",
        subjectType: "job_offer",
        subjectId: offerId,
        dedupeKey: `job_offer:${offerId}`,
        expiresAt,
        createdAt: timestamp,
        payload: {
          source: company.name,
          body: `You have received a job offer from ${company.name}.`,
          details: [
            { label: "Corporation", type: "text", value: company.name, companyId: company.id },
            { label: "Offered by", type: "user", value: input.actor.userId },
            { label: "Daily wage", type: "money", value: String(input.wage) },
            { label: "Expires", type: "datetime", value: expiresAt },
          ],
        },
      });
      try {
        sqlite
          .prepare(
            `INSERT INTO job_offers (
              guild_id, id, company_id, offered_by_user_id, recipient_user_id, wage, status,
              created_at, expires_at, resolved_at, resulting_membership_id, notification_id
            ) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, NULL, NULL, ?)`,
          )
          .run(input.guildId, offerId, company.id, input.actor.userId, input.recipient.userId, input.wage, timestamp, expiresAt, notification.id);
      } catch (error) {
        if (isConstraint(error)) throw new AppError("CONFLICT", "They already have an open offer from that corporation.", 409);
        throw error;
      }
      const result: JobOfferSent = {
        offerId,
        notificationId: notification.id,
        companyId: company.id,
        name: company.name,
        wage: input.wage,
        expiresAt,
      };
      writeReceipt(sqlite, input.guildId, input.idempotencyKey, hash, result);
      return result;
    });
  }

  const kind: KindHandler = {
    actions(resolution) {
      if (resolution) return [];
      return [
        { id: "accept", label: "Accept", style: "accept" },
        { id: "decline", label: "Decline", style: "decline" },
      ];
    },
    outcomeLabel(resolution) {
      if (resolution === "accepted") return "Accepted";
      if (resolution === "declined") return "Declined";
      if (resolution === "expired") return "Expired";
      if (resolution === "rescinded") return "Rescinded";
      return resolution;
    },
    apply(ctx) {
      if (ctx.action !== "accept" && ctx.action !== "decline") {
        throw new AppError("INVALID", "That response is not available.", 422);
      }
      const offer = loadOffer(ctx.guildId, ctx.subjectId);
      if (!offer || offer.recipient_user_id !== ctx.recipientUserId) {
        throw new AppError("NOT_FOUND", "That offer is not in this server.", 404);
      }
      if (offer.status !== "pending") throw new AppError("CONFLICT", "That offer is no longer open.", 409);
      if (offer.expires_at <= ctx.now) throw new AppError("CONFLICT", "That offer has expired.", 409);
      if (ctx.action === "decline") {
        sqlite
          .prepare("UPDATE job_offers SET status = 'declined', resolved_at = ? WHERE guild_id = ? AND id = ? AND status = 'pending'")
          .run(ctx.now, ctx.guildId, offer.id);
        notifySender({ guildId: ctx.guildId, offer, outcome: "declined", now: ctx.now });
        return { resolution: "declined" };
      }
      requireMember(ctx.attestation, { guildId: ctx.guildId, userId: ctx.recipientUserId, purpose: "job_recipient", now: ctx.now });
      const company = sqlite
        .prepare("SELECT id, status FROM companies WHERE guild_id = ? AND id = ?")
        .get(ctx.guildId, offer.company_id) as { id: string; status: string } | undefined;
      if (!company || company.status !== "active") throw new AppError("CONFLICT", "That corporation is no longer active.", 409);
      if (activeMember(ctx.guildId, offer.company_id, offer.recipient_user_id)) {
        throw new AppError("CONFLICT", "You already work at that corporation.", 409);
      }
      assertRoom(ctx.guildId, offer.company_id);
      const membershipId = newId("m");
      try {
        sqlite
          .prepare(
            `INSERT INTO company_memberships (guild_id, id, company_id, user_id, status, joined_at, left_at, wage)
             VALUES (?, ?, ?, ?, 'active', ?, NULL, ?)`,
          )
          .run(ctx.guildId, membershipId, offer.company_id, offer.recipient_user_id, ctx.now, offer.wage);
      } catch (error) {
        if (isConstraint(error)) throw new AppError("CONFLICT", "You already work at that corporation.", 409);
        throw error;
      }
      const updated = sqlite
        .prepare(
          `UPDATE job_offers
           SET status = 'accepted', resolved_at = ?, resulting_membership_id = ?
           WHERE guild_id = ? AND id = ? AND status = 'pending'`,
        )
        .run(ctx.now, membershipId, ctx.guildId, offer.id);
      if (updated.changes !== 1) throw new AppError("CONFLICT", "That offer is no longer open.", 409);
      notifySender({ guildId: ctx.guildId, offer, outcome: "accepted", now: ctx.now });
      return { resolution: "accepted" };
    },
    expire(ctx) {
      const offer = loadOffer(ctx.guildId, ctx.subjectId);
      if (!offer) return true;
      if (offer.status === "accepted" || offer.status === "declined" || offer.status === "rescinded") return false;
      if (offer.status === "pending") {
        sqlite
          .prepare("UPDATE job_offers SET status = 'expired', resolved_at = ? WHERE guild_id = ? AND id = ? AND status = 'pending'")
          .run(ctx.now, ctx.guildId, offer.id);
      }
      notifySender({ guildId: ctx.guildId, offer, outcome: "expired", now: ctx.now });
      return true;
    },
  };

  const outcomeKind: KindHandler = {
    actions() {
      return [];
    },
    outcomeLabel(resolution) {
      return resolution;
    },
  };

  function notifyRecipient(input: { guildId: string; offer: OfferRow; companyName: string; now: string }): void {
    const summary = `${input.companyName} has withdrawn its job offer.`;
    notifications.create({
      guildId: input.guildId,
      recipientUserId: input.offer.recipient_user_id,
      kind: "job_offer_outcome",
      interactive: false,
      title: "Job offer withdrawn",
      summary,
      icon: "info",
      subjectType: "job_offer",
      subjectId: input.offer.id,
      dedupeKey: `job_offer_rescinded:${input.offer.id}`,
      payload: {
        source: input.companyName,
        body: `${summary} No response is needed.`,
        details: [
          { label: "Corporation", type: "text", value: input.companyName, companyId: input.offer.company_id },
          { label: "Daily wage", type: "money", value: String(input.offer.wage) },
        ],
      },
      createdAt: input.now,
    });
  }

  function rescind(input: { guildId: string; actorUserId: string; companyId: string; offerId: string; now?: Date }): {
    offerId: string;
    companyId: string;
    recipientUserId: string;
  } {
    return withImmediate(sqlite, () => {
      const company = sqlite
        .prepare("SELECT id, name, ceo_user_id, status FROM companies WHERE guild_id = ? AND id = ?")
        .get(input.guildId, input.companyId) as CompanyRow | undefined;
      if (!company || company.status !== "active") throw new AppError("NOT_FOUND", "That corporation is not in this server.", 404);
      if (company.ceo_user_id !== input.actorUserId) {
        throw new AppError("FORBIDDEN", "Only the chief executive can change this corporation.", 403);
      }
      const offer = sqlite
        .prepare("SELECT * FROM job_offers WHERE guild_id = ? AND id = ? AND company_id = ?")
        .get(input.guildId, input.offerId, company.id) as OfferRow | undefined;
      if (!offer) throw new AppError("NOT_FOUND", "That offer is not in this server.", 404);
      const timestamp = nowIso(input.now);
      if (offer.status !== "pending") throw new AppError("CONFLICT", "That offer is no longer open.", 409);
      if (offer.expires_at <= timestamp) throw new AppError("CONFLICT", "That offer has expired.", 409);
      const updated = sqlite
        .prepare("UPDATE job_offers SET status = 'rescinded', resolved_at = ? WHERE guild_id = ? AND id = ? AND status = 'pending'")
        .run(timestamp, input.guildId, offer.id);
      if (updated.changes !== 1) throw new AppError("CONFLICT", "That offer is no longer open.", 409);
      const withdrawn = `${company.name} withdrew this job offer.`;
      const resolved = notifications.resolve({
        guildId: input.guildId,
        id: offer.notification_id,
        resolution: "rescinded",
        via: "web",
        summary: withdrawn,
        body: withdrawn,
        now: timestamp,
      });
      if (!resolved) throw new AppError("CONFLICT", "That offer is no longer open.", 409);
      notifyRecipient({ guildId: input.guildId, offer, companyName: company.name, now: timestamp });
      return { offerId: offer.id, companyId: company.id, recipientUserId: offer.recipient_user_id };
    });
  }

  return { send, rescind, kind, outcomeKind };
}

export type JobOfferDomain = ReturnType<typeof createJobOffers>;

function outcomeCopy(outcome: "accepted" | "declined" | "expired", recipient: string, company: string) {
  if (outcome === "accepted") {
    return {
      title: "Offer accepted",
      summary: `${recipient} accepted your offer at ${company}.`,
      body: `${recipient} accepted the job offer and now works at ${company}.`,
      outcomeText: "Accepted",
    };
  }
  if (outcome === "declined") {
    return {
      title: "Offer declined",
      summary: `${recipient} declined your offer at ${company}.`,
      body: `${recipient} declined the job offer from ${company}.`,
      outcomeText: "Declined",
    };
  }
  return {
    title: "Offer expired",
    summary: `Your offer to ${recipient} at ${company} expired.`,
    body: `The job offer to ${recipient} at ${company} expired after 7 days.`,
    outcomeText: "Expired",
  };
}

function isConstraint(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && String((error as { code: unknown }).code).includes("CONSTRAINT");
}
