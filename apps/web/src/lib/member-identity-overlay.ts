export const MEMBER_IDENTITY_POPOVER_SELECTOR = "[data-member-identity-popover]";

let popoverClosedAt = 0;

export function memberIdentityPopoverOpen(): boolean {
  return typeof document !== "undefined" && Boolean(document.querySelector(MEMBER_IDENTITY_POPOVER_SELECTOR));
}

export function memberIdentityPopoverBlocksDismiss(): boolean {
  return memberIdentityPopoverOpen() || Date.now() - popoverClosedAt < 80;
}

export function noteMemberIdentityPopoverClosed(): void {
  popoverClosedAt = Date.now();
}

export function identityPopoverFocusable(): HTMLElement[] {
  if (typeof document === "undefined") return [];
  const popover = document.querySelector<HTMLElement>(MEMBER_IDENTITY_POPOVER_SELECTOR);
  if (!popover) return [];
  return [...popover.querySelectorAll<HTMLElement>("button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])")].filter(
    (node) => !node.hasAttribute("disabled"),
  );
}

export function avatarSourceAfterFailures(chain: readonly string[], failed: ReadonlySet<string>): string | null {
  return chain.find((src) => !failed.has(src)) ?? null;
}
