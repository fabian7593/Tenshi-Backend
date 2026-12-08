/*
    The stable reasons of a refused call (402 and the 429 of a quota or a rate limit).

    A client (a screen) decides what to show by `data.reason`, never by the text of the message: the
    text is for humans and can change or be translated. Branching on a stable code is the industry
    standard for API errors.

        insufficient_credits    402  not enough AI credits (buy a pack)
        quota_exceeded          402  the quota of the plan is spent and a better plan allows more
                                429  the quota is spent and no plan allows more (wait; Retry-After)
                                     data: { reason, metric, limit, resets_at }
        rate_limited            429  too many requests in a short time (Retry-After)
        provider_rate_limited   429  the AI provider is limiting us (it is not the quota of the person)

    The other reasons (seats_limit, feature_not_in_plan, client_workspaces_limit...) come from their
    own rules. `data` never carries a value of a row, a key or a message of a provider.
*/

export const REASON_INSUFFICIENT_CREDITS = "insufficient_credits";
export const REASON_QUOTA_EXCEEDED = "quota_exceeded";
export const REASON_RATE_LIMITED = "rate_limited";
export const REASON_PROVIDER_RATE_LIMITED = "provider_rate_limited";

/** The data of a 402 for not enough AI credits. */
export function insufficientCreditsData(extra: object | null = null): { reason: string } {
    return { reason: REASON_INSUFFICIENT_CREDITS, ...(extra ?? {}) };
}

/** The data of a quota refusal (402 or 429): the metric, its limit and when it starts again (null: never). */
export function quotaExceededData(quota: { metric: string; limit: number | null; resetsAt: Date | null }): { reason: string; metric: string; limit: number | null; resets_at: string | null } {
    return {
        reason: REASON_QUOTA_EXCEEDED,
        metric: quota.metric,
        limit: quota.limit,
        resets_at: quota.resetsAt ? quota.resetsAt.toISOString() : null,
    };
}

/** The data of a generic rate-limit 429. */
export function rateLimitedData(): { reason: string } {
    return { reason: REASON_RATE_LIMITED };
}
