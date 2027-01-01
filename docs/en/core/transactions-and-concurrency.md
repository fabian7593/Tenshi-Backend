# Transactions and concurrency

> **Modules covered:** `core`
> **Level:** advanced  ·  **Reading time:** 14 min

## Contents

- [1. What it is and what it is for](#1-what-it-is-and-what-it-is-for)
- [2. A small, complete example](#2-a-small-complete-example)
- [3. How it works inside](#3-how-it-works-inside)
- [4. Why it was built this way](#4-why-it-was-built-this-way)
- [5. What it protects](#5-what-it-protects)
- [6. Study the tests](#6-study-the-tests)
- [7. For interviews](#7-for-interviews)
- [8. Try it yourself](#8-try-it-yourself)

## 1. What it is and what it is for

A transaction makes several database writes happen together or not at all. Tenshi gives you two ways to open one: `withTransaction(...)` in code, and `.transactional()` on a route.

Inside a transaction every repository joins it by itself (the transaction is "ambient"), so you do not pass a connection around. When two requests fight for the same row, Tenshi gives you locks (`FOR UPDATE`), a retry after a deadlock, and idempotency keys, so a double click or a retry cannot charge or redeem twice.

## 2. A small, complete example

A route that writes two rows. If the route answers an error, both rows must disappear. This is the real route used by the project tests (`test/e2e/Transactional.e2e.test.ts`); the only new word is `.transactional()`.

```ts
// Route: the builder is created BEFORE any work, and marked transactional
this.router.post('/tx-test/create', (req: Request, res: Response) =>
    controller.create(new RequestHandlerBuilder(res, req).setMethod('txTest').transactional().build()));

// Controller action: two inserts, then a decision
return this.run(reqHandler, null, async ({ httpExec }) => {
    const items = new GenericRepository(TestItem);
    await items.add({ code: `${body.code}-1`, name: 'one' });   // joins the transaction by itself
    await items.add({ code: `${body.code}-2`, name: 'two' });
    if (body.fail === 'answer') return httpExec.dynamicError(ConstStatusJson.VALIDATIONS, 'INVALID_BODY_REQUEST');
    return httpExec.successAction({ created: 2 }, 'INSERT_SUCCESS');
});
```

**Step 1, everything goes well:**

```bash
curl -X POST http://localhost:3000/tx-test/create \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "code": "order-1" }'
```

```json
{
  "status": {
    "id": 1,
    "message": "Success",
    "http_code": 200
  },
  "data": {
    "created": 2
  },
  "info": "Insert Entry Successful"
}
```

| Field | Meaning |
|---|---|
| `status.http_code` | The HTTP code. `200` here, and the client receives it only **after** the commit. |
| `data.created` | What the action returned: two rows were saved. |
| `info` | The text of the message key `INSERT_SUCCESS` (`messages.json`). |

**Step 2, the route answers an error after writing the two rows** (`"fail": "answer"`):

```json
{
  "status": {
    "id": 6,
    "message": "Validations Error",
    "http_code": 400
  },
  "data": null,
  "info": "Invalid Body Request"
}
```

The client sees a 400. In the database, the two rows are gone: we counted the rows with the code of that request right after the answer, and found **0**. Without `.transactional()` the two rows would stay.

## 3. How it works inside

**The pieces**

| Piece | File | What it does |
|---|---|---|
| `withTransaction(work)` | `tenshi/persistance/Transaction.ts` | Opens a transaction, runs `work(manager)`, commits or rolls back. |
| The ambient scope | `tenshi/persistance/TransactionScope.ts` | Keeps the open transaction in `AsyncLocalStorage`, so it follows every `await`. |
| `.transactional()` | `tenshi/generics/RequestHandler/RequestTransaction.ts` | Wraps a whole route in `withTransaction` and keeps the answer until the end. |
| `GenericRepository` | `tenshi/generics/Repository/GenericRepository.ts` | Uses the ambient transaction in all its generic methods. `withManager(manager)` says it explicitly. |

**What happens in a transactional route**

```mermaid
sequenceDiagram
    participant C as Client
    participant R as Route (.transactional)
    participant T as withTransaction
    participant D as Database
    C->>R: POST /tx-test/create
    R->>T: run the controller action
    T->>D: BEGIN
    R->>D: INSERT row 1 (ambient)
    R->>D: INSERT row 2 (ambient)
    Note over R: the answer (json) is KEPT, not sent
    alt status < 400
        T->>D: COMMIT
        T-->>C: send the kept answer
    else status >= 400 or exception
        T->>D: ROLLBACK
        T-->>C: send the error
    end
```

1. The builder is created first. `.transactional()` stores the options (`retries`) in the handler.
2. `runRequestTransaction` replaces `res.json`, `res.send` and `res.end` with versions that only **keep** the answer.
3. The work runs inside `withTransaction`. If the status is 400 or more, it throws a private error, so the transaction rolls back. Then the kept error answer is sent.
4. If the status is a success, the transaction commits **first**, and then the client gets the answer: never a `200` for something that was not saved.
5. Only JSON answers work this way. A route that streams a file must not be transactional.

**Savepoints.** A `withTransaction` inside another one does not open a second transaction: it opens a `SAVEPOINT` of the outer one. If the inner work throws, only its writes are undone. The outer work can catch the error and continue.

```ts
await withTransaction(async () => {
    await orders.add(order);
    try {
        await withTransaction(async () => { await coupons.redeem(order); });   // SAVEPOINT
    } catch {
        // the coupon failed: its writes are undone, the order stays
    }
});
```

**Events wait for the commit.** `eventBus.publish(...)` inside a transaction is kept in `scope.afterCommit`. It runs after the commit, outside the transaction, and it is dropped on a rollback (also on a rollback of a savepoint). Nobody hears about a change that never happened. The UDC cache uses the same hook (`runAfterCommit` in `tenshi/builtin/udc/repositories/UdcRepository.ts`) to forget its lists only after the commit.

**Retry on deadlock.** A deadlock (MariaDB error 1213) or a lock wait timeout (1205), or their equals in PostgreSQL and SQL Server, makes Tenshi run the **whole** outermost transaction again, after a short random pause:

| Key | Default | Meaning |
|---|---|---|
| `DB.TRANSACTION_RETRIES` | `2` | Extra tries after a lock conflict (maximum 10). |
| `DB.TRANSACTION_RETRY_DELAY_MS` | `50` | Base pause; it grows with each try and has some randomness. |

Both keys apply without a restart (hot reload, see [Platform](../modules/platform.md)). See [CONFIGURATION](../CONFIGURATION.md). After a conflict, only `ROLLBACK` statements run: the server already undid the transaction, and a later statement would be saved on its own. If your work catches the lock error and goes on, Tenshi still retries, because the writes cannot be trusted. When every try fails you get a `TransactionConflictError` (the route answers the general error). Because the work can run twice, **keep it free of emails and HTTP calls**.

**Pessimistic lock, `FOR UPDATE`.** For "check a counter, then change it" you lock the row first. The coupon redemption is the model (`tenshi/billing/CouponService.ts`):

```ts
return await withTransaction(async (manager) => {
    const rows = await manager.query("SELECT * FROM coupons WHERE code = ? AND is_deleted = 0 FOR UPDATE", [code]);
    // ...check max_redemptions with the row LOCKED...
    await manager.query("UPDATE coupons SET redeemed_count = redeemed_count + 1 WHERE id = ?", [coupon.id]);
});
```

With 10 requests at the same moment and 3 places, exactly 3 enter. The 7 others wait for the lock, then read the new `redeemed_count` and are refused.

**Idempotency.** A retry from the client must not repeat the work ([idempotency](../GLOSSARY.md#idempotency)). Payments and refunds require an `Idempotency-Key` header (400 without it). The server stores a hash of what the client sent. The same key with the same body gives the first result; the same key with another body gives **422**. A unique index on the key settles two requests at the same moment: the loser catches the duplicate-key error and answers the first redemption.

**Optimistic style.** Tenshi has no version column in the generic repository. Where it matters it uses a conditional `UPDATE`, which is the same idea: the single-use tickets of the auth module are consumed with `UPDATE ... WHERE used_at IS NULL AND expires_at > ?` and the code checks that exactly one row changed. Two requests with the same ticket: one wins, the other sees zero rows.

**Tenant context in jobs.** In [multi-tenant](../modules/multi-tenant.md) mode, a query of a tenant entity without an organization fails closed (`TenantRequiredError`, a 403). A request has its organization from the token. A job has no request, so it must say it:

```ts
// simplified from the scheduled subscriptions job (tenshi/billing/SubscriptionService.ts)
await withoutTenant("find the due subscriptions of every organization", async () => {
    for (const due of await repository.periodEndedBefore(["trialing", "active"], now)) {
        await runWithTenant(due.tenant_id ?? null, () => periodEnded(due));   // act as that organization
    }
});
```

`withoutTenant(reason, work)` needs a written reason; inside a request it writes the security event `tenant.bypassed`. `runWithTenant(id, work)` acts on one organization. Both use `AsyncLocalStorage` too, like the transaction. They combine with `withTransaction` in either order (`runWithTenant(id, () => withTransaction(...))` is what the subscriptions job does).

## 4. Why it was built this way

- **Decision:** the transaction is ambient, kept in `AsyncLocalStorage`, instead of passing an `EntityManager` into every function. See [ADR 0009](../adr/0009-ambient-transactions-and-savepoints.md).
- **Discarded alternative:** passing `manager` as a parameter everywhere (the style of many TypeORM tutorials). It is explicit, but one forgotten parameter writes outside the transaction without any error, and every generic method would need a new argument.
- **Accepted cost:** it is "magic": a reader must know that `new GenericRepository(X).add(...)` may be inside a transaction. We reduce the surprise with `withManager(manager)` (the explicit form), with the documentation at the top of both files, and with the rule that **logs are written outside on purpose, when the transaction ends**, so the log of an error survives the rollback.
- **Why retry the whole transaction?** After a deadlock the server has already undone it. Retrying a single statement would run outside the transaction. The price: the work must be safe to run twice.
- **Why `FOR UPDATE` and not a version column?** The generic CRUD has no `version` field, and counters (coupons, credits, refunds) need the read and the write to be one decision. A short lock is simpler than retries in the client. See also [ADR 0005](../adr/0005-mandatory-idempotency-key.md) for the idempotency key.

## 5. What it protects

- **Half-saved data:** registration with its consents, a role change with the closing of sessions, a refund with its payment: all or nothing.
- **A success that was not saved:** the client gets `200` only after the commit.
- **Double spend:** `FOR UPDATE` plus idempotency. 10 identical payments at the same moment give 1 payment. 10 refunds of the whole amount, with different keys, give 1 refund.
- **Phantom events:** webhooks, audit rows and notifications are not published for a rollback.
- **Lock timeouts under load:** the bounded retry (2 by default) hides most deadlocks without looping forever.
- **Cross-tenant mistakes in jobs:** `withoutTenant` needs a reason and `runWithTenant` sets the organization explicitly.

Common mistakes it avoids, and the ones left to you:

| Mistake | What to do |
|---|---|
| Sending an email inside the transaction | Do it after the commit (an event subscriber, or the queue). A retry would send it twice. |
| Holding a transaction while waiting for an HTTP call | Call the provider after the commit, as the refund flow does. |
| Reading with `dataSource.query(...)` inside a transaction | It asks the pool for a second connection. When every connection is in a transaction that waits for one more, none of them ends. Use the `manager`, a repository, or `readerInCourse(dataSource).query(...)`, which takes the connection of the transaction in course. |
| Locking rows in a different order in two flows | Lock in a fixed order (the tests show a real deadlock and its retry). |
| A `.transactional()` route that streams a file | Do not use it: the answer is kept in memory until the end. |

## 6. Study the tests

| File | Look for |
|---|---|
| `test/integration/Transactions.test.ts` | `if the SECOND write fails, the FIRST one is rolled back too, and the error reaches the caller` (the basic rollback test); `a nested call with the outer manager joins the same transaction`; `updateWithChanges answers the row before and after the change`. |
| `test/integration/TransactionScope.test.ts` | `a repository used without the manager joins the transaction in course (and rolls back with it); the logs stay`; `a nested withTransaction is a savepoint`; `the events published inside wait for the commit; on a rollback ... they are dropped`; `two transactions that lock two rows in opposite order (a real deadlock): one is tried again and both finish`; `a lock wait timeout caught by the work still tries the transaction again`. |
| `test/e2e/Transactional.e2e.test.ts` | `an answer with an error rolls back every write of the route (without .transactional() they stay)`; `an exception rolls back too and answers the general error`; `a real lock wait timeout runs the route again; the try that failed leaves nothing`. |
| `test/unit/TransactionsAndPayments.test.ts` | `describe('the transaction in course')` (no database needed); `knows the errors of deadlocks and lock timeouts of every engine`; `answers 400 without the key and 422 for the same key with another request`. |
| `test/e2e/BillingPlans.e2e.test.ts` | `10 redemptions of a coupon with 3 places at the same moment: exactly 3 enter`. |
| `test/e2e/Payments.e2e.test.ts` | `A1, no double charges: 10 identical requests at the same time give 1 payment, and 10 identical refunds give 1 refund`; `A1, no double refunds: 10 refunds of everything with different keys at the same time refund it once`. |
| `test/integration/PoolInTransactions.test.ts` | More transactions than connections, all of them reading the plans and the permissions: every one ends. |
| `test/integration/SecurityStores.test.ts` | `two requests that use the same ticket at the same time: only one wins` (the conditional `UPDATE`). |
| `test/unit/Tenancy.test.ts` | `runWithTenant keeps it across awaits; requiredTenant fails closed; withoutTenant needs a reason and is audited`. |

## 7. For interviews

**Q:** What is the difference between a transaction and a savepoint?
**A:** A transaction is the whole unit that commits or rolls back. A savepoint is a mark inside it: you can roll back to the mark and keep what was written before. In Tenshi a nested `withTransaction` opens a savepoint, so an inner failure undoes only the inner writes.

**Q:** How do you avoid selling the last coupon twice?
**A:** Lock the row with `SELECT ... FOR UPDATE` inside a transaction, check `redeemed_count`, then update it. Requests at the same moment queue on the lock. Tenshi's coupon test runs 10 redemptions for 3 places and exactly 3 succeed.

**Q:** What is a deadlock and how does Tenshi handle it?
**A:** Two transactions each hold a lock the other needs, so the database kills one. Tenshi detects error 1213 (or 1205, a lock timeout), rolls back, waits a short random time and runs the whole transaction again, up to `DB.TRANSACTION_RETRIES` times. The work must be safe to run twice, so no emails inside.

**Q:** What is idempotency, and why is it mandatory for payments?
**A:** Doing the same request twice has the same effect as once. Networks retry, users double click. The client sends an `Idempotency-Key`; the server stores a hash of the request. Same key and same body returns the first result. Same key and another body is a 422, because it is a bug on the client side.

**Q:** Why publish events after the commit?
**A:** A subscriber (audit, webhook, email) must see data that really exists. If the event went out inside and then the transaction rolled back, the outside world would know about something that never happened. Tenshi keeps the events and drops them on a rollback.

**Q:** In a multi-tenant app, how does a background job know the organization?
**A:** It does not have a request. It uses `withoutTenant("reason", ...)` to list rows of every organization, then `runWithTenant(row.tenant_id, ...)` to act on one. The default is to fail closed.

## 8. Try it yourself

Run the unit tests of the transaction scope (no database needed) and see the rule "events wait for the commit":

```bash
npx jest test/unit/TransactionsAndPayments.test.ts -t "the transaction in course" --coverage=false
```

You should see 6 tests pass (the 5 others of the file are skipped by the filter), among them `an event published inside a transaction waits for the commit`. Then, if you have a test database configured (see [TESTING](../TESTING.md)), run the real deadlock:

```bash
npx jest test/integration/TransactionScope.test.ts -t "real deadlock" --runInBand --coverage=false
```

Observe that both transactions finish: one of them was run twice. Then change `DB.TRANSACTION_RETRIES` to `0` in a copy of the config and think what the test would do.

---
**Previous:** [Roles and permissions](../modules/roles-and-permissions.md) · **Next:** [Multi-tenant (organizations)](../modules/multi-tenant.md) · **Index:** [Documentation index](../README.md)

