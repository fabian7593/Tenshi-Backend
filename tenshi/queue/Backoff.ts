/*
    How long a failed job waits before its next attempt: exponential backoff with jitter.

        attempt 1 failed -> ~base      (2 s with QUEUE.BACKOFF_BASE_MS = 2000)
        attempt 2 failed -> ~2 x base  (4 s)
        attempt 3 failed -> ~4 x base  (8 s) ... never more than QUEUE.BACKOFF_MAX_MS

    Why the jitter (a random part): when a service is down, many jobs fail at the same moment. Without
    jitter they would all retry at the same moment again and hit the service together; with it they
    spread out. "Equal jitter": half of the delay is fixed, the other half is random.
*/

/**
 * The wait in milliseconds after [attempt] failed attempts (1 = the first one failed).
 * [random] returns a number in [0, 1) (tests pass a fixed one).
 */
export function backoffDelayMs(attempt: number, baseMs: number, maxMs: number, random: () => number = Math.random): number {
    const safeAttempt = Math.max(1, Math.floor(attempt));
    // 2^30 is already far beyond any sensible maximum: avoid huge numbers
    const exponential = baseMs * Math.pow(2, Math.min(30, safeAttempt - 1));
    const capped = Math.min(maxMs, exponential);
    const half = capped / 2;
    return Math.round(half + random() * half);
}
