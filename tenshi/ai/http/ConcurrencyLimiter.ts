/*
    At most N tasks at the same time; the others wait in order (first in, first out).

    Why: a local model (Ollama) answers one request at a time and a cloud provider answers 429 when
    it gets too many at once. Limiting the calls in flight per provider keeps the latency stable and
    avoids paying for retries. It is per process: a cluster of 4 processes can have 4 x N in flight.
*/
export class ConcurrencyLimiter {
    private active = 0;
    private readonly waiting: Array<() => void> = [];

    constructor(readonly max: number) {
        if (!Number.isInteger(max) || max < 1) {
            throw new Error(`The concurrency limit must be a positive integer (it is ${max})`);
        }
    }

    /** Runs [task] when there is a free slot. */
    async run<T>(task: () => Promise<T>): Promise<T> {
        await this.acquire();
        try {
            return await task();
        } finally {
            this.release();
        }
    }

    /** Tasks running now (for tests and diagnostics). */
    get running(): number {
        return this.active;
    }

    /** Tasks waiting for a slot. */
    get queued(): number {
        return this.waiting.length;
    }

    private acquire(): Promise<void> {
        if (this.active < this.max) {
            this.active++;
            return Promise.resolve();
        }
        return new Promise<void>(resolve => this.waiting.push(() => {
            this.active++;
            resolve();
        }));
    }

    private release(): void {
        this.active--;
        const next = this.waiting.shift();
        if (next) next();
    }
}

const sharedLimiters = new Map<string, ConcurrencyLimiter>();

/**
 * The limiter of one provider address: every profile that uses the same provider and BASE_URL
 * shares it (two profiles of the same Ollama must not double its load).
 */
export function sharedLimiter(key: string, max: number): ConcurrencyLimiter {
    const id = `${key}|${max}`;
    let limiter = sharedLimiters.get(id);
    if (!limiter) {
        limiter = new ConcurrencyLimiter(Math.max(1, Math.floor(max)));
        sharedLimiters.set(id, limiter);
    }
    return limiter;
}

/** Tests only: forget the shared limiters. */
export function resetSharedLimiters(): void {
    sharedLimiters.clear();
}
