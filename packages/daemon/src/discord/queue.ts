export interface QueuedSendTask<T> {
  channelKey: string;
  execute: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
  attempts: number;
}

function isRateLimitError(err: unknown): { retryAfterMs: number } | null {
  if (!err || typeof err !== "object") return null;
  const e = err as { status?: number; code?: number; rawError?: { retry_after?: number } };
  if (e.status === 429 || e.code === 429) {
    const sec = e.rawError?.retry_after ?? 1.5;
    return { retryAfterMs: Math.ceil(sec * 1000) + 150 };
  }
  return null;
}

/**
 * Serialized outbound queue per channel with exponential backoff on HTTP 429.
 */
export class OutboundRateLimitQueue {
  private readonly queues = new Map<string, Array<QueuedSendTask<unknown>>>();
  private readonly draining = new Set<string>();
  private readonly maxAttempts: number;
  private readonly minSpacingMs: number;

  constructor(opts?: { maxAttempts?: number; minSpacingMs?: number }) {
    this.maxAttempts = opts?.maxAttempts ?? 4;
    this.minSpacingMs = opts?.minSpacingMs ?? 250;
  }

  enqueue<T>(channelKey: string, execute: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const list = this.queues.get(channelKey) ?? [];
      list.push({
        channelKey,
        execute,
        resolve: resolve as (v: unknown) => void,
        reject,
        attempts: 0,
      });
      this.queues.set(channelKey, list);
      void this.drain(channelKey);
    });
  }

  private async drain(channelKey: string): Promise<void> {
    if (this.draining.has(channelKey)) return;
    this.draining.add(channelKey);
    try {
      const list = this.queues.get(channelKey);
      while (list && list.length > 0) {
        const task = list.shift()!;
        task.attempts += 1;
        try {
          const result = await task.execute();
          task.resolve(result);
          if (list.length > 0 && this.minSpacingMs > 0) {
            await sleep(this.minSpacingMs);
          }
        } catch (err) {
          const rl = isRateLimitError(err);
          if (rl && task.attempts < this.maxAttempts) {
            const backoff = Math.max(rl.retryAfterMs, 500 * 2 ** (task.attempts - 1));
            list.unshift(task);
            await sleep(backoff);
          } else {
            task.reject(err);
          }
        }
      }
    } finally {
      this.draining.delete(channelKey);
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
