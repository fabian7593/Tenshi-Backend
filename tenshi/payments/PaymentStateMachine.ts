import { PaymentError } from "tenshi/payments/PaymentErrors";
import { PaymentStatus } from "tenshi/payments/PaymentTypes";

/*
    The ONE place that says how a payment may change state. Every change of payments.status goes
    through assertTransition (PaymentService.applyStatus), whatever asked for it: the answer of a
    provider, a webhook, the reconciliation job, an admin.

        pending ─────────┬──> requires_action ──┬──> succeeded ──> partially_refunded ──> refunded
                         │         (3-D Secure)  │        └────────────────────────────────┘
                         ├───────────────────────┼──> failed
                         ├───────────────────────┴──> canceled
                         └──> unknown ──(the reconciliation asks the provider)──> pending,
                                                     requires_action, succeeded, failed or canceled

    unknown ("por conciliar"): the provider gave no clear answer (timeout, network, 5xx)
    when the payment started. It may have charged it, so it is never marked failed by itself: the
    reconciliation job (PaymentMaintenance.reconcile) asks the provider (IPaymentProvider.findPayment)
    and applies what it says. A user cannot cancel it meanwhile, and it is never "abandoned".

    failed, canceled and refunded are final. A webhook that arrives late (a "payment_failed" after the
    payment already succeeded and was refunded) is refused here instead of breaking the history.
    The same state again is not a change (providers repeat events): canTransition answers false and
    the caller does nothing, except partially_refunded -> partially_refunded (another partial refund).
*/

export const PAYMENT_TRANSITIONS: Readonly<Record<PaymentStatus, ReadonlyArray<PaymentStatus>>> = Object.freeze({
    pending: ["requires_action", "unknown", "succeeded", "failed", "canceled"],
    requires_action: ["pending", "unknown", "succeeded", "failed", "canceled"],
    unknown: ["pending", "requires_action", "succeeded", "failed", "canceled"],
    succeeded: ["partially_refunded", "refunded"],
    partially_refunded: ["partially_refunded", "refunded"],
    failed: [],
    canceled: [],
    refunded: [],
});

/** The states nothing can leave. */
export const FINAL_PAYMENT_STATUSES: ReadonlyArray<PaymentStatus> = Object.freeze(["failed", "canceled", "refunded"]);

export function isPaymentStatus(value: unknown): value is PaymentStatus {
    return typeof value === "string" && Object.prototype.hasOwnProperty.call(PAYMENT_TRANSITIONS, value);
}

/** Whether a payment in [from] may go to [to]. */
export function canTransition(from: string, to: string): boolean {
    return isPaymentStatus(from) && isPaymentStatus(to) && PAYMENT_TRANSITIONS[from].includes(to);
}

/** Throws PaymentError("invalid_transition") unless [from] -> [to] is allowed. */
export function assertTransition(from: string, to: string): void {
    if (!canTransition(from, to)) {
        throw new PaymentError("invalid_transition", `A payment cannot go from ${from} to ${to}`);
    }
}
