import { Subscription } from "tenshi/entity/Subscription";
import { CatalogPlan, CatalogPrice } from "tenshi/billing/PlanCatalog";
import { getPlan, getPrice, planCatalog, purchasePrice } from "tenshi/billing/Plans";
import { ownerOfSubscription } from "tenshi/billing/BillingOwner";
import { CouponService } from "tenshi/billing/CouponService";

/*
    The next charge of a subscription, calculated in ONE place. Three things read it, so they can never disagree:
      - the notice to pay the next period (subscription.renewal_due, SubscriptionService.noticesToPay),
      - the renewal Tenshi charges by itself with a saved method (PaymentMaintenance.chargeRenewalOf),
      - the payment the customer makes by hand (POST /me/subscription/renew) and GET /me/subscription next_charge.

    The price of the next period is the scheduled downgrade when one waits (scheduled_price_id), else the price the subscription is on.
    From the list price of that price: minus the coupon of the owner that applies to that plan and price, minus the credit the owner has
    (credit_balance, never more than what is left to pay). The total is never below 0.
*/

export interface NextCharge {
    /** The price of the next period and its plan (the plan of the scheduled downgrade when one waits) */
    price: CatalogPrice;
    plan: CatalogPlan;
    planCode: string;
    /** The list price, in minor units */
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
}

/** The price and the plan of the next period of [subscription], or null when it has none (a plan an admin assigned, a price that is gone). */
export async function nextPriceOf(subscription: Subscription): Promise<{ price: CatalogPrice; plan: CatalogPlan } | null> {
    const catalog = await planCatalog();
    const scheduled = subscription.scheduled_price_id ? await getPrice(subscription.scheduled_price_id) : null;
    const scheduledPlan = scheduled ? catalog.byId.get(scheduled.planId) : undefined;
    if (scheduled && scheduledPlan) return { price: scheduled, plan: scheduledPlan };
    const plan = await getPlan(subscription.plan_code);
    // The price it is on, or the price to sell of its plan (subscriptions made before 2.0)
    const price = (await getPrice(subscription.price_id)) ?? (plan ? purchasePrice(plan) : null);
    return plan && price ? { price, plan } : null;
}

/** What the next period of [subscription] costs the owner (see the top); null when there is no price to charge (a complimentary plan never has one). */
export async function nextChargeOf(subscription: Subscription, coupons: Pick<CouponService, "discountFor"> = new CouponService()): Promise<NextCharge | null> {
    if (subscription.complimentary) return null;
    const next = await nextPriceOf(subscription);
    if (!next) return null;
    const { price, plan } = next;
    const coupon = await coupons.discountFor(ownerOfSubscription(subscription).ownerId, plan, price);
    const discount = Math.min(coupon?.discount ?? 0, price.amount);
    const credit = Math.max(0, Math.min(Number(subscription.credit_balance ?? 0), price.amount - discount));
    return {
        price, plan, planCode: plan.code, amount: price.amount, discount, credit, total: Math.max(0, price.amount - discount - credit),
        currency: price.currency, redemptionId: coupon?.redemptionId ?? null,
    };
}
