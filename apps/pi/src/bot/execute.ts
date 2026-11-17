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

export function parsePrefix(content: string): "work" | null {
  const text = content.trim().toLowerCase();
  if (text === "!w" || text === "!work") return "work";
  return null;
}

export function executeSlash(services: Services, call: SlashCall): string {
  try {
    if (!call.guildId) {
      return `Corp Inc. keeps a separate ledger in each server. Open ${call.origin} and choose one.`;
    }
    if (call.name === "work" || call.name === "w") return runWork(services, call, call.guildId);
    if (call.name === "balance" || call.name === "bal") return runBalance(services, call, call.guildId);
    if (call.name === "pay") return runPay(services, call, call.guildId);
    if (call.name === "company") return runCompany(services, call, call.guildId);
    if (call.name === "setup") return `Configure this server at ${call.origin}/app/${call.guildId}/settings`;
    if (call.name === "status") return "CorpBot is online. The ledger for this server is available.";
    return "That command is not on the books.";
  } catch (error) {
    if (error instanceof AppError) return error.message;
    throw error;
  }
}

export function executePrefix(services: Services, call: Omit<SlashCall, "name" | "subcommand" | "options">): string {
  return executeSlash(services, { ...call, name: "work", options: {} });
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
  const result = services.economy.balance(guildId, call.user.userId);
  return `Balance ${result.balance} ${result.currencySymbol}.`;
}

function runPay(services: Services, call: SlashCall, guildId: string): string {
  const user = call.options.user;
  const amount = call.options.amount;
  if (!isPerson(user) || typeof amount !== "number") return "Name a member and a whole amount.";
  const result = services.economy.transfer({
    guildId,
    from: call.user,
    to: user,
    amount,
    idempotencyKey: call.idempotencyKey,
  });
  return `Transferred ${result.amount} ${result.currencySymbol}. Your balance is ${result.fromBalance} ${result.currencySymbol}.`;
}

function runCompany(services: Services, call: SlashCall, guildId: string): string {
  const sub = call.subcommand ?? "";
  const company = typeof call.options.company === "string" ? call.options.company : "";
  if (sub === "create") {
    const name = typeof call.options.name === "string" ? call.options.name : "";
    const created = services.companies.create({ guildId, founder: call.user, name, idempotencyKey: call.idempotencyKey });
    return `${created.name} is incorporated. You hold ${created.founderShares} of ${created.issuedShares} common shares. Treasury ${created.treasury}.`;
  }
  if (!company) return "Name the company.";
  if (sub === "info") {
    const found = services.companies.resolve(guildId, company);
    const detail = services.companies.detail(guildId, found.id, call.user.userId);
    return `${detail.name}. CEO ${detail.ceoName}. Treasury ${detail.treasury}. Members ${detail.memberCount}. Founder holds ${detail.founderShares} of ${detail.issuedShares}.`;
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
    if (typeof amount !== "number") return "Name a whole amount.";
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
    if (!isPerson(user) || typeof amount !== "number") return "Name a member and a whole amount.";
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
  return "That company action is not available.";
}

function isPerson(value: unknown): value is PersonRef {
  return typeof value === "object" && value !== null && "userId" in value && typeof (value as PersonRef).userId === "string";
}

export const WORK_SLASH_NAMES = ["work", "w"] as const;
