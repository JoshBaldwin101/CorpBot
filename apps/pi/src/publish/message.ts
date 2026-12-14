export function profilePath(guildId: string, companyId: string): string {
  return `/app/${guildId}/corporations/${companyId}`;
}

export function profileUrl(origin: string, guildId: string, companyId: string): string {
  return `${origin.replace(/\/$/, "")}${profilePath(guildId, companyId)}`;
}

export function starterBody(input: {
  intro: string;
  ceoName: string;
  founderName: string;
  profileUrl: string;
  ceoUserId?: string | null;
  founderUserId?: string | null;
}): string {
  const vacant = input.ceoUserId === null;
  const samePerson = input.ceoUserId && input.founderUserId ? input.ceoUserId === input.founderUserId : !vacant && input.ceoName === input.founderName;
  const role = vacant
    ? `Chief executive: Vacant\nFounder: ${input.founderName}`
    : samePerson
      ? `Founder and chief executive: ${input.ceoName}`
      : `Chief executive: ${input.ceoName}\nFounder: ${input.founderName}`;
  const intro = input.intro.trim();
  return [intro, role, input.profileUrl].filter((line) => line.length > 0).join("\n\n");
}

export function threadUrl(guildId: string, threadId: string | null): string | null {
  if (!threadId) return null;
  return `https://discord.com/channels/${guildId}/${threadId}`;
}
