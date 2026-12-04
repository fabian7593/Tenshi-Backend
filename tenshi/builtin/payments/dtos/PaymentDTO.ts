import ConfigManager from "@TenshiJS/config/ConfigManager";
import { graceEndsAt, nextRetryAt, trialEndsAt } from "@TenshiJS/billing/RetrySchedule";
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
        amount: Number(payment.amount),
        amount_display: toDecimalString(Number(payment.amount), payment.currency),
        currency: payment.currency,
        status: payment.status,
        flow: payment.flow,
        provider: payment.provider,
        purpose: payment.purpose,
        plan_code: payment.plan_code,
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
    return {
        id: subscription.id,
        user_id: subscription.user_id,
        plan_code: subscription.plan_code,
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
        created_date: subscription.created_date,
    };
}
