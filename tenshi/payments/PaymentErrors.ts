import { RuleError } from "@TenshiJS/errors/RuleError";
/*
    Why a payment operation did not work. The code decides the HTTP answer (see
    tenshi/builtin/payments/utils/answerBillingError.ts); the message, with the details, goes to the log
    and, for the codes marked "safe", also to the client (it says what to do).
*/

export type PaymentErrorCode =
    | "disabled"             // MODULES.payments or the provider's ENABLED is false (404)
    | "unknown_provider"     // no adapter with that name (404)
    | "not_configured"       // the provider is on but its keys are missing (503)
    | "flow_not_supported"   // the provider does not offer that flow (400)
    | "invalid_request"      // a missing or wrong field (400)
    | "invalid_signature"    // a webhook that is not signed by the provider (400)
    | "invalid_transition"   // the payment cannot go to that state (409)
    | "refund_not_supported" // the provider cannot refund (or not partially) (409)
    | "invalid_amount"       // an amount that is not a positive integer, or more than what is left (400)
    | "not_found"            // the payment does not exist or is not yours (404)
    | "idempotency_key_required" // a request that creates a payment or a refund without Idempotency-Key (400)
    | "idempotency_key_reused"   // the same Idempotency-Key with a different request (422)
    | "plan_trial_mismatch"  // the trial cycle of the PayPal plan is not the trial_days of the price: nothing is created (400)
    | "payment_being_verified"   // A payment of the user is "unknown" (being reconciled): no new one now (409)
    | "provider_error"       // the provider answered a CLEAR refusal (a 4xx, a declined operation) (502)
    | "provider_unavailable"; // No clear answer (timeout, network, 5xx, an answer that cannot be read):
                              // the provider may or may not have done it (502; the record stays "unknown")

export class PaymentError extends RuleError<PaymentErrorCode> {
    /** The HTTP status the provider answered with, when it answered (a 404 says that it does not have what was asked) */
    public httpStatus?: number;
}

/** Whether the provider answered that it does not have it (404): for something that had to end there, that is the end. */
export function isNotAtProvider(error: unknown): boolean {
    return error instanceof PaymentError && error.httpStatus === 404;
}

/**
 * Whether [error] leaves it unknown if the provider did the operation. Only a clear
 * answer of the provider (a PaymentError with any other code: declined, invalid, not supported...)
 * says it was NOT done. A timeout, a network error, a 5xx or anything unexpected (a bug while
 * reading a good answer) is ambiguous: the record must wait for the reconciliation instead of being
 * marked failed, or a second attempt with another key could charge or refund twice.
 */
export function isAmbiguousProviderError(error: unknown): boolean {
    return !(error instanceof PaymentError) || error.code === "provider_unavailable";
}
