import ConfigManager from "@TenshiJS/config/ConfigManager";
import { graceEndsAt, nextRetryAt, renewalNoticeAt, renewsAutomatically, trialEndsAt } from "@TenshiJS/billing/RetrySchedule";
import { getPlanCatalog } from "@TenshiJS/billing/PlanCatalog";
import { PaymentProviderFactory } from "@TenshiJS/payments/PaymentProviderFactory";
import { Payment } from "@TenshiJS/entity/Payment";
import { Refund } from "@TenshiJS/entity/Refund";
import { PaymentProof } from "@TenshiJS/entity/PaymentProof";
import { PaymentEvent } from "@TenshiJS/entity/PaymentEvent";
import { Subscription } from "@TenshiJS/entity/Subscription";
import { toDecimalString } from "@TenshiJS/payments/Money";
import { storedNextAction } from "@TenshiJS/payments/PaymentService";

/** A payment as the API answers it. [withNextAction] only for its owner (it may carry a client secret). */
export function paymentToResponse(payment: Payment, withNextAction: boolean = false): Record<string, unknown> {
    return {
        id: payment.id,
        reference: payment.reference,
        user_id: payment.user_id,
        // The company it was paid for (null: a personal one): a person may pay for several
        organization_id: payment.organization_id ?? null,
        amount: Number(payment.amount),
        amount_display: toDecimalString(Number(payment.amount), payment.currency),
        currency: payment.currency,
        status: payment.status,
        flow: payment.flow,
        provider: payment.provider,
        purpose: payment.purpose,
        plan_code: payment.plan_code,
        // 2.1r: the seats it paid (null: what it paid is not per seat); the amount already is the total
        quantity: payment.quantity ?? null,
        subscription_id: payment.subscription_id,
        amount_refunded: Number(payment.amount_refunded),
        failure_reason: payment.failure_reason,
        created_date: payment.created_date,
        succeeded_at: payment.succeeded_at,
        ...(withNextAction ? { next_action: storedNextAction(payment) } : {}),
    };
}

export function refundToResponse(refund: Refund): Record<string, unknown> {
    return {
        id: refund.id, payment_id: refund.payment_id, amount: Number(refund.amount), currency: refund.currency, status: refund.status,
        reason: refund.reason, created_by: refund.created_by, failure_reason: refund.failure_reason, created_date: refund.created_date,
    };
}

export function proofToResponse(proof: PaymentProof): Record<string, unknown> {
    return {
        id: proof.id, payment_id: proof.payment_id, file_name: proof.file_name, content_type: proof.content_type, size: proof.size,
        status: proof.status, reviewed_by: proof.reviewed_by, review_note: proof.review_note, reviewed_at: proof.reviewed_at,
        created_date: proof.created_date,
    };
}

export function paymentEventToResponse(event: PaymentEvent): Record<string, unknown> {
    return { id: event.id, provider: event.provider, provider_event_id: event.provider_event_id, type: event.type, status: event.status,
             error: event.error, received_at: event.received_at, processed_at: event.processed_at };
}

export function subscriptionToResponse(subscription: Subscription): Record<string, unknown> {
    const plans = ConfigManager.getInstance().getConfig().PLANS;
    const canCharge = (provider: string) => PaymentProviderFactory.canChargeRecurring(provider);
    // The price comes from the cached catalog (the plans are read on every request already): a recurring one with an amount is paid each period
    const price = subscription.price_id ? getPlanCatalog().cached().pricesById.get(subscription.price_id) : undefined;
    // 2.1p.2: a complimentary plan (given by the platform) is never paid, so it never has a notice to pay
    const complimentary = Boolean(subscription.complimentary);
    const recurringPaid = price?.type === "recurring" && price.amount > 0 && !complimentary;
    const endsAt = subscription.cancel_at_period_end ? subscription.current_period_end
        : (complimentary || price?.type === "prepaid" ? (subscription.expires_at ?? null) : null);
    return {
        id: subscription.id,
        user_id: subscription.user_id,
        plan_code: subscription.plan_code,
        // 2.1r: its seats, bought on a per-seat price or given with a complimentary plan (null: the limit of the plan applies)
        quantity: subscription.quantity ?? null,
        status: subscription.status,
        current_period_start: subscription.current_period_start,
        current_period_end: subscription.current_period_end,
        cancel_at_period_end: Boolean(subscription.cancel_at_period_end),
        canceled_at: subscription.canceled_at,
        // B9: the dates a screen needs, all computed from stored dates (null when they do not apply)
        trial_ends_at: trialEndsAt(subscription),
        past_due_since: subscription.past_due_since,
        next_retry_at: nextRetryAt(subscription, plans),
        grace_ends_at: graceEndsAt(subscription, plans),
        renewal_attempts: Number(subscription.renewal_attempts ?? 0),
        ended_at: subscription.ended_at,
        provider: subscription.provider,
        has_saved_payment_method: Boolean(subscription.payment_method_ref),
        // true: the next period is charged without the customer (the provider renews it, or Tenshi charges the saved method);
        // false: the customer pays each period by hand and gets a notice (renewal_notice_at, PLANS.RENEWAL_NOTICE_DAYS before the end)
        renews_automatically: renewsAutomatically(subscription, canCharge),
        renewal_notice_at: renewalNoticeAt(subscription, recurringPaid, plans, canCharge),
        // 2.1p.2: given by the platform (POST /subscriptions): nothing is ever charged
        complimentary,
        // 2.1p.2: when the plan ends by itself: the end of a complimentary plan (null: forever) or of a prepaid one, or the period end when it is set to end there
        ends_at: endsAt,
        created_date: subscription.created_date,
    };
}
