# 0009. Ambient transactions with savepoints

**Status:** accepted

## Context

Flows that touch several tables (register a user and store consents, approve a payment and add credits, change a role and audit it) must succeed or fail as one. The classic way is to pass a transaction manager through every method. In a layered framework with generic repositories that is noisy, and one forgotten parameter silently writes outside the transaction.

## Decision

- The transaction in course is kept in an **`AsyncLocalStorage`** (`tenshi/persistance/TransactionScope.ts`). Every method of `GenericRepository` (and so of `GenericService`) uses it automatically. `withManager(manager)` is available to say it explicitly.
- `withTransaction(work)` opens a transaction; a **nested call opens a `SAVEPOINT`**, so an inner failure undoes only its own writes and the outer work may catch it and continue.
- A route marked **`.transactional()`** runs entirely in one transaction: an answer of 400 or more, or an exception, rolls back; a success commits and then sends the response. A lock conflict retries the whole route.
- A **deadlock or lock wait timeout** retries the whole outermost transaction (`DB.TRANSACTION_RETRIES`, default 2, with `DB.TRANSACTION_RETRY_DELAY_MS`, default 50). After a conflict only `ROLLBACK`s run.
- **Events published inside wait for the commit** and are dropped on rollback (also a savepoint rollback), so a subscriber never sees a change that did not happen.
- **Logs are written outside the transaction on purpose, when it ends**, so the log of an error survives the rollback.
- Rule: no emails, HTTP calls or uploads inside a transaction (they cannot roll back and they hold locks).

## Alternatives considered

- **Pass the `EntityManager` everywhere.** Explicit, but verbose and error-prone.
- **A decorator or interceptor per method.** Needs a DI container; hides boundaries.
- **No retries.** Deadlocks are normal under load; retrying is the standard remedy but forces work to be safe to run twice.

## Consequences

- Handlers inside a transaction must be idempotent and short.
- `RequestTransaction` holds the response until commit, so it only supports JSON answers, not streams.
- Raw SQL through other connections is not part of the transaction.

## Related guides and tests

- [Transactions and concurrency](../core/transactions-and-concurrency.md), [Layers and a request](../core/request-lifecycle.md), [Patterns: Unit of Work](../PATTERNS.md#unit-of-work-transactions)
- `test/integration/Transactions.test.ts`, `test/integration/TransactionScope.test.ts`, `test/unit/TransactionsAndPayments.test.ts`, `test/e2e/Transactional.e2e.test.ts`
