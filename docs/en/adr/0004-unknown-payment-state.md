# 0004. An `unknown` payment state for ambiguous provider answers

**Status:** accepted

## Context

When Tenshi asks a payment provider to charge or refund and the answer is a timeout, a network error, a 5xx or an unreadable body, we **do not know** whether the money moved. Marking the payment `failed` could hide a real charge; retrying blindly could charge twice.

## Decision

- Anything that is not a **clear rejection** is ambiguous (`provider_unavailable`): timeout, network, 5xx, 408, an unreadable 2xx, even an unexpected exception while reading a good answer. The payment or refund becomes **`unknown`** ("to reconcile"). Only a clear 4xx or an explicit decline is `failed`.
- `unknown` answers HTTP 200 with the real record (the client sees `status: "unknown"`), not a 502. A retry with the same idempotency key returns the same thing.
- While a user has an `unknown` payment, a **new** payment is refused (409 `PAYMENT_BEING_VERIFIED`): with another key it could charge twice.
- A reconciliation job (`tenshi:payments-reconcile`) asks the provider (`findPayment` / `findRefund`, by id or by the idempotency key that was sent) and applies the answer through the [state machine](../PATTERNS.md#state-machine-payments). "Not found at the provider" is believed only after `PAYMENTS.RECONCILE_AFTER_MINUTES`, because the request could still be on its way.
- `unknown` counts as pending in the refundable balance, so the amount stays reserved.
- A provider that cannot be queried (Tilopay refunds) leaves the item `unknown` until an admin resolves it (`POST /payments/:id/refunds/:refundId/resolve`, audited).

## Alternatives considered

- **Treat any error as `failed` and let the user retry.** Simple, and wrong: it can double charge.
- **Return 502 on timeout.** The client cannot tell "nothing happened" from "maybe charged".
- **Retry automatically inside the request.** Hides the problem and holds the request open; safe only with idempotency, which the reconciliation already uses.

## Consequences

- A front end must show `unknown` as "verifying".
- Providers must implement `findPayment` and `findRefund` (or throw when they cannot know).
- More states to test, and a job that must keep running.

## Related guides and tests

- [Payments and reconciliation](../modules/payments.md), [Billing](../modules/billing.md), [ADR 0005](0005-mandatory-idempotency-key.md)
- `test/unit/PaymentBasics.test.ts` (`"to reconcile": the state unknown and the lookups of the providers`), `test/integration/Reconciliation.test.ts`, `test/e2e/Payments.e2e.test.ts`
