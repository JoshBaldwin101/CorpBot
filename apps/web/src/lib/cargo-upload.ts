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

export async function runBoundedUploads<T>(
  items: T[],
  limit: number,
  worker: (item: T, requestId: string) => Promise<void>,
  onPending: (count: number) => void,
): Promise<void> {
  listeners.set(onPending, (listeners.get(onPending) ?? 0) + 1);
  notify();
  let next = 0;
  const errors: unknown[] = [];
  async function runOne(item: T): Promise<void> {
    const requestId = cargoRequestId();
    pending += 1;
    notify();
    await acquire(limit);
    try {
      await worker(item, requestId);
    } catch (error) {
      errors.push(error);
    } finally {
      release();
      pending -= 1;
      notify();
    }
  }
  async function pump(): Promise<void> {
    while (next < items.length) {
      const index = next;
      next += 1;
      const item = items[index];
      if (item !== undefined) await runOne(item);
    }
  }
  try {
    await Promise.all(Array.from({ length: Math.min(limit, Math.max(items.length, 1)) }, () => pump()));
    if (errors[0]) throw errors[0];
  } finally {
    const remaining = (listeners.get(onPending) ?? 1) - 1;
    if (remaining <= 0) listeners.delete(onPending);
    else listeners.set(onPending, remaining);
  }
}
