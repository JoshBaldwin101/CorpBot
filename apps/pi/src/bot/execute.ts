import { formatDuration } from "@corpbot/shared";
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
  return "Type / in the chat box to see everything CorpBot can do.";
}

export type SlashReply = { content: string; ephemeral: boolean };

export function executeCommand(services: Services, call: SlashCall): SlashReply {
  try {
    return { content: dispatch(services, call), ephemeral: false };
  } catch (error) {
    if (error instanceof AppError) return { content: error.message, ephemeral: true };
    throw error;
  }
}

export function executeSlash(services: Services, call: SlashCall): string {
  return executeCommand(services, call).content;
}

function dispatch(services: Services, call: SlashCall): string {
  if (!call.guildId) {
    return `Corp Inc. keeps a separate ledger in each server. Open ${call.origin} and choose one.`;
  }
  if (call.name === "company") throw new AppError("INVALID", "That command is now /corporation.", 422);
  if (call.name === "work" || call.name === "w") return runWork(services, call, call.guildId);
  if (call.name === "balance" || call.name === "bal") return runBalance(services, call, call.guildId);
  if (call.name === "pay") return runPay(services, call, call.guildId);
  if (call.name === "corporation") return runCorporation(services, call, call.guildId);
  if (call.name === "setup") return `Configure this server at ${call.origin}/app/${call.guildId}/settings`;
  if (call.name === "status") return "CorpBot is online. The ledger for this server is available.";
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

function runWork(services: Services, call: SlashCall, guildId: string): string {
  const result = services.economy.work({
    guildId,
    person: call.user,
    idempotencyKey: call.idempotencyKey,
  });
  const next = result.nextEligibleAt ? ` Next wage ${formatDuration(Math.ceil((Date.parse(result.nextEligibleAt) - Date.now()) / 1000))}.` : "";
  return `Issued ${result.award} ${result.currencySymbol}. Balance ${result.balance} ${result.currencySymbol}.${next}`;
}

function runBalance(services: Services, call: SlashCall, guildId: string): string {
  const target = isPerson(call.options.user) ? call.options.user : undefined;
  const result = services.economy.balance(guildId, target?.userId ?? call.user.userId);
  if (!target) return `Balance ${result.balance} ${result.currencySymbol}.`;
  const name = target.globalName || target.username;
  return `${name} has ${result.balance} ${result.currencySymbol}.`;
}

function runPay(services: Services, call: SlashCall, guildId: string): string {
  const user = call.options.user;
  const amount = call.options.amount;
  if (!isPerson(user) || typeof amount !== "number") throw new AppError("INVALID", "Name a member and a whole amount.", 422);
  const result = services.economy.transfer({
    guildId,
    from: call.user,
    to: user,
    amount,
    idempotencyKey: call.idempotencyKey,
  });
  return `Transferred ${result.amount} ${result.currencySymbol}. Your balance is ${result.fromBalance} ${result.currencySymbol}.`;
}

function runCorporation(services: Services, call: SlashCall, guildId: string): string {
  const sub = call.subcommand ?? "";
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
    return `${published.name} is queued for the server forum.`;
  }
  if (!company) throw new AppError("INVALID", "Name the corporation.", 422);
  if (sub === "info") {
    const found = services.companies.resolve(guildId, company);
    const detail = services.companies.detail(guildId, found.id, call.user.userId);
    const holding = detail.listingStatus === "public" ? "Publicly listed" : "Privately held";
    return `${detail.name}. ${holding}. Chief executive ${detail.ceoName}. Treasury ${detail.treasury}. Members ${detail.memberCount}. Founder holds ${detail.founderShares} of ${detail.issuedShares}.`;
  }
  if (sub === "join") {
    const joined = services.companies.join({ guildId, person: call.user, company, idempotencyKey: call.idempotencyKey });
    return joined.already ? `You already work at ${joined.name}.` : `You joined ${joined.name}.`;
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
  if (sub === "deposit") {
    const amount = call.options.amount;
    if (typeof amount !== "number") throw new AppError("INVALID", "Name a whole amount.", 422);
    const result = services.companies.deposit({ guildId, person: call.user, company, amount, idempotencyKey: call.idempotencyKey }) as {
      name: string;
      amount: number;
      treasuryBalance: number;
      walletBalance: number;
    };
    return `Deposited ${result.amount} to ${result.name}. Treasury ${result.treasuryBalance}. Your balance ${result.walletBalance}.`;
  }
  if (sub === "pay") {
    const user = call.options.user;
    const amount = call.options.amount;
    if (!isPerson(user) || typeof amount !== "number") throw new AppError("INVALID", "Name a member and a whole amount.", 422);
    const result = services.companies.pay({
      guildId,
      actor: call.user,
      recipient: user,
      company,
      amount,
      idempotencyKey: call.idempotencyKey,
    }) as { name: string; amount: number; treasuryBalance: number };
    return `Paid ${result.amount} from ${result.name}. Treasury ${result.treasuryBalance}.`;
  }
  throw new AppError("INVALID", "That corporation action is not available.", 422);
}

function isPerson(value: unknown): value is PersonRef {
  return typeof value === "object" && value !== null && "userId" in value && typeof (value as PersonRef).userId === "string";
}

export const WORK_SLASH_NAMES = ["work", "w"] as const;
