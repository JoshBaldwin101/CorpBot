type Listener = () => void;

export type GetEntry = {
  data?: unknown;
  error?: string;
  status?: number;
  loading: boolean;
  revision: number;
  subscribers: number;
};

export const ME_PATH = "/api/me";
export const ME_FALLBACK_MS = 300_000;

export function refreshesIdentity(path: string): boolean {
  return /\/(?:corporations|companies)\/c[0-9a-f]{24}(?:\/(?:governance|share-offers))?$/.test(path) || /\/notifications\/n[0-9a-f]{24}$/.test(path);
}

export type MeRefreshReason = "auto" | "session";

const entries = new Map<string, GetEntry>();
const inflight = new Map<string, Promise<void>>();
const listeners = new Map<string, Set<Listener>>();
const meReloaders = new Set<() => void>();
let meRefreshQueued = false;
let meFetchedAt: number | null = null;
let now = () => Date.now();

export function meRefreshIsFresh(at = now()): boolean {
  return meFetchedAt !== null && at - meFetchedAt < ME_FALLBACK_MS;
}

function entryFor(path: string): GetEntry {
  const existing = entries.get(path);
  if (existing) return existing;
  const created: GetEntry = { loading: false, revision: 0, subscribers: 0 };
  entries.set(path, created);
  return created;
}

function emit(path: string): void {
  for (const listener of listeners.get(path) ?? []) listener();
}

export function dashboardVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

export function subscribeGet(path: string, listener: Listener): () => void {
  const set = listeners.get(path) ?? new Set<Listener>();
  set.add(listener);
  listeners.set(path, set);
  const entry = entryFor(path);
  entry.subscribers += 1;
  return () => {
    set.delete(listener);
    entry.subscribers = Math.max(0, entry.subscribers - 1);
  };
}

export function readGet(path: string): GetEntry {
  return entryFor(path);
}

export function subscribeMeRefresh(reload: () => void): () => void {
  meReloaders.add(reload);
  return () => {
    meReloaders.delete(reload);
  };
}

export function requestMeRefresh(reason: MeRefreshReason = "auto"): void {
  if (meReloaders.size === 0 || meRefreshQueued) return;
  if (reason === "auto" && (!dashboardVisible() || meRefreshIsFresh() || inflight.has(ME_PATH))) return;
  meRefreshQueued = true;
  queueMicrotask(() => {
    meRefreshQueued = false;
    if (reason === "auto" && (!dashboardVisible() || meRefreshIsFresh() || inflight.has(ME_PATH))) return;
    for (const reload of meReloaders) reload();
  });
}

export async function loadGet(path: string, fetcher: () => Promise<unknown>, force = false): Promise<void> {
  const pending = inflight.get(path);
  if (pending) return pending;
  const entry = entryFor(path);
  if (!force && entry.subscribers > 1 && entry.data !== undefined && !entry.error) return;
  entry.loading = entry.data === undefined;
  emit(path);
  const work = fetcher()
    .then((data) => {
      entry.data = data;
      entry.error = undefined;
      entry.status = undefined;
      entry.loading = false;
      entry.revision += 1;
      if (path === ME_PATH) meFetchedAt = now();
      emit(path);
    })
    .catch((error: unknown) => {
      const status = error && typeof error === "object" && "status" in error ? Number((error as { status: unknown }).status) : 503;
      entry.error = error instanceof Error ? error.message : "The ledger is unreachable.";
      entry.status = Number.isFinite(status) ? status : 503;
      entry.loading = false;
      entry.revision += 1;
      if (path === ME_PATH) meFetchedAt = now();
      emit(path);
    })
    .finally(() => {
      inflight.delete(path);
    });
  inflight.set(path, work);
  return work;
}

export function inflightGets(): number {
  return inflight.size;
}

export function resetGetCache(nextNow?: () => number): void {
  entries.clear();
  inflight.clear();
  listeners.clear();
  meReloaders.clear();
  meRefreshQueued = false;
  meFetchedAt = null;
  now = nextNow ?? (() => Date.now());
}
