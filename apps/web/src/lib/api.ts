import { useCallback, useEffect, useState } from "react";

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export async function apiGet<T>(path: string): Promise<T> {
  const response = await fetch(path, { credentials: "same-origin" });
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
    throw new ApiError(response.status, body?.error?.message ?? "The ledger is unreachable.");
  }
  return body as T;
}

export function readCsrf(): string {
  const match = document.cookie.match(/(?:^|; )corpbot_csrf=([^;]*)/);
  return match?.[1] ? decodeURIComponent(match[1]) : "";
}

export function useGet<T>(path: string | null, refreshMs = 0) {
  const [tick, setTick] = useState(0);
  const [state, setState] = useState<{ path: string | null; data?: T; error?: string; status?: number; loading: boolean; revision: number }>({
    path,
    loading: Boolean(path),
    revision: 0,
  });
  const reload = useCallback(() => setTick((value) => value + 1), []);

  useEffect(() => {
    if (!path || refreshMs <= 0) return;
    const refresh = () => setTick((value) => value + 1);
    const timer = window.setInterval(refresh, refreshMs);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [path, refreshMs]);

  useEffect(() => {
    if (!path) return;
    let cancel = false;
    setState((current) =>
      current.path === path && current.data ? current : { path, loading: true, revision: current.path === path ? current.revision : 0 },
    );
    apiGet<T>(path)
      .then((data) => {
        if (!cancel) setState((current) => ({ path, loading: false, data, revision: (current.path === path ? current.revision : 0) + 1 }));
      })
      .catch((error: unknown) => {
        if (cancel) return;
        const status = error instanceof ApiError ? error.status : 503;
        const message = error instanceof Error ? error.message : "The ledger is unreachable.";
        setState((current) => ({
          path,
          loading: false,
          data: current.path === path ? current.data : undefined,
          error: message,
          status,
          revision: (current.path === path ? current.revision : 0) + 1,
        }));
      });
    return () => {
      cancel = true;
    };
  }, [path, tick]);

  if (!path) return { loading: false, data: undefined, error: undefined, status: undefined, revision: 0, reload };
  if (state.path !== path) return { loading: true, data: undefined, error: undefined, status: undefined, revision: 0, reload };
  return { ...state, reload };
}
