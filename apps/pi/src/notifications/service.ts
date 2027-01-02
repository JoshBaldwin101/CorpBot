import {
  companyIdSchema,
  decodeNotificationCursor,
  encodeNotificationCursor,
  formatMoney,
  isNotificationFilter,
  moneyUnitFor,
  shareCountLabel,
  snowflakeSchema,
  type NotificationFilter,
  type NotificationView,
} from "@corpbot/shared";
import type { SqliteDatabase } from "../db/connection.js";
import { withImmediate } from "../db/tx.js";
import type { UniverseDomain } from "../domains/universe.js";
import { createMemberIdentityLookup, displayUser } from "../domains/universe.js";
import { AppError } from "../errors.js";
import { newId, nowIso } from "../ids.js";
import type { KindContext, KindHandler, NotificationPayload, ResolvedVia } from "./kinds.js";
import { formatShareDetailDisplay, overlayShareOfferOutcome } from "./share-offer-outcome.js";

const SUMMARY_LIMIT = 5;
const DEFAULT_PAGE = 20;
const MAX_PAGE = 50;

type NotificationRow = {
  guild_id: string;
  id: string;
  recipient_user_id: string;
  kind: string;
  interactive: number;
  title: string;
  summary: string;
  icon: string;
  payload_json: string;
  subject_type: string | null;
  subject_id: string | null;
  dedupe_key: string;
  created_at: string;
  expires_at: string | null;
  read_at: string | null;
  resolution: string | null;
  resolved_at: string | null;
  resolved_via: ResolvedVia | null;
  state_revision: number;
};

export type CreateNotification = {
  guildId: string;
  recipientUserId: string;
  kind: string;
  interactive: boolean;
  title: string;
  summary: string;
  icon: string;
  payload: NotificationPayload;
  subjectType?: string | null;
  subjectId?: string | null;
  dedupeKey: string;
  expiresAt?: string | null;
  createdAt?: string;
};

type RespondStatus =
  | { status: "resolved" }
  | { status: "expired" }
  | { status: "already"; resolution: string };

export function createNotifications(sqlite: SqliteDatabase, universe: UniverseDomain) {
  const kinds = new Map<string, KindHandler>();
  let actionVisible = (_kind: string) => true;

  function register(kind: string, handler: KindHandler): void {
    kinds.set(kind, handler);
  }

  function load(guildId: string, id: string): NotificationRow | undefined {
    return sqlite.prepare("SELECT * FROM notifications WHERE guild_id = ? AND id = ?").get(guildId, id) as NotificationRow | undefined;
  }

  function parsePayload(raw: string): NotificationPayload {
    try {
      const parsed = JSON.parse(raw) as NotificationPayload;
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  function present(row: NotificationRow, identities = true): NotificationView {
    const settings = universe.getSettings(row.guild_id);
    const unit = moneyUnitFor(settings.currencyName, settings.currencySymbol);
    const stored = parsePayload(row.payload_json);
    const overlay =
      row.kind === "share_offer_outcome"
        ? overlayShareOfferOutcome(sqlite, {
            guildId: row.guild_id,
            title: row.title,
            summary: row.summary,
            payload: stored,
            subjectType: row.subject_type,
            subjectId: row.subject_id,
            dedupeKey: row.dedupe_key,
          })
        : null;
    const payload = overlay?.payload ?? stored;
    const handler = kinds.get(row.kind);
    const lookup = identities ? createMemberIdentityLookup(sqlite, row.guild_id) : null;
    if (lookup) {
      lookup.preload((payload.details ?? []).filter((detail) => detail.type === "user").map((detail) => detail.value));
    }
    const details = (payload.details ?? []).map((detail) => {
      const linked = linkedCorporation(sqlite, row, detail);
      const display = displayDetail(sqlite, row.guild_id, detail, unit, settings.currencySymbol);
      const identity = lookup && detail.type === "user" && snowflakeSchema.safeParse(detail.value).success ? lookup.get(detail.value) : null;
      return {
        label: detail.label,
        type: detail.type,
        value: detail.value,
        display: row.kind === "share_offer" || row.kind === "share_offer_outcome" ? formatShareDetailDisplay(detail, display) : display,
        companyId: linked.companyId,
        channelId: linked.channelId,
        voyageId: detail.voyageId ?? null,
        ...(identity
          ? { username: identity.username, avatar: identity.avatar, guildAvatar: identity.guildAvatar }
          : {}),
      };
    });
    const outcome =
      row.resolution && row.resolved_at && row.resolved_via
        ? {
            resolution: row.resolution,
            label: handler?.outcomeLabel(row.resolution) ?? row.resolution,
            resolvedAt: row.resolved_at,
            via: row.resolved_via,
          }
        : null;
    return {
      id: row.id,
      guildId: row.guild_id,
      kind: row.kind,
      interactive: row.interactive === 1,
      title: overlay?.title ?? row.title,
      summary: overlay?.summary ?? pendingShareSummary(row, details, payload) ?? row.summary,
      icon: overlay?.icon ?? row.icon,
      source: payload.source ?? null,
      body: pausedGovernanceNote(row, actionVisible(row.kind), overlay?.payload.body ?? pendingShareBody(row, details, payload) ?? payload.body ?? null),
      details,
      actions: row.resolution || !actionVisible(row.kind) ? [] : (handler?.actions(row.resolution) ?? []),
      outcome,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      readAt: row.read_at,
      subjectType: row.subject_type,
      subjectId: row.subject_id,
      stateRevision: row.state_revision,
    };
  }

  function requireRow(guildId: string, userId: string, id: string): NotificationRow {
    const row = load(guildId, id);
    if (!row || row.recipient_user_id !== userId) {
      throw new AppError("NOT_FOUND", "That notification is not in this server.", 404);
    }
    return row;
  }

  function stamp(guildId: string, id: string, resolution: string, via: ResolvedVia, now: string): boolean {
    const updated = sqlite
      .prepare(
        `UPDATE notifications
         SET resolution = ?, resolved_at = ?, resolved_via = ?, state_revision = state_revision + 1
         WHERE guild_id = ? AND id = ? AND resolution IS NULL`,
      )
      .run(resolution, now, via, guildId, id);
    return updated.changes === 1;
  }

  function resolve(input: {
    guildId: string;
    id: string;
    resolution: string;
    via: ResolvedVia;
    summary?: string;
    body?: string;
    now: string;
  }): boolean {
    return withImmediate(sqlite, () => {
      if (!stamp(input.guildId, input.id, input.resolution, input.via, input.now)) return false;
      if (input.summary === undefined && input.body === undefined) return true;
      const row = load(input.guildId, input.id);
      if (!row) return true;
      const payload = parsePayload(row.payload_json);
      if (input.body !== undefined) payload.body = input.body;
      sqlite
        .prepare("UPDATE notifications SET summary = ?, payload_json = ? WHERE guild_id = ? AND id = ?")
        .run(input.summary ?? row.summary, JSON.stringify(payload), input.guildId, input.id);
      return true;
    });
  }

  function expireRow(row: NotificationRow, now: string): boolean {
    const current = load(row.guild_id, row.id);
    if (!current || current.resolution) return false;
    const handler = kinds.get(current.kind);
    const payload = parsePayload(current.payload_json);
    const ctx: KindContext = {
      guildId: current.guild_id,
      notificationId: current.id,
      recipientUserId: current.recipient_user_id,
      subjectId: current.subject_id,
      payload,
      action: "",
      via: "system",
      now,
    };
    if (handler?.expire && !handler.expire(ctx)) return false;
    return stamp(current.guild_id, current.id, "expired", "system", now);
  }

  function expireVisible(guildId: string, userId: string, now = new Date()): number {
    const due = sqlite
      .prepare(
        `SELECT id FROM notifications
         WHERE guild_id = ? AND recipient_user_id = ? AND resolution IS NULL AND expires_at IS NOT NULL AND expires_at <= ?`,
      )
      .all(guildId, userId, nowIso(now)) as { id: string }[];
    if (due.length === 0) return 0;
    return withImmediate(sqlite, () => {
      let count = 0;
      for (const item of due) {
        const row = load(guildId, item.id);
        if (row && expireRow(row, nowIso(now))) count += 1;
      }
      return count;
    });
  }

  function create(input: CreateNotification): { id: string; created: boolean } {
    return withImmediate(sqlite, () => {
      const existing = sqlite
        .prepare("SELECT id FROM notifications WHERE guild_id = ? AND recipient_user_id = ? AND dedupe_key = ?")
        .get(input.guildId, input.recipientUserId, input.dedupeKey) as { id: string } | undefined;
      if (existing) return { id: existing.id, created: false };
      const id = newId("n");
      const timestamp = input.createdAt ?? nowIso();
      try {
        sqlite
          .prepare(
            `INSERT INTO notifications (
              guild_id, id, recipient_user_id, kind, interactive, title, summary, icon, payload_json,
              subject_type, subject_id, dedupe_key, created_at, expires_at, read_at, resolution, resolved_at, resolved_via, state_revision
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, 1)`,
          )
          .run(
            input.guildId,
            id,
            input.recipientUserId,
            input.kind,
            input.interactive ? 1 : 0,
            input.title,
            input.summary,
            input.icon,
            JSON.stringify(input.payload),
            input.subjectType ?? null,
            input.subjectId ?? null,
            input.dedupeKey,
            timestamp,
            input.expiresAt ?? null,
          );
        sqlite
          .prepare(
            `INSERT INTO notification_deliveries (
              guild_id, id, notification_id, channel, status, attempts, rendered_revision, sync_attempts
            ) VALUES (?, ?, ?, 'discord_dm', 'pending', 0, 0, 0)`,
          )
          .run(input.guildId, newId("y"), id);
      } catch (error) {
        if (!isConstraint(error)) throw error;
        const raced = sqlite
          .prepare("SELECT id FROM notifications WHERE guild_id = ? AND recipient_user_id = ? AND dedupe_key = ?")
          .get(input.guildId, input.recipientUserId, input.dedupeKey) as { id: string } | undefined;
        if (!raced) throw error;
        return { id: raced.id, created: false };
      }
      return { id, created: true };
    });
  }

  function unreadCount(guildId: string, userId: string): number {
    const row = sqlite
      .prepare("SELECT COUNT(*) AS count FROM notifications WHERE guild_id = ? AND recipient_user_id = ? AND read_at IS NULL")
      .get(guildId, userId) as { count: number };
    return row.count;
  }

  function list(input: { guildId: string; userId: string; filter?: string; limit?: number; cursor?: string; now?: Date }) {
    const filter = input.filter ?? "all";
    if (!isNotificationFilter(filter)) throw new AppError("INVALID", "That notification filter is not available.", 422);
    const limit = input.limit === undefined ? DEFAULT_PAGE : input.limit;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE) {
      throw new AppError("INVALID", "Ask for between 1 and 50 notifications.", 422);
    }
    const cursor = input.cursor ? decodeNotificationCursor(input.cursor) : null;
    if (input.cursor && !cursor) throw new AppError("INVALID", "That page cursor is not valid.", 422);
    const now = input.now ?? new Date();
    expireVisible(input.guildId, input.userId, now);
    const filters = ["guild_id = ?", "recipient_user_id = ?"];
    const params: (string | number)[] = [input.guildId, input.userId];
    if (filter === "unread") filters.push("read_at IS NULL");
    if (filter === "informational") filters.push("interactive = 0");
    if (filter === "interactive") filters.push("interactive = 1");
    if (cursor) {
      filters.push("(created_at < ? OR (created_at = ? AND id < ?))");
      params.push(cursor.createdAt, cursor.createdAt, cursor.id);
    }
    const rows = sqlite
      .prepare(
        `SELECT * FROM notifications
         WHERE ${filters.join(" AND ")}
         ORDER BY created_at DESC, id DESC
         LIMIT ?`,
      )
      .all(...params, limit + 1) as NotificationRow[];
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const nextCursor = rows.length > limit && last ? encodeNotificationCursor(last.created_at, last.id) : null;
    return {
      notifications: page.map((row) => present(row, false)),
      nextCursor,
      unreadCount: unreadCount(input.guildId, input.userId),
    };
  }

  function summary(guildId: string, userId: string, now = new Date()) {
    expireVisible(guildId, userId, now);
    const rows = sqlite
      .prepare(
        `SELECT * FROM notifications
         WHERE guild_id = ? AND recipient_user_id = ?
         ORDER BY created_at DESC, id DESC
         LIMIT ?`,
      )
      .all(guildId, userId, SUMMARY_LIMIT) as NotificationRow[];
    return { unreadCount: unreadCount(guildId, userId), notifications: rows.map((row) => present(row, false)) };
  }

  function get(guildId: string, userId: string, id: string, now = new Date()): NotificationView {
    expireVisible(guildId, userId, now);
    return present(requireRow(guildId, userId, id));
  }

  function markRead(guildId: string, userId: string, id: string, now = new Date()): NotificationView {
    expireVisible(guildId, userId, now);
    const row = requireRow(guildId, userId, id);
    if (!row.read_at) {
      sqlite
        .prepare("UPDATE notifications SET read_at = ? WHERE guild_id = ? AND id = ? AND recipient_user_id = ? AND read_at IS NULL")
        .run(nowIso(now), guildId, id, userId);
    }
    return present(requireRow(guildId, userId, id));
  }

  function respond(input: { guildId: string; userId: string; id: string; action: string; via: Exclude<ResolvedVia, "system">; now?: Date; attestation?: KindContext["attestation"] }): NotificationView {
    const committed: RespondStatus = withImmediate(sqlite, () => {
      const timestamp = nowIso(input.now ?? new Date());
      const row = load(input.guildId, input.id);
      if (!row || row.recipient_user_id !== input.userId) {
        throw new AppError("NOT_FOUND", "That notification is not in this server.", 404);
      }
      if (row.resolution) return { status: "already", resolution: row.resolution };
      if (row.interactive !== 1) throw new AppError("INVALID", "That notification does not take a response.", 422);
      if (row.expires_at && row.expires_at <= timestamp) {
        if (expireRow(row, timestamp)) return { status: "expired" };
        const again = load(input.guildId, input.id);
        if (again?.resolution) return { status: "already", resolution: again.resolution };
        throw new AppError("CONFLICT", "That offer is no longer open.", 409);
      }
      const handler = kinds.get(row.kind);
      if (!handler?.apply) throw new AppError("INVALID", "That notification does not take a response.", 422);
      const payload = parsePayload(row.payload_json);
      const applied = handler.apply({
        guildId: row.guild_id,
        notificationId: row.id,
        recipientUserId: row.recipient_user_id,
        subjectId: row.subject_id,
        payload,
        action: input.action,
        via: input.via,
        now: timestamp,
        attestation: input.attestation,
      });
      if (!stamp(row.guild_id, row.id, applied.resolution, input.via, timestamp)) {
        const again = load(input.guildId, input.id);
        return { status: "already", resolution: again?.resolution ?? applied.resolution };
      }
      return { status: "resolved" };
    });
    if (committed.status === "expired") throw new AppError("CONFLICT", "That offer has expired.", 409);
    if (committed.status === "already") {
      const handler = kinds.get(load(input.guildId, input.id)?.kind ?? "");
      const label = (handler?.outcomeLabel(committed.resolution) ?? committed.resolution).toLowerCase();
      throw new AppError("CONFLICT", `That notification was already ${label}.`, 409);
    }
    return present(requireRow(input.guildId, input.userId, input.id));
  }

  function expireDue(now = new Date(), limit = 25): number {
    const due = sqlite
      .prepare(
        `SELECT guild_id, id FROM notifications
         WHERE resolution IS NULL AND expires_at IS NOT NULL AND expires_at <= ?
         ORDER BY expires_at
         LIMIT ?`,
      )
      .all(nowIso(now), limit) as { guild_id: string; id: string }[];
    let count = 0;
    for (const item of due) {
      const expired = withImmediate(sqlite, () => {
        const row = load(item.guild_id, item.id);
        return Boolean(row && expireRow(row, nowIso(now)));
      });
      if (expired) count += 1;
    }
    return count;
  }

  function noteRendered(guildId: string, messageId: string, revision: number): void {
    sqlite
      .prepare(
        `UPDATE notification_deliveries
         SET rendered_revision = ?, sync_attempts = 0, sync_next_attempt_at = NULL
         WHERE guild_id = ? AND discord_message_id = ? AND rendered_revision < ?`,
      )
      .run(revision, guildId, messageId, revision);
  }

  function presentById(guildId: string, id: string): NotificationView | null {
    const row = load(guildId, id);
    return row ? present(row) : null;
  }

  return {
    register,
    setActionVisible(fn: (kind: string) => boolean) {
      actionVisible = fn;
    },
    create,
    list,
    summary,
    get,
    markRead,
    respond,
    resolve,
    expireDue,
    expireVisible,
    noteRendered,
    presentById,
  };
}

export type NotificationDomain = ReturnType<typeof createNotifications>;

function linkedCorporation(
  sqlite: SqliteDatabase,
  row: NotificationRow,
  detail: { label: string; companyId?: string },
): { companyId: string | null; channelId: string | null } {
  if (detail.label !== "Corporation") return { companyId: null, channelId: null };
  const stored = companyIdSchema.safeParse(detail.companyId);
  const candidate = stored.success ? stored.data : companyFromSubject(sqlite, row.guild_id, row.subject_type, row.subject_id);
  if (!companyIdSchema.safeParse(candidate).success) return { companyId: null, channelId: null };
  const company = sqlite.prepare("SELECT status FROM companies WHERE guild_id = ? AND id = ?").get(row.guild_id, candidate) as
    | { status: string }
    | undefined;
  if (!company) return { companyId: null, channelId: null };
  const publication = sqlite
    .prepare("SELECT thread_id FROM corporation_publications WHERE guild_id = ? AND company_id = ?")
    .get(row.guild_id, candidate) as { thread_id: string | null } | undefined;
  const channelId = publication?.thread_id && snowflakeSchema.safeParse(publication.thread_id).success ? publication.thread_id : null;
  return { companyId: company.status === "active" ? candidate : null, channelId };
}

function companyFromSubject(sqlite: SqliteDatabase, guildId: string, subjectType: string | null, subjectId: string | null): string | null {
  if (!subjectId) return null;
  if (subjectType === "job_offer") {
    const offer = sqlite.prepare("SELECT company_id FROM job_offers WHERE guild_id = ? AND id = ?").get(guildId, subjectId) as
      | { company_id: string }
      | undefined;
    return offer?.company_id ?? null;
  }
  if (subjectType === "company_membership") {
    const membership = sqlite.prepare("SELECT company_id FROM company_memberships WHERE guild_id = ? AND id = ?").get(guildId, subjectId) as
      | { company_id: string }
      | undefined;
    return membership?.company_id ?? null;
  }
  if (subjectType === "share_offer") {
    const offer = sqlite.prepare("SELECT company_id FROM share_offers WHERE guild_id = ? AND id = ?").get(guildId, subjectId) as
      | { company_id: string }
      | undefined;
    return offer?.company_id ?? null;
  }
  return null;
}

function pendingShareSummary(
  row: { kind: string },
  details: { label: string; value: string; display: string }[],
  payload: NotificationPayload,
): string | null {
  if (row.kind !== "share_offer") return null;
  const company = details.find((detail) => detail.label === "Corporation")?.display ?? payload.source ?? null;
  const sharesValue = details.find((detail) => detail.label === "Shares")?.value;
  const shares = sharesValue ? Number(sharesValue) : Number.NaN;
  const price = details.find((detail) => detail.label === "Price");
  if (!company || !Number.isSafeInteger(shares) || shares <= 0 || !price) return null;
  const sharesLabel = shareCountLabel(shares);
  if (price.value === "0" || price.display === "Gift") return `Gift of ${sharesLabel} of ${company}.`;
  return `${sharesLabel} of ${company} for ${price.display}.`;
}

function pendingShareBody(
  row: { kind: string },
  details: { label: string; value: string; display: string }[],
  payload: NotificationPayload,
): string | null {
  return pendingShareSummary(row, details, payload);
}

function displayDetail(
  sqlite: SqliteDatabase,
  guildId: string,
  detail: { type: string; value: string },
  unit: ReturnType<typeof moneyUnitFor>,
  symbol: string,
): string {
  if (detail.type === "money") {
    const amount = Number(detail.value);
    if (!Number.isSafeInteger(amount)) return detail.value;
    return formatMoney(amount, unit, symbol);
  }
  if (detail.type === "user") return displayUser(sqlite, detail.value, { guildId });
  if (detail.type === "datetime") {
    const parsed = Date.parse(detail.value);
    if (Number.isNaN(parsed)) return detail.value;
    return `${new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(parsed)} UTC`;
  }
  return detail.value;
}

function pausedGovernanceNote(row: NotificationRow, mutable: boolean, body: string | null): string | null {
  if (row.resolution || mutable || (row.kind !== "share_offer" && row.kind !== "ceo_offer")) return body;
  const note = "Governance actions are temporarily unavailable.";
  return body ? `${body}\n\n${note}` : note;
}

function isConstraint(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && String((error as { code: unknown }).code).includes("CONSTRAINT");
}

export type { NotificationFilter };
