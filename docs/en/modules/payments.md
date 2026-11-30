# Payments and reconciliation

> **Modules covered:** `payments`
> **Level:** advanced  ·  **Reading time:** 24 min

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

The `payments` module moves money: it creates a payment with a **provider** (Stripe, PayPal, Tilopay, a **manual** transfer, or a **fake** one for development), follows it through a **state machine**, receives the provider's **webhooks**, makes **refunds**, and **reconciles** (re-checks) the payments whose result is unknown.

Its hardest promise is simple to say: **never charge twice and never lose a payment**, even when the network fails, a customer double-clicks or the provider answers late. Plans and subscriptions are in the [billing guide](billing.md); a payment that succeeds is what starts a subscription.

## 2. A small, complete example

All examples use the **fake provider** (`PAYMENTS.PROVIDERS.FAKE.ENABLED`, on in the sample config): it charges nothing, has the four flows and behaves like a real one. It is **refused in production**.

**The payment token tells the fake provider what to do** (a real front end gets a token from Stripe.js or the Tilopay SDK; the card number never touches your server):

| `payment_method_token` | Result |
|------------------------|--------|
| `fake_tok_success` | Charged at once. |
| `fake_tok_3ds` | Needs 3-D Secure (`requires_action`). |
| `fake_tok_decline` | Card declined (`failed`). |
| `fake_tok_timeout` | **Charged, but the answer is lost** (a timeout): the payment becomes `unknown`. |
| `fake_tok_unreachable` | The request never arrives; nothing is charged. |

**Step 1. The key is mandatory.** A request that creates a payment without the header `Idempotency-Key` is refused and **nothing is created**:

```bash
curl -X POST http://localhost:3000/me/subscription \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "plan_code": "pro", "provider": "fake", "flow": "direct", "payment_method_token": "fake_tok_success" }'
```

```json
{
  "status": { "id": 6, "message": "Validations Error", "http_code": 400 },
  "data": null,
  "info": "Send the header Idempotency-Key (a unique text of up to 100 characters per operation, e.g. a UUID): the same key again answers the first result instead of charging twice"
}
```

**Step 2. Pay with a key.** The front end makes one key per operation (a UUID) and reuses it for a retry.

```bash
curl -X POST http://localhost:3000/me/subscription \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -H "Idempotency-Key: {{unique_key}}" \
  -d '{ "plan_code": "pro", "provider": "fake", "flow": "direct", "payment_method_token": "fake_tok_success" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "payment": {
      "id": 2852,
      "reference": "PAY-ZLX85VDTBQ",
      "user_id": "608c0852-6b7c-45ce-ac98-a6fb5c964099",
      "amount": 700,
      "amount_display": "7.00",
      "currency": "USD",
      "status": "succeeded",
      "flow": "direct",
      "provider": "fake",
      "purpose": "subscription",
      "plan_code": "pro",
      "subscription_id": 1041,
      "amount_refunded": 0,
      "failure_reason": null,
      "created_date": "2026-11-30T00:09:36.000Z",
      "succeeded_at": "2026-11-30T00:09:36.000Z",
      "next_action": { "type": "none" }
    },
    "next_action": { "type": "none" },
    "subscription": { "id": 1041, "plan_code": "pro", "status": "active", "...": "..." }
  },
  "info": "Follow next_action to pay; the plan starts when the payment succeeds"
}
```

| Field | Meaning |
|-------|---------|
| `amount` | Minor units (cents). It comes from the **plan**, never from the request. |
| `reference` | A public id (`PAY-` plus 10 characters without look-alikes) to show the customer and to find the payment at the provider. |
| `status` | One of the states in section 3. |
| `flow` | `direct` (a token paid at once), `redirect` (the provider's page), `embedded` (a widget in your page) or `manual` (a bank transfer approved by an admin). |
| `purpose` | What the money is for: `subscription`, `change` (a change of plan) or a purpose registered by another module. |
| `next_action` | What the front end must do now: `none`, `authenticate`, `redirect`, `embedded` or `manual_instructions`. |
| `amount_refunded` | Total already refunded. |

Sending the **same key with the same request** answers the same payment again, with no second charge. The same key with **another** request is refused with `422` and nothing changes:

```json
{ "status": { "id": 14, "message": "Unprocessable Entity", "http_code": 422 }, "data": null,
  "info": "This Idempotency-Key was already used with a different request: use a new key for a new operation" }
```

**Step 3. 3-D Secure and the webhook.** With `fake_tok_3ds` the payment is `requires_action` and `next_action` tells the front end to authenticate:

```json
{
  "payment": { "id": 2853, "status": "requires_action", "amount": 700, "provider": "fake", "...": "..." },
  "next_action": {
    "type": "authenticate",
    "provider": "fake",
    "client_secret": "<client-secret>",
    "url": "https://checkout.fake.invalid/pay/3ds?payment=fake_pay_GprL0F24MDtAHdgD"
  },
  "subscription": null
}
```

When the customer finishes, the provider calls Tenshi (a **webhook**). The fake provider signs its webhooks like a real one, with the header `Fake-Signature: t=<timestamp>,v1=<HMAC-SHA256 of "<timestamp>.<body>">`:

```bash
curl -X POST http://localhost:3000/payments/webhooks/fake \
  -H "Fake-Signature: {{signature}}" -H "Content-Type: application/json" \
  -d '{ "id": "evt-1", "type": "payment.succeeded", "data": { "payment_id": "fake_pay_GprL0F24MDtAHdgD", "amount": 700, "currency": "USD" } }'
```

```json
{ "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": { "received": 1, "duplicates": 0 }, "info": "Webhook received" }
```

Providers repeat webhooks. The same event again is answered `200` and **ignored**:

```json
{ "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": { "received": 0, "duplicates": 1 }, "info": "Webhook already received: it is processed only once" }
```

A request with a wrong signature gets `400 "Invalid webhook signature"`. After the queue processes the event, `GET /me/payments/{{id}}` answers `"status": "succeeded"` with a `succeeded_at`, and the subscription is active.

**Step 4. The answer that never came (`unknown`).** With `fake_tok_timeout` the provider **charged** but the response was lost. Tenshi cannot know, so it does **not** mark the payment as failed. It answers `200` with `unknown`:

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "payment": {
      "id": 2854, "reference": "PAY-Z2FKWF9RMX", "amount": 700, "status": "unknown",
      "flow": "direct", "provider": "fake", "failure_reason": "provider_unavailable",
      "subscription_id": null, "next_action": { "type": "none" }, "...": "..."
    },
    "next_action": { "type": "none" },
    "subscription": null
  },
  "info": "The payment provider did not answer in time: the payment is being verified (status unknown). Check it with GET /me/payments/:id; do not pay again"
}
```

Meanwhile the customer cannot make the same mistake twice. A new payment, even with a **different** key, is refused with `409`:

```json
{ "status": { "id": 17, "message": "Conflict", "http_code": 409 }, "data": null,
  "info": "A payment of yours is being verified with the provider (it did not answer in time): wait a few minutes and check GET /me/payments" }
```

Canceling it is also `409` (`"The payment is being verified with the provider: it cannot be canceled now"`). When the **reconciliation job** runs, it asks the provider and finds the payment by the idempotency key it sent:

```json
{
  "data": {
    "id": 2854, "reference": "PAY-Z2FKWF9RMX", "amount": 700, "status": "succeeded",
    "subscription_id": 1043, "failure_reason": null, "succeeded_at": "2026-11-30T00:09:37.000Z",
    "next_action": { "type": "none" }, "proofs": []
  },
  "info": "Get Entry Successful"
}
```

**Step 5. A manual payment** (a bank transfer, SINPE Movil...). There is no provider to call: Tenshi answers the instructions with the reference and waits for an admin.

```json
{
  "payment": { "id": 2855, "reference": "PAY-NYQ5E9LF8M", "status": "pending", "flow": "manual", "provider": "manual", "...": "..." },
  "next_action": {
    "type": "manual_instructions",
    "method": "SINPE_MOVIL",
    "reference": "PAY-NYQ5E9LF8M",
    "amount": 700,
    "currency": "USD",
    "amount_display": "7.00 USD",
    "instructions": {
      "label": "SINPE Movil",
      "phone": "8888-0000",
      "account_name": "Empresa Ejemplo S.A.",
      "instructions": "Send the amount by SINPE Movil to the phone shown, write the reference in the description and upload the receipt."
    },
    "upload_url": "/me/payments/2855/proof"
  }
}
```

The customer uploads the receipt (`POST /me/payments/:id/proof`, an image) and an admin decides: `POST /payments/:id/approve` with `{ "note": "received in the bank statement" }` gives `"status": "succeeded"`, `"info": "Payment approved"` and starts the plan; `POST /payments/:id/reject` with a `reason` gives `failed`. Both are written to the security audit.

**Step 6. Refunds.** The admin refunds part of the payment (the `Idempotency-Key` is mandatory here too):

```bash
curl -X POST http://localhost:3000/payments/2852/refund \
  -H "Authorization: Bearer {{admin_token}}" -H "x-api-key: {{api_key}}" -H "Idempotency-Key: {{unique_key}}" \
  -H "Content-Type: application/json" -d '{ "amount": 200, "reason": "goodwill" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "payment": { "id": 2852, "amount": 700, "status": "partially_refunded", "amount_refunded": 200, "...": "..." },
    "refund": {
      "id": 504, "payment_id": 2852, "amount": 200, "currency": "USD", "status": "succeeded",
      "reason": "goodwill", "created_by": "7e4d560b-5d2a-4fde-8965-f499f36e1ebf",
      "failure_reason": null, "created_date": "2026-11-30T00:09:37.000Z"
    }
  },
  "info": "Refund registered"
}
```

Asking for more than what is left (here 600 when 500 remain) answers `400`: `"At most 500 minor units are left to refund"`. A customer calling the same route gets `403`. Leaving `amount` out refunds everything that is left.

## 3. How it works inside

**The state machine** (`tenshi/payments/PaymentStateMachine.ts`) is the **only** place that says how a payment may change. Everything that changes `payments.status` (the provider's answer, a webhook, the reconciliation, an admin) goes through `assertTransition`.

```mermaid
stateDiagram-v2
    [*] --> pending
    pending --> requires_action
    pending --> unknown
    pending --> succeeded
    pending --> failed
    pending --> canceled
    requires_action --> pending
    requires_action --> unknown
    requires_action --> succeeded
    requires_action --> failed
    requires_action --> canceled
    unknown --> pending
    unknown --> requires_action
    unknown --> succeeded
    unknown --> failed
    unknown --> canceled
    succeeded --> partially_refunded
    succeeded --> refunded
    partially_refunded --> partially_refunded
    partially_refunded --> refunded
```

`failed`, `canceled` and `refunded` are **final**. A late webhook that no longer fits (a "failed" after "succeeded") is refused by the machine and stored as `ignored` with the reason `A payment cannot go from succeeded to failed`. The same state again is not a change (providers repeat events). `unknown` ("to reconcile") can only be left by the **reconciliation**.

**Adapter + Factory.** Every provider is a class that implements `IPaymentProvider` (`tenshi/payments/providers/`): `createPayment`, `retrievePayment`, `confirmPayment`, `cancelPayment`, `refund`, `findPayment`, `findRefund`, `parseWebhook` and `capabilities()` (which flows it supports). `PaymentProviderFactory.forName("stripe")` checks the configuration (a provider that is off answers `404` with the key that turns it on) and returns the adapter, reused while its settings do not change. `PaymentService` never knows which provider it talks to. To add one, write a class that implements the interface and add it to the `switch` of the factory (or use `PaymentProviderFactory.useProvider()` in tests).

| Provider | Flows | Notes |
|----------|-------|-------|
| `fake` | direct, redirect, embedded, manual | Development and tests only; refused in production. |
| `stripe` | direct (with 3-D Secure), redirect (Checkout), embedded (Payment Element) | Stripe can renew subscriptions by itself. |
| `paypal` | redirect | Orders v2; the webhook is verified by calling PayPal. |
| `tilopay` | redirect, embedded | Its webhook is only a hint: the payment is read again. |
| `manual` | manual | Instructions from `PAYMENTS.PROVIDERS.MANUAL.METHODS`; an admin approves. |

**PCI.** No method receives a card number. The `direct` flow gets a **token** created in the browser by the provider's own library, so the card data goes from the customer to the provider and your server stays out of the heaviest PCI DSS scope.

**Creating a payment** (`PaymentService.startPayment`):
1. Checks the provider is on and supports the flow, the amount is a positive integer and the currency is ISO 4217.
2. Requires `Idempotency-Key` (1 to 100 characters). The stored key is `<user>:<key>` (unique index). It also stores a **SHA-256 hash of the request**: the same key with the same request returns the first payment; with another request it is a `422`.
3. If the user already has an `unknown` payment, it refuses (`409`).
4. Saves the payment as `pending` (with its unique key), **then** calls the provider with its own idempotency key `payment:<id>`. If two identical requests arrive at the same instant, the second one hits the unique index and receives the first payment.
5. If the provider answers a **clear refusal** (card declined), the payment becomes `failed`. If it answers with a timeout, a network error, a 5xx or an unreadable body, it becomes `unknown`, never `failed`: the provider may have charged.
6. The result goes through `applyStatus` (the state machine). Events (`payment.succeeded`...) wait for the commit; the module of the purpose (billing starts the subscription) runs **inside** the transaction of the payment, with its row locked.

**Webhooks** (`POST /payments/webhooks/:provider`, public, rate limited by IP):
1. The adapter verifies the request (a signature with a timestamp, or by asking the provider). A bad signature is `400`.
2. Each event is stored **once** in `payment_events` (unique on provider and event id) and a queue job `payments.process_event` is created. The answer is fast, because providers retry slow endpoints.
3. The worker applies the event through the state machine. An event that does not fit is marked `ignored`, one for no known payment too.

**Reconciliation** (job `tenshi:payments-reconcile`, every 15 minutes, `PaymentMaintenance.reconcile`):
- Pending payments older than `PAYMENTS.RECONCILE_AFTER_MINUTES` (30) are asked to their provider (a webhook that never arrived, a customer who closed the tab).
- Every `unknown` payment and refund is looked up with `findPayment` / `findRefund` by its id or by the idempotency key it sent. **What the provider knows is applied at once.** "It is not there" is believed only after `RECONCILE_AFTER_MINUTES` (the request might still be on its way), and then the payment becomes `failed` or the refund frees its amount.
- A provider that cannot tell leaves it `unknown`. Tilopay cannot be asked about a refund; an admin decides with `POST /payments/:id/refunds/:refundId/resolve` (audited as `payment.refund_resolved`).
- Pending payments older than `PAYMENTS.PENDING_EXPIRE_HOURS` (72) are canceled; manual ones with a receipt waiting are kept, and `unknown` ones are never abandoned.

**Refunds** (`PaymentService.refund`): in **one transaction**, with the payment locked (`FOR UPDATE`), it reads the refund of that key, computes what is left (counting pending and `unknown` refunds as spent) and creates a pending refund. The provider is called **after** the commit. When the provider answers, confirming the refund and adding it to the payment happens in the **same** transaction with the payment locked again. A refund has its own key `<admin>:<key>` with a unique index.

**Manual approval** (approve and reject) also runs in one transaction with the payment locked: five admins pressing "approve" at once give one success and four `409`.

**Status codes of errors:** `404` provider off or unknown; `400` bad request, flow, amount or signature, and a missing `Idempotency-Key`; `409` invalid transition, a payment being verified; `422` key reused; `503` provider not configured; `502` the provider failed (its details only go to the server log); anything else `500` with a reference.

**Config** (`PAYMENTS`, all live; full table in [the configuration reference](../CONFIGURATION.md)): `DEFAULT_PROVIDER`, `DEFAULT_CURRENCY` (`USD`), `RETURN_URL`, `CANCEL_URL`, `TIMEOUT_MS` (15000), `RECONCILE_AFTER_MINUTES` (30), `PENDING_EXPIRE_HOURS` (72), `PROOF_MAX_MB` (5), `WEBHOOK_RATE_LIMIT`, and `PROVIDERS.<NAME>.*`. Secrets come from environment variables, `TENSHI_PAYMENTS_<NAME>_<KEY>`.

**Routes.** Customer, with a JWT: `GET /me/payments`, `GET /me/payments/:id`, `POST /me/payments/:id/confirm`, `/cancel`, `/proof`, `GET /me/payments/:id/proofs/:proofId/file`. Admin, with `payment.get_all`, `payment.get_by_id`, `payment.update`: `GET /payments`, `GET /payments/:id`, `POST /payments/:id/refund`, `/approve`, `/reject`, `/refunds/:refundId/resolve`. Public: `POST /payments/webhooks/:provider`. A payment of another user answers `404`.

### The provider APIs this code follows

Checked against the official documentation (the tests never call a real service: they use fetch doubles and fake servers).

- **Stripe** ([changelog](https://docs.stripe.com/changelog)). Every call carries `Stripe-Version` (default `2026-11-18.endive`; change it with `PAYMENTS.PROVIDERS.STRIPE.API_VERSION`), so an upgrade of your account never changes the integration by surprise. Set the same version on your webhook endpoint in the dashboard. From `2026-09-30.endive` Stripe removed `payment_method_types` (it answers `400 payment_method_types_no_longer_supported`): the direct flow sends `allowed_payment_method_types[0]=card` from `2026-07-29` and keeps the old field for an older pinned version. PaymentIntents, refunds, the Search API of the reconciliation and the `Stripe-Signature` check did not change.
- **PayPal** ([Orders v2](https://developer.paypal.com/docs/api/orders/v2/), [webhooks](https://developer.paypal.com/api/rest/webhooks/rest/)). `POST /v2/checkout/orders` with `payment_source.paypal.experience_context`, capture on approval, refund of the capture, `PayPal-Request-Id` as the idempotency key. The webhook is verified with `POST /v1/notifications/verify-webhook-signature`, and `webhook_event` is posted back **byte for byte** as PayPal requires: the raw text of the request goes inside the body, never a re-serialized copy.
- **Tilopay** ([OpenAPI](https://tilopay.com/developers/openapi.json), version `v1`). `login`, `loginSdk`, `processPayment`, `consult` and `processModification` with the documented fields. Its webhooks are only a hint: the payment is read again with `consult` before anything changes.

What no test can prove without an account of the provider (a sandbox run of each flow, real webhooks with real signatures, a partial refund at Tilopay) is not in the suite on purpose. You can add it as an opt-in test with your own sandbox keys in the environment, off by default.

## 4. Why it was built this way

- **Idempotency-Key is mandatory, not optional.** With an optional key, a client that forgets it gets a random key, and the "protection" does nothing exactly when it is needed (a retry after a timeout). Making it required turns a silent double charge into a loud `400` during development. Cost: every client must send a key. See [ADR 0005](../adr/0005-mandatory-idempotency-key.md) and the [glossary](../GLOSSARY.md#idempotency).
- **A state `unknown`, not just `failed`.** The tempting design is "if the provider does not answer, mark it failed and let the user try again". That charges twice when the provider did charge. `unknown` means "do not touch until we know" and blocks new payments of that user. Cost: more states, a job and an admin path. See [ADR 0004](../adr/0004-unknown-payment-state.md).
- **Save first, call later.** The payment row exists (with the unique key) **before** the provider is called. So a crash after the charge still leaves a row to reconcile, and two concurrent identical requests collide on the unique index instead of both calling the provider.
- **The provider is called after the commit** (refunds). A long HTTP call inside a transaction would hold database locks; calling after the commit keeps them short. The state machine plus the reserved amount protects the in-between moment.
- **One state machine.** A webhook, the reconciliation and an admin could each set a status by themselves; three copies of the rules would drift. One function refuses what does not fit.
- **Adapter + Factory** keeps the providers replaceable and the core testable with the fake provider; adding PayPal did not touch `PaymentService`. Discarded: `if (provider === "stripe")` branches everywhere.
- **Webhooks are stored and processed by the queue.** A slow handler makes the provider retry and duplicate events; storing first with a unique key makes the duplicate harmless and the answer fast.

## 5. What it protects

- **Double charge**: unique idempotency keys for payments and refunds, a request hash that catches "same key, other request", and the block while a payment is `unknown`. Tests send 10 identical requests at the same instant and get 1 payment, 1 refund.
- **Double refund**: the refund is computed with the payment locked and counts pending and `unknown` refunds. Ten full refunds with ten different keys at once give one.
- **Price tampering**: the amount is read from the plan or price, never from the body.
- **Forged webhooks**: signature verified with a timestamp tolerance; replay of an event is a duplicate; an event for an unknown payment is `ignored`.
- **Late or out-of-order events**: the state machine refuses them.
- **Lost answers**: reconciliation by the idempotency key.
- **Card data**: tokens only; the provider's errors are never shown (only to the log), and secrets are masked in the logs.
- **Authorization**: a customer sees only their payments (`404` for others'); refund, approve and reject need `payment.update`; manual confirmations are **always audited** as security events with who and why.
- **Cross-tenant**: the payment keeps `organization_id`, and its webhook runs inside `runWithTenant` of that organization ([multi-tenant guide](multi-tenant.md)).
- **Common mistakes avoided**: marking a timeout as failed; calling the provider inside a database transaction; trusting a webhook body without verifying it.

## 6. Study the tests

| File | Look for |
|------|----------|
| `test/e2e/Payments.e2e.test.ts` | `flow 1, direct: the token of the front end pays at once; the plan starts and its quota grows`; `flow 1 with 3-D Secure: requires_action ... then the signed webhook finishes it (processed once)`; `flow 4, manual (SINPE Movil): instructions with the reference, a receipt, and the admin approves; another one is rejected`; `webhooks: a wrong signature, an unknown or disabled provider and a body without id are refused`; `the state machine refuses what does not fit...`; `refunds: partial, then the rest; more than what is left is refused; payment.refunded is published`. |
| same file | The concurrency tests: `A1, no double charges: 10 identical requests at the same time give 1 payment, and 10 identical refunds give 1 refund`; `A1, no double refunds: 10 refunds of everything with different keys at the same time refund it once`; `A1, a manual payment approved by 5 admins at the same time succeeds once and starts the plan once`; and `A1, no double charges: without Idempotency-Key nothing is created (400); the same key with another request is 422`. |
| `test/integration/Reconciliation.test.ts` | `a payment charged by the provider whose answer is lost stays unknown, cannot be canceled nor paid again, and is closed as succeeded`; `a refund done by the provider whose answer is lost stays unknown, blocks a second refund and is closed as done`; `a payment that never reached the provider fails only after RECONCILE_AFTER_MINUTES...`; `an admin resolves an open refund by hand...`. |
| `test/unit/PaymentBasics.test.ts` | `Money: integers in minor units`; `HmacSignature: t=<timestamp>,v1=<HMAC-SHA256 of "<t>.<body>">`; `"to reconcile": the state unknown and the lookups of the providers` (`only a clear refusal is not ambiguous; a timeout, a network error, a 5xx or a bug are`); `FakeProvider: the four flows and signed webhooks, without network`. |
| `test/unit/TransactionsAndPayments.test.ts` | `payments without double charges`: `requires an Idempotency-Key of 1 to 100 characters`, `the hash of a request does not depend on the order of its fields, and changes with any value`. |
| `test/unit/StripeProvider.test.ts`, `PayPalProvider.test.ts`, `TilopayProvider.test.ts` | The adapters against a `fetch` double (never the real services): 3-D Secure, signature and tolerance, and how each one finds a payment whose answer was lost. |
| `test/unit/BillingBasics.test.ts` | `the payment state machine (one place for every transition)`: `allows the documented paths and refuses everything else`. |

## 7. For interviews

**Q:** What is an idempotency key and why is it mandatory in Tenshi?
**A:** It is a unique text the client sends with an operation so the server can recognize a retry. The server stores it with a unique index and a hash of the request: the same key and request returns the first result, the same key with another request is `422`. It is mandatory because an optional one is the one that is forgotten, exactly when a timeout makes the client retry.

**Q:** The payment provider times out. Is the payment failed?
**A:** Unknown. It may have charged. Tenshi stores the payment as `unknown`, answers `200` with that status, blocks new payments of the user and lets a reconciliation job ask the provider (by id or by the idempotency key we sent). Only a clear refusal, such as a declined card, becomes `failed`.

**Q:** Why save the payment before calling the provider?
**A:** If the process crashes after the charge, there is already a row (with its key) to reconcile. It also makes two concurrent identical requests collide on the unique key, so only one reaches the provider.

**Q:** How do you handle webhooks that arrive twice or out of order?
**A:** Store each event once with a unique key (provider and event id) and answer fast; process it in a queue worker through a state machine. A repeated event is a duplicate, and an event that no longer fits (a "failed" after "succeeded") is refused and marked `ignored`.

**Q:** How do you test payment code without paying?
**A:** Adapter + Factory: the code depends on `IPaymentProvider`. A fake provider implements the four flows, signs webhooks and can simulate a timeout, a decline and a lost answer. Real providers are tested with a `fetch` double. A test against a real service is opt-in and off by default.

## 8. Try it yourself

The money, the signatures, the state machine and the fake provider are tested without a database:

```bash
npx jest test/unit/PaymentBasics.test.ts test/unit/TransactionsAndPayments.test.ts
```

Observe `only a clear refusal is not ambiguous; a timeout, a network error, a 5xx or a bug are` and `requires an Idempotency-Key of 1 to 100 characters` in the list of passing tests.

Then with the app running (`npm run dev`, the fake provider is on in the sample config): pay twice with the **same** `Idempotency-Key` and body, and compare the `payment.id` (it must be equal). Change the body and keep the key to see the `422`. Finally pay with `payment_method_token: "fake_tok_timeout"`: you get `status: "unknown"`, and a second payment with another key answers `409` until the job `tenshi:payments-reconcile` runs (up to 15 minutes; the integration test `test/integration/Reconciliation.test.ts` runs it for you and needs the test database of [TESTING.md](../TESTING.md)).

---
**Previous:** [Billing: plans, subscriptions, coupons](billing.md) · **Next:** [AI credits](credits.md) · **Index:** [Documentation index](../README.md)
