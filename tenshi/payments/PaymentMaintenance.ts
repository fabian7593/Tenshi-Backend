import ConfigManager from "tenshi/config/ConfigManager";
import { Payment } from "tenshi/entity/Payment";
import { Refund } from "tenshi/entity/Refund";
import { Subscription } from "tenshi/entity/Subscription";
import { insertLogBackend } from "tenshi/utils/logsUtils";
import { errorText } from "tenshi/queue/JobRepository";
import { nextChargeOf } from "tenshi/billing/NextCharge";
import { CouponService } from "tenshi/billing/CouponService";
import { ownerOfSubscription } from "tenshi/billing/BillingOwner";
import { runWithTenant, withoutTenant } from "tenshi/tenancy/TenantContext";
import { canTransition } from "tenshi/payments/PaymentStateMachine";
import { PaymentService, requestHash } from "tenshi/payments/PaymentService";
import { PaymentFlow } from "tenshi/payments/PaymentTypes";
import { languageOfUser } from "tenshi/i18n/PersonLanguage";
import { textIn } from "tenshi/i18n/Translations";

/*
    The scheduled work of the payments:

      reconcile()       pending payments older than PAYMENTS.RECONCILE_AFTER_MINUTES are asked to their
                        provider (a webhook that never arrived, a customer that closed the tab after
                        paying): what the provider says is applied through the state machine.
                        B1, "por conciliar": every "unknown" payment and refund (the provider gave no
                        clear answer) is looked up at its provider (findPayment / findRefund, by its id
                        or by the idempotency key sent), and so are the refunds still "pending" after
                        RECONCILE_AFTER_MINUTES. What the provider knows is applied at once; "not
                        there" is only trusted after RECONCILE_AFTER_MINUTES (the request may still be
                        on its way), and then the payment fails / the refund frees its amount. A
                        provider that cannot tell leaves it unknown (an admin resolves a refund by hand).
      expireAbandoned() pending payments older than PAYMENTS.PENDING_EXPIRE_HOURS are canceled
                        (manual ones with a receipt waiting for an admin are kept; unknown ones never);
      chargeRenewal()   the job "billing.charge_renewal": the renewal of a subscription with its saved
                        payment method (providers with recurringCharges); a failure sets it past_due.
*/

const HOUR_MS = 3_600_000;

/** What one run of the reconciliation did. */
export interface ReconcileResult {
    /** Payments and refunds asked to their provider */
    checked: number;
    /** Payments and refunds whose state changed */
    changed: number;
}

export class PaymentMaintenance {
    constructor(private readonly service: PaymentService, private readonly coupons: CouponService = new CouponService()) {}

    async reconcile(now: Date = new Date()): Promise<ReconcileResult> {
        const config = ConfigManager.getInstance().getConfig().PAYMENTS;
        const olderThan = new Date(now.getTime() - config.RECONCILE_AFTER_MINUTES * 60_000);
        const newerThan = new Date(now.getTime() - config.PENDING_EXPIRE_HOURS * HOUR_MS);
        const result: ReconcileResult = { checked: 0, changed: 0 };
        for (const payment of await this.service.payments.pendingBetween(newerThan, olderThan)) {
            await this.safely(result, `Payment ${payment.id}`, async () => {
                const state = await this.service.provider(payment.provider).retrievePayment(payment.provider_payment_id as string, payment.reference);
                return state.status !== payment.status && canTransition(payment.status, state.status) &&
                    (await this.service.applyStatus(payment.id, state)).changed;
            });
        }
        for (const payment of await this.service.payments.unknownPayments()) {
            await this.safely(result, `Payment ${payment.id}`, () => this.reconcileUnknownPayment(payment, olderThan));
        }
        for (const refund of await this.service.openRefunds(olderThan)) {
            await this.safely(result, `Refund ${refund.id}`, () => this.reconcileRefund(refund, olderThan));
        }
        return result;
    }

    /** One check of the reconciliation; one provider down (or turned off) must not stop the others. */
    private async safely(result: ReconcileResult, what: string, work: () => Promise<boolean>): Promise<void> {
        result.checked++;
        try {
            if (await work()) result.changed++;
        } catch (error) {
            await insertLogBackend("reconcile", "PaymentMaintenance", `${what} could not be reconciled: ${errorText(error)}`,
                500, "ERROR", null, null).catch(() => undefined);
        }
    }

    /** An "unknown" payment: what its provider knows, by its id or by the idempotency key "payment:<id>". */
    private async reconcileUnknownPayment(payment: Payment, olderThan: Date): Promise<boolean> {
        const found = await this.service.provider(payment.provider).findPayment({
            providerPaymentId: payment.provider_payment_id, reference: payment.reference, idempotencyKey: `payment:${payment.id}`,
            amount: Number(payment.amount), currency: payment.currency, flow: payment.flow as PaymentFlow,
        });
        if (!found.found) {
            // Not at the provider: only trusted once the request cannot still be on its way
            if (new Date(payment.created_date) > olderThan) return false;
            // A charge being made right now (claimed by confirm, Tilopay): its request may not show at the provider yet
            if (payment.failure_reason === "confirming" && new Date(payment.updated_date) > olderThan) return false;
            return (await this.service.applyStatus(payment.id, { status: "failed", failureReason: "not_at_provider" })).changed;
        }
        if (found.providerPaymentId && found.providerPaymentId !== payment.provider_payment_id) {
            await this.service.payments.savePayment({ ...payment, provider_payment_id: found.providerPaymentId });
        }
        if (!canTransition("unknown", found.status)) return false;
        return (await this.service.applyStatus(payment.id, found)).changed;
    }

    /** An open refund (unknown, or pending for too long): what its provider knows, by its id or by "refund:<id>". */
    private async reconcileRefund(refund: Refund, olderThan: Date): Promise<boolean> {
        const payment = await this.service.payments.findPayment(refund.payment_id);
        if (!payment) return false;
        const found = await this.service.provider(payment.provider).findRefund({
            providerPaymentId: payment.provider_payment_id ?? payment.reference, providerRefundId: refund.provider_refund_id,
            reference: payment.reference, idempotencyKey: `refund:${refund.id}`, amount: Number(refund.amount), currency: refund.currency,
            full: Number(refund.amount) === Number(payment.amount) - Number(payment.amount_refunded), reason: refund.reason,
            requestedAt: new Date(refund.created_date),
        });
        if (!found.found) {
            if (new Date(refund.created_date) > olderThan) return false;
            return (await this.service.settleRefund(refund.id, { status: "failed", failureReason: "not_at_provider" })).changed;
        }
        return (await this.service.settleRefund(refund.id, found)).changed;
    }

    async expireAbandoned(now: Date = new Date()): Promise<number> {
        const hours = ConfigManager.getInstance().getConfig().PAYMENTS.PENDING_EXPIRE_HOURS;
        let canceled = 0;
        for (const payment of await this.service.payments.abandonedBefore(new Date(now.getTime() - hours * HOUR_MS))) {
            if (payment.provider_payment_id) {
                await Promise.resolve().then(() => this.service.provider(payment.provider).cancelPayment(payment.provider_payment_id as string)).catch(() => undefined);
            }
            if ((await this.service.applyStatus(payment.id, { status: "canceled", failureReason: "abandoned" })).changed) canceled++;
        }
        return canceled;
    }

    /** Charges the renewal of [subscriptionId] with its saved method (nothing when it was renewed meanwhile). */
    async chargeRenewal(subscriptionId: number, now: Date = new Date()): Promise<void> {
        // A job: the subscription is found in any organization, and its renewal runs inside its own
        const subscription: Subscription | null = await withoutTenant("renewal charge", () => this.service.subscriptions.find(subscriptionId));
        if (!subscription) return;
        await runWithTenant(subscription.tenant_id ?? null, () => this.chargeRenewalOf(subscription, now));
    }

    private async chargeRenewalOf(subscription: Subscription, now: Date): Promise<void> {
        // A paused subscription (its company is suspended) is never charged
        if (subscription.paused_at) return;
        if (!subscription.provider || !subscription.payment_method_ref ||
            (subscription.status !== "active" && subscription.status !== "trialing" && subscription.status !== "past_due") || new Date(subscription.current_period_end) > now) {
            return;
        }
        // What the notice to pay says and POST /me/subscription/renew charges: the next price minus the coupon of the owner and its credit (never below 0)
        const next = await nextChargeOf(subscription, this.coupons);
        if (!next) return;
        const { plan, price, discount, total: amount } = next;
        const owner = ownerOfSubscription(subscription);
        const periodEnd = new Date(subscription.current_period_end).toISOString();
        if (amount <= 0) {
            // The key is the end it renews: two runs of the job renew that period once
            const { events } = await this.service.subscriptions.applyFreeCharge(owner, next.planCode, price, next.quantity, "renewal", discount, next.redemptionId, undefined, subscription.id,
                { key: `renewal:${subscription.id}:${periodEnd}`, hash: requestHash({ renewal: subscription.id, periodEnd }), userId: null });
            await events.publish();
            return;
        }
        await this.service.startPayment({
            userId: subscription.user_id, customer: { id: subscription.user_id, email: null },
            amount, currency: price.currency, description: `${textIn(plan, await languageOfUser(subscription.user_id)).name} renewal`,
            provider: subscription.provider, flow: "direct", purpose: "renewal", planCode: next.planCode, priceId: price.id, quantity: next.quantity,
            organizationId: owner.tenantId, couponRedemptionId: next.redemptionId, discountAmount: discount,
            subscriptionId: subscription.id, paymentMethodToken: subscription.payment_method_ref, offSession: true,
            // A retry of a past_due subscription (B9) has its own key: renewal_attempts is the number of the retry
            idempotencyKey: `renewal:${subscription.id}:${periodEnd}${Number(subscription.renewal_attempts) > 0 ? `:r${subscription.renewal_attempts}` : ""}`,
        }).catch(async (error) => {
            // The failed payment already set the subscription past_due; the reason goes to the log
            await insertLogBackend("chargeRenewal", "PaymentMaintenance", `The renewal of subscription ${subscription.id} failed: ${errorText(error)}`,
                500, "ERROR", null, null).catch(() => undefined);
        });
    }
}
