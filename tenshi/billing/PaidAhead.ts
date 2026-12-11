import { EntityManager } from "typeorm";
import { Subscription } from "tenshi/entity/Subscription";
import { SubscriptionChange } from "tenshi/entity/BillingRecords";
import { CatalogPrice } from "tenshi/billing/PlanCatalog";
import { getPrice } from "tenshi/billing/Plans";
import { chargedSeats } from "tenshi/billing/SeatPricing";
import { SubscriptionError } from "tenshi/billing/SubscriptionService";
import { SubscriptionRepository } from "tenshi/billing/SubscriptionRepository";
import { PaidPeriod } from "tenshi/billing/PaidPeriods";

/*
    Paying the next period BEFORE the current one ends (POST /me/subscription/renew) moves the window of the subscription: the
    period that is paid starts where the one in course ends (current_period_start is in the future) and ends one period later.

    A downgrade that waits for the end of the period (scheduled_price_id) is the price of that paid period: the customer pays the LOWER
    price, but keeps the plan it has until the old end (it already paid for it). So the subscription says:

        plan_code, price_id   the plan it is on now (until the old end)
        scheduled_price_id    the price it already paid for the next period, and that takes the place of price_id at the old end
        scheduled_quantity    the seats it already paid for (2.1r, a per-seat price), that take the place of quantity at the old end
        current_period_start  the old end (the change row "scheduled" has it as effective_at)
        current_period_end    the end of the paid period

    The maintenance job applies the change at the old end (SubscriptionService.applyPaidScheduledChanges), with no charge.
*/

/** DATETIME keeps whole seconds: dates are compared without their milliseconds. */
function seconds(date: Date | string): number {
    return Math.floor(new Date(date).getTime() / 1000);
}

/** Whether the next period of [subscription] was already paid at the price of the downgrade that [change] says (see the top). */
export function scheduledChangePaid(subscription: Subscription, change: Pick<SubscriptionChange, "effective_at"> | null): boolean {
    return Boolean(change && subscription.scheduled_price_id && seconds(subscription.current_period_start) >= seconds(change.effective_at));
}

/** What a subscription that paid its next period already has when a change of plan "now" asks for its credit. */
export interface PaidAhead {
    /** The period in course (the one that ends where the paid one starts): its price, its seats (null: not per seat) and its dates */
    inCourse: { price: CatalogPrice; quantity: number | null; start: Date; end: Date };
    /** The price of the period that is already paid, and its seats (null: not per seat) */
    paid: CatalogPrice;
    paidQuantity: number | null;
    /** The paid period is the one of a scheduled downgrade (a change waits for its start) */
    scheduledPaid: boolean;
}

/**
 * Null when the next period is not paid yet (the window of the subscription has started). Otherwise what its credit is made of: the
 * period in course (from the periods recorded, so the unused part is exact whatever the length of the months) and the paid period.
 * next_period_paid (409) when that cannot be known exactly: there is no recorded period that ends where the paid one starts, or
 * a price of them is gone.
 */
export async function paidAheadOf(subscription: Subscription, now: Date, repository: SubscriptionRepository, manager?: EntityManager): Promise<PaidAhead | null> {
    if (subscription.status === "trialing" || new Date(subscription.current_period_start).getTime() <= now.getTime()) return null;
    const refuse = () => new SubscriptionError("next_period_paid", "The next period is already paid: change the plan when it starts");
    const inCourse = await repository.periodInCourse(subscription.id, now, manager);
    const price = inCourse?.price_id ? await getPrice(inCourse.price_id) : null;
    if (!inCourse || !price || price.type !== "recurring" || seconds(inCourse.period_end) !== seconds(subscription.current_period_start)) throw refuse();
    const scheduledPaid = scheduledChangePaid(subscription, await repository.scheduledChangeOf(subscription.id, manager));
    const paid = await getPrice(scheduledPaid ? subscription.scheduled_price_id : subscription.price_id);
    if (!paid || paid.type !== "recurring") throw refuse();
    return {
        inCourse: { price, quantity: chargedSeats(price, inCourse.quantity), start: new Date(inCourse.period_start), end: new Date(inCourse.period_end) },
        paid, paidQuantity: chargedSeats(paid, scheduledPaid ? subscription.scheduled_quantity : subscription.quantity), scheduledPaid,
    };
}

/** What was paid for the time [subscription] has now: what a change of plan gives back, and the small raises of seats it still owes. */
export interface PaidTime {
    /** The next period is already paid: the one in course and the paid one (null: it is not) */
    ahead: PaidAhead | null;
    /** What was paid for the period in course, and for the one that is paid ahead (see PaidPeriods.ts). null: nothing was registered */
    inCourse: PaidPeriod | null;
    next: PaidPeriod | null;
    /** The last row of period_payments read: what is paid after it was not counted (0: there is none) */
    upTo: number;
}

/** The paid time of [subscription] at [now], for the change and for its quote (the same numbers). Throws like paidAheadOf. */
export async function paidTimeOf(subscription: Subscription, now: Date, repository: SubscriptionRepository, manager?: EntityManager): Promise<PaidTime> {
    const ahead = await paidAheadOf(subscription, now, repository, manager);
    const periods = await repository.paidPeriods(subscription.id, manager);
    const last = periods[periods.length - 1] ?? null;
    return {
        ahead, inCourse: ahead ? periods[periods.length - 2] ?? null : last, next: ahead ? last : null,
        upTo: Math.max(0, ...periods.flatMap(period => period.map(part => part.id))),
    };
}
