import { SubscriptionChange } from "@TenshiJS/entity/BillingRecords";
import { Subscription } from "@TenshiJS/entity/Subscription";
import { getPrice, planCatalog } from "@TenshiJS/billing/Plans";
import { SubscriptionContext, SubscriptionRepository } from "@TenshiJS/billing/SubscriptionRepository";
import { NextCharge, nextChargeOf, renewsForFree } from "@TenshiJS/billing/NextCharge";
import { renewsAutomatically } from "@TenshiJS/billing/RetrySchedule";
import { PaymentProviderFactory } from "@TenshiJS/payments/PaymentProviderFactory";
import { scheduledChangePaid } from "@TenshiJS/billing/PaidAhead";
import { chargedSeats, periodTotal } from "@TenshiJS/billing/SeatPricing";
import { subscriptionToResponse } from "@TenshiJS/builtin/payments/dtos/PaymentDTO";
import { Coupon, CouponRedemption } from "@TenshiJS/entity/Coupon";
import { plansOfCoupon } from "@TenshiJS/billing/CouponService";
import { ChangeQuote } from "@TenshiJS/billing/PlanChangeService";
import { toDecimalString } from "@TenshiJS/payments/Money";
import type { Language } from "@TenshiJS/i18n/Languages";
import { textIn } from "@TenshiJS/i18n/Translations";

/**
 * The downgrade that waits for the end of the period, as GET /me/subscription shows it, or null: none waits, or the subscription is set
 * to end at the period end (that end finishes it, so the downgrade would never apply; if it is resumed, the downgrade shows again).
 * [language]: the one of the name of its plan.
 */
export async function scheduledChangeOf(subscription: Subscription, language: Language): Promise<Record<string, unknown> | null> {
    if (!subscription.scheduled_price_id || subscription.cancel_at_period_end) return null;
    const price = await getPrice(subscription.scheduled_price_id);
    const plan = price ? (await planCatalog()).byId.get(price.planId) : undefined;
    if (!price || !plan) return null;
    // It applies at the end of the period in course; when the next period was paid before (at the price of the downgrade) that end is
    // where the paid period starts, not the end of the paid one
    const change = await new SubscriptionRepository().scheduledChangeOf(subscription.id);
    const appliesAt = change && scheduledChangePaid(subscription, change) ? change.effective_at : subscription.current_period_end;
    // 2.1r: what it will charge each period, with the seats it will have (a downgrade can be only of seats: the same price)
    const amount = periodTotal(price, subscription.scheduled_quantity);
    return {
        price_id: price.id, plan_code: plan.code, plan_name: textIn(plan, language).name, amount, amount_display: toDecimalString(amount, price.currency),
        currency: price.currency, interval: price.interval, quantity: chargedSeats(price, subscription.scheduled_quantity), applies_at: new Date(appliesAt).toISOString(),
    };
}

/**
 * What POST /me/subscription/renew charges for the next period, as GET /me/subscription shows it (subscription.next_charge): the price of the next
 * period (the downgrade's, when one waits), its plan, the list price and what the coupon and the credit of the owner take off, and the total.
 * charged_by says who charges it: "provider" (it renews by itself, at its full price: it knows no coupon and no credit), "saved_method" (Tenshi,
 * with the saved card), "customer" (it pays by hand) or "none" (the coupon or the credit covers it: it renews by itself). null when there is no next charge (the subscription ends at the period end, its price is a
 * lifetime one or it has none), or when the provider renews one that has no price here: nobody here knows how much that is.
 */
export async function nextChargeToResponse(subscription: Subscription): Promise<Record<string, unknown> | null> {
    if (subscription.cancel_at_period_end) return null;
    const byProvider = Boolean(subscription.provider_subscription_id);
    if (byProvider && !(await getPrice(subscription.price_id))) return null;
    const next = await nextChargeOf(subscription);
    if (!next || next.price.type === "lifetime" || next.amount <= 0) return null;
    return {
        price_id: next.price.id, plan_code: next.planCode, quantity: next.quantity, amount: next.amount, discount: next.discount, credit: next.credit, total: next.total,
        total_display: toDecimalString(next.total, next.currency), currency: next.currency, interval: next.price.interval, interval_count: next.price.intervalCount,
        charged_by: byProvider ? "provider" : renewsForFree(subscription, next) ? "none" : renewsAutomatically(subscription, provider => PaymentProviderFactory.canChargeRecurring(provider)) ? "saved_method" : "customer",
    };
}

/** GET /me/subscription/quote: the numbers of a purchase before it is made. [period]: the time it pays (with a trial, the first one after it). */
export function purchaseQuoteToResponse(charge: NextCharge, { renewsCurrent, trial, period }: {
    renewsCurrent: boolean; trial: { days: number; ends: Date } | null; period: { start: Date; end: Date };
}): Record<string, unknown> {
    const { price, currency } = charge;
    const text = (amount: number) => toDecimalString(amount, currency);
    // A free trial charges nothing today: its first charge comes when it ends
    const total = trial ? 0 : charge.total;
    return {
        plan_code: charge.planCode, price_id: price.id, currency, unit_amount: price.amount, unit_amount_display: text(price.amount), quantity: charge.quantity,
        subtotal: charge.amount, subtotal_display: text(charge.amount), discount: charge.discount, discount_display: text(charge.discount), coupon_code: charge.couponCode,
        credit: charge.credit, credit_display: text(charge.credit), total, total_display: text(total), renews_current: renewsCurrent,
        period_start: period.start.toISOString(), period_end: price.type === "lifetime" ? null : period.end.toISOString(),
        trial: trial ? { days: trial.days, first_charge_at: trial.ends.toISOString(), first_charge: charge.total, first_charge_display: text(charge.total) } : null,
    };
}

/**
 * The price the subscription is on (the period it is in; what the next payment charges is next_charge), which can be
 * another price than the first one the plan sells (GET /me/subscription "plan" shows that one). null when the subscription has no price
 * (a plan an admin assigned) or its price no longer exists. On a per-seat price [amount] is of one seat and [total] of all the ones it has.
 */
export async function currentPriceOf(subscription: Subscription): Promise<Record<string, unknown> | null> {
    const price = subscription.price_id ? await getPrice(subscription.price_id) : null;
    if (!price) return null;
    const total = periodTotal(price, subscription.quantity);
    return {
        price_id: price.id, amount: price.amount, amount_display: toDecimalString(price.amount, price.currency), currency: price.currency,
        per_seat: price.perSeat, total, total_display: toDecimalString(total, price.currency),
        type: price.type, interval: price.interval, interval_count: price.intervalCount,
    };
}

/**
 * The subscription of the logged-in owner: its dates, its price, the downgrade that waits (its plan named in [language]) and the card that pays it
 * (brand and last 4 digits, as the provider told; null when it did not).
 */
/** The card that pays a subscription (2.1x: wallet and expired come from the principal saved method; a summary of a payment has neither). */
export interface SubscriptionPaymentMethod {
    brand: string;
    last4: string | null;
    type: "card" | "wallet";
    wallet?: "apple_pay" | "google_pay" | null;
    expired?: boolean;
}

export async function currentSubscriptionToResponse(subscription: Subscription, paymentMethod: SubscriptionPaymentMethod | null,
                                                    language: Language): Promise<Record<string, unknown>> {
    return { ...subscriptionToResponse(subscription), price: await currentPriceOf(subscription), scheduled_change: await scheduledChangeOf(subscription, language),
             next_charge: await nextChargeToResponse(subscription),
             payment_method: paymentMethod ? { type: paymentMethod.type, brand: paymentMethod.brand, last4: paymentMethod.last4,
                                               wallet: paymentMethod.wallet ?? null, expired: paymentMethod.expired === true } : null };
}

/** The name of [plan] in [language] (its translation, else its name); null without a plan. */
const planNameIn = (plan: Parameters<typeof textIn>[0] | undefined, language: Language | null): string | null =>
    plan === undefined ? null : textIn(plan, language).name;

/** A row of the admin list of subscriptions: the subscription with its company, its owner and the name of its plan (in [language]). */
export async function subscriptionRowsToResponse(rows: Subscription[], contexts: Map<number, SubscriptionContext>,
                                                 language: Language | null = null): Promise<Record<string, unknown>[]> {
    const catalog = await planCatalog();
    return rows.map(row => {
        const context = contexts.get(row.id);
        return { ...subscriptionToResponse(row), organization_id: context?.organization_id ?? null, organization_name: context?.organization_name ?? null,
                 owner: context?.owner ?? { id: row.user_id, first_name: null, last_name: null, email: null }, plan_name: planNameIn(catalog.byCode.get(row.plan_code), language) };
    });
}

/** A change of plan as the API answers it. */
export function changeToResponse(change: SubscriptionChange): Record<string, unknown> {
    return {
        id: change.id, subscription_id: change.subscription_id, from_price_id: change.from_price_id, to_price_id: change.to_price_id,
        from_quantity: change.from_quantity ?? null, to_quantity: change.to_quantity ?? null,
        kind: change.kind, status: change.status, effective_at: change.effective_at, credit: Number(change.credit), charge: Number(change.charge),
        added_seats_until: change.added_seats_until ? new Date(change.added_seats_until).toISOString() : null,
        payment_id: change.payment_id, created_date: change.created_date,
    };
}

/** GET /me/subscription owner_credit: the credit of the owner in each currency (ADR 0033). */
export function ownerCreditToResponse(credits: Array<{ currency: string; amount: number }>): Array<Record<string, unknown>> {
    return credits.map(({ currency, amount }) => ({ currency, amount, amount_display: toDecimalString(amount, currency) }));
}

/** The quote of a change of plan (B1): the numbers the screen shows before the change. Amounts in minor units plus a text for people. */
export function quoteToResponse(quote: ChangeQuote): Record<string, unknown> {
    const { decision, fromPrice, toPrice } = quote;
    const currency = toPrice.currency;
    return {
        kind: decision.kind, applies: decision.when, in_trial: decision.trial,
        from_price_id: fromPrice.id, to_price_id: toPrice.id, to_plan_code: quote.toPlanCode, currency,
        from_quantity: chargedSeats(fromPrice, quote.subscription.quantity), to_quantity: quote.toQuantity,
        current_amount: periodTotal(fromPrice, quote.subscription.quantity), new_amount: periodTotal(toPrice, quote.toQuantity),
        credit: decision.credit, charge_now: decision.charge, leftover_credit: decision.leftover,
        charge_now_display: toDecimalString(decision.charge, currency), credit_display: toDecimalString(decision.credit, currency),
        effective_at: decision.effectiveAt.toISOString(),
        new_period_start: decision.newPeriodStart.toISOString(), new_period_end: decision.newPeriodEnd.toISOString(),
        added_seats_until: decision.addedSeatsUntil?.toISOString() ?? null,
        over: quote.over,
    };
}

/** A redeemed coupon as its owner sees it, with the plans it is for (limited_to_plans null: everything). */
export async function redemptionToResponse(redemption: CouponRedemption, coupon: Coupon | null): Promise<Record<string, unknown>> {
    return {
        id: redemption.id, coupon_id: redemption.coupon_id, code: coupon?.code ?? null, name: coupon?.name ?? null,
        discount_type: coupon?.discount_type ?? null, percent_off: coupon?.percent_off ?? null,
        amount_off: coupon?.amount_off === null || coupon?.amount_off === undefined ? null : Number(coupon.amount_off), currency: coupon?.currency ?? null,
        duration: coupon?.duration ?? null, uses_left: redemption.uses_left, status: redemption.status, created_date: redemption.created_date,
        limited_to_plans: coupon ? await plansOfCoupon(coupon) : null,
    };
}
