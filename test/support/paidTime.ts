import { Subscription } from '@TenshiJS/entity/Subscription';
import { CatalogPrice } from '@TenshiJS/billing/PlanCatalog';
import { PaidAhead, PaidTime } from '@TenshiJS/billing/PaidAhead';
import { PaidPeriod } from '@TenshiJS/billing/PaidPeriods';
import { chargedSeats, periodTotal } from '@TenshiJS/billing/SeatPricing';
import { decideChange } from '@TenshiJS/billing/ChangeDecision';

/** A period of [amount] from [start] to [end] that was paid with [paid] (by default, all of it). */
export function paidPeriod(id: number, amount: number, start: Date, end: Date, paid: number = amount): PaidPeriod {
    return [{ id, paymentId: id, amount, paid, ms: new Date(end).getTime() - new Date(start).getTime() }];
}

/** The paid time of a subscription that paid the list price of everything it has ([ahead]: the next period too). */
export function fullyPaid(subscription: Subscription, from: CatalogPrice, ahead: PaidAhead | null = null): PaidTime {
    const start = new Date(subscription.current_period_start);
    const end = new Date(subscription.current_period_end);
    if (!ahead) return { ahead: null, inCourse: paidPeriod(1, periodTotal(from, chargedSeats(from, subscription.quantity)), start, end), next: null, upTo: 1 };
    return {
        ahead, inCourse: paidPeriod(1, periodTotal(ahead.inCourse.price, ahead.inCourse.quantity), ahead.inCourse.start, ahead.inCourse.end),
        next: paidPeriod(2, periodTotal(ahead.paid, ahead.paidQuantity), start, end), upTo: 2,
    };
}

/** decideChange of a subscription that paid the list price of everything it has. */
export function decidePaidChange(subscription: Subscription, from: CatalogPrice, target: CatalogPrice, toQuantity: number | null, now: Date, downgradeAtPeriodEnd: boolean,
                                 ahead: PaidAhead | null = null, minCharge: number = 0) {
    return decideChange(subscription, from, target, toQuantity, now, downgradeAtPeriodEnd, fullyPaid(subscription, from, ahead), minCharge);
}
