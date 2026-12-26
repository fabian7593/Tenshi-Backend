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
{ "status": { "id": 17, "message": "Conflict", "http_code": 409 }, "data": { "reason": "payment_being_verified" },
  "info": "A payment of yours is being verified with the provider (it did not answer in time): wait a few minutes and check GET /me/payments" }
```

A client switches on `data.reason: "payment_being_verified"` (since 2.1), never on the text or on "a `409` with no reason": other `409`s exist (an invalid transition, a subscription already canceled). The screen says that the last payment may have gone through and must not offer to pay again.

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

The customer uploads the receipt (`POST /me/payments/:id/proof`, an image) and an admin decides: `POST /payments/:id/approve` with `{ "note": "received in the bank statement" }` gives `"status": "succeeded"`, `"info": "Payment approved"` and starts the plan; `POST /payments/:id/reject` with a `reason` gives `failed`. Both are written to the security audit. Nobody has to watch a list: your team is told when the receipt arrives, and the customer when you decide ([3.2](#32-receipts-and-the-trial-setup)).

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
    failed --> succeeded: the provider confirms the charge
    canceled --> succeeded: the provider confirms the charge
```

`failed`, `canceled` and `refunded` are **final** for Tenshi, with one exception since 2.1 ([ADR 0033](../adr/0033-money-that-came-in-is-never-lost.md)): when **the provider** confirms that it charged (its signed webhook, or the reconciliation; never a person), a `failed` or `canceled` payment becomes `succeeded` and what was bought is delivered. Money that came in is never left in a closed payment. When it cannot be delivered any more it is credit of the owner ([Billing 3.15](billing.md#315-the-money-always-adds-up)). A late webhook that no longer fits (a "failed" after "succeeded") is refused by the machine and stored as `ignored` with the reason `A payment cannot go from succeeded to failed`. The same state again is not a change (providers repeat events). `unknown` ("to reconcile") can only be left by the **reconciliation**.

**A declined card is not the end of the payment.** In the page of the provider (Stripe Checkout, the Payment Element) a customer whose card is declined tries another one. Stripe tells each try with `payment_intent.payment_failed`: the payment stays `pending`, and `failure_reason` says why the last try failed. What closes it is the end of that page: `checkout.session.expired` or `checkout.session.async_payment_failed` (a bank payment that was refused). Before, the first declined card closed the payment as `failed`, and the second one was charged and delivered nothing.

*Example.* At 10:00 the customer opens the Checkout of US$90.00. At 10:01 its Visa is declined: `status: "pending"`, `failure_reason: "card_declined"`. At 10:02 its Mastercard pays: `status: "succeeded"`, and the plan is active. The screen may say "your card was declined" while the page is open, and must not offer another payment.

**Canceling asks first.** Tenshi asks the provider to cancel and reads what it has before it closes a payment: the one the customer cancels, and the abandoned ones the job closes.

| What the provider says | The payment becomes |
|---|---|
| Nobody paid | `canceled` |
| It was charged a moment before | `succeeded`, and what was bought is delivered |
| Nothing (a timeout), or it refuses and the charge still waits | `unknown`: the reconciliation asks again and decides |

So `POST /me/payments/:id/cancel` can answer `succeeded` or `unknown`: the screen shows the status that comes, never "canceled" by itself.

**Adapter + Factory.** Every provider is a class that implements `IPaymentProvider` (`tenshi/payments/providers/`): `createPayment`, `retrievePayment`, `confirmPayment`, `cancelPayment`, `refund`, `findPayment`, `findRefund`, `parseWebhook` and `capabilities()` (which flows it supports). `PaymentProviderFactory.forName("stripe")` checks the configuration (a provider that is off answers `404` with the key that turns it on) and returns the adapter, reused while its settings do not change. `PaymentService` never knows which provider it talks to. To add one, write a class that implements the interface and add it to the `switch` of the factory (or use `PaymentProviderFactory.useProvider()` in tests).

| Provider | Flows | Notes |
|----------|-------|-------|
| `fake` | direct, redirect, embedded, manual | Development and tests only; refused in production. |
| `stripe` | direct (with 3-D Secure), redirect (Checkout), embedded (Payment Element) | Stripe can renew subscriptions by itself. Saves a method for a trial. |
| `paypal` | redirect | Orders v2; the webhook is verified by calling PayPal. With `RENEWAL: "automatic"` a recurring plan is a PayPal subscription that renews by itself, and it can also hold the method of a trial (a Billing Subscription with a trial cycle). With `"manual"` (the default) it holds no trial method. |
| `tilopay` | redirect, embedded | Its webhook is only a hint: the payment is read again. Saves the card on its own page and Tenshi charges every period (see [the card on file](#tilopay-the-card-on-file)). |
| `manual` | manual | Instructions from `PAYMENTS.PROVIDERS.MANUAL.METHODS`; an admin approves. |

**PCI.** No method receives a card number. The `direct` flow gets a **token** created in the browser by the provider's own library, so the card data goes from the customer to the provider and your server stays out of the heaviest PCI DSS scope.

**Creating a payment** (`PaymentService.startPayment`):
1. Checks the provider is on and supports the flow, the amount is a positive integer and the currency is ISO 4217.
2. Requires `Idempotency-Key` (1 to 100 characters). The stored key is `<user>:<key>` (unique index). It also stores a **SHA-256 hash of the request**: the same key with the same request returns the first payment; with another request it is a `422`.
3. If the user already has an `unknown` payment, it refuses (`409`).
4. Saves the payment as `pending` (with its unique key), **then** calls the provider with its own idempotency key `payment:<id>`. If two identical requests arrive at the same instant, the second one hits the unique index and receives the first payment.
5. If the provider answers a **clear refusal** (card declined), the payment becomes `failed`. If it answers with a timeout, a network error, a 5xx or an unreadable body, it becomes `unknown`, never `failed`: the provider may have charged.
6. The result goes through `applyStatus` (the state machine). Events (`payment.succeeded`...) wait for the commit; the module of the purpose (billing starts the subscription) runs **inside** the transaction of the payment, with its row locked.

**Where the customer comes back.** The page of the provider sends the browser to `PAYMENTS.RETURN_URL` (or `CANCEL_URL`) with `?payment=<reference>`. When the payment was made at the custom domain of a company, the request says it with `return_host` and only the origin changes: `https://app.agency.com/billing/return?payment=...`. It counts only when that host opens the active company now; any other value is ignored and the customer comes back to the main domain, so it is never an open redirect and never stops a payment. The same `Idempotency-Key` with another `return_host` is the same payment: it keeps the address of the first request. Details and an example in [multi-tenant 3.9](multi-tenant.md#39-custom-domain). If your own module starts payments with `startPayment`, check the host with `organizationDomainService().returnDomainOf(host, organizationId)` and pass the answer as `returnDomain`.

**Webhooks** (`POST /payments/webhooks/:provider`, public, rate limited by IP):
1. The adapter verifies the request (a signature with a timestamp, or by asking the provider). A bad signature is `400`.
2. Each event is stored **once** in `payment_events` (unique on provider and event id) and a queue job `payments.process_event` is created. The answer is fast, because providers retry slow endpoints.
3. The worker applies the event through the state machine. An event that does not fit is marked `ignored`, one for no known payment too.

**Reconciliation** (job `tenshi:payments-reconcile`, every 15 minutes, `PaymentMaintenance.reconcile`):
- Pending payments older than `PAYMENTS.RECONCILE_AFTER_MINUTES` (30) are asked to their provider (a webhook that never arrived, a customer who closed the tab).
- Every `unknown` payment and refund is looked up with `findPayment` / `findRefund` by its id or by the idempotency key it sent. **What the provider knows is applied at once.** "It is not there" is believed only after `RECONCILE_AFTER_MINUTES` (the request might still be on its way), and then the payment becomes `failed` or the refund frees its amount.
- A provider that cannot tell leaves it `unknown`. Tilopay cannot be asked about a refund; an admin decides with `POST /payments/:id/refunds/:refundId/resolve` (audited as `payment.refund_resolved`).
- Pending payments older than `PAYMENTS.PENDING_EXPIRE_HOURS` (72) are canceled, after asking their provider; manual ones with a receipt waiting are kept, and `unknown` ones are never abandoned.
- The job `tenshi:subscriptions` asks about the **renewals** too: when a subscription that Stripe or PayPal renews by itself is 3 hours past its end with no news, it reads that subscription at the provider (`subscriptionNews`) and applies what its lost webhook would have said, once.

**Refunds** (`PaymentService.refund`): in **one transaction**, with the payment locked (`FOR UPDATE`), it reads the refund of that key, computes what is left (counting pending and `unknown` refunds as spent) and creates a pending refund. The provider is called **after** the commit. When the provider answers, confirming the refund and adding it to the payment happens in the **same** transaction with the payment locked again. A refund has its own key `<admin>:<key>` with a unique index. The same transaction takes back what the purchase gave: the unused AI credits of a pack, and the credit of the owner that payment had become ([billing 3.15](billing.md#315-the-money-always-adds-up)). A refund made in the dashboard of the provider arrives by its webhook and follows the same steps: what Tenshi does not know yet is counted with the payment locked, so a notice that comes twice, at the same moment as another one, or before the answer to the refund made in Tenshi, counts once: what the notice closed is not opened again by a late answer. That notice says the **total** refunded of the payment (`charge.amount_refunded` of Stripe, `total_refunded_amount` of PayPal), so the refunds of Tenshi without an answer are closed first and only the rest is written as a new one ([billing 3.15](billing.md#315-the-money-always-adds-up)).

**Manual approval** (approve and reject) also runs in one transaction with the payment locked: five admins pressing "approve" at once give one success and four `409`. The platform (the permission `payment.update` with scope `platform`) decides the transfers of every company without entering it: a purchase, a renewal and a change of plan, approved or rejected.

**Status codes of errors:** `404` provider off or unknown; `400` bad request, flow, amount or signature, and a missing `Idempotency-Key`; `409` invalid transition, a payment being verified (`data.reason: "payment_being_verified"`); `422` key reused; `503` provider not configured (`data.reason: "provider_not_configured"`); `502` the provider failed (its details only go to the server log), and `data.reason` says whether something may have been charged: `provider_refused` (it said no, nothing was charged) or `provider_unavailable` (it gave no clear answer: repeat with the **same** key); anything else `500` with a reference.

**Config** (`PAYMENTS`, all live; full table in [the configuration reference](../CONFIGURATION.md)): `DEFAULT_PROVIDER`, `CURRENCY` (`USD`: the one currency of the project, see [One currency for the whole project](billing.md#317-one-currency-for-the-whole-project)), `RETURN_URL`, `CANCEL_URL`, `TIMEOUT_MS` (15000), `RECONCILE_AFTER_MINUTES` (30), `PENDING_EXPIRE_HOURS` (72), `PROOF_MAX_MB` (5; `GET /app/capabilities` gives it to the web as `billing.proof_max_bytes`, with the accepted kinds in `billing.proof_types`), `WEBHOOK_RATE_LIMIT`, `RECEIPTS` (`EMAIL`, `PREFIX`, the data of the `SELLER` and the `FONTS` of the PDF) and `PROVIDERS.<NAME>.*`. Secrets come from environment variables, `TENSHI_PAYMENTS_<NAME>_<KEY>`.

**Routes.** Customer, with a JWT: `GET /me/payments` (single mode: the person's. Multi-tenant mode: the ones of the active company only, every one of them for whoever has `organization.billing`, like its receipts, and the person's own for anybody else; a payment made for another company answers `404` from here), `GET /me/payments/:id`, `POST /me/payments/:id/confirm`, `/cancel`, `/proof`, `GET /me/payments/:id/proofs/:proofId/file`, `GET /me/receipts`, `/me/receipts/get?id=`, `/me/receipts/pdf?id=`. Admin, with `payment.get_all`, `payment.get_by_id`, `payment.update`: `GET /payments`, `GET /payments/:id`, `/payments/:id/receipt`, `/payments/:id/receipt/pdf`, `POST /payments/:id/refund`, `/approve`, `/reject`, `/refunds/:refundId/resolve`. Public: `POST /payments/webhooks/:provider`, and (only with the fake provider on) the checkout pages `GET /payments/fake/checkout`, `/embedded`, `/3ds` and `POST /payments/fake/checkout/:payment/:result`. A payment of another user answers `404`. `GET /payments` and `GET /payments/:id` also say who paid: `organization` (`{ id, name }`, `null` in single mode) and `payer` (`{ id, name, email }`, `null` when the account does not exist any more), and `plan_name`, the name of the plan in the language of the request. `GET /payments?payer=` finds the payments by a part of the name or the email of who paid, or of the name of the company (a `%` or a `_` is a letter, not a wildcard); `?user_id=` keeps the ones of one account. The customer's own routes do not carry them.

### The provider APIs this code follows

Checked against the official documentation (the tests never call a real service: they use fetch doubles and fake servers).

- **Stripe** ([changelog](https://docs.stripe.com/changelog)). Every call carries `Stripe-Version` (default `2026-11-18.endive`; change it with `PAYMENTS.PROVIDERS.STRIPE.API_VERSION`), so an upgrade of your account never changes the integration by surprise. Set the same version on your webhook endpoint in the dashboard. From `2026-09-30.endive` Stripe removed `payment_method_types` (it answers `400 payment_method_types_no_longer_supported`): the direct flow sends `allowed_payment_method_types[0]=card` from `2026-07-29` and keeps the old field for an older pinned version. PaymentIntents, refunds, the Search API of the reconciliation and the `Stripe-Signature` check did not change.
- **PayPal** ([Orders v2](https://developer.paypal.com/docs/api/orders/v2/), [webhooks](https://developer.paypal.com/api/rest/webhooks/rest/)). `POST /v2/checkout/orders` with `payment_source.paypal.experience_context`, capture on approval, refund of the capture, `PayPal-Request-Id` as the idempotency key. The webhook is verified with `POST /v1/notifications/verify-webhook-signature`, and `webhook_event` is posted back **byte for byte** as PayPal requires: the raw text of the request goes inside the body, never a re-serialized copy.
- **Tilopay** ([OpenAPI](https://tilopay.com/developers/openapi.json), version `v1`). `login`, `loginSdk`, `processPayment`, `consult` and `processModification` with the documented fields. Its webhooks are only a hint: the payment is read again with `consult` before anything changes.

What no test can prove without an account of the provider (a sandbox run of each flow, real webhooks with real signatures, a partial refund at Tilopay) is not in the suite on purpose. Run it with your own sandbox keys: `npm run test:sandbox -- --provider=stripe`, off by default ([guide](../PAYMENTS-SANDBOX.md)).

### 3.2 Receipts and the trial setup

**A receipt for each payment that succeeded** (`tenshi/payments/Receipts.ts`, table `receipts`). When `applyStatus` moves a payment to `succeeded`, it issues the receipt **in the same transaction**, so a payment never succeeds without its receipt and a receipt never exists for a payment that rolled back. A payment of amount `0` (a trial setup, a plan paid in full by credit or coupon) has no receipt. The number is `<PREFIX><YEAR>-<6 digits>` (`R-2026-000123`; `PAYMENTS.RECEIPTS.PREFIX` and the year in the zone `PLANS.TIMEZONE`), counted in `receipt_counters` with one row per prefix and year. The number is taken **first**, with locking statements (`INSERT ... ON DUPLICATE KEY UPDATE`, then `UPDATE ... LAST_INSERT_ID(last_number + 1)`), before the transaction reads anything: ten payments at the same moment get ten different numbers, and if the transaction rolls back the counter rolls back with it, so **there are no gaps**. (Reading first would hit the snapshot isolation of MariaDB 11.6 and fail with error 1020 instead of waiting.) Issuing is idempotent: the unique key on `payment_id` means a repeated webhook or a reconciliation never makes a second receipt.

**The receipt is a snapshot.** `receipts.snapshot` is a JSON with the seller (`PAYMENTS.RECEIPTS.SELLER`), the buyer (the billing details of the owner when they exist, else the name and email of the account), the lines (plan and interval, a plan change with its proration, a pack of credits, or just "Payment"), the discount, the credit applied, the total, the payment method (brand and last 4 digits only) and the language of the payer. Changing the billing details, the plan or the price afterwards **does not change a receipt that was issued**. A refund does not change the number either: when a receipt is read, the refunds that succeeded are added as notes ("Refunded $3.00 on March 10, 2026"), in the language of the receipt.

**Where it is read.** `GET /me/receipts` (a page, newest first), `GET /me/receipts/get?id=` and `GET /me/receipts/pdf?id=` for the owner (in multi-tenant mode the organization, with `organization.billing`: a member without it gets `403`, and another organization gets `404`). `GET /payments/:id/receipt` and `/pdf` are the platform's, with the permission of the payments. The PDF is made with `pdfkit` (a regular dependency; the file is produced in memory, nothing is written to disk), in the language of the payer when it was issued (one of the five of [Languages](i18n.md)), with `ñ`, accents, `ã`, `¿`, `¡` and `€`; a character the standard font cannot print is shown as `?`. Chinese and Japanese need a font file of yours, `PAYMENTS.RECEIPTS.FONTS`; without it the PDF comes in the default language and the sale goes on ([how to set it](i18n.md#the-receipt-pdf-in-chinese-and-japanese)). The answer is `application/pdf` with `Content-Disposition: attachment; filename="<number>.pdf"`. A logo can be added with `PAYMENTS.RECEIPTS.SELLER.LOGO_PATH` (PNG or JPEG; a file that cannot be read is ignored, the receipt never fails because of it). The tests read the text back out of the PDF.

**The email.** With `PAYMENTS.RECEIPTS.EMAIL` on (default), the event `receipt.issued` (audited) makes the subscriber `payments:receipt-email` send `paymentReceiptEmail` with the PDF attached to the person who paid and, when it is another address, to the billing email of the owner. It runs **after the commit** and **an email that fails is logged and never fails the payment**. With the setting off no email is sent and the receipt is still there.

**Who is told about a payment.** Two notices go to **your team**: the super admins and the platform roles with `payment.update`, in the app and by email, with a button that opens the payment (`EMAIL.LINKS.REVIEW_PAYMENT`). Two go to the **customer**: the person who paid and who pays in the company.

| When | Notice | Who |
|---|---|---|
| a customer uploaded the receipt of a transfer (event `payment.proof_uploaded`; only the first one of each payment) | `TRANSFER_TO_REVIEW` | your team |
| the transfer was approved | `TRANSFER_APPROVED`: in the app; by email only when no receipt goes by email, so nobody reads the same thing twice | the customer |
| the transfer was rejected | `TRANSFER_REJECTED`: with the `reason` you wrote and what to do now. A transfer that only expired sends nothing | the customer |
| money came in, or went back, in a way no rule can settle (event `payment.needs_attention`) | `PAYMENT_NEEDS_ATTENTION`: what happened and what to decide | your team |

The `reason` of `payment.needs_attention` says which case it is:

| `reason` | What happened | What to do |
|---|---|---|
| `wrong_amount` | the provider says another amount was paid; nothing was delivered | check it there and refund it |
| `paid_less` | a change of plan counted money that was refunded while it waited to be paid | decide whether to ask for the difference |
| `kept_as_credit` | it was charged, but what it bought could no longer be given; the money stayed as a credit of the customer | ask them whether they prefer it back |
| `no_credit` | the same, and the money has nowhere to stay | refund it at the provider |
| `refund_spent` | it was refunded, but part of that money had already paid something else | decide whether to charge that part |
| `refund_failed` | the provider did not accept the refund: the customer is still waiting | refund it again |

A **dispute** (the customer asked the bank for the money back) has no notice in Tenshi: your provider sends it, and it is answered in its dashboard. Keep its emails on, with an address somebody reads. All the notices of your SaaS: [the complete list](notifications-and-email.md#which-notices-does-your-saas-send).

**Privacy.** The export of the account includes the receipts the user paid. On erase a receipt stays (the accounting of a business usually has to be kept): in single mode the buyer inside the snapshot is removed and the owner becomes the anonymous id; in multi-tenant mode the buyer is the company, so it stays, and only the person who paid is forgotten. See [Privacy](privacy.md).

**The trial setup.** A free trial that asks for the card at the start (`PLANS.TRIAL_PAYMENT_METHOD = "start"`, see [Billing](billing.md#32-the-trial-the-card-at-the-start-or-at-the-end)) is a payment of purpose `trial_setup`, amount `0`. The provider **saves a payment method without charging** it (new capability `setupPaymentMethod`: `fake`, `stripe` and `tilopay` yes; `paypal` only with `RENEWAL: "automatic"`, because PayPal holds the method with a subscription that charges by itself when the trial ends; `manual` no; a provider that cannot answers `400` for this purpose). When it succeeds, inside the same transaction, billing creates the trial and the `trialing` subscription and keeps the method (and its brand and last 4 digits, for the notice). Stripe uses Checkout in subscription mode with `trial_period_days` and `payment_method_collection=always`; PayPal creates a Billing Subscription from the plan of the price (`PROVIDER_PRICE_IDS.PAYPAL`, a plan with a trial cycle that you create in PayPal) and reads the events `BILLING.SUBSCRIPTION.*` and `PAYMENT.SALE.COMPLETED`. When such a subscription renews, the provider charges it and the webhook creates the payment (and its receipt) with the plan and price of the subscription; an event that arrives twice makes one payment. **Canceling during such a trial** charges nothing and keeps the access until the trial ends, in the way each provider documents: Stripe gets `cancel_at_period_end=true` (it ends its subscription when the trial ends, with `customer.subscription.deleted`) and a resume sets it back to `false`; PayPal has no cancel at the end of the period, so its subscription is canceled at once (`POST /v1/billing/subscriptions/{id}/cancel`), Tenshi forgets it and keeps the trial until its date, and a resume keeps the trial but asks for a payment method when it ends (PayPal cannot undo a cancel). **Keep the trial cycle of the PayPal plan as long as `trial_days` of the price**: PayPal charges when its own cycle ends. Since 2.1 the subscription call sends the experience of the buyer in `subscriber.payment_source.paypal.experience_context` (see [3.4](#34-pause-end-and-change-at-the-provider-and-what-the-front-end-receives)). What no test can prove without an account of the provider is the same as above: only the fake provider runs end to end.

| File | Look for |
|------|----------|
| `test/e2e/Receipts.e2e.test.ts` | one receipt per payment, repeated events, ten payments at once without gaps, a rollback that gives the number back, the snapshot, the refund note, the routes and who may read them, the email (on, off, failing), the privacy export and erase |
| `test/unit/ReceiptPdf.test.ts` | the number format, the PDF text in English and Spanish with `ñ` and `¿`, the logo that cannot be read |
| `test/unit/ReceiptFonts.test.ts` | a receipt in Chinese and Japanese with a font, and what happens without one |
| `test/e2e/TrialCardMode.e2e.test.ts` | the trial setup end to end |

### 3.3 The card on file and the renewals

#### Tilopay: the card on file

Tilopay has no subscriptions of its own that fit Tenshi (the plans, the prices, the coupons and the trials live in Tenshi), so Tenshi keeps the **card on file** that Tilopay offers and charges it every period itself.

1. **Save the card.** A purchase of a recurring price (or the setup of a free trial) with `flow: "redirect"` answers a `next_action` of type `redirect`: the page of Tilopay where the customer types the card (`POST /api/v1/processTokenize`). The card number never touches your server. Nothing is charged on that page by Tenshi.
2. **Come back.** Tilopay sends the customer to `PAYMENTS.RETURN_URL` with the query `token`, `code` (`1` = saved), `brand`, `crd` (the masked card) and `last-digits`. The front end sends them back to Tenshi: `POST /me/payments/:id/confirm` with the body `{ "return": { "token": "...", "code": "1", "brand": "VISA", "crd": "...", "last-digits": "4242" } }` (only those keys are read; anything else is dropped). With a trial setup (amount `0`) the card is saved and nothing is charged; with a price, the **first period is charged now** with the saved card (`POST /api/v1/processRecurrentPayment`) and the subscription starts when Tilopay approves it.
3. **Renew.** When a period ends, the job charges the saved card again, with the same rules as every renewal: a refusal makes the subscription `past_due`, the retries of `PLANS.RETRY_DAYS` charge it again, and the grace days (`PLANS.GRACE_DAYS`) end it. A trial that asked for the card at the start is charged when the trial ends. What a renewal charges is always the same number: the next price (the scheduled downgrade, if any) minus the coupon minus the credit (`nextChargeOf`, [Billing 3.7](billing.md#37-pay-the-next-period-and-the-next-charge)); the payment carries that price and plan, `purpose: "renewal"` and the `subscription_id`, and a total of 0 makes no payment (its row in `subscription_free_charges` answers a repeated Idempotency-Key, [Billing 3.7](billing.md#37-pay-the-next-period-and-the-next-charge)).
4. **Forget the card.** When the subscription ends (canceled at the period end or expired) and when the account is erased by privacy, Tenshi asks Tilopay to remove the card (`POST /api/v1/user/card-remove`) and forgets its own copy. A failure there is logged and never stops the end of the subscription or the erase.

**What is saved and what is not.** In the subscription, `payment_method_ref` has `<token>|<email>`: the token that Tilopay gives and the email that tokenized the card (Tilopay asks for both together). Never the card number; for the receipts and the notices only the **brand and the last 4 digits** are kept. The token is personal data in the sense of privacy: it is removed with the subscription and with the erase (see [Privacy](privacy.md)).

**The USD 0.10 of the validation.** Tilopay may validate a card when it is saved by charging **USD 0.10** and returning it at once (its browser SDK `InitTokenize` does it, and the hosted page may too). Tenshi does not decide this and cannot turn it off: it is Tilopay's check that the card is real. Tell your customers if your bank statements show a small charge and its refund, and ask Tilopay if you need it off for your merchant account.

**Why a charge is never sent twice.** The charge API of Tilopay has **no idempotency key**, so a retry after a timeout could charge the customer twice. Tenshi marks the payment first (`pending` becomes `unknown` and the row is locked), so two confirms at the same moment cannot both charge, and then asks Tilopay. A clear answer (approved or declined) finishes the payment. **No clear answer** (timeout, network error, an answer that is not the documented one, even an HTTP `300` whose meaning is not published) leaves the payment `unknown` with the card kept next to it: it is **never sent again**; the reconciliation reads the order with `consult` (by the reference of the payment) and finishes it. Until then the customer sees it as being verified.

**What a trial setup trusts.** With a price, the first charge on the server is the truth: a made-up `token` charges nothing and the payment fails. A trial setup (amount `0`) charges nothing, so it takes the `token` the browser brings back, and Tilopay's public documentation has no call to check a token before charging it. A person who forges the return gets a trial whose card does not work: when the trial ends the charge fails and the subscription is `past_due`, exactly like a trial with no card (`"end"`). Nothing is lost, and a trial is still once per owner, but the promise of `"start"` ("everybody in a trial has a card") rests on Tilopay here. The sandbox tests look for a way to check it.

*The questions that stay with Tilopay support* (not in its public documentation, so the code does not rely on them): the algorithm of `OrderHash`, the meaning of every `code` of `consult` beyond `1`, what an HTTP `300` means in `processRecurrentPayment`, whether the `0.10` validation can be turned off, and whether a saved token can be checked without charging it. They are listed in the header of `TilopayProvider.ts`.

#### PayPal renewal: manual or automatic

`PAYMENTS.PROVIDERS.PAYPAL.RENEWAL` (live, `"manual"` by default) chooses how a **recurring** plan renews with PayPal.

- **`"manual"`.** PayPal charges **one payment at a time** (an order). Nobody charges the next period: the customer pays it, and Tenshi helps with the notice of [Billing](billing.md#33-the-renewals-who-charges-and-how-the-owner-knows) (`PLANS.RENEWAL_NOTICE_DAYS`, the reminder on the last day, `POST /me/subscription/renew` and the grace days). No PayPal plan is needed.
- **`"automatic"`.** A recurring price is bought with a **PayPal subscription** from the plan you made at PayPal for that price (`PROVIDER_PRICE_IDS.PAYPAL`, `P-...`; a price without it answers `400`). PayPal charges every period by itself and tells Tenshi with `PAYMENT.SALE.COMPLETED` (renewed), `BILLING.SUBSCRIPTION.PAYMENT.FAILED` (past due) and `BILLING.SUBSCRIPTION.CANCELLED`. Cancel and resume reach PayPal (see Billing).
- **It only changes the purchases made after the change.** A subscription that exists keeps the way it renews: one bought with `"manual"` stays paid by hand if you switch to `"automatic"`, and the other way round. `GET /plans` says it per provider (`renews_automatically`) and `GET /app/capabilities` as `billing.paypal_renewal`.
- **The trap of the first charge.** A PayPal subscription with no trial charges right when it is approved, and `PAYMENT.SALE.COMPLETED` for that charge arrives like a renewal. Tenshi does not take it as one: an active subscription in the first half of its period ignores a sale that may be the one that opened it.
- **A change of plan** (`purpose: "change"`) goes through the provider too since 2.1: with Tilopay the difference is charged with the card on file, with Stripe the subscription is re-priced for its next invoice, and with PayPal "automatic" its subscription is ended (Tenshi renews by hand). See [3.4](#34-pause-end-and-change-at-the-provider-and-what-the-front-end-receives).

*Which one do I choose?*

| If... | Pick |
|-------|------|
| You do not want to create and keep a PayPal plan for every price | `"manual"` |
| Your customers are used to paying each time (a link, one click) | `"manual"` |
| You want the least friction, and renewals that nobody has to remember | `"automatic"` |
| Your prices change often or you use coupons and credits on renewals | `"manual"` (the amount of each charge is yours, not a plan's) |
| You sell a fixed monthly plan at a fixed price | `"automatic"` |

Both are industry standard (many products make the customer pay each period; many let the provider do it). If you are not sure, start with `"manual"`: it needs nothing at PayPal and you can switch later, for new purchases only.

Sources, read on 2026-12-06: the [PayPal Subscriptions API](https://developer.paypal.com/docs/api/subscriptions/v1/), the [PayPal webhook event names](https://developer.paypal.com/api/rest/webhooks/event-names/) and the Tilopay pages of the [card on file](https://tilopay.com/developers/api/cof/process-tokenize) and of the [recurrent charge](https://tilopay.com/en/developers/api/cof/realizar-cobro).

| File | Look for |
|------|----------|
| `test/unit/TilopayProvider.test.ts` | the tokenize page, the return with and without an amount, approved, declined and lost charges, the renewal charge, the card removal |
| `test/unit/PayPalProvider.test.ts` | `RENEWAL` manual and automatic, the plan id, the events of a subscription |
| `test/e2e/RenewalNotices.e2e.test.ts` | the Tilopay card end to end with a stub (save, first charge, renewal, decline, unknown, removal) and the first charge of PayPal |

### 3.4 Pause, end and change at the provider, and what the front end receives

#### A subscription the provider renews (Stripe, PayPal "automatic")

Until 2.1 a suspended company stopped Tenshi's own jobs, but **the provider kept charging**. Now Tenshi tells the provider (after the commit, never inside the transaction; the optional methods `pauseRecurring`, `resumeRecurring` and `changeRecurringPlan` of the adapter):

| When | Stripe | PayPal | Tilopay (Tenshi charges the card on file) |
|------|--------|--------|-------------------------------------------|
| **Suspend a company** | `pause_collection[behavior]=void`: nothing is charged and no invoice is paid | `POST /v1/billing/subscriptions/{id}/suspend` | nothing to call: Tenshi's own jobs are paused (`paused_at`) |
| **Reactivate** | the pause is removed and the next charge goes to the **new end of the period** that Tenshi calculated (`trial_end` with `proration_behavior=none`) | the subscription is **ended** at PayPal and Tenshi renews by hand (the notice to pay): PayPal's `activate` has no date, so it would charge on its old date, for days that Tenshi gave back | the jobs run again with the new end of the period |
| **Close a company now** | the subscription is canceled at once | canceled at once | the card is removed when the subscription ends |
| **Close, scheduled** | `cancel_at_period_end`: nothing more is charged | canceled at once (it has no end-of-period cancel); the access stays until the period ends | the same as any cancel |
| **Upgrade (paid difference)** | Tenshi charges the difference as a payment, then the Stripe item is **re-priced** in place (`items[0][price]` with `proration_behavior=none`): nothing more is charged now and the next invoice is the new price. The upgrade starts a new period in Tenshi (already charged), so the next charge also moves to **its end** (`trial_end`, as when reactivating): Stripe never charges again for those days | the difference is paid as a payment and the PayPal subscription is **ended** (it would charge the old price); Tenshi renews by hand | the difference is **charged with the card on file** (`chargeRecurring`) with the rules of any charge: with no clear answer the payment is `unknown` and is **never sent twice** |
| **Downgrade (at the period end)** | re-priced the same way when it is scheduled: the next invoice is the lower price. **Undoing** the downgrade re-prices it back | the PayPal subscription is **ended** and Tenshi renews by hand at the lower price | nothing to call: the renewal charges the new price |
| **Another interval** (monthly ↔ yearly) | the Stripe subscription is **ended** and Tenshi renews by hand: Stripe resets the billing date and bills the whole new price at once when the interval changes, even with `proration_behavior=none`, which would charge twice | ended (as any change) | as any change |

- **Why PayPal is ended and not revised.** PayPal's `revise` needs the buyer's approval at a PayPal page. A buyer who never approves keeps the **old** plan, so PayPal would charge the old price: more than the customer chose after a downgrade. It also cannot charge the difference of an upgrade or move a date. Ending it can never charge a wrong amount; the cost is that the customer pays each period with the notice (one click) instead of automatically.
- **Stripe without a Stripe price** for the new Tenshi price (`provider_price_ids.STRIPE` empty), or a subscription whose item cannot be read: it is ended too, for the same reason.
- **When the provider fails** during a change, the change still happens in Tenshi and the provider's subscription is **ended** instead, so it can never charge a price the customer did not choose (the failure goes to the log). Since 2.1 the ending is written with the change and the job asks again until the provider confirms it: [Billing 3.15](billing.md#315-the-money-always-adds-up).

- **A failure at the provider never blocks the company.** Suspending, reactivating and closing finish in Tenshi; the failure goes to the log and the job tries again (`subscriptions.provider_paused_at` says what the provider already did, so a run only does what is missing and a second run does nothing).
- **A provider without `pauseRecurring`** (or any capability) is **ended** and Tenshi renews by hand; when the company has no saved card the notice to pay asks for it.
- **Audit and event**: every call that changes the provider is the event `subscription.provider_changed` (`provider`, `action` = `paused` | `resumed` | `ended`, `providerSubscriptionId`, `nextBillingAt`), audited.
- Migration `ProviderPause` (`subscriptions.provider_paused_at`). See [ADR 0027](../adr/0027-pause-and-end-subscriptions-at-the-provider.md).

*Which one do I choose?*

| If... | Pick |
|-------|------|
| You suspend companies often (chargebacks, abuse) and want the provider to stop at once | Stripe (it pauses and resumes **with a date**) |
| You use PayPal "automatic" and a company is reactivated or changes plan | accept that PayPal is ended and the customer pays the next period by hand; the other choice is charging days the customer did not have, or a price they did not choose |
| Your customers change plan often and you want renewals to stay automatic | Stripe with a Stripe price for every Tenshi price (`provider_price_ids.STRIPE`), and the same interval on both sides of a change |
| You want the least work around suspensions | Tilopay or PayPal `"manual"` (Tenshi charges, so a pause is only Tenshi's own) |

Pausing a subscription at the provider is **standard** (Stripe documents `pause_collection` exactly for this). Moving the next charge with `trial_end` is the way Stripe documents to change the date without a proration; PayPal has no equivalent, which is why it is ended. Changing the price of the item with `proration_behavior=none` is how Stripe documents a change of price with no charge now ([change the price](https://docs.stripe.com/billing/subscriptions/change-price), read on 2026-12-07).

#### The brand and last 4 digits, and the wallet

`GET /me/subscription` shows `subscription.payment_method`: `{ type, brand, last4 }`. Stripe says it in the payment method of the intent or the session (`card.brand`, `card.last4`, asked with `expand`), and in the webhook; PayPal in `payment_source.card` (`brand`, `last_digits`) or, for a subscription, in the subscriber. With the **PayPal wallet** there is no card: `type: "wallet"`, `brand: "paypal"`, `last4: null`. `type` is new and optional (`"card"` when it is missing); `last4` can now be `null`, so a front end must not print `•••• null`: it shows the brand alone for a wallet. Only the brand and the last 4 digits are stored, as before.

#### What the front end receives (public keys and `next_action`)

`GET /plans` has, for each enabled provider, `public_config`: the values the front end needs to open the provider's widget, and only values that the provider documents as public (never a secret; a test fails when a key of the secrets shows up in that answer).

| Provider | `public_config` | `next_action` of each flow |
|----------|-----------------|----------------------------|
| Stripe | `{ publishable_key }` (`PAYMENTS.PROVIDERS.STRIPE.PUBLISHABLE_KEY`) | `embedded`: `client_secret` and `publishable_key` for the Payment Element; `authenticate` (3-D Secure of the direct flow): `client_secret` for `stripe.handleNextAction` and `url` as a fallback; `redirect`: the Checkout `url` |
| PayPal | `{ client_id }` | `redirect`: `url` (the approval page) and also `provider`, `order_id` or `subscription_id`, for the PayPal buttons |
| Tilopay | `null` (its SDK token comes in the payment) | `embedded`: `sdk_token` and `expires_in`; `redirect`: the page `url` (it saves the card; see 3.3) |

When a provider has no public value `public_config` is `null`. The contract (`openapi.json`) says it.

#### What Tenshi checks in PayPal and Tilopay

- **`application_context`** of the creation of a subscription is marked deprecated in the schema of PayPal (read on 2026-12-07, [Subscriptions API schema](https://developer.paypal.com/docs/api/subscriptions/v1/)); the adapter sends `subscriber.payment_source.paypal.experience_context` instead. **The sandbox of 2c must confirm it** (PayPal's page names the field but this has no account behind it).
- **The trial cycle of the PayPal plan must be as long as `trial_days` of the price.** PayPal charges when its own cycle ends, so a plan with another length charges on another date. The adapter reads the plan (`GET /v1/billing/plans/{id}`) when a subscription with a trial is created and answers `400` with the code `plan_trial_mismatch` instead of creating it, and `npm run tenshi config check -- --online` reads every plan of a price with a trial and lists the ones that differ (it needs the keys and the database).
- **Tilopay: a token cannot be checked without charging.** The public OpenAPI of Tilopay (read on 2026-12-07) has `processTokenize`, `processRecurrentPayment`, `consult` and `card-remove`, and none of them reads a token without a charge. So the trial with the card at the start (`PLANS.TRIAL_PAYMENT_METHOD = "start"`) still trusts the return of the browser; `config check` now **warns** when Tilopay is enabled and the mode is `"start"`. Ask Tilopay support: whether a token can be validated without charging, the algorithm of `OrderHash`, what an HTTP `300` means in `processRecurrentPayment` and whether the USD 0.10 validation can be turned off.

#### Trying the payments without keys (the checkout of the fake provider)

The fake provider (`PAYMENTS.PROVIDERS.FAKE.ENABLED`, development and tests only) has its own checkout, served by the same backend, the way Stripe test mode and the PayPal sandbox have theirs. With it you can see the `redirect`, `embedded` and 3-D Secure flows end to end, without an account or a key. Every page says **Test provider: no real money moves** and shows the amount and the reference (no personal data).

| Flow | Page (`CHECKOUT_URL` empty = `COMPANY.BACKEND_HOST` + `/payments/fake/checkout`) | Buttons |
|------|------|---------|
| `redirect` | `GET /payments/fake/checkout?payment=<id>&reference=<ref>` (the `next_action.url`) | Pay and save the card; Pay once, without saving the card; Decline the card; Cancel and go back |
| `embedded` | `GET /payments/fake/checkout/embedded?payment=<id>` (the `iframe_url`) | the same four |
| direct with 3-D Secure (`fake_tok_3ds`) | `GET /payments/fake/checkout/3ds?payment=<id>` (the `next_action.url`) | Approve, Reject |
| `manual` | no page: an admin approves the receipt | |

What each button leaves:

- **Pay and save the card:** the webhook `payment.succeeded` with `payment_method_ref`, `card_brand` and `card_last4`. The payment is paid and the subscription starts **with a saved card** (visa 4242): the renewals charge it by themselves.
- **Pay once:** the same webhook without a method. The subscription starts **without a saved method** and is paid by hand each period: `GET /me/subscription` says `has_saved_payment_method: false` and `renews_automatically: false`, and the web offers "Pay the next period" (`POST /me/subscription/renew`), which opens this same page again.
- **Decline the card** (and **Reject** on the 3-D Secure screen): `payment.failed`, with `card_declined` (`authentication_failed`). No subscription starts.
- **Approve** (3-D Secure): like "Pay and save the card".
- **Cancel and go back:** sends nothing (a real checkout tells nothing either) and goes to `PAYMENTS.CANCEL_URL`; the payment stays `pending` until it expires.

How it works: a button is a `POST /payments/fake/checkout/<id>/<result>` (`pay_save`, `pay_once`, `decline`, `cancel`, `approve`, `fail`). The server builds the event, **signs it with `PAYMENTS.PROVIDERS.FAKE.WEBHOOK_SECRET`** and hands it to the same code as `POST /payments/webhooks/fake` (signature, event stored once, queue, subscription): there is no shortcut, so what you see is what a real webhook does. The event id is one per payment, so a second click is a duplicate and a payment that is no longer waiting is shown as closed (the button answers `409`). After `redirect` and 3-D Secure the browser goes to `PAYMENTS.RETURN_URL?payment=<reference>` (`303`); the `embedded` page shows "Payment sent" and tells the page that framed it with `postMessage({ type: "tenshi:fake-payment", payment, status })`, **only to the origin of `COMPANY.FRONT_END_HOST`**, never to `*`. With a `return_host` that counts, the three go to the domain of the company instead; the page checks that domain again when the button is pressed, so one that stopped working in the meantime goes back to the main domain.

Safety: the pages are public (a browser opens them) but exist only while the fake provider is on (`404` otherwise; the production guard refuses it); the id of a pending payment of the fake provider is the only key; the buttons carry a token of the page (an HMAC of the payment with the webhook secret) and a `POST` without it, or with the token of another payment, is `403`. Only the `embedded` page can be framed, and only by `SERVER.CORS.ALLOWED_ORIGINS` (`frame-ancestors`); the other pages keep the headers of Helmet. They are pages for a browser, not API: they appear in the contract with a `string` answer, like `/docs`.

**Which do I pick?**

| You want... | Use |
|-------------|-----|
| to try your screens, the return page and "Pay the next period" with nothing to set up, or to run the tests in a CI | the **fake provider** and its checkout |
| to see the real page of the provider, its real 3-D Secure challenge, its real webhooks and its fees | the **sandbox** of Stripe, PayPal or Tilopay (below) |
| to be sure the keys, the webhook secret and the public URL of the production server work | the sandbox first, then one small real payment |

#### Testing it against the real providers

The unit tests use fetch doubles. To run a real sandbox of one provider with your own test keys (off by default): [Testing the payment providers against their sandbox](../PAYMENTS-SANDBOX.md) (`npm run test:sandbox -- --provider=stripe`).

Sources, read on 2026-12-07: Stripe [pause payment collection](https://docs.stripe.com/billing/subscriptions/pause-payment), [update a subscription](https://docs.stripe.com/api/subscriptions/update) and [expanding objects](https://docs.stripe.com/api/expanding_objects); PayPal [Subscriptions API](https://developer.paypal.com/docs/api/subscriptions/v1/) (suspend, activate, cancel, revise, plans) and [Orders API](https://developer.paypal.com/docs/api/orders/v2/) (`payment_source`); Tilopay [OpenAPI](https://tilopay.com/developers/openapi.json).

| File | Look for |
|------|----------|
| `test/unit/ProviderRecurring.test.ts` | the Stripe pause and resume, the Stripe re-price (same interval) or end (another interval, no price), the PayPal suspend and end, the card and the wallet, the public values, the trial cycle |
| `test/e2e/ProviderRecurring.e2e.test.ts` | suspend, reactivate and close a company with a subscription the provider renews (doubles), a provider that fails, a provider with no pause |
| `test/e2e/ProviderChange.e2e.test.ts` | the change of plan with Tilopay (saved card, a declined card) and PayPal (upgrade and downgrade), the card of Stripe and the wallet of PayPal in `GET /me/subscription`, and no secret in `GET /plans` |
| `test/e2e/FakeCheckout.e2e.test.ts` | the checkout of the fake provider: the four buttons of `redirect`, "Pay once" then "Pay the next period", 3-D Secure, the token, a payment that is no longer waiting, the provider off, `frame-ancestors` |
| `test/sandbox/Provider.sandbox.test.ts` | the real sandbox of one provider (off by default) |

### 3.5 Per-seat prices at each provider

A price can be per seat: the company buys 5 and pays `amount × 5` ([billing 3.12](billing.md#312-per-seat-billing)). `payments.amount` is always the **total**, and `payments.quantity` says how many seats it paid, or, in a change, the seats the company has after it (`null` when the price is not per seat; migration `PaymentSeats`). The total comes from one function, `periodTotal`, so no adapter multiplies on its own.

| Provider | A purchase or a renewal | What you set at the provider | A change of seats |
|---|---|---|---|
| **Stripe** (its subscription) | The seats go as the `quantity` of the line, and Stripe charges its price × the seats every period | The Stripe price costs **one seat** (per-unit, the normal one) | Tenshi charges the added seats for the time left, then updates only the quantity of the item (`items[0][quantity]`, `proration_behavior=none`): Stripe does not prorate it again, its billing date does not move, and its next renewal charges the new total |
| **PayPal** `"automatic"` | The seats go as the `quantity` of the subscription | The PayPal plan costs **one seat** and is created with `quantity_supported: true` (PayPal's default is `false`). Without it the purchase answers `400` before anything is created, and `npm run tenshi config check -- --online` lists the plan | The PayPal subscription is **ended** and Tenshi renews by hand, as in any change (3.4) |
| **PayPal** `"manual"`, **manual or transfer**, **fake** | One payment for the total | Nothing | One payment for the added seats |
| **Tilopay** | Tenshi charges the total to the card on file (its API takes the amount, it has no field for a quantity) | Nothing | The added seats are charged to the card on file |

**Charges of a few cents.** Adding a seat on the last day costs a few cents, and a provider refuses them: Stripe publishes a [minimum per currency](https://docs.stripe.com/currencies#minimum-and-maximum-charge-amounts) (0.50 USD, 10 MXN, 2.50 DKK...). Below `PLANS.MIN_PRORATED_CHARGE` ([CONFIGURATION](../CONFIGURATION.md)) Tenshi charges nothing and the change applies at once. The built-in amounts are the ones of Stripe where they are higher than 0.50; raise them when your provider asks for more.

**With a coupon, a credit or a prorated change the provider opens no subscription.** A subscription of Stripe or PayPal always charges the price of **its** plan, so it is only opened when the charge is exactly the full total. Otherwise the customer pays once what the quote said, and Tenshi renews. Before 2.1 a purchase with a coupon opened the subscription anyway, so the provider charged more than the quote said, or the payment ended as `amount_mismatch`. The same rule covers what happens **later**: a coupon redeemed while the provider holds the subscription (also in a free trial), or a credit, ends the subscription at the provider, and a free trial that starts with a coupon is not given to it ([billing 3](billing.md)). The cost of the rule: that customer pays the next periods with the notice (one click) instead of automatically.

*Which one do I choose?*

| If... | Pick |
|-------|------|
| Your teams change size often and you want automatic renewals | Stripe (it changes the quantity in place) or Tilopay (Tenshi charges the total that applies) |
| You already use PayPal `"automatic"` | Keep it for teams that rarely change; if they change often, `"manual"` avoids a subscription that ends at the first change |

Sending the number of seats as the quantity of the subscription is the **standard** way: Stripe documents it for [per-seat licenses](https://docs.stripe.com/billing/subscriptions/quantities) and PayPal as the [quantity of a subscription](https://developer.paypal.com/docs/subscriptions/customize/change-quantity/). Sources, read on 2026-12-09: those two, Stripe [update a subscription](https://docs.stripe.com/api/subscriptions/update), [billing cycle](https://docs.stripe.com/billing/subscriptions/billing-cycle) and [currencies](https://docs.stripe.com/currencies), the PayPal [Subscriptions API](https://developer.paypal.com/docs/api/subscriptions/v1/) and the Tilopay [recurrent charge](https://tilopay.com/en/developers/api/cof/realizar-cobro).

| File | Look for |
|------|----------|
| `test/unit/ProviderRecurring.test.ts` | the quantity at Stripe and at PayPal, the plan without `quantity_supported`, a change of seats with no second proration |
| `test/e2e/ProviderChange.e2e.test.ts` | PayPal at the full price opens its subscription; with a coupon it is one payment of what was quoted; a free trial with a coupon, and a coupon redeemed later, with Stripe and PayPal |
| `test/e2e/SeatBilling.e2e.test.ts` | more seats on a subscription Stripe renews: only the quantity changes there |

### 3.6 Saved payment methods: principal and backup

The payer (the person in single mode, the owner or whoever has `organization.billing` in a company) keeps their cards in `GET /me/payment_methods`: one **principal**, which pays the renewals, and at most one **backup**, which pays when the principal is declined. It is what Stripe, Shopify or Notion show in "Payment methods", and the rules are the same.

```json
{ "methods": [
    { "id": 14, "provider": "stripe", "type": "card", "brand": "visa", "last4": "4242", "exp_month": 12, "exp_year": 2030, "wallet": null,
      "role": "principal", "expired": false, "expires_soon": false, "created_date": "2026-12-01T15:02:11.000Z" },
    { "id": 15, "provider": "stripe", "type": "wallet", "brand": "mastercard", "last4": "4444", "exp_month": 1, "exp_year": 2027, "wallet": "apple_pay",
      "role": "backup", "expired": false, "expires_soon": true, "created_date": "2026-12-03T09:40:00.000Z" } ],
  "providers": ["stripe"], "renews_automatically": true, "renewal_provider": "stripe" }
```

| Route | What it does |
|---|---|
| `GET /me/payment_methods` | The active methods (principal first, then the backup, then the newest), `providers` (where a card can be added now), `renews_automatically` and `renewal_provider` (who charges the next period; `null` when nothing renews by itself). |
| `POST /me/payment_methods { provider, return_host? }` | Starts adding one. `Idempotency-Key` required. Nothing is saved and nothing is charged until it is confirmed: it answers `{ id, next_action }`. Stripe: `next_action.type` `"embedded"` with the `client_secret` of a SetupIntent and the publishable key (the Payment Element confirms it in the page). Tilopay and the fake provider: `"redirect"` with `url`; the page of the provider sends the person back to the web at `/billing/payment-methods?added={id}` (`PAYMENTS.METHODS_RETURN_URL`, or the origin of `PAYMENTS.RETURN_URL`; the custom domain of the company when the request sends `return_host`, as the checkout). |
| `POST /me/payment_methods/{id}/confirm { return? }` | Asks the provider and saves it: answers the method. It can be called again (it answers the same method). `409` `pending` (the person did not finish) or `setup_failed` (the provider did not save it: the row is gone, start again). `return` carries the query of the return page (Tilopay's `code`/`token`). |
| `PATCH /me/payment_methods/{id} { role }` | `"principal"`, `"backup"` or `null` (a plain saved card). Answers `{ methods, ... }`. |
| `DELETE /me/payment_methods/{id}` | Removes it here and at the provider. Answers `200` with the list (the envelope of every Tenshi answer). |

**The rules.**

- A card is only added through the provider (its page or its Element): no card number ever reaches Tenshi. Cards cannot be edited: to change the expiry, add the new card and remove the old one, as Stripe asks.
- **The same card twice is one method.** When the provider answers a card the payer already has (the same id at the provider), the new row closes and `confirm` answers the saved method: its `id` is not the one confirmed, and the web says "That card was already saved".
- **What the screen shows of a card:** the brand, the last 4 digits, the expiry and the wallet, as the provider tells them. The token (the id of the card at the provider) never leaves the backend: no payer needs it, and no large SaaS shows it. A method kept with its id only (the card of a checkout before 2.1) is read once at its provider when it is listed (`describeSavedMethod`: Stripe `GET /v1/payment_methods/{id}`), and its card is kept; a provider that cannot read it leaves it as it is, and the web calls it "Saved card".
- **The fake provider** sends the person back with one of five Stripe test cards, in turn by the id of the new method (Visa 4242, Mastercard 4444, American Express 0005, Google Pay Visa 1881, Apple Pay Mastercard 3222): a demo shows another card each time, and the sixth one is the first again (already saved). Each card is its own ref (`fake_tok_success.<brand>.<last 4>[.<wallet>]`; the Visa 4242 keeps `fake_tok_success`), and renewals charge it.
- The first method is the principal. A card saved by a checkout (Tilopay, the fake provider) becomes the principal too. With **Stripe**, the card a Checkout leaves to the subscription it opens (its `default_payment_method`), and the card a renewal is charged to, are saved methods too: the principal only when the owner has none, and never twice (the id of the card at Stripe is the key).
- Any method can be the principal; the one that was principal becomes a plain saved card. Only a method that is not the principal can be the backup, and there is one backup (choosing another one replaces it).
- The principal cannot be removed while a renewal depends on it (`409` `principal_in_use`: make another one principal first), and the last method cannot be removed while the plan renews by itself (`409` `last_method_in_use`: cancel the renewal or add another one). A backup on the principal answers `409` `is_principal`.
- `expired` and `expires_soon` (30 days or less) are computed from `exp_month`/`exp_year`. `GET /me/subscription` shows the principal in `payment_method` (with `wallet` and `expired`) when it is of the provider of the subscription.
- PayPal and manual payments have no saved methods: they are not in `providers`.

**The company changes hands: the card of who leaves stops paying.** A new owner (`POST /organization_member/{id}/transfer_ownership`), or an agency that hands a workspace over (`POST /organization/clients/{id}/transfer`), changes who pays in the same transaction: a hand-over that is refused changes nothing.

- The cards of who leaves are removed, the one that was being saved too, and their provider forgets them. Who leaves is the old owner; in a workspace, all the people of the agency.
- **The plan goes on until the day it is paid.** Nobody is charged for the next period: the plan waits for the new owner, with the reminders of any plan paid by hand. A renewal Stripe or PayPal made with the account of who left is ended there; if the provider does not answer, the billing job asks again.
- A card the new owner had already saved in the company becomes the principal, and the plan renews with it.
- The card of another person who manages the billing stays, with its role.
- The automatic purchase of AI credits is turned off when it charged that card ([credits](credits.md)).
- **What the new owner does.** With a provider that Tenshi charges (Tilopay), saving their card is enough: the plan renews with it. With Stripe, PayPal or a bank transfer, they pay the next period in the billing page before the last day, and Stripe or PayPal renew it by themselves again. The notice asks for one or the other.
- They read it in `ORGANIZATION_OWNER_NOW`, with the last day and the button to the billing page; the old one, in `ORGANIZATION_OWNER_BEFORE`.

> **Example.** A bakery pays a monthly plan with Ana's card (Tilopay), and the period ends on the 30th. On the 12th Ana hands the company over to Luis. Ana's card is gone that same day. Luis reads "The plan runs until the 30th: add your card so it renews, or pay before that day". He adds his card on the 20th, and the 30th is charged to it.
>
> *Does Ana keep paying on purpose?* She can: if she stays in the company with a role that manages the billing, she adds her card again in Payment methods.

**The renewal falls back to the backup.** When Tenshi charges a renewal (Tilopay, the fake provider) and the principal is declined, it charges the backup **once**, with its own idempotency key. If the backup pays, the period renews, the payment says `paid_with_backup` in its metadata, `payment_method.backup_charged` is published and the payer gets a notice in their language: the principal was declined and the backup paid. If the backup is declined too, the retries go on as always. When **Stripe** renews (its subscription), making a method principal sets it as the `default_payment_method` of the subscription; when Stripe reports `invoice.payment_failed`, Tenshi pays that invoice with the backup once (`POST /v1/invoices/{id}/pay`), and the notice is the same.

**Audit and privacy.** Adding, removing and every change of role are audited (`payment_method.added`, `payment_method.removed`, `payment_method.role_changed`, `payment_method.backup_charged`). The privacy export lists the methods (brand, last 4, expiry, role: never a token), and the erasure removes the methods of a person at the provider and clears them here. The migration `PaymentMethods` creates the table and registers the card of every subscription that has one as its principal (it deletes nothing).

*Which one do I choose?*

| If... | Do |
|-------|------|
| You sell plans that renew by themselves and your customers change cards | Show "Payment methods" and ask for a backup: a declined card no longer stops the plan |
| You only sell one-off packs | Nothing: the history of credits already shows which card paid each one |
| Your provider is PayPal or bank transfer | Nothing: there are no saved cards (`billing.payment_methods` is `false`) |

### 3.7 Apple Pay and Google Pay through Stripe

Apple Pay and Google Pay are **cards** at Stripe: the Payment Element and the Express Checkout Element show them when the browser has them, and the payment arrives like any card with `card.wallet.type`. Tenshi keeps it: `wallet` is `"apple_pay"` or `"google_pay"` in the saved methods and in `GET /me/subscription`, and `type` is `"wallet"`. Nothing else changes: the renewals charge it like a card.

`GET /app/capabilities` says what the web may offer: `billing.wallets` is `["apple_pay", "google_pay"]` while Stripe is on and `PAYMENTS.PROVIDERS.STRIPE.WALLETS` is `true` (the default), `[]` otherwise; `billing.payment_methods` says whether saved methods can be added at all.

**What you set, once.**

1. **In the Stripe dashboard**, Settings, Payment methods: turn on Apple Pay and Google Pay (they are on by default in new accounts).
2. **Register each domain** where the web runs: `npm run tenshi -- payments stripe-domain app.example.com` (it calls `POST /v1/payment_method_domains` and prints the state of each wallet; no database). A custom domain of a company is registered by itself when it is verified and opens the app; if Stripe refuses it, the error log says so and the command does it by hand.
3. **HTTPS.** The wallets only show on a page served over HTTPS (a valid certificate). Apple Pay also asks Safari, or a browser with Apple Pay set up, and a card in the Wallet.

**Testing them on your machine.** `http://localhost` is not enough for Apple Pay. Use a tunnel with HTTPS (for example `ngrok http <port of the web>`), register that host with the command and open it: in **Chrome** with a card saved in Google Pay, the Google Pay button shows with the test keys; in **Safari** on a Mac or iPhone with a card in Wallet, Apple Pay shows (with the test keys Stripe never charges the real card). The fake provider has no wallets.

*Which one do I choose?*

| If... | Pick |
|-------|------|
| Most of your customers pay from the phone | Leave `WALLETS` on and register every domain: one touch instead of typing a card |
| Your web runs on a domain you cannot register at Stripe | Set `PAYMENTS.PROVIDERS.STRIPE.WALLETS` to `false`: the web stops offering them and the card form stays |

Offering the wallets through the Payment Element and registering the domain is the **standard** way of Stripe. Sources, read on 2026-12-12: Stripe [payment method domains](https://docs.stripe.com/payments/payment-methods/pmd-registration), [Apple Pay](https://docs.stripe.com/apple-pay), [Google Pay](https://docs.stripe.com/google-pay), [SetupIntents](https://docs.stripe.com/api/setup_intents) and [pay an invoice](https://docs.stripe.com/api/invoices/pay).

| File | Look for |
|------|----------|
| `test/e2e/PaymentMethods.e2e.test.ts` | add with the fake provider, the first one principal, backup, the `409`s, removing, the renewal paid by the backup and its notice, the credits history with its payment |
| `test/unit/PaymentMethods.test.ts` | `expired` and `expires_soon`, the wallet of a Stripe card, the domain of the command, the return address |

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
| `test/e2e/MoneyAtTheProvider.e2e.test.ts` | 2.1: `the first card is declined and the second one pays in the same Checkout: the payment stays open and Big is delivered`; `the reconciliation finds a closed payment that Stripe charged (its webhook never arrived)`. |
| `test/e2e/MoneyRenewals.e2e.test.ts` | 2.1: `canceling a payment that Stripe had charged a moment before delivers it: nothing is lost`; `Stripe does not answer: the payment is verified (unknown), and the reconciliation says what it was`. |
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
