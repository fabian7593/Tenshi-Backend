import { Subscription } from "tenshi/entity/Subscription";
import { CatalogPlan, CatalogPrice } from "tenshi/billing/PlanCatalog";
import { getPlan, getPrice, planCatalog, purchasePrice } from "tenshi/billing/Plans";
import { BillingOwner, ownerOfSubscription } from "tenshi/billing/BillingOwner";
import { CouponDiscount, CouponService } from "tenshi/billing/CouponService";
import type { OwnerCredit } from "tenshi/billing/OwnerCredit";
import { chargedSeats, periodTotal } from "tenshi/billing/SeatPricing";
import { minProratedCharge } from "tenshi/billing/ChangeDecision";

/*
    The next charge of a subscription, calculated in ONE place. Three things read it, so they can never disagree:
      - the notice to pay the next period (subscription.renewal_due, SubscriptionService.noticesToPay),
      - the renewal Tenshi charges by itself with a saved method (PaymentMaintenance.chargeRenewalOf),
      - the payment the customer makes by hand (POST /me/subscription/renew) and GET /me/subscription next_charge.

    The price of the next period is the scheduled downgrade when one waits (scheduled_price_id), else the price the subscription is on.
    2.1r: the list price of a per-seat price is the total of the period (periodTotal): the seats it has, or the ones of the change that waits.
    From the list price of that price: minus the coupon of the owner that applies to that plan and price, minus the credit the owner has
    (credit_balance, never more than what is left to pay). The total is never below 0.

    A purchase is the same sum over the price that is bought (purchaseChargeOf): POST /me/subscription charges it, and GET
    /me/subscription/quote says it before.

    A total of 0 (the credit or the coupon covers the whole period) needs nobody: the job renews the subscription by itself when its period ends,
    whether its owner pays by hand or has a saved card (renewsForFree, SubscriptionService.renewFree), so it is never late with its credit intact.

    A subscription its provider renews by itself (Stripe, PayPal "automatic") is charged by the provider, at its own full price: there the
    coupon and the credit take nothing off, because what is shown must be what is charged. In practice a coupon or a credit that applies
    ends the provider's subscription first (SubscriptionService.releaseProviderForDiscount), so Tenshi charges the lower amount.
*/

export interface NextCharge {
    /** The price of the next period and its plan (the plan of the scheduled downgrade when one waits) */
    price: CatalogPrice;
    plan: CatalogPlan;
    planCode: string;
    /** 2.1r: the seats it charges (a per-seat price), or null */
    quantity: number | null;
    /** The list price of the whole period (every seat), in minor units */
    amount: number;
    /** What the coupon of the owner takes off */
    discount: number;
    /** What the credit of the owner (credit_balance) takes off */
    credit: number;
    /** What is charged: amount - discount - credit (0 or more) */
    total: number;
    currency: string;
    /** The redemption of the coupon that gave the discount (it counts one use when the charge succeeds), or null */
    redemptionId: number | null;
    /** The code of that coupon, or null */
    couponCode: string | null;
}

/**
 * ADR 0033: how much of the credit [balance] pays a charge of [left] in [currency]. All it can, except when what is left to charge would be
 * too small for a payment provider (PLANS.MIN_PRORATED_CHARGE): then that minimum is charged, and the difference stays in the credit.
 */
export function creditToUse(left: number, balance: number, currency: string): number {
    const used = Math.max(0, Math.min(balance, left));
    const rest = left - used;
    const smallest = minProratedCharge(currency);
    return rest > 0 && rest < smallest ? Math.max(0, used - (smallest - rest)) : used;
}

/** The charge of one period of [price]: its list price, minus [coupon], minus what [balance] (the credit of the owner in its currency) pays of the rest. */
function chargeOf(plan: CatalogPlan, price: CatalogPrice, quantity: number | null, coupon: CouponDiscount | null, balance: number): NextCharge {
    const amount = periodTotal(price, quantity);
    const discount = Math.min(coupon?.discount ?? 0, amount);
    const credit = creditToUse(amount - discount, balance, price.currency);
    return {
        price, plan, planCode: plan.code, quantity, amount, discount, credit, total: Math.max(0, amount - discount - credit),
        currency: price.currency, redemptionId: coupon?.redemptionId ?? null, couponCode: coupon?.code ?? null,
    };
}

/**
 * What buying [price] charges [owner] (see the top): the credit it has in that currency pays first, whatever subscription it comes from.
 * [code]: a coupon that is not redeemed yet (the quote asks; the purchase redeems it before).
 */
export async function purchaseChargeOf(owner: BillingOwner, what: { plan: CatalogPlan; price: CatalogPrice; quantity: number | null }, code: string | null,
                                       services: { coupons: Pick<CouponService, "discountFor" | "discountWith">; credit: Pick<OwnerCredit, "of"> }): Promise<NextCharge> {
    const { plan, price, quantity } = what;
    const coupon = code ? await services.coupons.discountWith(owner, code, plan, price, quantity) : await services.coupons.discountFor(owner.ownerId, plan, price, quantity);
    return chargeOf(plan, price, quantity, coupon, await services.credit.of(owner, price.currency));
}

/** The price, the plan and the seats of the next period of [subscription], or null when it has none (a plan an admin assigned, a price that is gone). */
export async function nextPriceOf(subscription: Subscription): Promise<{ price: CatalogPrice; plan: CatalogPlan; quantity: number | null } | null> {
    const catalog = await planCatalog();
    const scheduled = subscription.scheduled_price_id ? await getPrice(subscription.scheduled_price_id) : null;
    const scheduledPlan = scheduled ? catalog.byId.get(scheduled.planId) : undefined;
    if (scheduled && scheduledPlan) return { price: scheduled, plan: scheduledPlan, quantity: chargedSeats(scheduled, subscription.scheduled_quantity) };
    const plan = await getPlan(subscription.plan_code);
    // The price it is on, or the price to sell of its plan (subscriptions made before 2.0)
    const price = (await getPrice(subscription.price_id)) ?? (plan ? purchasePrice(plan) : null);
    return plan && price ? { price, plan, quantity: chargedSeats(price, subscription.quantity) } : null;
}

/**
 * Whether [subscription] renews by itself because [next] (its nextChargeOf) has nothing to charge. Never one its provider renews (it charges its own
 * price), nor one its owner canceled, nor a prepaid one (it ends with the periods that were paid).
 */
export function renewsForFree(subscription: Pick<Subscription, "provider_subscription_id" | "cancel_at_period_end">, next: NextCharge | null): boolean {
    return next !== null && next.total <= 0 && next.price.type === "recurring" && !subscription.provider_subscription_id && !subscription.cancel_at_period_end;
}

/** What the next period of [subscription] costs the owner (see the top); null when there is no price to charge (a complimentary plan never has one). */
export async function nextChargeOf(subscription: Subscription, coupons: Pick<CouponService, "discountFor"> = new CouponService()): Promise<NextCharge | null> {
    if (subscription.complimentary) return null;
    const next = await nextPriceOf(subscription);
    if (!next) return null;
    const { price, plan, quantity } = next;
    if (subscription.provider_subscription_id && !subscription.cancel_at_period_end) return chargeOf(plan, price, quantity, null, 0);
    const coupon = await coupons.discountFor(ownerOfSubscription(subscription).ownerId, plan, price, quantity);
    return chargeOf(plan, price, quantity, coupon, Number(subscription.credit_balance ?? 0));
}
