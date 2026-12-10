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
import { isDuplicateKeyError } from "tenshi/queue/JobRepository";
import { ProviderPaymentState, ProviderWebhookEvent, WebhookRequest } from "tenshi/payments/PaymentTypes";

/*
    The webhooks of the payment providers (POST /payments/webhooks/:provider):

      receive()       (in the request) the provider's adapter verifies the request (signature, or its
                      API), each event is stored ONCE in payment_events (unique per provider and event
                      id: a repeated webhook answers "duplicate" and nothing else happens) and a job
                      "payments.process_event" is queued. The answer is fast: providers retry slow ones.
      processEvent()  (in the worker) applies the event to its payment through PaymentService.applyStatus
                      (the state machine refuses a late event that no longer fits: it is "ignored").
                      An event that cannot be verified by itself (Tilopay, a PayPal approval) is only a
                      hint: the payment is read again from the provider before anything changes.
*/

/** The job type of one received event. */
export const PROCESS_EVENT_JOB = "payments.process_event";

export class PaymentWebhookService {
    constructor(private readonly service: PaymentService,
                private readonly events: PaymentEventRepository = new PaymentEventRepository()) {}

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
            // A refund made at the provider (its dashboard): register what Tenshi does not know yet
            const total = Number(event.refundAmount ?? 0);
            const missing = total - Number(payment.amount_refunded);
            // A refund of Tenshi still open (pending or unknown) with that amount is the one the
            // provider reports: it is closed instead of adding a second row for the same money
            const open = missing > 0 ? (await this.service.openRefundsOf(payment.id)).find(item => Number(item.amount) === missing) : undefined;
            if (open) {
                await this.service.settleRefund(open.id, { status: "succeeded", providerRefundId: event.providerRefundId ?? null });
            } else if (missing > 0) {
                const refund = await this.service.saveRefund({ payment_id: payment.id, amount: missing, currency: payment.currency, status: "succeeded",
                    provider_refund_id: event.providerRefundId ?? null, reason: "registered from a webhook of the provider", created_by: "provider" });
                await this.service.registerRefund(payment.id, refund);
            }
            return this.events.finish(row.id, "processed", payment.id, null);
        }

        const state: ProviderPaymentState = event.needsConfirmation
            ? await this.service.provider(row.provider).confirmPayment(payment.provider_payment_id ?? event.providerPaymentId ?? payment.reference, payment.reference)
            : { status: event.status ?? payment.status as any, failureReason: event.failureReason ?? null, amount: event.amount ?? null,
                currency: event.currency ?? null, providerSubscriptionId: event.providerSubscriptionId ?? null,
                paymentMethodRef: event.paymentMethodRef ?? null, paymentMethod: event.paymentMethod ?? null };
        try {
            const { changed } = await runWithTenant(payment.organization_id ?? null, () => this.service.applyStatus(payment.id, state));
            return this.events.finish(row.id, changed ? "processed" : "ignored", payment.id, changed ? null : `the payment is already ${payment.status}`);
        } catch (error) {
            if (error instanceof PaymentError && error.code === "invalid_transition") {
                // A late or contradictory event: the history of the payment wins
                return this.events.finish(row.id, "ignored", payment.id, error.message);
            }
            throw error;
        }
    }

    /** A renewal (or its failure, or the end) of a subscription that the provider renews by itself. */
    private async processSubscriptionEvent(rowId: number, provider: string, event: ProviderWebhookEvent): Promise<void> {
        if (!event.providerSubscriptionId) {
            return this.events.finish(rowId, "ignored", null, "the event names no subscription");
        }
        const kind = event.kind === "subscription_renewed" ? "renewed" : event.kind === "subscription_failed" ? "failed" : "canceled";
        const pending = new PendingEvents();
        let openingCharge = false;
        const subscription = await withTransaction(async (manager) => {
            const applied = await this.service.subscriptions.applyProviderSubscriptionEvent(provider, event.providerSubscriptionId as string, kind, manager,
                { mayBeOpeningCharge: event.mayBeOpeningCharge === true });
            pending.addAll(applied.events);
            openingCharge = applied.openingCharge;
            return applied.subscription;
        });
        await pending.publish();
        if (!subscription) {
            return this.events.finish(rowId, "ignored", null, "no subscription matches the event");
        }
        if (kind === "renewed" && openingCharge) {
            return this.events.finish(rowId, "ignored", null, "the charge that opened the period: it renews nothing");
        }
        if (kind === "renewed") {
            // The charge of the provider becomes a payment of the history (succeeded, purpose renewal)
            // What it paid is the period that starts: the price and the seats of the subscription, or of the downgrade that starts with it
            const paid = await nextPriceOf(subscription);
            const key = `${subscription.user_id}:provider-renewal:${event.eventId}`.slice(0, 150);
            const receiptEvents = new PendingEvents();
            await withTransaction(async (manager) => {
                let renewal = await this.service.payments.savePayment({
                    reference: newPaymentReference(), user_id: subscription.user_id, organization_id: subscription.tenant_id ?? null,
                    amount: Number(event.amount ?? (paid ? periodTotal(paid.price, paid.quantity) : 0)), currency: String(event.currency ?? paid?.price.currency ?? "USD").toUpperCase(),
                    status: "succeeded", flow: "redirect", provider, provider_payment_id: event.providerPaymentId ?? null,
                    idempotency_key: key, purpose: "renewal", price_id: paid?.price.id ?? subscription.price_id ?? null, quantity: paid?.quantity ?? null,
                    subscription_id: subscription.id, plan_code: paid?.plan.code ?? subscription.plan_code, amount_refunded: 0, failure_reason: null,
                    next_action: null, metadata: null, succeeded_at: new Date(),
                }, manager).catch((error) => {
                    // The job ran before for this event (same idempotency key): the payment is already there
                    if (!isDuplicateKeyError(error)) throw error;
                    return null;
                });
                renewal = renewal ?? await this.service.payments.findByIdempotencyKey(key);
                // The receipt of the charge the provider made (idempotent: a job that runs again issues nothing twice)
                if (renewal) await this.service.receipts.issueFor(renewal, manager, receiptEvents);
            });
            await receiptEvents.publish();
        }
        return this.events.finish(rowId, "processed", null, null);
    }
}
