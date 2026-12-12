import { withTransaction } from "tenshi/persistance/Transaction";
import { runWithTenant, withoutTenant } from "tenshi/tenancy/TenantContext";
import { jobQueue } from "tenshi/queue/JobQueue";
import { PermanentJobError } from "tenshi/queue/JobErrors";
import { PendingEvents } from "tenshi/billing/BillingEvents";
import { nextPriceOf } from "tenshi/billing/NextCharge";
import { periodTotal } from "tenshi/billing/SeatPricing";
import { PaymentError } from "tenshi/payments/PaymentErrors";
import { PaymentEventRepository } from "tenshi/payments/PaymentRecordsRepository";
import { PaymentService, newPaymentReference } from "tenshi/payments/PaymentService";
import { ProviderPaymentState, ProviderWebhookEvent, WebhookRequest } from "tenshi/payments/PaymentTypes";
import type { PaymentMethodService } from "tenshi/payments/PaymentMethodService";
import { ownerOfSubscription } from "tenshi/billing/BillingOwner";
import { eventBus } from "tenshi/events/EventBus";
import { systemContext } from "tenshi/events/EventContext";
import { errorText } from "tenshi/queue/JobRepository";

/*
    The webhooks of the payment providers (POST /payments/webhooks/:provider):

      receive()       (in the request) the provider's adapter verifies the request (signature, or its
                      API), each event is stored ONCE in payment_events (unique per provider and event
                      id: a repeated webhook answers "duplicate" and nothing else happens) and a job
                      "payments.process_event" is queued. The answer is fast: providers retry slow ones.
      processEvent()  (in the worker) applies the event to its payment through PaymentService.applyStatus
                      (the state machine refuses a late event that no longer fits: it is "ignored"). ADR 0033: what the
                      provider charged always counts: a closed payment that turns out paid is delivered, and the charge of a
                      subscription that is not the current one is a credit of its owner (with its payment and its receipt).
                      An event that cannot be verified by itself (Tilopay, a PayPal approval) is only a
                      hint: the payment is read again from the provider before anything changes.
                      2.1x: an invoice the provider could not charge (Stripe invoice.payment_failed) is paid ONCE with the
                      backup of the owner (POST /v1/invoices/:id/pay); when it pays, the failure is not applied (the paid
                      invoice comes as its own event and renews the period).
*/

/** The job type of one received event. */
export const PROCESS_EVENT_JOB = "payments.process_event";

export class PaymentWebhookService {
    constructor(private readonly service: PaymentService,
                private readonly events: PaymentEventRepository = new PaymentEventRepository(),
                private readonly methods: PaymentMethodService | null = null) {}

    /** Verifies and stores the events of one webhook request. */
    async receive(providerName: string, request: WebhookRequest): Promise<{ received: number; duplicates: number }> {
        const provider = this.service.provider(providerName);
        const parsed = await provider.parseWebhook(request);
        let received = 0;
        let duplicates = 0;
        for (const event of parsed) {
            if (!event.eventId) throw new PaymentError("invalid_request", "The webhook event has no id");
            const row = await this.events.insertOnce({
                provider: provider.name, provider_event_id: event.eventId.slice(0, 255), type: String(event.type).slice(0, 100),
                summary: JSON.stringify(event),
            });
            if (!row) {
                duplicates++;
                continue;
            }
            received++;
            await jobQueue.enqueue(PROCESS_EVENT_JOB, { eventId: row.id }, { queue: "payments", idempotencyKey: `payment-event:${row.id}` });
        }
        return { received, duplicates };
    }

    /**
     * The work of the job: applies one stored event. B1, multi-tenant: the event has no request, so
     * it runs with the organization of the payment (runWithTenant), or of the subscription the
     * provider renews; finding them reaches every organization on purpose (withoutTenant).
     */
    async processEvent(eventRowId: number): Promise<void> {
        return withoutTenant("payment webhook", () => this.processEventRow(eventRowId));
    }

    private async processEventRow(eventRowId: number): Promise<void> {
        const row = await this.events.findEvent(eventRowId);
        if (!row) throw new PermanentJobError(`The payment event ${eventRowId} does not exist`);
        if (row.status === "processed" || row.status === "ignored") return;
        const event: ProviderWebhookEvent = JSON.parse(row.summary ?? "{}");

        if (event.kind === "subscription_renewed" || event.kind === "subscription_failed" || event.kind === "subscription_canceled") {
            return this.processSubscriptionEvent(row.id, row.provider, event);
        }
        if (event.kind !== "payment" && event.kind !== "refund") {
            return this.events.finish(row.id, "ignored", null, "an event Tenshi does not use");
        }
        const payment = await this.service.payments.findForProvider(row.provider, event.providerPaymentId, event.reference);
        if (!payment) {
            return this.events.finish(row.id, "ignored", null, "no payment matches the event");
        }

        if (event.kind === "refund") {
            // A refund made at the provider (its dashboard) is registered; one Tenshi already knows changes nothing
            await this.service.registerProviderRefund(payment.id, Number(event.refundAmount ?? 0), event.providerRefundId ?? null);
            return this.events.finish(row.id, "processed", payment.id, null);
        }

        const atProvider = payment.provider_payment_id ?? event.providerPaymentId ?? payment.reference;
        // A payment that was closed is only read: confirming it would take money (the capture of PayPal) for what its owner canceled
        const closed = payment.status === "failed" || payment.status === "canceled";
        const state: ProviderPaymentState = event.needsConfirmation
            ? await (closed ? this.service.provider(row.provider).retrievePayment(atProvider, payment.reference) : this.service.provider(row.provider).confirmPayment(atProvider, payment.reference))
            : { status: event.status ?? payment.status as any, failureReason: event.failureReason ?? null, mayRetry: event.mayRetry === true, amount: event.amount ?? null,
                currency: event.currency ?? null, providerSubscriptionId: event.providerSubscriptionId ?? null,
                paymentMethodRef: event.paymentMethodRef ?? null, paymentMethod: event.paymentMethod ?? null, savedMethod: event.savedMethod ?? null };
        try {
            const { changed } = await runWithTenant(payment.organization_id ?? null, () => this.service.applyStatus(payment.id, state, undefined, { confirmedByProvider: true }));
            return this.events.finish(row.id, changed ? "processed" : "ignored", payment.id, changed ? null : `the payment is already ${payment.status}`);
        } catch (error) {
            if (error instanceof PaymentError && error.code === "invalid_transition") {
                // A late or contradictory event: the history of the payment wins
                return this.events.finish(row.id, "ignored", payment.id, error.message);
            }
            throw error;
        }
    }

    private async processSubscriptionEvent(rowId: number, provider: string, event: ProviderWebhookEvent): Promise<void> {
        const { status, why } = await this.applySubscriptionEvent(provider, event);
        return this.events.finish(rowId, status, null, why);
    }

    /**
     * A renewal (or its failure, or the end) of a subscription that the provider renews by itself, told by a webhook or read from the provider
     * (PaymentMaintenance.askSilentProviders). Everything is ONE transaction: the period, the payment of the history and its receipt go
     * together or not at all, and the charge of the provider (its invoice, its sale) is the key of that payment, so the same charge never
     * gives a second period, however many times it is told.
     */
    async applySubscriptionEvent(provider: string, event: ProviderWebhookEvent): Promise<{ status: "processed" | "ignored"; why: string | null }> {
        const providerSubscriptionId = event.providerSubscriptionId;
        if (!providerSubscriptionId) return { status: "ignored", why: "the event names no subscription" };
        if (event.kind === "subscription_failed" && event.chargeId && await this.payInvoiceWithBackup(provider, providerSubscriptionId, event.chargeId)) {
            return { status: "ignored", why: "the backup payment method paid the invoice" };
        }
        const { subscriptions, payments, receipts } = this.service;
        let pending = new PendingEvents();
        const outcome = await withTransaction(async (manager): Promise<{ status: "processed" | "ignored"; why: string | null }> => {
            // A transaction that is tried again (a deadlock) starts with no events
            pending = new PendingEvents();
            // The number of the receipt is taken before anything is read: see ReceiptService.reserveNumber
            const reserved = event.kind === "subscription_renewed" && Number(event.amount ?? 1) > 0 ? await receipts.reserveNumber(manager) : null;
            const refuse = async (why: string, status: "processed" | "ignored" = "ignored") => {
                if (reserved) await receipts.releaseNumber(manager, reserved);
                return { status, why };
            };
            const subscription = await subscriptions.byProvider(provider, providerSubscriptionId, manager);
            if (!subscription) return refuse("no subscription matches the event");
            if (event.kind !== "subscription_renewed") {
                const kind = event.kind === "subscription_failed" ? "failed" as const : "canceled" as const;
                const applied = await subscriptions.applyProviderSubscriptionEvent(provider, providerSubscriptionId, kind, manager,
                    { periodEnd: event.periodEnd ? new Date(event.periodEnd) : null });
                pending.addAll(applied.events);
                return applied.ignored ? { status: "ignored", why: applied.ignored } : { status: "processed", why: null };
            }

            // The charge of the provider becomes a payment of the history (succeeded, purpose renewal), once per charge
            const key = `${subscription.user_id}:provider-renewal:${event.chargeId ?? event.eventId}`.slice(0, 150);
            if (await payments.findByIdempotencyKey(key, manager)) return refuse("this charge was already applied");
            // What it paid is the period that starts: the price and the seats of the subscription, or of the downgrade that starts with it
            const paid = await nextPriceOf(subscription);
            const amount = Number(event.amount ?? (paid ? periodTotal(paid.price, paid.quantity) : 0));
            const currency = String(event.currency ?? paid?.price.currency ?? "USD").toUpperCase();
            if (event.mayBeOpeningCharge && subscriptions.isOpeningCharge(subscription, await payments.findForProvider(provider, providerSubscriptionId, null))) {
                return refuse("the charge that opened the period: it renews nothing");
            }
            const payment = await payments.savePayment({
                reference: newPaymentReference(), user_id: subscription.user_id, organization_id: subscription.tenant_id ?? null, amount, currency,
                status: "succeeded", flow: "redirect", provider, provider_payment_id: event.providerPaymentId ?? null,
                idempotency_key: key, purpose: "renewal", price_id: paid?.price.id ?? subscription.price_id ?? null, quantity: paid?.quantity ?? null,
                subscription_id: subscription.id, plan_code: paid?.plan.code ?? subscription.plan_code, amount_refunded: 0, failure_reason: null,
                next_action: null, metadata: null, succeeded_at: new Date(),
            }, manager);
            const applied = await subscriptions.applyProviderSubscriptionEvent(provider, providerSubscriptionId, "renewed", manager, {
                payment, periodStart: event.periodStart ? new Date(event.periodStart) : null, periodEnd: event.periodEnd ? new Date(event.periodEnd) : null,
            });
            pending.addAll(applied.events);
            await receipts.issueFor(payment, manager, pending, undefined, reserved);
            // 2.1x: the card the provider renewed with is a saved method of the owner (the principal only when there is none), once per card
            if (event.savedMethod && this.methods) {
                pending.addAll(await this.methods.registerSavedAtProvider(ownerOfSubscription(subscription), provider, event.savedMethod, manager));
            }
            return { status: "processed", why: null };
        });
        await pending.publish();
        return outcome;
    }

    /**
     * 2.1x. An invoice of [providerSubscriptionId] that the provider could not charge is paid with the backup of the owner, once per invoice
     * however many failures are told (a row "tenshi-backup:<invoice>" in payment_events is the claim). true when the backup paid it.
     */
    private async payInvoiceWithBackup(provider: string, providerSubscriptionId: string, invoiceId: string): Promise<boolean> {
        const adapter = this.service.provider(provider);
        if (!this.methods || !adapter.payInvoice) return false;
        const found = await this.methods.backupOfProviderSubscription(provider, providerSubscriptionId);
        if (!found?.backup.provider_ref) return false;
        const claim = await this.events.insertOnce({
            provider, provider_event_id: `tenshi-backup:${invoiceId}`.slice(0, 255), type: "tenshi.backup_charge",
            summary: JSON.stringify({ invoice: invoiceId, payment_method_id: found.backup.id }),
        });
        if (!claim) return false;
        let answer: { status: "paid" | "failed"; reason: string | null };
        try {
            answer = await adapter.payInvoice(invoiceId, found.backup.provider_ref, `tenshi-backup:${invoiceId}`);
        } catch (error) {
            await this.events.finish(claim.id, "failed", null, errorText(error));
            return false;
        }
        await this.events.finish(claim.id, answer.status === "paid" ? "processed" : "ignored", null, answer.reason);
        if (answer.status !== "paid") return false;
        const owner = ownerOfSubscription(found.subscription);
        await eventBus.publish("payment_method.backup_charged", {
            ownerId: owner.ownerId, organizationId: owner.tenantId, userId: found.subscription.user_id, provider, subscriptionId: found.subscription.id,
            paymentId: null, invoiceId, planCode: found.subscription.plan_code ?? null, amount: null, currency: null,
            principal: found.principal ? { brand: found.principal.brand, last4: found.principal.last4 } : null,
            backup: { brand: found.backup.brand, last4: found.backup.last4 }, reason: "declined", context: systemContext(),
        });
        return true;
    }
}
