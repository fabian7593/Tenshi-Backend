import { Payment } from "tenshi/entity/Payment";
import { Subscription } from "tenshi/entity/Subscription";
import { CatalogPrice } from "tenshi/billing/PlanCatalog";
import { chargedSeats, periodTotal } from "tenshi/billing/SeatPricing";
import { isUpgrade } from "tenshi/billing/Proration";

/*
    What a payment of a plan (a purchase or a renewal) does to the subscription its owner has when the money comes in, decided in ONE place. A
    payment can arrive days after it was asked (a bank transfer), and the owner can have decided something else since:

        starts     there is no current subscription: it starts one
        renews     it pays what the subscription has now (its price and its seats), or the change that waits for the next period: one more period
        replaces   a purchase of another plan, or of another price of the same plan: a new subscription starts now, and what was not used of the
                   one it leaves is a credit of the owner
        late       the owner has another plan, price or number of seats since it was asked: nothing moves, and its money is a credit (ADR 0033)

    A free trial has nothing paid, so buying any price of its plan goes on with it (the paid time starts when the trial ends). A plan for life has
    nothing left to buy: the purchase refuses it (SubscriptionService.assertNotForLife), and one that was already waiting for its money is late.
*/
export type PaymentEffect = "starts" | "renews" | "replaces" | "late";

/** What is bought: a price and its seats (null: not per seat). */
interface Bought {
    price: CatalogPrice | null;
    quantity: number | null;
}

/**
 * Whether buying [price] of [planCode] pays one more period of [current] (on the price [has]), instead of starting another subscription: the same
 * price, or any price of the plan while its free trial runs. Never for a gift.
 */
export function buysNextPeriod(current: Pick<Subscription, "complimentary" | "plan_code" | "status"> | null, has: CatalogPrice | null, planCode: string | null, price: CatalogPrice | null): boolean {
    if (!current || current.complimentary || current.plan_code !== planCode || has?.type === "lifetime") return false;
    return current.status === "trialing" || !has || !price || has.id === price.id;
}

/**
 * What [payment], which paid [bought], does to [current], which is on the price [has]. [decidedSince]: the owner took that plan, or changed it, after
 * the payment was asked. [lengthOf]: how long the time a price pays is, in milliseconds.
 */
export function paymentEffect(payment: Pick<Payment, "purpose" | "plan_code" | "subscription_id">, current: Subscription | null, has: CatalogPrice | null, bought: Bought, decidedSince: boolean,
                              lengthOf: (price: CatalogPrice) => number): PaymentEffect {
    if (!current) return "starts";
    const { price, quantity } = bought;
    const renewal = payment.purpose === "renewal";
    // A gift has nothing to renew: a purchase takes its place, and a renewal was of the plan the owner had before
    if (current.complimentary) return renewal ? "late" : "replaces";
    const samePlan = current.plan_code === payment.plan_code;
    if (samePlan && has?.type === "lifetime") return "late";
    const hasIt = price && has ? price.id === has.id && quantity === chargedSeats(has, current.quantity) : samePlan;
    const waits = renewal && price !== null && Number(payment.subscription_id) === Number(current.id) && price.id === Number(current.scheduled_price_id ?? 0)
        && quantity === chargedSeats(price, current.scheduled_quantity);
    if (hasIt || waits) return "renews";
    const samePrice = price !== null && price.id === has?.id;
    if (!decidedSince && !samePrice && current.status === "trialing" && samePlan) return "renews";
    if (renewal || samePrice) return "late";
    if (!decidedSince) return "replaces";
    return samePlan || worthLess(has, current, bought, lengthOf) ? "late" : "replaces";
}

/** Whether what was [bought] costs less for the same time than what [current] has: a purchase that waited never takes down who went up since. */
function worthLess(has: CatalogPrice | null, current: Subscription, { price, quantity }: Bought, lengthOf: (price: CatalogPrice) => number): boolean {
    if (!has || !price || has.currency !== price.currency || current.status === "trialing" || price.type === "lifetime") return false;
    return has.type === "lifetime" || !isUpgrade(periodTotal(has, current.quantity), lengthOf(has), periodTotal(price, quantity), lengthOf(price));
}
