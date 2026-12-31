import { REST, Routes } from "discord.js";
import type { CargoCapability } from "@corpbot/shared";

const ADMINISTRATOR = 0x8n;
const MANAGE_GUILD = 0x20n;

type GuildPayload = { owner_id: string; roles: { id: string; permissions: string }[] };
type MemberPayload = { roles: string[] };

export type CargoCapabilityResult = CargoCapability | "unavailable" | "absent";

export function createCargoPermissionChecker(token: string) {
  const rest = new REST({ version: "10" }).setToken(token);
  const cache = new Map<string, { at: number; value: CargoCapabilityResult }>();

  async function live(guildId: string, userId: string, reviewerRoleId: string | null): Promise<CargoCapabilityResult> {
    try {
      const [guild, member] = await Promise.all([
        rest.get(Routes.guild(guildId)) as Promise<GuildPayload>,
        rest.get(Routes.guildMember(guildId, userId)) as Promise<MemberPayload>,
      ]);
      let permissions = 0n;
      for (const role of guild.roles) {
        if (role.id === guildId || member.roles.includes(role.id)) permissions |= BigInt(role.permissions);
      }
      return {
        owner: guild.owner_id === userId,
        administrator: (permissions & ADMINISTRATOR) === ADMINISTRATOR,
        manageGuild: (permissions & MANAGE_GUILD) === MANAGE_GUILD,
        reviewer:
          guild.owner_id === userId ||
          (permissions & ADMINISTRATOR) === ADMINISTRATOR ||
          Boolean(reviewerRoleId && member.roles.includes(reviewerRoleId)),
      };
    } catch (error) {
      const code = typeof error === "object" && error && "code" in error ? Number(error.code) : 0;
      if (code === 10007 || code === 10013) return "absent";
      return "unavailable";
    }
  }

  return {
    async check(guildId: string, userId: string, reviewerRoleId: string | null, fresh: boolean): Promise<CargoCapabilityResult> {
      const key = `${guildId}:${userId}:${reviewerRoleId ?? ""}`;
      const cached = cache.get(key);
      if (!fresh && cached && Date.now() - cached.at < 30_000) return cached.value;
      const value = await live(guildId, userId, reviewerRoleId);
      cache.set(key, { at: Date.now(), value });
      return value;
    },
  };
}
