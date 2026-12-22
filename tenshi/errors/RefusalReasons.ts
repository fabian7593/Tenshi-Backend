/*
    The stable reasons of a refused call (402 and the 429 of a quota or a rate limit).

    A client (a screen) decides what to show by `data.reason`, never by the text of the message: the
    text is for humans and can change or be translated. Branching on a stable code is the industry
    standard for API errors.

        insufficient_credits    402  not enough AI credits (buy a pack; with data.paid_by_agency, the client of an agency asks that agency)
        credits_paid_by_agency  409  the agency of this workspace pays its credits: there is nothing to buy or choose here (data.agency: its name)
        quota_exceeded          402  the quota of the plan is spent and a better plan allows more
                                429  the quota is spent and no plan allows more (wait; Retry-After)
                                     data: { reason, metric, limit, resets_at }
        rate_limited            429  too many requests in a short time (Retry-After)
        provider_rate_limited   429  the AI provider is limiting us (it is not the quota of the person)
        credit_cap              402  3.1.5: a monthly cap of the credits the owner set is used up
                                     data: { reason, cap ("wallet" or "person"), source ("wallet", "role" or "user"),
                                             limit, used, resets_at }

    The other reasons (seats_limit, feature_not_in_plan, client_workspaces_limit...) come from their
    own rules. `data` never carries a value of a row, a key or a message of a provider.
*/

export const REASON_INSUFFICIENT_CREDITS = "insufficient_credits";
export const REASON_QUOTA_EXCEEDED = "quota_exceeded";
export const REASON_RATE_LIMITED = "rate_limited";
export const REASON_PROVIDER_RATE_LIMITED = "provider_rate_limited";
export const REASON_CREDIT_CAP = "credit_cap";
export const REASON_CREDITS_PAID_BY_AGENCY = "credits_paid_by_agency";

/** The data of a 402 for not enough AI credits. */
export function insufficientCreditsData(extra: object | null = null): { reason: string } {
    return { reason: REASON_INSUFFICIENT_CREDITS, ...(extra ?? {}) };
}

/** 3.1.5: the data of a 402 of a monthly cap of the credits: which cap, where it came from, and when it starts again. */
export function creditCapData(cap: { cap: string; source: string; limit: number; used: number; resetsAt: Date }):
        { reason: string; cap: string; source: string; limit: number; used: number; resets_at: string } {
    return { reason: REASON_CREDIT_CAP, cap: cap.cap, source: cap.source, limit: cap.limit, used: cap.used, resets_at: cap.resetsAt.toISOString() };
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
