import { Subscription } from "tenshi/entity/Subscription";
import { CatalogPrice } from "tenshi/billing/PlanCatalog";
import ConfigManager from "tenshi/config/ConfigManager";
import { addInterval } from "tenshi/billing/Periods";
import { addedSeatsCharge, isUpgrade, settleChange } from "tenshi/billing/Proration";
import { unusedPaid, waivedOf } from "tenshi/billing/PaidPeriods";
import { SubscriptionError, periodEndOf } from "tenshi/billing/SubscriptionService";
import type { PaidTime } from "tenshi/billing/PaidAhead";
import { chargedSeats, isSeatQuantity, periodTotal } from "tenshi/billing/SeatPricing";

/*
    B1: what a change of plan does, decided in ONE place. The real change (PlanChangeService.change) and the quote
    (PlanChangeService.quote, GET /me/subscription/change/quote) both call decideChange, so the amount a screen shows before the
    change is the amount the change charges. The money rule itself is in Proration.ts; this file adds the calendar (when it applies,
    the dates of the new period) and the checks that say whether the change is allowed at all.

    2.1r: a change of SEATS is a change of plan to the same price with another number of seats. What is compared, credited and charged is
    always the total of the period (periodTotal of SeatPricing.ts):
      - more seats on the same price apply now and KEEP the dates of the period: only the added seats are charged, for the time left (rule 7
        of Proration.ts). addedSeatsUntil says until when that charge pays them.
      - fewer seats cost less, so it is a downgrade (it waits for the end of the period).

    ADR 0033: what is given back is what was really paid (PaidTime: the rows of period_payments), never the list price.
*/

/** The length of one period of a price that starts at [from], in milliseconds. */
export function periodMs(price: { interval: any; intervalCount: number }, from: Date): number {
    return addInterval(from, price.interval ?? "month", price.intervalCount, ConfigManager.getInstance().getConfig().PLANS.TIMEZONE).getTime() - from.getTime();
}

/** The smallest prorated charge worth making in [currency], in minor units (PLANS.MIN_PRORATED_CHARGE, read live). */
export function minProratedCharge(currency: string): number {
    const amounts = ConfigManager.getInstance().getConfig().PLANS.MIN_PRORATED_CHARGE;
    return amounts[currency.toUpperCase()] ?? amounts.DEFAULT ?? 0;
}

/**
 * Throws the SubscriptionError that says why [current] cannot change from [from] to [target] (the rules of a change of plan).
 * [toQuantity]: the seats after the change, for a per-seat price (null for the others).
 */
export function assertChangeAllowed(current: Subscription | null, from: CatalogPrice | null, target: CatalogPrice,
                                    toQuantity: number | null): asserts current is Subscription {
    if (!current) throw new SubscriptionError("not_found", "There is no current subscription to change: subscribe first (POST /me/subscription)");
    // 2.1p.2: a gift of the platform has no paid time to credit: buying a plan (POST /me/subscription) replaces it
    if (current.complimentary) throw new SubscriptionError("complimentary", "This plan is complimentary: to pay for another plan, buy it (POST /me/subscription); it replaces the complimentary plan");
    if (!from || from.type !== "recurring") {
        throw new SubscriptionError("invalid_request", "Only a subscription on a recurring price changes plan (a prepaid or lifetime one is bought again when it ends)");
    }
    if (target.perSeat && !isSeatQuantity(toQuantity)) throw new SubscriptionError("invalid_request", "The price is per seat: say how many seats (quantity)");
    if (from.id === target.id && chargedSeats(from, current.quantity) === chargedSeats(target, toQuantity)) {
        throw new SubscriptionError("invalid_request", target.perSeat ? "The subscription already has that number of seats" : "The subscription is already on that price");
    }
    if (from.currency !== target.currency) throw new SubscriptionError("invalid_request", "A change of plan keeps the currency: choose a price in " + from.currency);
}

export interface ChangeDecision {
    kind: "upgrade" | "downgrade";
    /** now = it applies at once; period_end = it waits for the end of the current period */
    when: "now" | "period_end";
    /** In a free trial: no credit, no charge, the trial keeps its end */
    trial: boolean;
    /** What was paid and not used (0 for more seats on the same price: that period goes on) */
    credit: number;
    /** What is charged now (minor units; 0 when nothing is, also when it would be under PLANS.MIN_PRORATED_CHARGE) */
    charge: number;
    /** What the change costs before that minimum: the part that is not charged is remembered, and the next raise of seats of the period pays it */
    owed: number;
    /** The credit left after the charge (it stays with the owner for the next charges) */
    leftover: number;
    /** From when the change is valid */
    effectiveAt: Date;
    /** The dates of the period the subscription has once the change applies */
    newPeriodStart: Date;
    newPeriodEnd: Date;
    /** 2.1r: more seats on the same price, which keep the dates of the period: until when [charge] pays the added seats. null = any other change */
    addedSeatsUntil: Date | null;
}

/**
 * What changing [current] (on [from], with its own seats) to [target] with [toQuantity] seats (null: not per seat) at [now] does.
 * [downgradeAtPeriodEnd] is PLANS.DOWNGRADE_AT_PERIOD_END; [paid], what was paid for the time the subscription has (see paidTimeOf);
 * [minCharge], the smallest charge worth making (see minProratedCharge).
 */
export function decideChange(current: Subscription, from: CatalogPrice, target: CatalogPrice, toQuantity: number | null, now: Date, downgradeAtPeriodEnd: boolean,
                             paid: PaidTime, minCharge: number = 0): ChangeDecision {
    const paidAhead = paid.ahead;
    const fromTotal = periodTotal(from, current.quantity);
    const newTotal = periodTotal(target, toQuantity);
    const upgrade = isUpgrade(fromTotal, periodMs(from, now), newTotal, periodMs(target, now));
    const trial = current.status === "trialing";
    const periodStart = new Date(current.current_period_start);
    const periodEnd = new Date(current.current_period_end);
    if (!upgrade && downgradeAtPeriodEnd && !trial) {
        return { kind: "downgrade", when: "period_end", trial: false, credit: 0, charge: 0, owed: 0, leftover: 0, effectiveAt: periodEnd,
                 newPeriodStart: periodEnd, newPeriodEnd: periodEndOf(target, periodEnd), addedSeatsUntil: null };
    }
    const worth = (charge: number) => (charge < minCharge ? 0 : charge);

    // The period in course: when the next one is already paid, the dates of the subscription are the ones of that next period
    const inCourse = paidAhead?.inCourse ?? { price: from, quantity: current.quantity, start: periodStart, end: periodEnd };
    if (upgrade && !trial && from.id === target.id && inCourse.end.getTime() > now.getTime()) {
        // More seats on the same price: the dates stay. A next period that was paid for fewer seats of this price needs its added seats
        // too; one paid at another price (a downgrade that waits) or for as many seats keeps what was paid
        const paidTotal = paidAhead && paidAhead.paid.id === target.id ? periodTotal(paidAhead.paid, paidAhead.paidQuantity) : null;
        const nextToo = paidTotal !== null && paidTotal < newTotal;
        // The raises of these periods that were too small to be charged alone are paid now
        const waived = waivedOf(paid.inCourse).amount + waivedOf(paid.next).amount;
        const owed = addedSeatsCharge(periodTotal(inCourse.price, inCourse.quantity), newTotal, inCourse.start, inCourse.end, now) + (nextToo ? newTotal - paidTotal : 0) + waived;
        return { kind: "upgrade", when: "now", trial: false, credit: 0, charge: worth(owed), owed, leftover: 0, effectiveAt: now,
                 newPeriodStart: periodStart, newPeriodEnd: periodEnd, addedSeatsUntil: nextToo ? periodEnd : inCourse.end };
    }

    // What was paid and not used: what is left of the period in course and, when the next one is already paid, all of it too
    const credit = trial ? 0 : unusedPaid(paid.inCourse, periodTotal(inCourse.price, inCourse.quantity), inCourse.start, inCourse.end, now)
        + (paidAhead ? unusedPaid(paid.next, periodTotal(paidAhead.paid, paidAhead.paidQuantity), periodStart, periodEnd, now) : 0);
    const money = trial ? { credit: 0, charge: 0, leftover: 0 } : settleChange(credit, newTotal);
    return {
        kind: upgrade ? "upgrade" : "downgrade", when: "now", trial, ...money, charge: worth(money.charge), owed: money.charge, effectiveAt: now,
        // A trial keeps its dates; otherwise the new period starts now with the new price
        newPeriodStart: trial ? periodStart : now, newPeriodEnd: trial ? periodEnd : periodEndOf(target, now), addedSeatsUntil: null,
    };
}
