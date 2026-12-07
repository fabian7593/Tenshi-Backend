import { SubscriptionChange } from "@TenshiJS/entity/BillingRecords";
import { Subscription } from "@TenshiJS/entity/Subscription";
import { getPrice, planCatalog } from "@TenshiJS/billing/Plans";
import { SubscriptionContext } from "@TenshiJS/billing/SubscriptionRepository";
import { subscriptionToResponse } from "@TenshiJS/builtin/payments/dtos/PaymentDTO";
import { Coupon, CouponRedemption } from "@TenshiJS/entity/Coupon";
import { ChangeQuote } from "@TenshiJS/billing/PlanChangeService";
import { toDecimalString } from "@TenshiJS/payments/Money";

/**
 * The downgrade that waits for the end of the period, as GET /me/subscription shows it, or null: none waits, or the subscription is set
 * to end at the period end (that end finishes it, so the downgrade would never apply; if it is resumed, the downgrade shows again).
 */
export async function scheduledChangeOf(subscription: Subscription): Promise<Record<string, unknown> | null> {
    if (!subscription.scheduled_price_id || subscription.cancel_at_period_end) return null;
    const price = await getPrice(subscription.scheduled_price_id);
    const plan = price ? (await planCatalog()).byId.get(price.planId) : undefined;
    if (!price || !plan) return null;
    return {
        price_id: price.id, plan_code: plan.code, plan_name: plan.name, amount: price.amount, amount_display: toDecimalString(price.amount, price.currency),
        currency: price.currency, interval: price.interval, applies_at: new Date(subscription.current_period_end).toISOString(),
    };
}

/**
 * The price the subscription is on: what POST /me/subscription/renew charges for one more period (before a coupon), which can be
 * another price than the first one the plan sells (GET /me/subscription "plan" shows that one). null when the subscription has no price
 * (a plan an admin assigned) or its price no longer exists.
 */
export async function currentPriceOf(subscription: Subscription): Promise<Record<string, unknown> | null> {
    const price = subscription.price_id ? await getPrice(subscription.price_id) : null;
    if (!price) return null;
    return {
        price_id: price.id, amount: price.amount, amount_display: toDecimalString(price.amount, price.currency), currency: price.currency,
        type: price.type, interval: price.interval, interval_count: price.intervalCount,
    };
}

/** The subscription of the logged-in owner: its dates, its price, the downgrade that waits and the card that pays it (brand and last 4 digits, as the provider told; null when it did not). */
export async function currentSubscriptionToResponse(subscription: Subscription, paymentMethod: { brand: string; last4: string | null; type: "card" | "wallet" } | null): Promise<Record<string, unknown>> {
    return { ...subscriptionToResponse(subscription), price: await currentPriceOf(subscription), scheduled_change: await scheduledChangeOf(subscription),
             payment_method: paymentMethod ? { type: paymentMethod.type, brand: paymentMethod.brand, last4: paymentMethod.last4 } : null };
}

/** A row of the admin list of subscriptions: the subscription with its company, its owner and the name of its plan. */
export async function subscriptionRowsToResponse(rows: Subscription[], contexts: Map<number, SubscriptionContext>): Promise<Record<string, unknown>[]> {
    const catalog = await planCatalog();
    return rows.map(row => {
        const context = contexts.get(row.id);
        return { ...subscriptionToResponse(row), organization_id: context?.organization_id ?? null, organization_name: context?.organization_name ?? null,
                 owner: context?.owner ?? { id: row.user_id, first_name: null, last_name: null, email: null }, plan_name: catalog.byCode.get(row.plan_code)?.name ?? null };
    });
}

/** A change of plan as the API answers it. */
export function changeToResponse(change: SubscriptionChange): Record<string, unknown> {
    return {
        id: change.id, subscription_id: change.subscription_id, from_price_id: change.from_price_id, to_price_id: change.to_price_id,
        kind: change.kind, status: change.status, effective_at: change.effective_at, credit: Number(change.credit), charge: Number(change.charge),
        payment_id: change.payment_id, created_date: change.created_date,
    };
}

/** The quote of a change of plan (B1): the numbers the screen shows before the change. Amounts in minor units plus a text for people. */
export function quoteToResponse(quote: ChangeQuote): Record<string, unknown> {
    const { decision, fromPrice, toPrice } = quote;
    const currency = toPrice.currency;
    return {
        kind: decision.kind, applies: decision.when, in_trial: decision.trial,
        from_price_id: fromPrice.id, to_price_id: toPrice.id, to_plan_code: quote.toPlanCode, currency,
        current_amount: fromPrice.amount, new_amount: toPrice.amount,
        credit: decision.credit, charge_now: decision.charge, leftover_credit: decision.leftover,
        charge_now_display: toDecimalString(decision.charge, currency), credit_display: toDecimalString(decision.credit, currency),
        effective_at: decision.effectiveAt.toISOString(),
        new_period_start: decision.newPeriodStart.toISOString(), new_period_end: decision.newPeriodEnd.toISOString(),
    };
}

/** A redeemed coupon as its owner sees it. */
export function redemptionToResponse(redemption: CouponRedemption, coupon: Coupon | null): Record<string, unknown> {
    return {
        id: redemption.id, coupon_id: redemption.coupon_id, code: coupon?.code ?? null, name: coupon?.name ?? null,
        discount_type: coupon?.discount_type ?? null, percent_off: coupon?.percent_off ?? null,
        amount_off: coupon?.amount_off === null || coupon?.amount_off === undefined ? null : Number(coupon.amount_off), currency: coupon?.currency ?? null,
        duration: coupon?.duration ?? null, uses_left: redemption.uses_left, status: redemption.status, created_date: redemption.created_date,
    };
}
