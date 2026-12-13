import { Payment } from "tenshi/entity/Payment";
import { registerPaymentPurpose } from "tenshi/payments/PaymentPurposes";
import { CreditService } from "tenshi/credits/CreditService";
import { ownerOfPayment } from "tenshi/credits/CreditOwner";
import { useCouponRedemption } from "tenshi/billing/CouponService";
import ConfigManager from "tenshi/config/ConfigManager";
import { addMonths } from "tenshi/credits/CreditMath";

/*
    The payments of the packs of credits. A pack is bought with the payments of Tenshi
    (purpose "credit_pack", Idempotency-Key required): the payment carries in its metadata the pack
    and its credits AT THE MOMENT OF THE PURCHASE, so the pack sold is what is given.

    The credits are added when the payment becomes "succeeded", whatever said it (the answer of the
    provider, a webhook, the reconciliation, a manual approval): PaymentService.applyStatus runs the
    handler inside the transaction of the payment, once, and the ledger key "payment:<id>" is unique.
    A refund of the payment takes back the unused credits of the pack (CreditService.takeBackPurchase).
    3.1.3: the credits of a pack expire CREDITS.PACK_EXPIRY_MONTHS after the payment (12; 0 = never),
    and the ones that expire first are used first.
*/

export const CREDIT_PACK_PURPOSE = "credit_pack";

/** The pack a payment bought (written by POST /me/credits/packs/:id/purchase). */
export function packOfPayment(payment: Payment): { packId: number; credits: number } {
    const metadata = JSON.parse(String(payment.metadata));
    return { packId: Number(metadata.credit_pack_id), credits: Number(metadata.credits) };
}

/** When the credits of a pack paid at [paidAt] expire (null = never: CREDITS.PACK_EXPIRY_MONTHS 0). */
export function packExpiry(paidAt: Date = new Date()): Date | null {
    const months = ConfigManager.getInstance().getConfig().CREDITS.PACK_EXPIRY_MONTHS;
    return months > 0 ? addMonths(paidAt, months) : null;
}

/** Registers what a payment of a pack does when it succeeds or is refunded. */
export function registerCreditPurchases(credits: CreditService): void {
    registerPaymentPurpose(CREDIT_PACK_PURPOSE, {
        succeeded: async (payment, manager) => {
            const pack = packOfPayment(payment);
            await credits.grant(ownerOfPayment(payment), {
                type: "purchase", credits: pack.credits, reason: `pack ${pack.packId}`, reference: `payment:${payment.id}`,
                key: `payment:${payment.id}`, expiresAt: packExpiry(), paymentId: payment.id, createdBy: null,
            });
            // A coupon of the owner that took something off the pack is used once, with the payment
            if (payment.coupon_redemption_id) await useCouponRedemption(Number(payment.coupon_redemption_id), manager);
        },
        refunded: async (payment, refund) => {
            await credits.takeBackPurchase(payment, refund);
        },
    });
}
