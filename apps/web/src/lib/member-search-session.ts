import { MEMBER_SEARCH_DEBOUNCE_MS, memberSearchQuery, type MemberHit } from "./members.js";

export type MemberSearchOutcome =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready"; members: MemberHit[]; selected: MemberHit | null }
  | { kind: "empty"; notice?: string | null }
  | { kind: "error"; message: string };

export function createMemberSearchSession(input: {
  search: (query: string) => Promise<MemberHit[] | { members: MemberHit[]; notice?: string | null }>;
  delayMs?: number;
  schedule?: (fn: () => void, ms: number) => number;
  cancel?: (id: number) => void;
}) {
  let seq = 0;
  let timer: number | null = null;
  const delayMs = input.delayMs ?? MEMBER_SEARCH_DEBOUNCE_MS;
  const schedule = input.schedule ?? ((fn, ms) => globalThis.setTimeout(fn, ms) as unknown as number);
  const cancel = input.cancel ?? ((id) => globalThis.clearTimeout(id));

  function clearTimer() {
    if (timer !== null) {
      cancel(timer);
      timer = null;
    }
  }

  return {
    reset() {
      seq += 1;
      clearTimer();
    },
    search(raw: string, onOutcome: (outcome: MemberSearchOutcome) => void) {
      const parsed = memberSearchQuery(raw);
      const current = ++seq;
      clearTimer();
      if (!parsed.query) {
        onOutcome({ kind: "idle" });
        return;
      }
      onOutcome({ kind: "loading" });
      timer = schedule(() => {
        timer = null;
        void input
          .search(parsed.query!)
          .then((found) => {
            if (current !== seq) return;
            const members = Array.isArray(found) ? found : found.members;
            const notice = Array.isArray(found) ? null : found.notice;
            if (parsed.userId) {
              const match = members.find((hit) => hit.userId === parsed.userId) ?? null;
              if (match) {
                onOutcome({ kind: "ready", members: [], selected: match });
                return;
              }
            }
            onOutcome(members.length > 0 ? { kind: "ready", members, selected: null } : { kind: "empty", notice });
          })
          .catch((caught: unknown) => {
            if (current !== seq) return;
            onOutcome({
              kind: "error",
              message: caught instanceof Error ? caught.message : "Discord could not search members. Try again.",
            });
          });
      }, delayMs);
    },
  };
}
