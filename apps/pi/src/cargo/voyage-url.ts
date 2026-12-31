export function cargoVoyageUrl(origin: string, guildId: string, runId: string): string {
  return `${origin.replace(/\/$/, "")}/app/${guildId}/cargo/${runId}`;
}

export function defaultPublicWebOrigin(env: NodeJS.ProcessEnv = process.env): string {
  return (env.PUBLIC_WEB_ORIGIN || "https://corpbot.app").replace(/\/$/, "");
}
