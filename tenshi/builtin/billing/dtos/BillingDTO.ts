import { SubscriptionChange } from "@TenshiJS/entity/BillingRecords";
import { Coupon, CouponRedemption } from "@TenshiJS/entity/Coupon";

/** A change of plan as the API answers it. */
export function changeToResponse(change: SubscriptionChange): Record<string, unknown> {
    return {
        id: change.id, subscription_id: change.subscription_id, from_price_id: change.from_price_id, to_price_id: change.to_price_id,
        kind: change.kind, status: change.status, effective_at: change.effective_at, credit: Number(change.credit), charge: Number(change.charge),
        payment_id: change.payment_id, created_date: change.created_date,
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
