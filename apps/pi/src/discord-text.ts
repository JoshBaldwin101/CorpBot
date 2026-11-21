const MARKDOWN = /[\\*_`~|>]/g;

export function literalDiscordText(value: string): string {
  return value.replace(MARKDOWN, (character) => `\\${character}`).replace(/@(everyone|here)/gi, "@\u200b$1").replace(/</g, "\\<");
}
