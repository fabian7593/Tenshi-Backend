# 0006. An append-only credit ledger

**Status:** accepted

## Context

AI usage is paid with credits (from a plan, a bought pack or an admin adjustment). Money-like balances need an audit trail, must survive retries and concurrency, and must be explainable months later ("why is my balance 40?").

## Decision

- Every movement is a **row in `credit_ledger` that is only ever inserted**: type, amount, balance after, reason, reference, `created_by`, and a **unique `idempotency_key`**. The code has no `UPDATE` or `DELETE` of the ledger and no `PUT`/`PATCH`/`DELETE` route for it (a test checks this).
- The wallet row (`balance`, `reserved`) is a cached sum. Available = `balance - reserved` = the sum of the ledger. Integration tests check at every step that the wallet equals the ledger.
- Each operation is one transaction with the wallet locked (`FOR UPDATE`; then the reservation or lot, always in that order). Consumption, expiry, refunds and negative adjustments are limited to what is available, so the balance **never goes below 0**.
- Since the ledger cannot be edited, what remains of each period or pack is tracked in a separate table, **`credit_lots`**. Consumption takes first what expires first (the period), last what does not (packs, adjustments).
- An AI call **reserves** an estimate before running and **settles** with the real usage afterwards. Abandoned reservations expire by a job.
- Deleting an account anonymizes the wallet, not the ledger rows, which only point to the wallet.

## Alternatives considered

- **A single balance column updated in place.** Simple, but no history and easy to corrupt under concurrency.
- **An editable transaction table with corrections by update.** Auditors cannot trust a history that can change.
- **Event sourcing for everything.** Too heavy; here the ledger is the source of truth only for credits.

## Consequences

- Every correction is a new row (an adjustment). Support can always trace a balance.
- `credit_ledger.id` is an `INT UNSIGNED` (about 4.29 billion rows; AI calls write about three rows each): a bound to monitor.
- Extra tables (wallets, lots, reservations) and a job that expires them (`tenshi:credits`).

## Related guides and tests

- [AI credits](../modules/credits.md), [Billing](../modules/billing.md), [ADR 0005](0005-mandatory-idempotency-key.md), [ADR 0007](0007-402-insufficient-credits.md)
- `test/unit/Credits.test.ts`, `test/integration/Credits.test.ts`, `test/e2e/Credits.e2e.test.ts`
