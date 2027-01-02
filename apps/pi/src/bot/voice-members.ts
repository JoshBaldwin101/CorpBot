type VoiceStateLike = { id: string; channelId: string | null };
type VoiceMemberLike = { id: string; user: { bot: boolean } };

export type VoiceMemberGuild = {
  voiceStates: { cache: { values(): Iterable<VoiceStateLike> } };
  members: {
    cache: { get(userId: string): VoiceMemberLike | undefined };
    fetch(userId: string): Promise<VoiceMemberLike>;
  };
};

export async function listVoiceChannelMembers(guild: VoiceMemberGuild, channelId: string): Promise<{ userId: string; bot: boolean }[]> {
  const occupants = [...guild.voiceStates.cache.values()].filter((state) => state.channelId === channelId);
  const members: { userId: string; bot: boolean }[] = [];
  for (const state of occupants) {
    const cached = guild.members.cache.get(state.id);
    const member = cached ?? (await guild.members.fetch(state.id).catch(() => null));
    if (!member) continue;
    members.push({ userId: member.id, bot: member.user.bot });
  }
  return members;
}

export async function voiceMemberIsBot(
  guild: { members: { cache: { get(userId: string): VoiceMemberLike | undefined }; fetch(userId: string): Promise<VoiceMemberLike> } },
  userId: string,
  cached?: VoiceMemberLike | null,
): Promise<boolean> {
  const member = cached ?? guild.members.cache.get(userId) ?? (await guild.members.fetch(userId).catch(() => null));
  return member?.user.bot === true;
}
