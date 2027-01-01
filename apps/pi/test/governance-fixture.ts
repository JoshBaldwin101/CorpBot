import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_GOVERNANCE_POLICY, type GovernancePolicy } from "@corpbot/shared";
import { createAttestation, type AttestationPurpose } from "../src/governance/attestation.js";
import { openDatabase, type SqliteDatabase } from "../src/db/connection.js";
import { defaultMigrationsDir, migrate } from "../src/db/migrate.js";
import { createServices, type Services } from "../src/domains/services.js";
import { newId } from "../src/ids.js";
import { GUILD_A, USER_A, person, primeWork, walletBalance } from "./helpers.js";

export const USER_C = "200000000000000003";
export const USER_D = "200000000000000004";

export type Governed = {
  dir: string;
  dbPath: string;
  sqlite: SqliteDatabase;
  services: Services;
  policy: GovernancePolicy;
  now: () => Date;
  advance: (ms: number) => void;
  reopen: () => void;
  close: () => void;
};

export function openGoverned(policy: GovernancePolicy = DEFAULT_GOVERNANCE_POLICY): Governed {
  const dir = mkdtempSync(join(tmpdir(), "corpbot-gov-"));
  const dbPath = join(dir, "corpbot.sqlite");
  let now = new Date("2026-06-01T00:00:00.000Z");
  const clock = () => now;
  const sqlite = openDatabase(dbPath);
  migrate(sqlite, defaultMigrationsDir());
  const services = createServices(sqlite, { governanceEnabled: true, clock, policy });
  const app: Governed = {
    dir,
    dbPath,
    sqlite,
    services,
    policy,
    now: () => now,
    advance(ms: number) {
      now = new Date(now.getTime() + ms);
    },
    reopen() {
      try {
        app.sqlite.close();
      } catch {
        // The race parent closes the connection before forking workers.
      }
      app.sqlite = openDatabase(dbPath);
      app.services = createServices(app.sqlite, { governanceEnabled: true, clock, policy });
    },
    close() {
      app.sqlite.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
  return app;
}

export function attest(
  app: Governed,
  userId: string,
  purpose: AttestationPurpose,
  status: "member" | "absent" | "unknown" = "member",
  isBot = false,
  pending = false,
) {
  return createAttestation({
    guildId: GUILD_A,
    subjectUserId: userId,
    purpose,
    lookup: { status, username: userId, isBot, pending },
    lookedUpAt: app.now(),
  });
}

export function fund(app: Governed, userId: string, username: string, times = 1): void {
  for (let index = 0; index < times; index += 1) {
    app.services.economy.work({ guildId: GUILD_A, person: person(userId, username), idempotencyKey: `fund-${userId}-${index}-${app.now().toISOString()}` });
  }
}

export function found(app: Governed, name = "Harbor"): { companyId: string } {
  primeWork(app.services, GUILD_A, 500, 0);
  fund(app, USER_A, "ada");
  return app.services.companies.create({ guildId: GUILD_A, founder: person(USER_A, "ada"), name, idempotencyKey: `found-${name}` });
}

export function setShares(sqlite: SqliteDatabase, companyId: string, holders: { userId: string; shares: number }[]): void {
  const issued = holders.reduce((total, holder) => total + holder.shares, 0);
  const shareClass = sqlite.prepare("SELECT id FROM company_share_classes WHERE guild_id = ? AND company_id = ?").get(GUILD_A, companyId) as { id: string };
  sqlite.prepare("UPDATE company_share_classes SET issued = ? WHERE guild_id = ? AND company_id = ?").run(issued, GUILD_A, companyId);
  sqlite.prepare("DELETE FROM share_holdings WHERE guild_id = ? AND company_id = ?").run(GUILD_A, companyId);
  const insert = sqlite.prepare(
    `INSERT INTO share_holdings (guild_id, id, company_id, share_class_id, holder_type, holder_user_id, holder_company_id, shares)
     VALUES (?, ?, ?, ?, 'user', ?, NULL, ?)`,
  );
  for (const holder of holders) {
    if (holder.shares <= 0) continue;
    insert.run(GUILD_A, newId("h"), companyId, shareClass.id, holder.userId, holder.shares);
  }
}

export function holding(sqlite: SqliteDatabase, companyId: string, userId: string): number {
  const row = sqlite.prepare("SELECT shares FROM share_holdings WHERE guild_id = ? AND company_id = ? AND holder_user_id = ?").get(GUILD_A, companyId, userId) as
    | { shares: number }
    | undefined;
  return row?.shares ?? 0;
}

export function treasury(sqlite: SqliteDatabase, companyId: string): number {
  const row = sqlite.prepare("SELECT balance FROM accounts WHERE guild_id = ? AND owner_company_id = ? AND kind = 'company_treasury'").get(GUILD_A, companyId) as
    | { balance: number }
    | undefined;
  return row?.balance ?? 0;
}

export function ceo(sqlite: SqliteDatabase, companyId: string): string | null {
  return (sqlite.prepare("SELECT ceo_user_id AS id FROM companies WHERE guild_id = ? AND id = ?").get(GUILD_A, companyId) as { id: string | null }).id;
}

export function assertBooks(sqlite: SqliteDatabase, companyId: string, treasuryBefore: number): void {
  const issued = (sqlite.prepare("SELECT issued FROM company_share_classes WHERE guild_id = ? AND company_id = ?").get(GUILD_A, companyId) as { issued: number }).issued;
  const holdings = sqlite.prepare("SELECT holder_user_id AS userId, shares FROM share_holdings WHERE guild_id = ? AND company_id = ?").all(GUILD_A, companyId) as {
    userId: string;
    shares: number;
  }[];
  const sum = holdings.reduce((total, row) => total + row.shares, 0);
  if (sum !== issued) throw new Error(`holdings ${sum} != issued ${issued}`);
  if (holdings.some((row) => row.shares < 0)) throw new Error("negative holding");
  const ballots = sqlite.prepare(
    `SELECT voter_user_id AS voter, weight FROM succession_ballots
     WHERE guild_id = ? AND process_id IN (SELECT id FROM succession_processes WHERE guild_id = ? AND company_id = ? AND status = 'active')`,
  ).all(GUILD_A, GUILD_A, companyId) as { voter: string; weight: number }[];
  const weight = ballots.reduce((total, row) => total + row.weight, 0);
  if (weight > issued) throw new Error(`committed ${weight} exceeds ${issued}`);
  for (const ballot of ballots) {
    if (ballot.weight > holding(sqlite, companyId, ballot.voter)) throw new Error("weight exceeds holding");
  }
  const active = (sqlite.prepare("SELECT COUNT(*) AS count FROM succession_processes WHERE guild_id = ? AND company_id = ? AND status = 'active'").get(GUILD_A, companyId) as { count: number }).count;
  const rounds = (sqlite.prepare("SELECT COUNT(*) AS count FROM succession_rounds WHERE guild_id = ? AND company_id = ? AND closed_at IS NULL").get(GUILD_A, companyId) as { count: number }).count;
  const offers = (sqlite.prepare("SELECT COUNT(*) AS count FROM ceo_offers WHERE guild_id = ? AND company_id = ? AND status = 'pending'").get(GUILD_A, companyId) as { count: number }).count;
  if (active > 1 || rounds > 1 || offers > 1) throw new Error("too many succession rows");
  if (offers === 1 && rounds !== 0) throw new Error("pending offer overlaps voting");
  if (ceo(sqlite, companyId) === null && active !== 1) throw new Error("vacancy without a succession");
  const wallets = sqlite.prepare("SELECT balance FROM accounts WHERE guild_id = ? AND kind = 'user_wallet'").all(GUILD_A) as { balance: number }[];
  if (wallets.some((row) => row.balance < 0)) throw new Error("negative wallet");
  if (treasury(sqlite, companyId) !== treasuryBefore) throw new Error("treasury changed");
  const unbalanced = sqlite.prepare(
    `SELECT transaction_id, SUM(delta) AS total FROM ledger_entries WHERE guild_id = ? GROUP BY transaction_id HAVING total <> 0`,
  ).get(GUILD_A);
  if (unbalanced) throw new Error("ledger is unbalanced");
}

export function shareTradeCount(sqlite: SqliteDatabase): number {
  return (sqlite.prepare("SELECT COUNT(*) AS count FROM ledger_transactions WHERE guild_id = ? AND operation_type = 'share_trade'").get(GUILD_A) as { count: number }).count;
}

export function createOffer(gov: Governed, companyId: string, sellerUserId: string, recipientUserId: string, shares: number, price: number, requestId: string) {
  return gov.services.governance.createShareOffer({
    guildId: GUILD_A,
    sellerUserId,
    companyId,
    recipient: attest(gov, recipientUserId, "share_recipient"),
    shares,
    price,
    requestId,
  });
}

export function acceptOffer(gov: Governed, offerId: string, buyerUserId: string) {
  const notificationId = (gov.sqlite.prepare("SELECT notification_id AS id FROM share_offers WHERE id = ?").get(offerId) as { id: string }).id;
  return gov.services.notifications.respond({
    guildId: GUILD_A,
    userId: buyerUserId,
    id: notificationId,
    action: "accept",
    via: "web",
    now: gov.now(),
    attestation: attest(gov, buyerUserId, "share_buyer"),
  });
}

export function transfer(gov: Governed, companyId: string, sellerUserId: string, buyerUserId: string, shares: number, price = 0, requestId = `xfer-${sellerUserId}-${buyerUserId}-${shares}-${gov.now().toISOString()}-${Math.random()}`) {
  const sale = createOffer(gov, companyId, sellerUserId, buyerUserId, shares, price, requestId);
  acceptOffer(gov, sale.offerId, buyerUserId);
  return sale.offerId;
}

export function castVote(gov: Governed, companyId: string, voterUserId: string, candidateUserId: string, requestId: string) {
  const current = gov.services.governance.view(GUILD_A, companyId, voterUserId);
  const restricted = current.restricted;
  if (!restricted?.processId || !restricted.roundId) throw new Error("no open round");
  return gov.services.governance.vote({
    guildId: GUILD_A,
    voterUserId,
    companyId,
    processId: restricted.processId,
    roundId: restricted.roundId,
    candidateUserId,
    requestId,
    voter: attest(gov, voterUserId, "voter"),
    candidate: candidateUserId === ceo(gov.sqlite, companyId) ? undefined : attest(gov, candidateUserId, "candidate"),
  });
}

export function openElection(gov: Governed, companyId: string, actorUserId: string, requestId: string) {
  const current = gov.services.governance.view(GUILD_A, companyId, actorUserId);
  return gov.services.governance.start({
    guildId: GUILD_A,
    actorUserId,
    companyId,
    requestId,
    basisProcessId: current.restricted?.basisProcessId ?? null,
    initiator: attest(gov, actorUserId, "initiator"),
  });
}

export function acceptCeo(gov: Governed, companyId: string, recipientUserId: string) {
  const offer = gov.sqlite.prepare("SELECT notification_id AS id FROM ceo_offers WHERE guild_id = ? AND company_id = ? AND status = 'pending'").get(GUILD_A, companyId) as { id: string };
  return gov.services.notifications.respond({
    guildId: GUILD_A,
    userId: recipientUserId,
    id: offer.id,
    action: "accept",
    via: "web",
    now: gov.now(),
    attestation: attest(gov, recipientUserId, "ceo_recipient"),
  });
}

export function declineCeo(gov: Governed, companyId: string, recipientUserId: string) {
  const offer = gov.sqlite.prepare("SELECT notification_id AS id FROM ceo_offers WHERE guild_id = ? AND company_id = ? AND status = 'pending'").get(GUILD_A, companyId) as { id: string };
  return gov.services.notifications.respond({
    guildId: GUILD_A,
    userId: recipientUserId,
    id: offer.id,
    action: "decline",
    via: "discord",
    now: gov.now(),
  });
}

export function leadership(gov: Governed, companyId: string, viewerUserId: string): number {
  return gov.services.governance.view(GUILD_A, companyId, viewerUserId).restricted?.leadershipVersion ?? 0;
}

export function ensurePeople(gov: Governed, userIds: string[]) {
  for (const userId of userIds) {
    if (userId === USER_A) continue;
    fund(gov, userId, userId);
  }
}

export { walletBalance, GUILD_A, USER_A, person };
