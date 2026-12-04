import { Subscription } from "tenshi/entity/Subscription";
import { PlansConfig } from "tenshi/config/ConfigManager";

/*
    B9: the dates of a subscription that is late, all computed from stored dates (never from "when did the job last run"):

      past_due_since   when the renewal charge first failed
      next_retry_at    past_due_since + PLANS.RETRY_DAYS[renewal_attempts]  (null: no retry left, or it cannot be charged by itself)
      grace_ends_at    past_due_since + PLANS.GRACE_DAYS                    (the subscription expires then)
      trial_ends_at    current_period_end while it is a free trial

    A retry is due when now >= next_retry_at. The job claims it with an UPDATE that moves renewal_attempts from n to n+1, so
    two runs (or two processes) never make the same retry twice.
*/

const DAY_MS = 86_400_000;

/** The retry days that fit inside the grace days (a retry at or after the grace end would race with the expiry). */
export function retryDaysOf(plans: Pick<PlansConfig, "RETRY_DAYS" | "GRACE_DAYS">): number[] {
    return plans.RETRY_DAYS.filter(day => day > 0 && day < plans.GRACE_DAYS);
}

/** Whether the renewal of [subscription] is charged by Tenshi with a saved method (so a retry can charge it again). */
export function canRetryByItself(subscription: Pick<Subscription, "provider" | "payment_method_ref" | "provider_subscription_id">): boolean {
    return Boolean(subscription.provider && subscription.payment_method_ref && !subscription.provider_subscription_id);
}

export function graceEndsAt(subscription: Pick<Subscription, "status" | "past_due_since">, plans: Pick<PlansConfig, "GRACE_DAYS">): Date | null {
    if (subscription.status !== "past_due" || !subscription.past_due_since) return null;
    return new Date(new Date(subscription.past_due_since).getTime() + plans.GRACE_DAYS * DAY_MS);
}

export function nextRetryAt(subscription: Pick<Subscription, "status" | "past_due_since" | "renewal_attempts" | "provider" | "payment_method_ref" | "provider_subscription_id">,
                            plans: Pick<PlansConfig, "RETRY_DAYS" | "GRACE_DAYS">): Date | null {
    if (subscription.status !== "past_due" || !subscription.past_due_since || !canRetryByItself(subscription)) return null;
    const day = retryDaysOf(plans)[Number(subscription.renewal_attempts ?? 0)];
    return day === undefined ? null : new Date(new Date(subscription.past_due_since).getTime() + day * DAY_MS);
}

export function trialEndsAt(subscription: Pick<Subscription, "status" | "current_period_end">): Date | null {
    return subscription.status === "trialing" ? new Date(subscription.current_period_end) : null;
}
