import { useCallback, useEffect, useRef, useState } from "react";
import { ME_PATH, dashboardVisible, loadGet, readGet, refreshesIdentity, requestMeRefresh, subscribeGet, subscribeMeRefresh } from "./get-cache";

export class ApiError extends Error {
  readonly status: number;
  readonly retryAfter: number;
  constructor(status: number, message: string, retryAfter = 1) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

export async function apiGet<T>(path: string): Promise<T> {
  const response = await fetch(path, { credentials: "same-origin" });
  return read<T>(response);
}

export async function apiUpload<T>(path: string, bytes: Blob): Promise<T> {
  let last: Response | null = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    last = await fetch(path, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/octet-stream", "x-csrf-token": readCsrf() },
      body: bytes,
    });
    if (last.status !== 503 || attempt === 2) return read<T>(last);
    const retryAfter = Number(last.headers.get("Retry-After") ?? "1");
    const waitSeconds = Number.isFinite(retryAfter) ? retryAfter : 1;
    await new Promise((resolve) => window.setTimeout(resolve, Math.min(Math.max(waitSeconds, 1), 5) * 1000));
  }
  return read<T>(last!);
}

export async function apiDelete<T>(path: string): Promise<T> {
  const response = await fetch(path, {
    method: "DELETE",
    credentials: "same-origin",
    headers: { "x-csrf-token": readCsrf() },
  });
  return read<T>(response);
}

export async function apiSend<T>(path: string, method: "POST" | "PATCH", payload?: unknown): Promise<T> {
  const response = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: { "content-type": "application/json", "x-csrf-token": readCsrf() },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
  return read<T>(response);
}

async function read<T>(response: Response): Promise<T> {
  const body = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
  if (!response.ok) {
    throw new ApiError(response.status, body?.error?.message ?? "The ledger is unreachable.", Number(response.headers.get("Retry-After") ?? "1"));
  }
  return body as T;
}

export function readCsrf(): string {
  const match = document.cookie.match(/(?:^|; )corpbot_csrf=([^;]*)/);
  return match?.[1] ? decodeURIComponent(match[1]) : "";
}

export function useGet<T>(path: string | null, refreshMs = 0) {
  const [tick, setTick] = useState(0);
  const [, setEpoch] = useState(0);
  const loadedPath = useRef<string | null>(null);
  const reload = useCallback(() => setTick((value) => value + 1), []);

  useEffect(() => {
    if (!path) return;
    return subscribeGet(path, () => setEpoch((value) => value + 1));
  }, [path]);

  useEffect(() => {
    if (!path || path !== ME_PATH) return;
    return subscribeMeRefresh(reload);
  }, [path, reload]);

  useEffect(() => {
    if (!path || refreshMs <= 0) return;
    const refresh = () => {
      if (path === ME_PATH) {
        requestMeRefresh();
        return;
      }
      setTick((value) => value + 1);
      if (refreshesIdentity(path)) requestMeRefresh();
    };
    const timer = window.setInterval(refresh, refreshMs);
    const onVisible = () => {
      if (dashboardVisible()) refresh();
    };
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [path, refreshMs]);

  useEffect(() => {
    if (!path) return;
    const force = loadedPath.current === path && tick > 0;
    loadedPath.current = path;
    void loadGet(path, () => apiGet<T>(path), force).then(() => {
      if (path === ME_PATH) return;
      if (readGet(path).status === 401) requestMeRefresh("session");
      else if (refreshesIdentity(path)) requestMeRefresh();
    });
  }, [path, tick, refreshMs]);

  if (!path) return { loading: false, data: undefined, error: undefined, status: undefined, revision: 0, reload };
  const entry = readGet(path);
  const loading = entry.loading || (entry.data === undefined && !entry.error);
  return {
    loading,
    data: entry.data as T | undefined,
    error: entry.error,
    status: entry.status,
    revision: entry.revision,
    reload,
  };
}
