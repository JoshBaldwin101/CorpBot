import type { Page } from "@playwright/test";

type Portrait = {
  background: string;
  skin: string;
  hair: string;
  shirt: string;
  hairStyle: "short" | "bob" | "bun" | "wave";
};

const PORTRAITS: Record<string, Portrait> = {
  "200000000000000001": { background: "#3d5a80", skin: "#e0b089", hair: "#3b2a1f", shirt: "#1d4e89", hairStyle: "short" },
  "200000000000000002": { background: "#2f6f4e", skin: "#8d5a3c", hair: "#1a120c", shirt: "#c9842a", hairStyle: "bun" },
  "200000000000000003": { background: "#6b4c7a", skin: "#f0c7a8", hair: "#a33b32", shirt: "#3f2a56", hairStyle: "bob" },
  "200000000000000004": { background: "#8a4b2f", skin: "#c68642", hair: "#d8c07a", shirt: "#2c3e50", hairStyle: "wave" },
};

function hairPath(style: Portrait["hairStyle"]): string {
  if (style === "bob") return "M34 58c2-24 16-36 30-36s28 12 30 36c-8-10-18-14-30-14s-22 4-30 14z";
  if (style === "bun") return "M38 56c3-22 14-32 26-32s23 10 26 32c-7-8-16-12-26-12s-19 4-26 12zm26-40c8 0 14 6 14 12s-6 8-14 8-14-2-14-8 6-12 14-12z";
  if (style === "wave") return "M32 60c4-26 18-38 32-38s28 12 32 38c-6-6-10-16-18-18-4 8-10 12-14 12s-10-4-14-12c-8 2-12 12-18 18z";
  return "M36 56c2-22 14-34 28-34s26 12 28 34c-8-12-18-16-28-16s-20 4-28 16z";
}

function portraitSvg(portrait: Portrait): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">
    <rect width="128" height="128" fill="${portrait.background}"/>
    <ellipse cx="64" cy="124" rx="40" ry="28" fill="${portrait.shirt}"/>
    <circle cx="64" cy="62" r="26" fill="${portrait.skin}"/>
    <path d="${hairPath(portrait.hairStyle)}" fill="${portrait.hair}"/>
    <circle cx="55" cy="62" r="2.4" fill="#1b1d1f"/>
    <circle cx="73" cy="62" r="2.4" fill="#1b1d1f"/>
    <path d="M56 74c4 4 12 4 16 0" fill="none" stroke="#1b1d1f" stroke-width="2" stroke-linecap="round"/>
  </svg>`;
}

function fallbackPortrait(seed: string): Portrait {
  const palettes = Object.values(PORTRAITS);
  let hash = 0;
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return palettes[hash % palettes.length]!;
}

function userIdFromAvatarUrl(url: URL): string | null {
  const guild = url.pathname.match(/\/guilds\/\d+\/users\/(\d+)\/avatars\//);
  if (guild?.[1]) return guild[1];
  const global = url.pathname.match(/\/avatars\/(\d+)\//);
  if (global?.[1]) return global[1];
  return null;
}

export async function mockLocalAvatars(page: Page): Promise<void> {
  await page.route("https://cdn.discordapp.com/**", async (route) => {
    const url = new URL(route.request().url());
    const userId = userIdFromAvatarUrl(url);
    const portrait = userId ? (PORTRAITS[userId] ?? fallbackPortrait(userId)) : fallbackPortrait(url.pathname);
    await route.fulfill({
      status: 200,
      contentType: "image/svg+xml",
      body: portraitSvg(portrait),
    });
  });
}
