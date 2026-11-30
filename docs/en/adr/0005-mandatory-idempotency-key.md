# 0005. The idempotency key is mandatory for payments and refunds

**Status:** accepted

## Context

Networks fail and users double-click. If a client repeats a "create payment" request, the server must not charge twice. Earlier the server generated a random key when the client sent none, which made a retry look like a new payment.

## Decision

- The `Idempotency-Key` header is **required** to create payments, subscriptions with payment, plan changes and refunds. Without it the answer is 400 (`IDEMPOTENCY_KEY_REQUIRED`). It is 1 to 100 characters.
- The server stores a **SHA-256 hash of the request** (`payments.request_hash`, `refunds.request_hash`). The **same key with a different request** answers **422** (`IDEMPOTENCY_KEY_REUSED`).
- The hash is computed from **what the client sent** (a fingerprint that does not depend on field order), not from values the server derives later, which change after the first attempt and would cause false 422s.
- A refund's key is scoped to the admin (`<admin>:<key>`) and has a unique index. The refund is created in a transaction with the payment row locked (`FOR UPDATE`), the remaining amount is computed counting pending refunds, and the provider is called **after** the commit.
- Ten identical parallel requests produce one payment; ten parallel total refunds with different keys produce one refund.

## Alternatives considered

- **A generated key when the header is missing.** Convenient, but it silently disables the protection.
- **Deduplicate by amount, user and time window.** Heuristic: it blocks legitimate repeated purchases and lets slow retries through.
- **Only a unique key, no request hash.** A client bug reusing a key for a different request would silently return the wrong payment.

## Consequences

- Every client (front end, Postman collection, integration) must send a key and keep it across retries. The generated Postman collection has variables for it.
- A small cost per request (a hash and a unique lookup), and a 422 path to document.
- The idea is [idempotency](../GLOSSARY.md#idempotency); the same key also feeds the credit ledger ([ADR 0006](0006-append-only-credit-ledger.md)) and queue jobs.

## Related guides and tests

- [Payments and reconciliation](../modules/payments.md), [Billing](../modules/billing.md), [Transactions and concurrency](../core/transactions-and-concurrency.md)
- `test/unit/TransactionsAndPayments.test.ts` (`answers 400 without the key and 422 for the same key with another request`), `test/e2e/Payments.e2e.test.ts`
