import {
  DEFAULT_GOVERNANCE_POLICY,
  assertNonNegative,
  assertPositiveShares,
  formatMoney,
  initiationThreshold,
  moneyUnitFor,
  shareCountLabel,
  winningWeight,
  type GovernancePolicy,
} from "@corpbot/shared";
import type { SqliteDatabase } from "../db/connection.js";
import { withImmediate } from "../db/tx.js";
import { AppError } from "../errors.js";
import { newId, nowIso, payloadHash } from "../ids.js";
import type { GovernanceGate } from "../governance/gate.js";
import { classifyAttestation, requireMember, type Attestation } from "../governance/attestation.js";
import { postBalanced, readReceiptReplay, writeReceipt } from "./ledger.js";
import { createMemberIdentityLookup, walletId, type UniverseDomain } from "./universe.js";
import type { KindContext, KindHandler, NotificationPayload } from "../notifications/kinds.js";
import { shareOfferOutcomePayload, shareOfferOutcomeTitle, type ShareOfferOutcome } from "../notifications/share-offer-outcome.js";
import type { CreateNotification } from "../notifications/service.js";

export type Clock = () => Date;

type Notices = {
  create(input: CreateNotification): { id: string; created: boolean };
  resolve(input: { guildId: string; id: string; resolution: string; via: "system"; summary?: string; body?: string; now: string }): boolean;
};

type Leadership = { noteLeadershipChange(guildId: string, companyId: string, timestamp: string): void };

type OfferRow = {
  id: string;
  company_id: string;
  seller_user_id: string;
  recipient_user_id: string;
  shares: number;
  price: number;
  status: string;
  expires_at: string;
  notification_id: string | null;
};

type ProcessRow = {
  id: string;
  company_id: string;
  mode: "ordinary" | "vacancy";
  status: string;
  ceo_before: string | null;
};

type RoundRow = {
  id: string;
  process_id: string;
  company_id: string;
  round_no: number;
  deadline_at: string | null;
  closed_at: string | null;
};

type CeoOfferRow = {
  id: string;
  process_id: string;
  round_id: string;
  company_id: string;
  recipient_user_id: string;
  status: string;
  expires_at: string;
  notification_id: string | null;
};

export function createGovernance(
  sqlite: SqliteDatabase,
  universe: UniverseDomain,
  notices: Notices,
  leadership: Leadership,
  gate: GovernanceGate,
  clock: Clock = () => new Date(),
  policy: GovernancePolicy = DEFAULT_GOVERNANCE_POLICY,
) {
  function txNow(): string {
    return nowIso(clock());
  }

  function identityUser(guildId: string, userId: string, lookup = createMemberIdentityLookup(sqlite, guildId)) {
    const identity = lookup.get(userId);
    return {
      name: identity.name,
      username: identity.username,
      avatar: identity.avatar,
      guildAvatar: identity.guildAvatar,
    };
  }

  function assertGuild(guildId: string): void {
    const guild = sqlite.prepare("SELECT status FROM guilds WHERE guild_id = ?").get(guildId) as { status: string } | undefined;
    if (!guild || guild.status === "removed") throw new AppError("NOT_FOUND", "CorpBot is not in this server.", 404);
  }

  function companyOf(guildId: string, companyId: string): { id: string; name: string; ceo_user_id: string | null; status: string } {
    const company = sqlite.prepare("SELECT id, name, ceo_user_id, status FROM companies WHERE guild_id = ? AND id = ?").get(guildId, companyId) as
      | { id: string; name: string; ceo_user_id: string | null; status: string }
      | undefined;
    if (!company || company.status !== "active") throw new AppError("NOT_FOUND", "That corporation is not in this server.", 404);
    return company;
  }

  function outstanding(guildId: string, companyId: string): { issued: number; classId: string } {
    const row = sqlite
      .prepare("SELECT id, issued FROM company_share_classes WHERE guild_id = ? AND company_id = ? AND class_name = 'common'")
      .get(guildId, companyId) as { id: string; issued: number } | undefined;
    if (!row || row.issued <= 0) throw new AppError("CONFLICT", "This corporation has no shares outstanding.", 409);
    const sum = (
      sqlite.prepare("SELECT COALESCE(SUM(shares), 0) AS total FROM share_holdings WHERE guild_id = ? AND company_id = ?").get(guildId, companyId) as {
        total: number;
      }
    ).total;
    if (sum !== row.issued) throw new AppError("CONFLICT", "Share records do not match the issued total.", 409);
    return { issued: row.issued, classId: row.id };
  }

  function holding(guildId: string, companyId: string, userId: string): number {
    const row = sqlite
      .prepare("SELECT shares FROM share_holdings WHERE guild_id = ? AND company_id = ? AND holder_user_id = ?")
      .get(guildId, companyId, userId) as { shares: number } | undefined;
    return row?.shares ?? 0;
  }

  function shareholders(guildId: string, companyId: string): string[] {
    return (
      sqlite
        .prepare(
          `SELECT holder_user_id AS user_id FROM share_holdings
           WHERE guild_id = ? AND company_id = ? AND holder_type = 'user' AND shares > 0`,
        )
        .all(guildId, companyId) as { user_id: string }[]
    ).map((row) => row.user_id);
  }

  function notifyMany(input: { guildId: string; users: string[]; kind: string; title: string; summary: string; dedupeKey: string; now: string; companyId: string; companyName: string }): void {
    for (const userId of new Set(input.users)) {
      if (!sqlite.prepare("SELECT 1 AS ok FROM universe_members WHERE guild_id = ? AND user_id = ?").get(input.guildId, userId)) continue;
      notices.create({
        guildId: input.guildId,
        recipientUserId: userId,
        kind: input.kind,
        interactive: false,
        title: input.title,
        summary: input.summary,
        icon: "info",
        subjectType: "succession",
        subjectId: input.companyId,
        dedupeKey: `${input.dedupeKey}:${userId}`,
        createdAt: input.now,
        payload: { source: input.companyName, body: input.summary, details: [{ label: "Corporation", type: "text", value: input.companyName, companyId: input.companyId }] },
      });
    }
  }

  function activeProcess(guildId: string, companyId: string): ProcessRow | undefined {
    return sqlite
      .prepare("SELECT id, company_id, mode, status, ceo_before FROM succession_processes WHERE guild_id = ? AND company_id = ? AND status = 'active'")
      .get(guildId, companyId) as ProcessRow | undefined;
  }

  function openRound(guildId: string, companyId: string): RoundRow | undefined {
    return sqlite
      .prepare("SELECT id, process_id, company_id, round_no, deadline_at, closed_at FROM succession_rounds WHERE guild_id = ? AND company_id = ? AND closed_at IS NULL")
      .get(guildId, companyId) as RoundRow | undefined;
  }

  function pendingCeoOffer(guildId: string, companyId: string): CeoOfferRow | undefined {
    return sqlite
      .prepare(
        `SELECT id, process_id, round_id, company_id, recipient_user_id, status, expires_at, notification_id
         FROM ceo_offers WHERE guild_id = ? AND company_id = ? AND status = 'pending'`,
      )
      .get(guildId, companyId) as CeoOfferRow | undefined;
  }

  function leadershipVersion(guildId: string, companyId: string): number {
    return (sqlite.prepare("SELECT COUNT(*) AS count FROM ceo_changes WHERE guild_id = ? AND company_id = ?").get(guildId, companyId) as { count: number }).count;
  }

  function latestProcessId(guildId: string, companyId: string): string | null {
    const row = sqlite
      .prepare("SELECT id FROM succession_processes WHERE guild_id = ? AND company_id = ? ORDER BY started_at DESC, id DESC LIMIT 1")
      .get(guildId, companyId) as { id: string } | undefined;
    return row?.id ?? null;
  }

  function closeRound(guildId: string, round: RoundRow, reason: string, winner: string | null, weight: number | null, issued: number, threshold: number, now: string): void {
    sqlite
      .prepare(
        `UPDATE succession_rounds
         SET closed_at = ?, close_reason = ?, winner_user_id = ?, winner_weight = ?, outstanding = ?, threshold = ?
         WHERE guild_id = ? AND id = ? AND closed_at IS NULL`,
      )
      .run(now, reason, winner, weight, issued, threshold, guildId, round.id);
    sqlite
      .prepare(
        `INSERT INTO succession_round_ballots (guild_id, round_id, voter_user_id, candidate_user_id, weight)
         SELECT guild_id, ?, voter_user_id, candidate_user_id, weight FROM succession_ballots WHERE guild_id = ? AND process_id = ?`,
      )
      .run(round.id, guildId, round.process_id);
  }

  function closeProcess(guildId: string, processId: string, reason: string, ceoAfter: string | null, now: string): void {
    sqlite
      .prepare(
        `UPDATE succession_processes
         SET status = 'closed', ended_at = ?, end_reason = ?, public_outcome = ?, ceo_after = ?
         WHERE guild_id = ? AND id = ? AND status = 'active'`,
      )
      .run(now, reason, reason, ceoAfter, guildId, processId);
  }

  function settleUnlocked(guildId: string, companyId: string, now: string): boolean {
    let changed = false;
    const round = openRound(guildId, companyId);
    if (round?.deadline_at && round.deadline_at <= now) {
      const books = outstanding(guildId, companyId);
      closeRound(guildId, round, "deadline", null, null, books.issued, winningWeight(books.issued), now);
      closeProcess(guildId, round.process_id, "no_majority", companyOf(guildId, companyId).ceo_user_id, now);
      const company = companyOf(guildId, companyId);
      notifyMany({
        guildId,
        users: [...shareholders(guildId, companyId), company.ceo_user_id ?? ""],
        kind: "succession_notice",
        title: "Succession ended",
        summary: `No candidate won a majority at ${company.name}. The chief executive stays.`,
        dedupeKey: `succession_closed:${round.process_id}`,
        now,
        companyId,
        companyName: company.name,
      });
      changed = true;
    }
    const offer = pendingCeoOffer(guildId, companyId);
    if (offer && offer.expires_at <= now) {
      failCeoOffer(guildId, offer, "expired", now, true);
      changed = true;
    }
    const shares = sqlite
      .prepare("SELECT id FROM share_offers WHERE guild_id = ? AND company_id = ? AND status = 'pending' AND expires_at <= ?")
      .all(guildId, companyId, now) as { id: string }[];
    for (const row of shares) {
      expireShareOffer(guildId, row.id, now, true);
      changed = true;
    }
    return changed;
  }

  function settleCompany(guildId: string, companyId: string): void {
    withImmediate(sqlite, () => {
      settleUnlocked(guildId, companyId, txNow());
    });
  }

  function runAction<T>(guildId: string, companyId: string, fn: (now: string) => T): T {
    assertGuild(guildId);
    settleCompany(guildId, companyId);
    gate.assertOpen();
    const outcome = withImmediate(sqlite, () => {
      const now = txNow();
      if (settleUnlocked(guildId, companyId, now)) return { settled: true as const };
      return { settled: false as const, value: fn(now) };
    });
    if (outcome.settled) throw new AppError("CONFLICT", "That deadline has passed.", 409);
    return outcome.value;
  }

  function remember(attestation: Attestation, guildId: string): void {
    if (!attestation.username) return;
    universe.ensurePersonUnlocked(guildId, attestation.subjectUserId, attestation.username, attestation.globalName);
  }

  function createShareOffer(input: {
    guildId: string;
    sellerUserId: string;
    companyId: string;
    recipient: Attestation;
    shares: number;
    price: number;
    requestId: string;
  }) {
    assertPositiveShares(input.shares);
    assertNonNegative(input.price, "Price");
    if (input.sellerUserId === input.recipient.subjectUserId) throw new AppError("INVALID", "You cannot offer shares to yourself.", 422);
    const hash = payloadHash({ op: "share_offer.create", ...input, recipient: input.recipient.subjectUserId });
    return runAction(input.guildId, input.companyId, (now) => {
      const replay = readReceiptReplay(sqlite, input.guildId, input.requestId, hash);
      if (replay) return replay as { offerId: string };
      requireMember(input.recipient, { guildId: input.guildId, userId: input.recipient.subjectUserId, purpose: "share_recipient", now });
      remember(input.recipient, input.guildId);
      const company = companyOf(input.guildId, input.companyId);
      if (holding(input.guildId, company.id, input.sellerUserId) < input.shares) {
        throw new AppError("CONFLICT", "You do not hold that many shares.", 409);
      }
      const offerId = newId("so");
      const expiresAt = new Date(Date.parse(now) + policy.shareOfferMs).toISOString();
      const settings = universe.getSettings(input.guildId);
      const unit = moneyUnitFor(settings.currencyName, settings.currencySymbol);
      const sharesLabel = shareCountLabel(input.shares);
      const priceLabel = input.price === 0 ? "a gift" : formatMoney(input.price, unit, settings.currencySymbol);
      const notification = notices.create({
        guildId: input.guildId,
        recipientUserId: input.recipient.subjectUserId,
        kind: "share_offer",
        interactive: true,
        title: "Share offer",
        summary: input.price === 0 ? `Gift of ${sharesLabel} of ${company.name}.` : `${sharesLabel} of ${company.name} for ${priceLabel}.`,
        icon: "info",
        subjectType: "share_offer",
        subjectId: offerId,
        dedupeKey: `share_offer:${offerId}`,
        createdAt: now,
        expiresAt,
        payload: sharePayload(company.name, company.id, input.shares, input.price, expiresAt, input.sellerUserId, priceLabel),
      });
      sqlite
        .prepare(
          `INSERT INTO share_offers (
            guild_id, id, company_id, seller_user_id, recipient_user_id, shares, price, status, created_at, expires_at, notification_id, request_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
        )
        .run(input.guildId, offerId, company.id, input.sellerUserId, input.recipient.subjectUserId, input.shares, input.price, now, expiresAt, notification.id, input.requestId);
      const result = { offerId };
      writeReceipt(sqlite, input.guildId, input.requestId, hash, result);
      return result;
    });
  }

  function rescindShareOffer(input: { guildId: string; sellerUserId: string; companyId: string; offerId: string }) {
    return runAction(input.guildId, input.companyId, (now) => {
      const offer = loadShare(input.guildId, input.offerId);
      if (!offer || offer.seller_user_id !== input.sellerUserId || offer.company_id !== input.companyId) {
        throw new AppError("NOT_FOUND", "That offer is not in this server.", 404);
      }
      if (offer.status !== "pending") throw new AppError("CONFLICT", "That offer is no longer open.", 409);
      if (offer.expires_at <= now) {
        expireShareOffer(input.guildId, offer.id, now, true);
        throw new AppError("CONFLICT", "That offer has expired.", 409);
      }
      sqlite.prepare("UPDATE share_offers SET status = 'rescinded', resolved_at = ? WHERE guild_id = ? AND id = ? AND status = 'pending'").run(now, input.guildId, offer.id);
      if (offer.notification_id) {
        notices.resolve({ guildId: input.guildId, id: offer.notification_id, resolution: "rescinded", via: "system", summary: "The seller rescinded this offer.", now });
      }
      notifyShareOutcome({
        guildId: input.guildId,
        recipientUserId: offer.recipient_user_id,
        offer,
        outcome: "rescinded",
        now,
        dedupeKey: `share_offer_withdrawn:${offer.id}`,
      });
      return { offerId: offer.id };
    });
  }

  function loadShare(guildId: string, id: string | null): OfferRow | undefined {
    if (!id) return undefined;
    return sqlite.prepare("SELECT * FROM share_offers WHERE guild_id = ? AND id = ?").get(guildId, id) as OfferRow | undefined;
  }

  function expireShareOffer(guildId: string, id: string, now: string, reconcile: boolean): void {
    const offer = loadShare(guildId, id);
    if (!offer || offer.status !== "pending") return;
    sqlite.prepare("UPDATE share_offers SET status = 'expired', resolved_at = ? WHERE guild_id = ? AND id = ? AND status = 'pending'").run(now, guildId, id);
    notifyShareOutcome({
      guildId,
      recipientUserId: offer.seller_user_id,
      offer,
      outcome: "expired",
      now,
      dedupeKey: `share_offer_outcome:${id}:expired`,
    });
    if (reconcile && offer.notification_id) {
      notices.resolve({ guildId, id: offer.notification_id, resolution: "expired", via: "system", now });
    }
  }

  function acceptShare(ctx: KindContext, offer: OfferRow, attestation: Attestation | undefined): { resolution: string } {
    gate.assertOpen();
    if (offer.expires_at <= ctx.now) return { resolution: "expired" };
    requireMember(attestation, { guildId: ctx.guildId, userId: ctx.recipientUserId, purpose: "share_buyer", now: ctx.now });
    const company = sqlite.prepare("SELECT id, name, status FROM companies WHERE guild_id = ? AND id = ?").get(ctx.guildId, offer.company_id) as
      | { id: string; name: string; status: string }
      | undefined;
    if (!company || company.status !== "active") {
      sqlite.prepare("UPDATE share_offers SET status = 'invalidated', resolved_at = ? WHERE guild_id = ? AND id = ? AND status = 'pending'").run(ctx.now, ctx.guildId, offer.id);
      return { resolution: "invalidated" };
    }
    const books = outstanding(ctx.guildId, company.id);
    if (holding(ctx.guildId, company.id, offer.seller_user_id) < offer.shares) {
      throw new AppError("CONFLICT", "The seller no longer holds those shares. Nothing was transferred.", 409);
    }
    if (attestation) remember(attestation, ctx.guildId);
    let ledgerTransactionId: string | null = null;
    if (offer.price > 0) {
      const posted = postBalanced(sqlite, {
        guildId: ctx.guildId,
        idempotencyKey: `share_offer:${offer.id}`,
        payloadHash: payloadHash({ op: "share_trade", offerId: offer.id, price: offer.price }),
        actorUserId: ctx.recipientUserId,
        operationType: "share_trade",
        context: { companyName: company.name },
        entries: [
          { accountId: walletId(ctx.recipientUserId), delta: -offer.price },
          { accountId: walletId(offer.seller_user_id), delta: offer.price },
        ],
        result: { offerId: offer.id },
        createdAt: ctx.now,
      });
      ledgerTransactionId = typeof posted.transactionId === "string" ? posted.transactionId : null;
    }
    const moved = sqlite
      .prepare("UPDATE share_holdings SET shares = shares - ? WHERE guild_id = ? AND company_id = ? AND holder_user_id = ? AND shares >= ?")
      .run(offer.shares, ctx.guildId, company.id, offer.seller_user_id, offer.shares);
    if (moved.changes !== 1) throw new AppError("CONFLICT", "The seller no longer holds those shares. Nothing was transferred.", 409);
    const buyer = sqlite
      .prepare("SELECT id FROM share_holdings WHERE guild_id = ? AND company_id = ? AND holder_user_id = ?")
      .get(ctx.guildId, company.id, offer.recipient_user_id) as { id: string } | undefined;
    if (buyer) {
      sqlite.prepare("UPDATE share_holdings SET shares = shares + ? WHERE guild_id = ? AND id = ?").run(offer.shares, ctx.guildId, buyer.id);
    } else {
      sqlite
        .prepare(
          `INSERT INTO share_holdings (guild_id, id, company_id, share_class_id, holder_type, holder_user_id, holder_company_id, shares)
           VALUES (?, ?, ?, ?, 'user', ?, NULL, ?)`,
        )
        .run(ctx.guildId, newId("h"), company.id, books.classId, offer.recipient_user_id, offer.shares);
    }
    sqlite
      .prepare("UPDATE share_offers SET status = 'accepted', resolved_at = ?, ledger_transaction_id = ? WHERE guild_id = ? AND id = ? AND status = 'pending'")
      .run(ctx.now, ledgerTransactionId, ctx.guildId, offer.id);
    outstanding(ctx.guildId, company.id);
    notifyShareOutcome({
      guildId: ctx.guildId,
      recipientUserId: offer.seller_user_id,
      offer,
      outcome: "accepted",
      now: ctx.now,
      dedupeKey: `share_offer_outcome:${offer.id}:accepted`,
      companyName: company.name,
    });
    return { resolution: "accepted" };
  }

  const shareKind: KindHandler = {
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
      if (resolution === "rescinded") return "Withdrawn";
      if (resolution === "invalidated") return "Closed";
      return resolution;
    },
    apply(ctx) {
      gate.assertOpen();
      const offer = loadShare(ctx.guildId, ctx.subjectId);
      if (!offer || offer.recipient_user_id !== ctx.recipientUserId) throw new AppError("NOT_FOUND", "That offer is not in this server.", 404);
      if (offer.status !== "pending") throw new AppError("CONFLICT", "That offer is no longer open.", 409);
      if (offer.expires_at <= ctx.now) {
        expireShareOffer(ctx.guildId, offer.id, ctx.now, false);
        return { resolution: "expired" };
      }
      if (ctx.action === "decline") {
        sqlite.prepare("UPDATE share_offers SET status = 'declined', resolved_at = ? WHERE guild_id = ? AND id = ?").run(ctx.now, ctx.guildId, offer.id);
        notifyShareOutcome({
          guildId: ctx.guildId,
          recipientUserId: offer.seller_user_id,
          offer,
          outcome: "declined",
          now: ctx.now,
          dedupeKey: `share_offer_outcome:${offer.id}:declined`,
        });
        return { resolution: "declined" };
      }
      if (ctx.action !== "accept") throw new AppError("INVALID", "That response is not available.", 422);
      return acceptShare(ctx, offer, ctx.attestation);
    },
    expire(ctx) {
      const offer = loadShare(ctx.guildId, ctx.subjectId);
      if (!offer) return true;
      if (offer.status !== "pending") return false;
      expireShareOffer(ctx.guildId, offer.id, ctx.now, false);
      return true;
    },
  };

  function start(input: { guildId: string; actorUserId: string; companyId: string; requestId: string; basisProcessId: string | null; initiator: Attestation }) {
    const hash = payloadHash({ op: "succession.start", companyId: input.companyId, actor: input.actorUserId, basis: input.basisProcessId });
    return runAction(input.guildId, input.companyId, (now) => {
      const replay = readReceiptReplay(sqlite, input.guildId, input.requestId, hash);
      if (replay) return replay as { processId: string; roundId: string };
      requireMember(input.initiator, { guildId: input.guildId, userId: input.actorUserId, purpose: "initiator", now });
      const company = companyOf(input.guildId, input.companyId);
      if (!company.ceo_user_id) throw new AppError("CONFLICT", "This corporation currently has no CEO.", 409);
      if (latestProcessId(input.guildId, company.id) !== input.basisProcessId) {
        throw new AppError("STALE_ROUND", "Succession has moved on. Refresh and try again.", 409);
      }
      if (activeProcess(input.guildId, company.id) || pendingCeoOffer(input.guildId, company.id)) {
        throw new AppError("CONFLICT", "Succession is already underway.", 409);
      }
      const closed = sqlite
        .prepare(
          `SELECT MAX(round.closed_at) AS closed_at
           FROM succession_rounds round
           JOIN succession_processes process ON process.guild_id = round.guild_id AND process.id = round.process_id
           WHERE round.guild_id = ? AND round.company_id = ? AND round.closed_at IS NOT NULL`,
        )
        .get(input.guildId, company.id) as { closed_at: string | null };
      if (closed.closed_at && Date.parse(closed.closed_at) + policy.cooldownMs > Date.parse(now)) {
        throw new AppError("CONFLICT", "Another succession cannot start until the cooldown ends.", 409);
      }
      const books = outstanding(input.guildId, company.id);
      if (holding(input.guildId, company.id, input.actorUserId) < initiationThreshold(books.issued)) {
        throw new AppError("FORBIDDEN", "You need at least 10% of the shares to start a succession.", 403);
      }
      const processId = newId("sp");
      const roundId = newId("sr");
      const deadline = new Date(Date.parse(now) + policy.votingMs).toISOString();
      sqlite
        .prepare(
          `INSERT INTO succession_processes (
            guild_id, id, company_id, mode, status, initiator_user_id, started_at, ceo_before
          ) VALUES (?, ?, ?, 'ordinary', 'active', ?, ?, ?)`,
        )
        .run(input.guildId, processId, company.id, input.actorUserId, now, company.ceo_user_id);
      sqlite
        .prepare(
          `INSERT INTO succession_rounds (guild_id, id, process_id, company_id, round_no, started_at, deadline_at)
           VALUES (?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(input.guildId, roundId, processId, company.id, now, deadline);
      notifyMany({
        guildId: input.guildId,
        users: [...shareholders(input.guildId, company.id), company.ceo_user_id],
        kind: "succession_notice",
        title: "Succession started",
        summary: `Shareholders can vote on the next chief executive of ${company.name}.`,
        dedupeKey: `succession_started:${processId}`,
        now,
        companyId: company.id,
        companyName: company.name,
      });
      const result = { processId, roundId };
      writeReceipt(sqlite, input.guildId, input.requestId, hash, result);
      return result;
    });
  }

  function vote(input: {
    guildId: string;
    voterUserId: string;
    companyId: string;
    processId: string;
    roundId: string;
    candidateUserId: string;
    requestId: string;
    voter: Attestation;
    candidate?: Attestation;
  }) {
    const hash = payloadHash({
      op: "succession.vote",
      companyId: input.companyId,
      processId: input.processId,
      roundId: input.roundId,
      voter: input.voterUserId,
      candidate: input.candidateUserId,
    });
    return runAction(input.guildId, input.companyId, (now) => {
      const replay = readReceiptReplay(sqlite, input.guildId, input.requestId, hash);
      if (replay) return replay as { weight: number; closed: boolean };
      const company = companyOf(input.guildId, input.companyId);
      const process = activeProcess(input.guildId, company.id);
      const round = openRound(input.guildId, company.id);
      if (!process || process.id !== input.processId || !round || round.id !== input.roundId) {
        throw new AppError("STALE_ROUND", "That voting round is no longer open.", 409);
      }
      if (round.deadline_at && round.deadline_at <= now) throw new AppError("CONFLICT", "Voting has ended.", 409);
      requireMember(input.voter, { guildId: input.guildId, userId: input.voterUserId, purpose: "voter", now });
      const shares = holding(input.guildId, company.id, input.voterUserId);
      if (shares <= 0) throw new AppError("FORBIDDEN", "Only shareholders can vote.", 403);
      const excluded = sqlite
        .prepare("SELECT 1 AS ok FROM succession_exclusions WHERE guild_id = ? AND process_id = ? AND user_id = ?")
        .get(input.guildId, process.id, input.candidateUserId);
      if (excluded) throw new AppError("FORBIDDEN", "That candidate is not eligible in this succession.", 403);
      const incumbent = process.mode === "ordinary" && company.ceo_user_id === input.candidateUserId;
      if (!incumbent) {
        requireMember(input.candidate, { guildId: input.guildId, userId: input.candidateUserId, purpose: "candidate", now });
        if (input.candidate) remember(input.candidate, input.guildId);
      }
      sqlite
        .prepare(
          `INSERT INTO succession_ballots (guild_id, process_id, voter_user_id, candidate_user_id, weight)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(guild_id, process_id, voter_user_id) DO UPDATE SET candidate_user_id = excluded.candidate_user_id, weight = excluded.weight`,
        )
        .run(input.guildId, process.id, input.voterUserId, input.candidateUserId, shares);
      const total = (
        sqlite
          .prepare("SELECT COALESCE(SUM(weight), 0) AS total FROM succession_ballots WHERE guild_id = ? AND process_id = ? AND candidate_user_id = ?")
          .get(input.guildId, process.id, input.candidateUserId) as { total: number }
      ).total;
      const books = outstanding(input.guildId, company.id);
      const threshold = winningWeight(books.issued);
      let closed = false;
      if (total >= threshold) {
        if (company.ceo_user_id === input.candidateUserId) {
          closeRound(input.guildId, round, "incumbent_retained", input.candidateUserId, total, books.issued, threshold, now);
          closeProcess(input.guildId, process.id, "retained", company.ceo_user_id, now);
          notifyMany({
            guildId: input.guildId,
            users: [...shareholders(input.guildId, company.id), company.ceo_user_id],
            kind: "succession_notice",
            title: "Chief executive retained",
            summary: `The chief executive of ${company.name} kept the office.`,
            dedupeKey: `succession_closed:${process.id}`,
            now,
            companyId: company.id,
            companyName: company.name,
          });
        } else {
          closeRound(input.guildId, round, "majority", input.candidateUserId, total, books.issued, threshold, now);
          const offerId = newId("co");
          const expiresAt = new Date(Date.parse(now) + policy.offerMs).toISOString();
          const notification = notices.create({
            guildId: input.guildId,
            recipientUserId: input.candidateUserId,
            kind: "ceo_offer",
            interactive: true,
            title: "CEO offer",
            summary: `Shareholders of ${company.name} voted to offer you the chief executive role.`,
            icon: "info",
            subjectType: "ceo_offer",
            subjectId: offerId,
            dedupeKey: `ceo_offer:${offerId}`,
            createdAt: now,
            expiresAt,
            payload: {
              source: company.name,
              body: `This is an offer to become chief executive of ${company.name}. It is not an appointment until you accept.`,
              details: [
                { label: "Corporation", type: "text", value: company.name, companyId: company.id },
                { label: "Expires", type: "datetime", value: expiresAt },
              ],
            },
          });
          sqlite
            .prepare(
              `INSERT INTO ceo_offers (
                guild_id, id, process_id, round_id, company_id, recipient_user_id, status, created_at, expires_at, notification_id
              ) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
            )
            .run(input.guildId, offerId, process.id, round.id, company.id, input.candidateUserId, now, expiresAt, notification.id);
        }
        closed = true;
      }
      const result = { weight: shares, closed };
      writeReceipt(sqlite, input.guildId, input.requestId, hash, result);
      return result;
    });
  }

  function clearBallot(input: { guildId: string; voterUserId: string; companyId: string; processId: string; roundId: string; requestId: string; voter: Attestation }) {
    const hash = payloadHash({ op: "succession.clear", companyId: input.companyId, processId: input.processId, roundId: input.roundId, voter: input.voterUserId });
    return runAction(input.guildId, input.companyId, (now) => {
      const replay = readReceiptReplay(sqlite, input.guildId, input.requestId, hash);
      if (replay) return replay as { cleared: boolean };
      requireMember(input.voter, { guildId: input.guildId, userId: input.voterUserId, purpose: "voter", now });
      const process = activeProcess(input.guildId, input.companyId);
      const round = openRound(input.guildId, input.companyId);
      if (!process || process.id !== input.processId || !round || round.id !== input.roundId) {
        throw new AppError("STALE_ROUND", "That voting round is no longer open.", 409);
      }
      sqlite.prepare("DELETE FROM succession_ballots WHERE guild_id = ? AND process_id = ? AND voter_user_id = ?").run(input.guildId, process.id, input.voterUserId);
      const result = { cleared: true };
      writeReceipt(sqlite, input.guildId, input.requestId, hash, result);
      return result;
    });
  }

  function resign(input: { guildId: string; actorUserId: string; companyId: string; requestId: string; leadershipVersion: number }) {
    const hash = payloadHash({ op: "succession.resign", companyId: input.companyId, actor: input.actorUserId, version: input.leadershipVersion });
    return runAction(input.guildId, input.companyId, (now) => {
      const replay = readReceiptReplay(sqlite, input.guildId, input.requestId, hash);
      if (replay) return replay as { processId: string };
      const company = companyOf(input.guildId, input.companyId);
      if (company.ceo_user_id !== input.actorUserId) throw new AppError("FORBIDDEN", "Only the chief executive can resign.", 403);
      if (leadershipVersion(input.guildId, company.id) !== input.leadershipVersion) {
        throw new AppError("STALE_ROUND", "Leadership has changed. Refresh and try again.", 409);
      }
      sqlite.prepare("UPDATE companies SET ceo_user_id = NULL WHERE guild_id = ? AND id = ? AND ceo_user_id = ?").run(input.guildId, company.id, input.actorUserId);
      sqlite
        .prepare("UPDATE company_memberships SET wage = 0 WHERE guild_id = ? AND company_id = ? AND user_id = ? AND status = 'active'")
        .run(input.guildId, company.id, input.actorUserId);
      sqlite
        .prepare(
          `INSERT INTO ceo_changes (guild_id, id, company_id, process_id, kind, from_user_id, to_user_id, created_at)
           VALUES (?, ?, ?, NULL, 'resigned', ?, NULL, ?)`,
        )
        .run(input.guildId, newId("cc"), company.id, input.actorUserId, now);
      leadership.noteLeadershipChange(input.guildId, company.id, now);
      let process = activeProcess(input.guildId, company.id);
      if (!process) {
        const processId = newId("sp");
        sqlite
          .prepare(
            `INSERT INTO succession_processes (
              guild_id, id, company_id, mode, status, started_at, vacancy_started_at, ceo_before
            ) VALUES (?, ?, ?, 'vacancy', 'active', ?, ?, ?)`,
          )
          .run(input.guildId, processId, company.id, now, now, input.actorUserId);
        sqlite
          .prepare(
            `INSERT INTO succession_rounds (guild_id, id, process_id, company_id, round_no, started_at, deadline_at)
             VALUES (?, ?, ?, ?, 1, ?, NULL)`,
          )
          .run(input.guildId, newId("sr"), processId, company.id, now);
        process = activeProcess(input.guildId, company.id);
      } else {
        sqlite
          .prepare("UPDATE succession_processes SET mode = 'vacancy', vacancy_started_at = COALESCE(vacancy_started_at, ?) WHERE guild_id = ? AND id = ?")
          .run(now, input.guildId, process.id);
        sqlite.prepare("UPDATE succession_rounds SET deadline_at = NULL WHERE guild_id = ? AND company_id = ? AND closed_at IS NULL").run(input.guildId, company.id);
      }
      notifyMany({
        guildId: input.guildId,
        users: shareholders(input.guildId, company.id),
        kind: "succession_notice",
        title: "The chief executive resigned",
        summary: `${company.name} has no chief executive.`,
        dedupeKey: `vacancy_started:${process?.id ?? company.id}`,
        now,
        companyId: company.id,
        companyName: company.name,
      });
      const result = { processId: process?.id ?? "" };
      writeReceipt(sqlite, input.guildId, input.requestId, hash, result);
      return result;
    });
  }

  function installCeo(guildId: string, companyId: string, userId: string, now: string, processId: string, outgoing: string | null): void {
    if (outgoing) {
      sqlite.prepare("UPDATE company_memberships SET wage = 0 WHERE guild_id = ? AND company_id = ? AND user_id = ? AND status = 'active'").run(guildId, companyId, outgoing);
    }
    const active = sqlite
      .prepare("SELECT id FROM company_memberships WHERE guild_id = ? AND company_id = ? AND user_id = ? AND status = 'active'")
      .get(guildId, companyId, userId) as { id: string } | undefined;
    if (!active) {
      sqlite
        .prepare(
          `INSERT INTO company_memberships (guild_id, id, company_id, user_id, status, joined_at, left_at, wage)
           VALUES (?, ?, ?, ?, 'active', ?, NULL, 0)`,
        )
        .run(guildId, newId("m"), companyId, userId, now);
    }
    sqlite.prepare("UPDATE companies SET ceo_user_id = ? WHERE guild_id = ? AND id = ?").run(userId, guildId, companyId);
    sqlite
      .prepare(
        `INSERT INTO ceo_changes (guild_id, id, company_id, process_id, kind, from_user_id, to_user_id, created_at)
         VALUES (?, ?, ?, ?, 'appointed', ?, ?, ?)`,
      )
      .run(guildId, newId("cc"), companyId, processId, outgoing, userId, now);
    leadership.noteLeadershipChange(guildId, companyId, now);
  }

  function failCeoOffer(guildId: string, offer: CeoOfferRow, resolution: "declined" | "expired" | "invalidated", now: string, reconcile: boolean): void {
    sqlite.prepare("UPDATE ceo_offers SET status = ?, resolved_at = ? WHERE guild_id = ? AND id = ? AND status = 'pending'").run(resolution, now, guildId, offer.id);
    if (reconcile && offer.notification_id) notices.resolve({ guildId, id: offer.notification_id, resolution, via: "system", now });
    const company = sqlite.prepare("SELECT id, name, ceo_user_id, status FROM companies WHERE guild_id = ? AND id = ?").get(guildId, offer.company_id) as
      | { id: string; name: string; ceo_user_id: string | null; status: string }
      | undefined;
    if (!company || company.status !== "active") {
      closeProcess(guildId, offer.process_id, "invalidated", null, now);
      return;
    }
    if (company.ceo_user_id) {
      closeProcess(guildId, offer.process_id, resolution === "invalidated" ? "invalidated" : "offer_failed", company.ceo_user_id, now);
      notifyMany({
        guildId,
        users: [...shareholders(guildId, company.id), company.ceo_user_id],
        kind: "succession_notice",
        title: "CEO offer closed",
        summary: `The CEO offer at ${company.name} was not accepted. The chief executive stays.`,
        dedupeKey: `succession_outcome:${offer.process_id}:${offer.round_id}`,
        now,
        companyId: company.id,
        companyName: company.name,
      });
      return;
    }
    sqlite
      .prepare("INSERT INTO succession_exclusions (guild_id, process_id, user_id, offer_id) VALUES (?, ?, ?, ?)")
      .run(guildId, offer.process_id, offer.recipient_user_id, offer.id);
    sqlite
      .prepare("DELETE FROM succession_ballots WHERE guild_id = ? AND process_id = ? AND candidate_user_id = ?")
      .run(guildId, offer.process_id, offer.recipient_user_id);
    const previous = sqlite.prepare("SELECT round_no FROM succession_rounds WHERE guild_id = ? AND id = ?").get(guildId, offer.round_id) as { round_no: number };
    sqlite
      .prepare(
        `INSERT INTO succession_rounds (guild_id, id, process_id, company_id, round_no, started_at, deadline_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(guildId, newId("sr"), offer.process_id, company.id, previous.round_no + 1, now);
    notifyMany({
      guildId,
      users: shareholders(guildId, company.id),
      kind: "succession_notice",
      title: "Voting resumed",
      summary: `The CEO offer at ${company.name} was not accepted. Voting continues.`,
      dedupeKey: `vacancy_resumed:${offer.process_id}:${offer.round_id}`,
      now,
      companyId: company.id,
      companyName: company.name,
    });
  }

  const ceoKind: KindHandler = {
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
      if (resolution === "invalidated") return "Closed";
      return resolution;
    },
    apply(ctx) {
      gate.assertOpen();
      const offer = sqlite.prepare("SELECT * FROM ceo_offers WHERE guild_id = ? AND id = ?").get(ctx.guildId, ctx.subjectId) as CeoOfferRow | undefined;
      if (!offer || offer.recipient_user_id !== ctx.recipientUserId) throw new AppError("NOT_FOUND", "That offer is not in this server.", 404);
      if (offer.status !== "pending") throw new AppError("CONFLICT", "That offer is no longer open.", 409);
      const process = activeProcess(ctx.guildId, offer.company_id);
      if (!process || process.id !== offer.process_id) throw new AppError("CONFLICT", "That offer is no longer open.", 409);
      if (offer.expires_at <= ctx.now) {
        failCeoOffer(ctx.guildId, offer, "expired", ctx.now, false);
        return { resolution: "expired" };
      }
      if (ctx.action === "decline") {
        failCeoOffer(ctx.guildId, offer, "declined", ctx.now, false);
        return { resolution: "declined" };
      }
      if (ctx.action !== "accept") throw new AppError("INVALID", "That response is not available.", 422);
      const eligibility = classifyAttestation(ctx.attestation, { guildId: ctx.guildId, userId: ctx.recipientUserId, purpose: "ceo_recipient", now: ctx.now });
      const listed = sqlite.prepare("SELECT status FROM companies WHERE guild_id = ? AND id = ?").get(ctx.guildId, offer.company_id) as { status: string } | undefined;
      if (eligibility === "absent" || !listed || listed.status !== "active") {
        failCeoOffer(ctx.guildId, offer, "invalidated", ctx.now, false);
        return { resolution: "invalidated" };
      }
      const company = companyOf(ctx.guildId, offer.company_id);
      if (ctx.attestation) remember(ctx.attestation, ctx.guildId);
      const outgoing = company.ceo_user_id;
      installCeo(ctx.guildId, company.id, ctx.recipientUserId, ctx.now, process.id, outgoing);
      sqlite.prepare("UPDATE ceo_offers SET status = 'accepted', resolved_at = ? WHERE guild_id = ? AND id = ?").run(ctx.now, ctx.guildId, offer.id);
      closeProcess(ctx.guildId, process.id, outgoing ? "replaced" : "filled", ctx.recipientUserId, ctx.now);
      notifyMany({
        guildId: ctx.guildId,
        users: [...shareholders(ctx.guildId, company.id), outgoing ?? "", ctx.recipientUserId],
        kind: "succession_notice",
        title: "New chief executive",
        summary: `${company.name} has a new chief executive.`,
        dedupeKey: `vacancy_filled:${process.id}`,
        now: ctx.now,
        companyId: company.id,
        companyName: company.name,
      });
      return { resolution: "accepted" };
    },
    expire(ctx) {
      const offer = sqlite.prepare("SELECT * FROM ceo_offers WHERE guild_id = ? AND id = ?").get(ctx.guildId, ctx.subjectId) as CeoOfferRow | undefined;
      if (!offer) return true;
      if (offer.status !== "pending") return false;
      failCeoOffer(ctx.guildId, offer, "expired", ctx.now, false);
      return true;
    },
  };

  function view(guildId: string, companyId: string, viewerUserId: string) {
    if (!gate.canRead()) throw new AppError("NOT_FOUND", "Not found.", 404);
    settleCompany(guildId, companyId);
    return withImmediate(sqlite, () => {
      const now = txNow();
      settleUnlocked(guildId, companyId, now);
      const company = companyOf(guildId, companyId);
      const process = activeProcess(guildId, company.id);
      const shares = holding(guildId, company.id, viewerUserId);
      const shareholder = shares > 0;
      const ceo = company.ceo_user_id === viewerUserId;
      const last = sqlite
        .prepare(
          `SELECT public_outcome FROM succession_processes
           WHERE guild_id = ? AND company_id = ? AND status = 'closed' ORDER BY ended_at DESC LIMIT 1`,
        )
        .get(guildId, company.id) as { public_outcome: string | null } | undefined;
      const base = {
        state: gate.state(),
        canMutate: gate.canMutate(),
        ceoUserId: company.ceo_user_id,
        inProgress: Boolean(process),
        publicOutcome: last?.public_outcome ?? null,
      };
      if (!shareholder && !ceo) return { ...base, restricted: null };
      const round = openRound(guildId, company.id);
      const offer = pendingCeoOffer(guildId, company.id);
      const books = outstanding(guildId, company.id);
      const ballots = sqlite
        .prepare("SELECT voter_user_id, candidate_user_id, weight FROM succession_ballots WHERE guild_id = ? AND process_id = ?")
        .all(guildId, process?.id ?? "") as { voter_user_id: string; candidate_user_id: string; weight: number }[];
      const totals = new Map<string, number>();
      for (const ballot of ballots) totals.set(ballot.candidate_user_id, (totals.get(ballot.candidate_user_id) ?? 0) + ballot.weight);
      if (process?.mode === "ordinary" && company.ceo_user_id && !totals.has(company.ceo_user_id)) totals.set(company.ceo_user_id, 0);
      const history = sqlite
        .prepare(
          `SELECT id, close_reason, winner_user_id FROM succession_rounds
           WHERE guild_id = ? AND company_id = ? AND closed_at IS NOT NULL ORDER BY closed_at`,
        )
        .all(guildId, company.id) as { id: string; close_reason: string | null; winner_user_id: string | null }[];
      const mine = ballots.find((ballot) => ballot.voter_user_id === viewerUserId);
      const lookup = createMemberIdentityLookup(sqlite, guildId);
      lookup.preload([
        ...totals.keys(),
        ...(shareholder ? ballots.flatMap((ballot) => [ballot.voter_user_id, ballot.candidate_user_id]) : []),
        offer?.recipient_user_id,
        ...history.map((item) => item.winner_user_id),
      ]);
      return {
        ...base,
        restricted: {
          phase: offer ? "offer" : round ? "voting" : null,
          processId: process?.id ?? null,
          roundId: round?.id ?? null,
          deadlineAt: round?.deadline_at ?? null,
          leadershipVersion: leadershipVersion(guildId, company.id),
          basisProcessId: latestProcessId(guildId, company.id),
          outstanding: books.issued,
          winningWeight: winningWeight(books.issued),
          initiationThreshold: initiationThreshold(books.issued),
          viewerShares: shares,
          committed: mine?.weight ?? 0,
          candidates: [...totals.entries()].map(([userId, weight]) => ({ userId, ...identityUser(guildId, userId, lookup), weight })),
          ballots: shareholder
            ? ballots.map((ballot) => {
                const voter = identityUser(guildId, ballot.voter_user_id, lookup);
                const candidate = identityUser(guildId, ballot.candidate_user_id, lookup);
                return {
                  voterUserId: ballot.voter_user_id,
                  voterName: voter.name,
                  voterUsername: voter.username,
                  voterAvatar: voter.avatar,
                  voterGuildAvatar: voter.guildAvatar,
                  candidateUserId: ballot.candidate_user_id,
                  candidateName: candidate.name,
                  candidateUsername: candidate.username,
                  candidateAvatar: candidate.avatar,
                  candidateGuildAvatar: candidate.guildAvatar,
                  weight: ballot.weight,
                };
              })
            : null,
          pendingOffer: offer
            ? {
                id: offer.id,
                recipientUserId: offer.recipient_user_id,
                recipientName: identityUser(guildId, offer.recipient_user_id, lookup).name,
                recipientUsername: identityUser(guildId, offer.recipient_user_id, lookup).username,
                recipientAvatar: identityUser(guildId, offer.recipient_user_id, lookup).avatar,
                recipientGuildAvatar: identityUser(guildId, offer.recipient_user_id, lookup).guildAvatar,
                expiresAt: offer.expires_at,
              }
            : null,
          history: history.map((item) => {
            const winner = item.winner_user_id ? identityUser(guildId, item.winner_user_id, lookup) : null;
            return {
              roundId: item.id,
              closeReason: item.close_reason,
              winnerUserId: item.winner_user_id,
              winnerName: winner?.name ?? null,
              winnerUsername: winner?.username ?? null,
              winnerAvatar: winner?.avatar ?? null,
              winnerGuildAvatar: winner?.guildAvatar ?? null,
            };
          }),
        },
      };
    });
  }

  function listShareOffers(guildId: string, companyId: string, userId: string) {
    if (!gate.canRead()) throw new AppError("NOT_FOUND", "Not found.", 404);
    const rows = sqlite
      .prepare(
        `SELECT id, shares, price, status, expires_at, recipient_user_id, seller_user_id FROM share_offers
         WHERE guild_id = ? AND company_id = ? AND (seller_user_id = ? OR recipient_user_id = ?)
         ORDER BY created_at DESC`,
      )
      .all(guildId, companyId, userId, userId) as {
      id: string;
      shares: number;
      price: number;
      status: string;
      expires_at: string;
      recipient_user_id: string;
      seller_user_id: string;
    }[];
    const lookup = createMemberIdentityLookup(sqlite, guildId);
    lookup.preload(rows.flatMap((row) => [row.recipient_user_id, row.seller_user_id]));
    return {
      offers: rows.map((row) => {
        const recipient = identityUser(guildId, row.recipient_user_id, lookup);
        const seller = identityUser(guildId, row.seller_user_id, lookup);
        return {
          id: row.id,
          shares: row.shares,
          price: row.price,
          status: row.status,
          expiresAt: row.expires_at,
          recipientUserId: row.recipient_user_id,
          recipientName: recipient.name,
          recipientUsername: recipient.username,
          recipientAvatar: recipient.avatar,
          recipientGuildAvatar: recipient.guildAvatar,
          sellerUserId: row.seller_user_id,
          sellerName: seller.name,
          sellerUsername: seller.username,
          sellerAvatar: seller.avatar,
          sellerGuildAvatar: seller.guildAvatar,
          outbound: row.seller_user_id === userId,
        };
      }),
    };
  }

  function remind(now = clock()): number {
    if (!gate.canMutate()) return 0;
    const timestamp = nowIso(now);
    const processes = sqlite
      .prepare("SELECT guild_id, id, company_id, vacancy_started_at FROM succession_processes WHERE status = 'active' AND mode = 'vacancy'")
      .all() as { guild_id: string; id: string; company_id: string; vacancy_started_at: string | null }[];
    let sent = 0;
    for (const process of processes) {
      withImmediate(sqlite, () => {
        if (pendingCeoOffer(process.guild_id, process.company_id)) return;
        const company = sqlite.prepare("SELECT name FROM companies WHERE guild_id = ? AND id = ?").get(process.guild_id, process.company_id) as { name: string } | undefined;
        if (!company) return;
        for (const userId of shareholders(process.guild_id, process.company_id)) {
          const committed = sqlite
            .prepare("SELECT weight FROM succession_ballots WHERE guild_id = ? AND process_id = ? AND voter_user_id = ?")
            .get(process.guild_id, process.id, userId) as { weight: number } | undefined;
          const shares = holding(process.guild_id, process.company_id, userId);
          if (committed && committed.weight >= shares) continue;
          const recent = sqlite
            .prepare(
              `SELECT created_at FROM notifications
               WHERE guild_id = ? AND recipient_user_id = ? AND kind = 'succession_notice' AND dedupe_key LIKE ?
               ORDER BY created_at DESC LIMIT 1`,
            )
            .get(process.guild_id, userId, `%${process.id}%`) as { created_at: string } | undefined;
          const anchor = recent?.created_at ?? process.vacancy_started_at;
          if (anchor && Date.parse(anchor) + policy.reminderMs > Date.parse(timestamp)) continue;
          const prior = (
            sqlite
              .prepare("SELECT COUNT(*) AS count FROM notifications WHERE guild_id = ? AND recipient_user_id = ? AND dedupe_key LIKE ?")
              .get(process.guild_id, userId, `vacancy_reminder:${process.id}:%`) as { count: number }
          ).count;
          notices.create({
            guildId: process.guild_id,
            recipientUserId: userId,
            kind: "succession_notice",
            interactive: false,
            title: "Succession reminder",
            summary: `${company.name} still has no chief executive. Your uncommitted shares can vote.`,
            icon: "info",
            dedupeKey: `vacancy_reminder:${process.id}:${prior + 1}`,
            createdAt: timestamp,
            subjectType: "succession",
            subjectId: process.company_id,
            payload: { source: company.name, body: `${company.name} still has no chief executive.` },
          });
          sent += 1;
        }
      });
    }
    return sent;
  }

  function sweep(now = clock()): void {
    const companies = sqlite.prepare("SELECT guild_id, id FROM companies WHERE status = 'active'").all() as { guild_id: string; id: string }[];
    for (const company of companies) {
      try {
        settleCompany(company.guild_id, company.id);
      } catch (error) {
        console.error("succession sweep failed", error instanceof Error ? error.message : "error");
      }
    }
    try {
      remind(now);
    } catch (error) {
      console.error("succession reminder failed", error instanceof Error ? error.message : "error");
    }
  }

  function companyNameOf(guildId: string, companyId: string): string {
    const row = sqlite.prepare("SELECT name FROM companies WHERE guild_id = ? AND id = ?").get(guildId, companyId) as { name: string } | undefined;
    return row?.name ?? "that corporation";
  }

  function notifyShareOutcome(input: {
    guildId: string;
    recipientUserId: string;
    offer: OfferRow;
    outcome: ShareOfferOutcome;
    now: string;
    dedupeKey: string;
    companyName?: string;
  }): void {
    const companyName = input.companyName ?? companyNameOf(input.guildId, input.offer.company_id);
    notices.create({
      guildId: input.guildId,
      recipientUserId: input.recipientUserId,
      kind: "share_offer_outcome",
      interactive: false,
      title: shareOfferOutcomeTitle(input.outcome),
      summary: shareOfferOutcomeTitle(input.outcome),
      icon: "info",
      subjectType: "share_offer",
      subjectId: input.offer.id,
      dedupeKey: input.dedupeKey,
      createdAt: input.now,
      payload: shareOfferOutcomePayload({
        outcome: input.outcome,
        companyId: input.offer.company_id,
        companyName,
        shares: input.offer.shares,
        price: input.offer.price,
        recipientUserId: input.offer.recipient_user_id,
        sellerUserId: input.offer.seller_user_id,
      }),
    });
  }

  return { createShareOffer, rescindShareOffer, start, vote, clearBallot, resign, view, listShareOffers, settleCompany, sweep, remind, shareKind, ceoKind, outcomeKind: shareKind };
}

function sharePayload(
  name: string,
  companyId: string,
  shares: number,
  price: number,
  expiresAt: string,
  sellerUserId: string,
  priceLabel: string,
): NotificationPayload {
  const sharesLabel = shareCountLabel(shares);
  return {
    source: name,
    body: price === 0 ? `Gift of ${sharesLabel} of ${name}.` : `${sharesLabel} of ${name} for ${priceLabel}.`,
    details: [
      { label: "Corporation", type: "text", value: name, companyId },
      { label: "Shares", type: "text", value: String(shares) },
      { label: "Price", type: "money", value: String(price) },
      { label: "From", type: "user", value: sellerUserId },
      { label: "Expires", type: "datetime", value: expiresAt },
    ],
  };
}
