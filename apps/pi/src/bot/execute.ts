import { formatCorporateEfficiency, formatDuration, formatMoney, moneyUnitFor } from "@corpbot/shared";
import { AppError } from "../errors.js";
import type { Services } from "../domains/services.js";

export type PersonRef = { userId: string; username: string; globalName?: string | null; isBot?: boolean };

export type SlashCall = {
  name: string;
  subcommand?: string;
  guildId: string | null;
  user: PersonRef;
  options: Record<string, string | number | PersonRef | undefined>;
  idempotencyKey: string;
  origin: string;
};

export type PrefixCommand = "work" | "balance" | "setup" | "status" | "help";

export type PrefixInvocation = {
  command: PrefixCommand;
  targetUserId?: string;
};

const PREFIX_COMMANDS: Record<string, PrefixCommand> = {
  w: "work",
  work: "work",
  bal: "balance",
  balance: "balance",
  setup: "setup",
  status: "status",
  help: "help",
};

const USER_MENTION = /^<@!?(\d+)>$/;

export function parsePrefix(content: string): PrefixInvocation | null {
  const text = content.trim();
  if (!text.startsWith("!")) return null;
  const [word, ...args] = text.slice(1).split(/\s+/).filter((part) => part.length > 0);
  const command = word ? PREFIX_COMMANDS[word.toLowerCase()] : undefined;
  if (!command) return null;
  if (command === "balance") {
    const mentionText = args[0];
    if (args.length === 0) return { command };
    if (args.length !== 1 || !mentionText) return null;
    const targetUserId = USER_MENTION.exec(mentionText)?.[1];
    return targetUserId ? { command, targetUserId } : null;
  }
  return args.length === 0 ? { command } : null;
}

export function helpText(): string {
  return "Type / in the chat box to see everything CorpBot can do. Pay a member or a corporation with /pay.";
}

export type SlashReply = { content: string; ephemeral: boolean; confirmIntentId?: string; queuedNotification?: boolean };

type DispatchBody = { content: string; ephemeral?: boolean; confirmIntentId?: string; queuedNotification?: boolean };

export function executeCommand(services: Services, call: SlashCall): SlashReply {
  try {
    const result = dispatch(services, call);
    return {
      content: result.content,
      ephemeral: result.ephemeral ?? false,
      confirmIntentId: result.confirmIntentId,
      queuedNotification: result.queuedNotification,
    };
  } catch (error) {
    if (error instanceof AppError) return { content: error.message, ephemeral: true };
    throw error;
  }
}

export function executeSlash(services: Services, call: SlashCall): string {
  return executeCommand(services, call).content;
}

function dispatch(services: Services, call: SlashCall): DispatchBody {
  if (!call.guildId) {
    return { content: `Corp Inc. keeps a separate ledger in each server. Open ${call.origin} and choose one.` };
  }
  if (call.name === "company") throw new AppError("INVALID", "That command is now /corporation.", 422);
  if (call.name === "work" || call.name === "w") return { content: runWork(services, call, call.guildId) };
  if (call.name === "balance" || call.name === "bal") return { content: runBalance(services, call, call.guildId) };
  if (call.name === "pay") return runPay(services, call, call.guildId);
  if (call.name === "corporation" && call.subcommand === "offer-employment") return runOffer(services, call, call.guildId);
  if (call.name === "corporation") return { content: runCorporation(services, call, call.guildId) };
  if (call.name === "setup") return { content: `Configure this server at ${call.origin}/app/${call.guildId}/settings` };
  if (call.name === "status") return { content: "CorpBot is online. The ledger for this server is available." };
  throw new AppError("INVALID", "That command is not on the books.", 422);
}

export function executePrefix(
  services: Services,
  call: Omit<SlashCall, "name" | "subcommand" | "options"> & { invocation: PrefixInvocation; target?: PersonRef },
): string {
  if (call.invocation.command === "help") return helpText();
  const options: SlashCall["options"] = {};
  if (call.invocation.command === "balance" && call.invocation.targetUserId) {
    options.user =
      call.target?.userId === call.invocation.targetUserId
        ? call.target
        : { userId: call.invocation.targetUserId, username: "Member" };
  }
  return executeSlash(services, {
    name: call.invocation.command,
    guildId: call.guildId,
    user: call.user,
    options,
    idempotencyKey: call.idempotencyKey,
    origin: call.origin,
  });
}

type WorkReply = {
  award: number;
  balance: number;
  currencySymbol: string;
  nextEligibleAt: string | null;
  employerName: string | null;
  corporateRevenue: number;
};

export function formatWorkReply(result: WorkReply, corporateRevenueRateBps: number, now = Date.now()): string {
  const amount = (value: number) => `${value} ${result.currencySymbol}`;
  const next = result.nextEligibleAt ? ` Next wage ${formatDuration(Math.ceil((Date.parse(result.nextEligibleAt) - now) / 1000))}.` : "";
  const tail = `Earned ${amount(result.award)}. Your balance is ${amount(result.balance)}.${next}`;
  if (!result.employerName) return `Worked independently. ${tail}`;
  const revenue =
    corporateRevenueRateBps > 0 ? `Generated ${amount(result.corporateRevenue)} in corporate revenue. ` : "";
  return `Worked for ${result.employerName}. ${revenue}${tail}`;
}

function runWork(services: Services, call: SlashCall, guildId: string): string {
  const result = services.economy.work({
    guildId,
    person: call.user,
    idempotencyKey: call.idempotencyKey,
    employer: call.name === "work" && typeof call.options.employer === "string" ? call.options.employer : undefined,
  });
  return formatWorkReply(result, services.universe.getSettings(guildId).corporateRevenueRateBps);
}

function runBalance(services: Services, call: SlashCall, guildId: string): string {
  const target = isPerson(call.options.user) ? call.options.user : undefined;
  const result = services.economy.balance(guildId, target?.userId ?? call.user.userId);
  if (!target) return `Balance ${result.balance} ${result.currencySymbol}.`;
  const name = target.globalName || target.username;
  return `${name} has ${result.balance} ${result.currencySymbol}.`;
}

function runPay(services: Services, call: SlashCall, guildId: string): DispatchBody {
  const amount = call.options.amount;
  if (typeof amount !== "number") throw new AppError("INVALID", "Name a whole amount.", 422);
  const outcome = services.payments.pay({
    guildId,
    actor: call.user,
    amount,
    recipient: isPerson(call.options.user) ? call.options.user : null,
    corporationId: typeof call.options.corporation === "string" ? call.options.corporation : null,
    fromCompanyId: typeof call.options.from === "string" ? call.options.from : null,
    memo: typeof call.options.memo === "string" ? call.options.memo : null,
    idempotencyKey: call.idempotencyKey,
  });
  if (outcome.kind === "preview") return { content: outcome.content, ephemeral: true, confirmIntentId: outcome.intentId };
  if (outcome.kind === "closed") return { content: outcome.content, ephemeral: true };
  return { content: outcome.content };
}

function runOffer(services: Services, call: SlashCall, guildId: string): DispatchBody {
  const company = typeof call.options.corporation === "string" ? call.options.corporation : "";
  const wage = call.options.wage;
  const recipient = isPerson(call.options.user) ? call.options.user : undefined;
  if (!company) throw new AppError("INVALID", "Name the corporation.", 422);
  if (typeof wage !== "number") throw new AppError("INVALID", "Name a daily wage.", 422);
  if (!recipient) throw new AppError("INVALID", "Name the person you are hiring.", 422);
  const sent = services.jobOffers.send({
    guildId,
    actor: call.user,
    company,
    recipient,
    wage,
    idempotencyKey: call.idempotencyKey,
  });
  const settings = services.universe.getSettings(guildId);
  const amount = formatMoney(sent.wage, moneyUnitFor(settings.currencyName, settings.currencySymbol), settings.currencySymbol);
  const name = recipient.globalName || recipient.username;
  return {
    content: `Offered ${name} ${amount} a day at ${sent.name}. The offer expires in 7 days.`,
    ephemeral: true,
    queuedNotification: true,
  };
}

function runCorporation(services: Services, call: SlashCall, guildId: string): string {
  const sub = call.subcommand ?? "";
  if (sub === "deposit") throw new AppError("INVALID", "Pay a corporation with /pay amount:25 corporation:Name.", 422);
  if (sub === "pay") throw new AppError("INVALID", "Pay a member from a treasury with /pay amount:75 from:Name user:@member.", 422);
  const company = typeof call.options.corporation === "string" ? call.options.corporation : typeof call.options.company === "string" ? call.options.company : "";
  if (sub === "create" || sub === "profile-edit") throw new AppError("INVALID", "Confirm that corporation action from its preview.", 422);
  if (sub === "profile-remove-logo") {
    if (!company) throw new AppError("INVALID", "Name the corporation.", 422);
    const removed = services.companies.removeLogo({ guildId, actorUserId: call.user.userId, company });
    return `${removed.name} no longer has a logo.`;
  }
  if (sub === "profile-publish") {
    if (!company) throw new AppError("INVALID", "Name the corporation.", 422);
    const published = services.companies.requestPublish({ guildId, actorUserId: call.user.userId, company, asAdmin: false });
    return `${published.name} will be posted in the server forum.`;
  }
  if (!company) throw new AppError("INVALID", "Name the corporation.", 422);
  if (sub === "info") {
    const found = services.companies.resolve(guildId, company);
    const detail = services.companies.detail(guildId, found.id, call.user.userId);
    const holding = detail.listingStatus === "public" ? "Publicly listed" : "Privately held";
    return `${detail.name}. ${holding}. Chief executive ${detail.ceoName}. Treasury ${detail.treasury}. Members ${detail.memberCount}. Founder holds ${detail.founderShares} of ${detail.issuedShares}. Corporate efficiency ${formatCorporateEfficiency(detail.corporateEfficiency)}.`;
  }
  if (sub === "join") {
    throw new AppError("INVALID", "Corporations are invite only. A chief executive has to offer the job.", 422);
  }
  if (sub === "leave") {
    const left = services.companies.leave({ guildId, person: call.user, company, idempotencyKey: call.idempotencyKey });
    return `You left ${left.name}.`;
  }
  if (sub === "members") {
    const page = typeof call.options.page === "number" ? call.options.page : 1;
    const listed = services.companies.members(guildId, company, page);
    const lines = listed.members.map((member) => member.name).join(", ") || "No members.";
    return `${listed.name} members, page ${listed.page} of ${listed.pageCount}: ${lines}`;
  }
  throw new AppError("INVALID", "That corporation action is not available.", 422);
}

function isPerson(value: unknown): value is PersonRef {
  return typeof value === "object" && value !== null && "userId" in value && typeof (value as PersonRef).userId === "string";
}

export const WORK_SLASH_NAMES = ["work", "w"] as const;
