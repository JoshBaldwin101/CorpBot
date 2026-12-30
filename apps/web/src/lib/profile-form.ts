export function profileIntroChanged(draft: string, saved: string): boolean {
  return draft.trim() !== saved.trim();
}

export function profileHasChanges(input: {
  intro: string;
  savedIntro: string;
  logo: string | null;
  removeLogo: boolean;
}): boolean {
  return profileIntroChanged(input.intro, input.savedIntro) || Boolean(input.logo) || input.removeLogo;
}

export function logoBase64FromDataUrl(dataUrl: string): string {
  const comma = dataUrl.indexOf(",");
  return comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
}
