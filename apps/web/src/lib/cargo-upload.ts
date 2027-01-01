import { cargoRequestId } from "./cargo-action";

let active = 0;
let pending = 0;
const waiters: Array<() => void> = [];
const listeners = new Map<(count: number) => void, number>();

function notify(): void {
  for (const listener of listeners.keys()) listener(pending);
}

async function acquire(limit: number): Promise<void> {
  if (active < limit) {
    active += 1;
    return;
  }
  await new Promise<void>((resolve) => waiters.push(resolve));
  active += 1;
}

function release(): void {
  active -= 1;
  waiters.shift()?.();
}

export type UploadJobResult<T> = { item: T; requestId: string; ok: true } | { item: T; requestId: string; ok: false; error: unknown };

export async function runBoundedUploadJobs<T>(
  jobs: Array<{ item: T; requestId: string }>,
  limit: number,
  worker: (item: T, requestId: string) => Promise<void>,
  onPending: (count: number) => void,
): Promise<Array<UploadJobResult<T>>> {
  listeners.set(onPending, (listeners.get(onPending) ?? 0) + 1);
  notify();
  let next = 0;
  const results: Array<UploadJobResult<T>> = [];
  async function runOne(job: { item: T; requestId: string }): Promise<void> {
    pending += 1;
    notify();
    await acquire(limit);
    try {
      await worker(job.item, job.requestId);
      results.push({ item: job.item, requestId: job.requestId, ok: true });
    } catch (error) {
      results.push({ item: job.item, requestId: job.requestId, ok: false, error });
    } finally {
      release();
      pending -= 1;
      notify();
    }
  }
  async function pump(): Promise<void> {
    while (next < jobs.length) {
      const index = next;
      next += 1;
      const job = jobs[index];
      if (job !== undefined) await runOne(job);
    }
  }
  try {
    await Promise.all(Array.from({ length: Math.min(limit, Math.max(jobs.length, 1)) }, () => pump()));
    return results;
  } finally {
    const remaining = (listeners.get(onPending) ?? 1) - 1;
    if (remaining <= 0) listeners.delete(onPending);
    else listeners.set(onPending, remaining);
  }
}

export async function runBoundedUploads<T>(
  items: T[],
  limit: number,
  worker: (item: T, requestId: string) => Promise<void>,
  onPending: (count: number) => void,
): Promise<void> {
  const results = await runBoundedUploadJobs(
    items.map((item) => ({ item, requestId: cargoRequestId() })),
    limit,
    worker,
    onPending,
  );
  const failed = results.find((result) => !result.ok);
  if (failed && !failed.ok) throw failed.error;
}
