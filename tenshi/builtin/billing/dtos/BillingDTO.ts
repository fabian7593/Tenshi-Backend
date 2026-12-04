import { SubscriptionChange } from "@TenshiJS/entity/BillingRecords";
import { Coupon, CouponRedemption } from "@TenshiJS/entity/Coupon";
import { ChangeQuote } from "@TenshiJS/billing/PlanChangeService";
import { toDecimalString } from "@TenshiJS/payments/Money";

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
