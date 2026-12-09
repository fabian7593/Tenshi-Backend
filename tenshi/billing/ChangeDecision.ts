import { Subscription } from "tenshi/entity/Subscription";
import { CatalogPrice } from "tenshi/billing/PlanCatalog";
import ConfigManager from "tenshi/config/ConfigManager";
import { addInterval } from "tenshi/billing/Periods";
import { isUpgrade, prorate, prorateWithPaidPeriod } from "tenshi/billing/Proration";
import { SubscriptionError, periodEndOf } from "tenshi/billing/SubscriptionService";
import type { PaidAhead } from "tenshi/billing/PaidAhead";

/*
    B1: what a change of plan does, decided in ONE place. The real change (PlanChangeService.change) and the quote
    (PlanChangeService.quote, GET /me/subscription/change/quote) both call decideChange, so the amount a screen shows before the
    change is the amount the change charges. The money rule itself is in Proration.ts; this file adds the calendar (when it applies,
    the dates of the new period) and the checks that say whether the change is allowed at all.
*/

/** The length of one period of a price that starts at [from], in milliseconds. */
export function periodMs(price: { interval: any; intervalCount: number }, from: Date): number {
    return addInterval(from, price.interval ?? "month", price.intervalCount, ConfigManager.getInstance().getConfig().PLANS.TIMEZONE).getTime() - from.getTime();
}

/** Throws the SubscriptionError that says why [current] cannot change from [from] to [target] (the rules of a change of plan). */
export function assertChangeAllowed(current: Subscription | null, from: CatalogPrice | null, target: CatalogPrice): asserts current is Subscription {
    if (!current) throw new SubscriptionError("not_found", "There is no current subscription to change: subscribe first (POST /me/subscription)");
    // 2.1p.2: a gift of the platform has no paid time to credit: buying a plan (POST /me/subscription) replaces it
    if (current.complimentary) throw new SubscriptionError("complimentary", "This plan is complimentary: to pay for another plan, buy it (POST /me/subscription); it replaces the complimentary plan");
    if (!from || from.type !== "recurring") {
        throw new SubscriptionError("invalid_request", "Only a subscription on a recurring price changes plan (a prepaid or lifetime one is bought again when it ends)");
    }
    if (from.id === target.id) throw new SubscriptionError("invalid_request", "The subscription is already on that price");
    if (from.currency !== target.currency) throw new SubscriptionError("invalid_request", "A change of plan keeps the currency: choose a price in " + from.currency);
}

export interface ChangeDecision {
    kind: "upgrade" | "downgrade";
    /** now = it applies at once; period_end = it waits for the end of the current period */
    when: "now" | "period_end";
    /** In a free trial: no credit, no charge, the trial keeps its end */
    trial: boolean;
    /** The unused part of the current period */
    credit: number;
    /** What is charged now (minor units; 0 when nothing is) */
    charge: number;
    /** The credit left after the charge (it stays with the owner for the next charges) */
    leftover: number;
    /** From when the change is valid */
    effectiveAt: Date;
    /** The dates of the period the subscription has once the change applies */
    newPeriodStart: Date;
    newPeriodEnd: Date;
}

/** What changing [current] (on [from]) to [target] at [now] does. [downgradeAtPeriodEnd] is PLANS.DOWNGRADE_AT_PERIOD_END. */
export function decideChange(current: Subscription, from: CatalogPrice, target: CatalogPrice, now: Date, downgradeAtPeriodEnd: boolean,
                             paidAhead: PaidAhead | null = null): ChangeDecision {
    const upgrade = isUpgrade(from.amount, periodMs(from, now), target.amount, periodMs(target, now));
    const trial = current.status === "trialing";
    const periodStart = new Date(current.current_period_start);
    const periodEnd = new Date(current.current_period_end);
    if (!upgrade && downgradeAtPeriodEnd && !trial) {
        return { kind: "downgrade", when: "period_end", trial: false, credit: 0, charge: 0, leftover: 0, effectiveAt: periodEnd,
                 newPeriodStart: periodEnd, newPeriodEnd: periodEndOf(target, periodEnd) };
    }
    // The next period is already paid: what was paid and not used is the period in course (what is left of it) and the paid period (all of it)
    const money = trial ? { credit: 0, charge: 0, leftover: 0 }
        : paidAhead ? prorateWithPaidPeriod(paidAhead.inCourse.price.amount, paidAhead.inCourse.start, paidAhead.inCourse.end, now, paidAhead.paid.amount, target.amount)
        : prorate(from.amount, periodStart, periodEnd, now, target.amount);
    return {
        kind: upgrade ? "upgrade" : "downgrade", when: "now", trial, ...money, effectiveAt: now,
        // A trial keeps its dates; otherwise the new period starts now with the new price
        newPeriodStart: trial ? periodStart : now, newPeriodEnd: trial ? periodEnd : periodEndOf(target, now),
    };
}
