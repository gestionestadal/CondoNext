export const CONDO_WRITERS_BUSY_ERROR = 'CONDO_WRITERS_BUSY_OR_LIFECYCLE_LOCKED';

export interface WriterDrainOptions {
  cleanupExpiredWriters: () => Promise<void>;
  countActiveWriters: () => Promise<number>;
  releaseLock: () => Promise<void>;
  timeoutMs?: number;
  pollIntervalMs?: number;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
}

/** Wait for writers after the lifecycle lock has frozen new leases. */
export async function waitForCondoWritersToDrain(options: WriterDrainOptions): Promise<() => Promise<void>> {
  const timeoutMs = options.timeoutMs ?? 20_000;
  const pollIntervalMs = options.pollIntervalMs ?? 750;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
  let released = false;
  let releasePromise: Promise<void> | null = null;

  const releaseOnce = async () => {
    if (released) return;
    if (!releasePromise) {
      releasePromise = options.releaseLock()
        .then(() => { released = true; })
        .catch((error) => {
          // A failed network request must remain retryable by the caller.
          releasePromise = null;
          throw error;
        });
    }
    await releasePromise;
  };

  const deadline = now() + timeoutMs;
  try {
    while (now() < deadline) {
      await options.cleanupExpiredWriters();
      if (await options.countActiveWriters() === 0) return releaseOnce;
      await sleep(Math.min(pollIntervalMs, Math.max(0, deadline - now())));
    }
    throw new Error(CONDO_WRITERS_BUSY_ERROR);
  } catch (error) {
    await releaseOnce().catch(() => undefined);
    throw error;
  }
}
