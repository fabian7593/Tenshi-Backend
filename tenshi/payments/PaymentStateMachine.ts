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

        failed, canceled ──(only when the PROVIDER confirms it charged)──> succeeded

    A declined card is NOT the end of a payment whose page is still open (a hosted checkout, an embedded widget): the customer tries another
    one there. The payment stays pending and keeps the reason of the last try (PaymentService.applyStatus, ProviderPaymentState.mayRetry);
    what ends it is the page: it expires, it is canceled, or its bank payment fails.

    The safety net (ADR 0033): money that came in is never lost. A failed or canceled payment goes to succeeded when the provider confirms that
    it charged it (a signed webhook or the reconciliation, never a person: CONFIRMED_BY_PROVIDER), and what was bought is delivered; when it
    cannot be delivered any more, the money is a credit of its owner (SubscriptionService.keepAsCredit).

    unknown ("por conciliar"): the provider gave no clear answer (timeout, network, 5xx)
    when the payment started. It may have charged it, so it is never marked failed by itself: the
    reconciliation job (PaymentMaintenance.reconcile) asks the provider (IPaymentProvider.findPayment)
    and applies what it says. A user cannot cancel it meanwhile, and it is never "abandoned".

    For everything else failed, canceled and refunded are final. A webhook that arrives late (a "payment_failed" after the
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

/** What only a provider that confirms the charge may do (see the top): never an admin, never the customer. */
export const CONFIRMED_BY_PROVIDER: Readonly<Partial<Record<PaymentStatus, ReadonlyArray<PaymentStatus>>>> = Object.freeze({
    failed: ["succeeded"],
    canceled: ["succeeded"],
});

/** The states that close a payment (only the safety net above leaves failed and canceled). */
export const FINAL_PAYMENT_STATUSES: ReadonlyArray<PaymentStatus> = Object.freeze(["failed", "canceled", "refunded"]);

export function isPaymentStatus(value: unknown): value is PaymentStatus {
    return typeof value === "string" && Object.prototype.hasOwnProperty.call(PAYMENT_TRANSITIONS, value);
}

/** Whether a payment in [from] may go to [to]. [confirmedByProvider]: a signed webhook or the reconciliation says it. */
export function canTransition(from: string, to: string, confirmedByProvider: boolean = false): boolean {
    if (!isPaymentStatus(from) || !isPaymentStatus(to)) return false;
    return PAYMENT_TRANSITIONS[from].includes(to) || (confirmedByProvider && (CONFIRMED_BY_PROVIDER[from] ?? []).includes(to));
}

/** Throws PaymentError("invalid_transition") unless [from] -> [to] is allowed (see canTransition). */
export function assertTransition(from: string, to: string, confirmedByProvider: boolean = false): void {
    if (!canTransition(from, to, confirmedByProvider)) {
        throw new PaymentError("invalid_transition", `A payment cannot go from ${from} to ${to}`);
    }
}
