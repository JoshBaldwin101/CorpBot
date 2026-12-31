import { DEFAULT_GUILD_SETTINGS, moneyUnitFor, type GovernancePolicy, type OverviewRange } from "@corpbot/shared";
import type { SqliteDatabase } from "../db/connection.js";
import { AppError } from "../errors.js";
import { activateGovernance, governanceActivatedAt } from "../db/compat.js";
import { GOVERNANCE_COMPLETE } from "../governance/generation.js";
import { createGovernanceGate } from "../governance/gate.js";
import { createCompanies } from "./companies.js";
import { createManage } from "./manage.js";
import { createGovernance, type Clock } from "./governance.js";
import { createEconomy } from "./economy.js";
import { createJobOffers } from "./jobOffers.js";
import { createPayments } from "./payments.js";
import { createPayroll } from "./payroll.js";
import { createNotifications } from "../notifications/service.js";
import { createSessions, type SessionView } from "./sessions.js";
import { createUniverse } from "./universe.js";
import { createCargo } from "./cargo/index.js";

export function createServices(
  sqlite: SqliteDatabase,
  options: { governanceEnabled?: boolean; clock?: Clock; policy?: GovernancePolicy; cargo?: { fetchImpl?: typeof fetch; directory?: import("../cargo/attendance-tracker.js").VoiceDirectory | null; publicWebOrigin?: string } } = {},
) {
  const universe = createUniverse(sqlite);
  const economy = createEconomy(sqlite, universe);
  const notifications = createNotifications(sqlite, universe);
  const companies = createCompanies(sqlite, universe, notifications);
  const payments = createPayments(sqlite, universe);
  const payroll = createPayroll(sqlite);
  const sessions = createSessions(sqlite, universe);
  const enabled = options.governanceEnabled === true;
  if (enabled) activateGovernance(sqlite, true, GOVERNANCE_COMPLETE);
  const gate = createGovernanceGate({
    enabled: enabled && GOVERNANCE_COMPLETE,
    complete: GOVERNANCE_COMPLETE,
    activated: Boolean(governanceActivatedAt(sqlite)),
  });
  const governance = createGovernance(sqlite, universe, notifications, companies, gate, options.clock, options.policy);
  const clock = options.clock ?? (() => new Date());
  const manage = createManage(sqlite, universe, gate, clock);
  notifications.register("share_offer", governance.shareKind);
  notifications.register("ceo_offer", governance.ceoKind);
  notifications.register("succession_notice", { actions: () => [], outcomeLabel: (resolution) => resolution });
  notifications.register("share_offer_outcome", { actions: () => [], outcomeLabel: (resolution) => resolution });
  notifications.setActionVisible((kind) => (kind === "share_offer" || kind === "ceo_offer" ? gate.canMutate() : true));
  const cargo = createCargo(sqlite, universe, notifications, clock, options.cargo);
  const jobOffers = createJobOffers(sqlite, universe, notifications);
  notifications.register("job_offer", jobOffers.kind);
  notifications.register("job_offer_outcome", jobOffers.outcomeKind);
  notifications.register("membership_ended", {
    actions() {
      return [];
    },
    outcomeLabel(resolution) {
      return resolution;
    },
  });
  notifications.register("wage_changed", {
    actions() {
      return [];
    },
    outcomeLabel(resolution) {
      return resolution;
    },
  });

  function requireKnownGuild(session: SessionView, guildId: string) {
    const known = session.guilds.find((guild) => guild.id === guildId);
    if (!known) throw new AppError("FORBIDDEN", "That server is not available to this session.", 403);
    return known;
  }

  function corporationsFor(guildId: string, userId: string) {
    try {
      return companies.listForViewer(guildId, userId);
    } catch (error) {
      console.error("overview corporations failed", error instanceof Error ? error.message : "error");
      return { status: "error" as const };
    }
  }

  return {
    universe,
    economy,
    companies,
    manage,
    clock,
    payments,
    payroll,
    sessions,
    notifications,
    jobOffers,
    cargo,
    governance,
    governanceGate: gate,
    overview(session: SessionView, guildId: string) {
      const known = requireKnownGuild(session, guildId);
      const guild = universe.getGuild(guildId);
      const installed = Boolean(guild && guild.status !== "removed");
      const settings = installed ? universe.getSettings(guildId) : DEFAULT_GUILD_SETTINGS;
      const wallet = installed
        ? (sqlite.prepare("SELECT balance FROM accounts WHERE guild_id = ? AND owner_user_id = ? AND kind = 'user_wallet'").get(guildId, session.userId) as
            | { balance: number }
            | undefined)
        : undefined;
      return {
        guildId,
        guildName: guild?.name || known.name,
        status: guild?.status ?? "not_installed",
        botInstalled: installed,
        canManage: sessions.visibleGuilds(session).find((item) => item.id === guildId)?.canManage ?? false,
        canEditSettings: sessions.visibleGuilds(session).find((item) => item.id === guildId)?.canEditSettings ?? false,
        balance: installed ? (wallet?.balance ?? 0) : null,
        currencyName: settings.currencyName,
        currencySymbol: settings.currencySymbol,
        transactions: installed ? economy.history(guildId, session.userId, 12) : [],
        basis: "cash" as const,
        asOf: new Date().toISOString(),
        moneyUnit: moneyUnitFor(settings.currencyName, settings.currencySymbol),
        features: { companiesEnabled: settings.companiesEnabled },
        corporations: installed ? corporationsFor(guildId, session.userId) : { status: "ok" as const, items: [], total: 0 },
        availableCash: null,
      };
    },
    overviewHistory(session: SessionView, guildId: string, range: OverviewRange, asOf = new Date()) {
      requireKnownGuild(session, guildId);
      const guild = universe.getGuild(guildId);
      if (!guild || guild.status === "removed") throw new AppError("NOT_FOUND", "CorpBot is not in this server.", 404);
      const settings = universe.getSettings(guildId);
      return {
        guildId,
        range,
        basis: "cash" as const,
        asOf: asOf.toISOString(),
        moneyUnit: moneyUnitFor(settings.currencyName, settings.currencySymbol),
        currencySymbol: settings.currencySymbol,
        ...economy.walletSeries(guildId, session.userId, range, asOf),
      };
    },
    transactions(session: SessionView, guildId: string, limit?: number) {
      requireKnownGuild(session, guildId);
      const guild = universe.getGuild(guildId);
      if (!guild || guild.status === "removed") return [];
      return economy.history(guildId, session.userId, limit ?? 20);
    },
  };
}

export type Services = ReturnType<typeof createServices>;
