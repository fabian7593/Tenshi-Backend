import { Subscription } from "tenshi/entity/Subscription";
import { CatalogPrice } from "tenshi/billing/PlanCatalog";

/*
    B7: when an organization that closes stops being used, according to what it has paid.

      a period paid ahead        the closing waits for the last paid day (paidUntil) and the recurring charges stop now
        - active, recurring      paidUntil = the end of the current period; the subscription is set to end there
        - active, prepaid        paidUntil = the end of the last prepaid period (expires_at); it never renews by itself, so nothing to stop
        - active, assigned       a plan an admin gave without a price: paidUntil = the end of its period
      nothing paid ahead         it closes now
        - no subscription        the free (default) plan
        - trialing               the free trial: nothing was charged
        - past_due               the renewal failed: there is no period paid
        - a free price           amount 0
        - lifetime               one payment for ever: there is no last paid day to wait for (and no refund); decision of 2.1i
        - a period already over  the maintenance job has not moved it yet

    Pure: the same answer for the preview (GET /organization/close_preview) and for the real closing.
*/

export type ClosingReason = "paid_period" | "prepaid" | "assigned" | "free_plan" | "trial" | "past_due" | "lifetime" | "period_over";

export interface ClosingPlan {
    /** now = it closes at once; at_period_end = it closes on paidUntil */
    when: "now" | "at_period_end";
    reason: ClosingReason;
    /** The last paid moment (null when nothing is paid ahead) */
    paidUntil: Date | null;
    /** A charge will be made again if nothing changes (a recurring price with a way to charge it that is not set to end) */
    recurringChargeActive: boolean;
    /** The closing sets the subscription to end at the end of its period (only a recurring one; prepaid ends by itself) */
    stopRecurring: boolean;
}

/** What closing the organization of [subscription] (its current one, or null) at [now] means. */
export function closingPlanOf(subscription: Subscription | null, price: CatalogPrice | null, now: Date = new Date()): ClosingPlan {
    const now_ = (reason: ClosingReason): ClosingPlan => ({ when: "now", reason, paidUntil: null, recurringChargeActive: false, stopRecurring: false });
    if (subscription === null) return now_("free_plan");
    if (subscription.status === "trialing") return now_("trial");
    if (subscription.status === "past_due") return now_("past_due");
    if (price !== null && price.amount === 0) return now_("free_plan");
    if (price?.type === "lifetime") return now_("lifetime");

    const periodEnd = new Date(subscription.current_period_end);
    const prepaidEnd = price?.type === "prepaid" && subscription.expires_at ? new Date(subscription.expires_at) : null;
    const paidUntil = prepaidEnd !== null && prepaidEnd > periodEnd ? prepaidEnd : periodEnd;
    if (paidUntil <= now) return now_("period_over");

    const recurring = price !== null && price.type === "recurring";
    const canCharge = subscription.provider_subscription_id !== null || subscription.payment_method_ref !== null;
    return {
        when: "at_period_end",
        reason: price === null ? "assigned" : price.type === "prepaid" ? "prepaid" : "paid_period",
        paidUntil,
        recurringChargeActive: recurring && !subscription.cancel_at_period_end && canCharge,
        stopRecurring: recurring && !subscription.cancel_at_period_end,
    };
}
