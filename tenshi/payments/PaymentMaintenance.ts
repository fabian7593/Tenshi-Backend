import ConfigManager from "tenshi/config/ConfigManager";
import { Payment } from "tenshi/entity/Payment";
import { Refund } from "tenshi/entity/Refund";
import { Subscription } from "tenshi/entity/Subscription";
import { insertLogBackend } from "tenshi/utils/logsUtils";
import { errorText } from "tenshi/queue/JobRepository";
import { PendingEvents } from "tenshi/billing/BillingEvents";
import { nextChargeOf } from "tenshi/billing/NextCharge";
import { CouponService } from "tenshi/billing/CouponService";
import { ownerOfSubscription } from "tenshi/billing/BillingOwner";
import { runWithTenant, withoutTenant } from "tenshi/tenancy/TenantContext";
import { canTransition } from "tenshi/payments/PaymentStateMachine";
import { PaymentService } from "tenshi/payments/PaymentService";
import { PaymentWebhookService } from "tenshi/payments/PaymentWebhookService";
import { PaymentFlow, ProviderPaymentState } from "tenshi/payments/PaymentTypes";
import { languageOfUser } from "tenshi/i18n/PersonLanguage";
import { textIn } from "tenshi/i18n/Translations";
import { eventBus } from "tenshi/events/EventBus";
import { systemContext } from "tenshi/events/EventContext";
import { parseMetadata } from "tenshi/payments/PaymentMetadata";
import { PaymentMethodService, summaryOf } from "tenshi/payments/PaymentMethodService";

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
                        ADR 0033, the safety net: the ones closed in the last 2 hours are asked again (one charged at
                        the moment it was closed, whose webhook never came, is delivered).
      expireAbandoned() pending payments older than PAYMENTS.PENDING_EXPIRE_HOURS are canceled
                        (manual ones with a receipt waiting for an admin are kept; unknown ones never). The
                        provider is asked first, as when a person cancels: one that was paid is paid;
      askSilentProviders()  ADR 0033: the subscriptions a provider renews by itself whose period ended SILENT_HOURS ago with no
                        notice from it (a webhook that never came): it is asked, and what it says is applied as its webhook would
                        be (the renewal with its payment and receipt, the failure, the end). Only the ones it never answers for
                        are late after GRACE_DAYS;
      chargeRenewal()   the job "billing.charge_renewal": the renewal of a subscription with its saved
                        payment method (providers with recurringCharges); a failure sets it past_due.
*/

const HOUR_MS = 3_600_000;
/** For how long after it was closed (failed, canceled) a payment is asked again, see reconcile() */
const CLOSED_AGAIN_HOURS = 2;

/** How long after the end of its period a provider that renews by itself may take to tell how it went (Stripe closes its invoice about an hour after) */
const SILENT_HOURS = 3;

/** What one run of the reconciliation did. */
export interface ReconcileResult {
    /** Payments and refunds asked to their provider */
    checked: number;
    /** Payments and refunds whose state changed */
    changed: number;
}

export class PaymentMaintenance {
    constructor(private readonly service: PaymentService, private readonly coupons: CouponService = new CouponService(),
                private readonly webhooks: PaymentWebhookService = new PaymentWebhookService(service),
                private readonly methods: PaymentMethodService | null = null) {}

    async reconcile(now: Date = new Date()): Promise<ReconcileResult> {
        const config = ConfigManager.getInstance().getConfig().PAYMENTS;
        const olderThan = new Date(now.getTime() - config.RECONCILE_AFTER_MINUTES * 60_000);
        const newerThan = new Date(now.getTime() - config.PENDING_EXPIRE_HOURS * HOUR_MS);
        const result: ReconcileResult = { checked: 0, changed: 0 };
        for (const payment of await this.service.payments.pendingBetween(newerThan, olderThan)) {
            await this.safely(result, `Payment ${payment.id}`, async () => {
                const state = await this.service.provider(payment.provider).retrievePayment(payment.provider_payment_id as string, payment.reference);
                return state.status !== payment.status && canTransition(payment.status, state.status) && (await this.apply(payment, state)).changed;
            });
        }
        // The safety net (ADR 0033): a payment that was closed a moment ago may have been charged at that same moment, and its webhook may never come
        for (const payment of await this.service.payments.closedBetween(new Date(olderThan.getTime() - CLOSED_AGAIN_HOURS * HOUR_MS), olderThan, newerThan)) {
            await this.safely(result, `Payment ${payment.id}`, async () => {
                const state = await this.service.provider(payment.provider).retrievePayment(payment.provider_payment_id as string, payment.reference);
                return state.status === "succeeded" && (await this.apply(payment, state)).changed;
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

    /** What the provider says of [payment], applied in its organization (a webhook or the reconciliation: the provider confirms it). */
    private apply(payment: Payment, state: ProviderPaymentState): Promise<{ payment: Payment; changed: boolean }> {
        return runWithTenant(payment.organization_id ?? null, () => this.service.applyStatus(payment.id, state, undefined, { confirmedByProvider: true }));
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
            return (await this.apply(payment, { status: "failed", failureReason: "not_at_provider" })).changed;
        }
        if (found.providerPaymentId && found.providerPaymentId !== payment.provider_payment_id) {
            await this.service.payments.savePayment({ ...payment, provider_payment_id: found.providerPaymentId });
        }
        if (!canTransition("unknown", found.status)) return false;
        return (await this.apply(payment, found)).changed;
    }

    /** An open refund (unknown, or pending for too long): what its provider knows, by its id or by "refund:<id>". */
    private async reconcileRefund(refund: Refund, olderThan: Date): Promise<boolean> {
        const payment = await this.service.payments.findPayment(refund.payment_id);
        if (!payment) return false;
        const found = await this.service.askRefund(payment, refund);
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
            // One that cannot be closed now never stops the others: the next run tries it again
            await this.safely({ checked: 0, changed: 0 }, `Payment ${payment.id}`, async () => {
                const closed = await runWithTenant(payment.organization_id ?? null, () => this.service.close(payment, "abandoned"));
                if (closed.changed && closed.payment.status === "canceled") canceled++;
                return closed.changed;
            });
        }
        return canceled;
    }

    /** See the top of the file. Answers how many subscriptions had news. */
    async askSilentProviders(now: Date = new Date()): Promise<number> {
        // Until the grace of one that is already late ends (late after GRACE_DAYS, over after GRACE_DAYS more)
        const longest = (2 * ConfigManager.getInstance().getConfig().PLANS.GRACE_DAYS + 2) * 24 * HOUR_MS;
        const result: ReconcileResult = { checked: 0, changed: 0 };
        const silent = await this.service.subscriptions.records.silentAtProvider(new Date(now.getTime() - longest), new Date(now.getTime() - SILENT_HOURS * HOUR_MS));
        for (const subscription of silent) {
            await this.safely(result, `The provider's subscription of ${subscription.id}`, async () => {
                const name = subscription.provider as string;
                const provider = this.service.provider(name);
                if (!provider.subscriptionNews) return false;
                const since = new Date(new Date(subscription.current_period_end).getTime() - 24 * HOUR_MS);
                let changed = false;
                for (const news of await provider.subscriptionNews(subscription.provider_subscription_id as string, since)) {
                    changed = (await this.webhooks.applySubscriptionEvent(name, news)).status === "processed" || changed;
                }
                return changed;
            });
        }
        return result.changed;
    }

    /** Charges the renewal of [subscriptionId] with its saved method (nothing when it was renewed meanwhile). */
    async chargeRenewal(subscriptionId: number, now: Date = new Date()): Promise<void> {
        // A job: the subscription is found in any organization, and its renewal runs inside its own
        const subscription: Subscription | null = await withoutTenant("renewal charge", () => this.service.subscriptions.find(subscriptionId));
        if (!subscription) return;
        await runWithTenant(subscription.tenant_id ?? null, () => this.chargeRenewalOf(subscription, now));
    }

    private async chargeRenewalOf(subscription: Subscription, now: Date): Promise<void> {
        // A paused subscription (its company is suspended) is never charged, nor one its owner canceled while this job waited
        if (subscription.paused_at || subscription.cancel_at_period_end) return;
        if (!subscription.provider || !subscription.payment_method_ref ||
            (subscription.status !== "active" && subscription.status !== "trialing" && subscription.status !== "past_due") || new Date(subscription.current_period_end) > now) {
            return;
        }
        // Nothing to charge: the charge of 0 of the maintenance, with its same key
        const events = new PendingEvents();
        if (await this.service.subscriptions.renewFree(subscription, events)) {
            await events.publish();
            return;
        }
        // What the notice to pay says and POST /me/subscription/renew charges: the next price minus the coupon of the owner and its credit (never below 0)
        const next = await nextChargeOf(subscription, this.coupons);
        if (!next) return;
        const { plan, price, discount, total: amount } = next;
        if (amount <= 0) return;
        const owner = ownerOfSubscription(subscription);
        const periodEnd = new Date(subscription.current_period_end).toISOString();
        // 2.1x: the backup of the owner, tried once when the principal is declined
        const backup = this.methods ? await this.methods.backupFor(subscription, now) : null;
        const principal = this.methods ? await this.methods.principalOf(owner.ownerId) : null;
        await this.service.startPayment({
            userId: subscription.user_id, customer: { id: subscription.user_id, email: null },
            amount, currency: price.currency, description: `${textIn(plan, await languageOfUser(subscription.user_id)).name} renewal`,
            provider: subscription.provider, flow: "direct", purpose: "renewal", planCode: next.planCode, priceId: price.id, quantity: next.quantity,
            organizationId: owner.tenantId, couponRedemptionId: next.redemptionId, discountAmount: discount,
            subscriptionId: subscription.id, paymentMethodToken: subscription.payment_method_ref, offSession: true,
            backupPaymentMethodToken: backup?.provider_ref ?? null, backupPaymentMethod: backup ? summaryOf(backup) : null,
            // A retry of a past_due subscription (B9) has its own key: renewal_attempts is the number of the retry
            idempotencyKey: `renewal:${subscription.id}:${periodEnd}${Number(subscription.renewal_attempts) > 0 ? `:r${subscription.renewal_attempts}` : ""}`,
        }).then(async (started) => {
            const kept = parseMetadata(started.payment.metadata);
            if (!started.created || started.payment.status !== "succeeded" || kept.paid_with_backup !== true || !backup) return;
            // The owner is told that the principal failed and the backup paid (the notice and the audit)
            await eventBus.publish("payment_method.backup_charged", {
                ownerId: owner.ownerId, organizationId: owner.tenantId, userId: subscription.user_id, provider: subscription.provider as string,
                subscriptionId: subscription.id, paymentId: started.payment.id, invoiceId: null, planCode: next.planCode, amount, currency: price.currency,
                principal: principal && principal.provider_ref === subscription.payment_method_ref ? { brand: principal.brand, last4: principal.last4 } : null,
                backup: { brand: backup.brand, last4: backup.last4 }, reason: typeof kept.principal_failure === "string" ? kept.principal_failure : null,
                context: systemContext(),
            });
        }).catch(async (error) => {
            // The failed payment already set the subscription past_due; the reason goes to the log
            await insertLogBackend("chargeRenewal", "PaymentMaintenance", `The renewal of subscription ${subscription.id} failed: ${errorText(error)}`,
                500, "ERROR", null, null).catch(() => undefined);
        });
    }
}
