import { AppError } from "../errors.js";

function createSemaphore(limit: number) {
  let active = 0;
  let waiting = 0;
  const waiters: (() => void)[] = [];

  async function acquire(): Promise<() => void> {
    if (active >= limit) {
      if (waiting >= 20) throw new AppError("UNAVAILABLE", "Photos can't be uploaded right now. Your voyage is saved.", 503, { retryAfter: 1 });
      waiting += 1;
      await new Promise<void>((resolve) => waiters.push(resolve));
      waiting -= 1;
    } else {
      active += 1;
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = waiters.shift();
      if (next) next();
      else active -= 1;
    };
  }

  return { acquire, active: () => active };
}

export function createImageQueue() {
  const uploads = createSemaphore(3);
  const images = createSemaphore(1);
  return {
    acquire(kind: "upload" | "image") {
      return kind === "upload" ? uploads.acquire() : images.acquire();
    },
    snapshot() {
      return { uploads: uploads.active(), images: images.active() };
    },
  };
}

export const cargoImageQueue = createImageQueue();
