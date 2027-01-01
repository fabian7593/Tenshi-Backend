# Billing: plans, subscriptions, coupons

> **Modules covered:** `billing`
> **Level:** advanced  ·  **Reading time:** 22 min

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

Billing answers "what did this customer buy, until when, and what may they do with it?". It has **plans** (Free, Pro...), **prices** of each plan, **subscriptions** of customers, **limits** (quotas) such as "100 exports per month" or "10 members", **trials** and **coupons**.

Billing does **not** move money. When a plan must be paid, billing asks the `payments` module ([payments guide](payments.md)), and a successful payment starts the subscription. Plans, prices, limits and coupons are **rows in the database**, so you change them with the admin API, not with a deploy.

## 2. A small, complete example

**The public catalog.** `GET /plans` (API key only, no JWT) shows what can be bought. This is the sample plan Pro of a fresh database in single mode (the list also has `free`; shortened here):

```bash
curl http://localhost:3000/plans -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "plans": [
      {
        "id": 2, "code": "pro", "name": "Pro", "description": "For a growing team, with your brand",
        "price": 700, "price_display": "7.00", "per_seat": false, "currency": "USD", "interval": "month", "trial_days": 0,
        "prices": [
          { "id": 1, "type": "recurring", "amount": 700, "amount_display": "7.00", "per_seat": false, "currency": "USD",
            "interval": "month", "interval_count": 1, "period_count": null, "trial_days": 0, "status": "active" }
        ],
        "features": ["branding"],
        "limits": [{ "metric": "exports_per_month", "limit": 100, "period": "month" }],
        "credits": [],
        "is_default": false
      }
    ],
    "default_plan": "free",
    "payment_providers": [
      { "name": "fake", "flows": ["direct", "redirect", "embedded", "manual"] },
      { "name": "manual", "flows": ["manual"] }
    ]
  },
  "info": "Get Entries Successful"
}
```

| Field | Meaning |
|-------|---------|
| `price` | **Integer in minor units** (cents): `700` is US$7.00. Never a decimal number. `price_display` is only for showing. |
| `per_seat` (of the plan and of each price) | `true`: the amount is of **one person**, and the company pays `amount × seats` ([3.12](#312-per-seat-billing)). `false` in the samples. |
| `prices[].type` | `recurring` (renews), `prepaid` (N periods paid at once) or `lifetime` (one payment). |
| `limits[]` | Quotas. `metric` ends in the period: `exports_per_month`. A metric without a period (`members`, `client_workspaces`) is a count of what exists now (`period: "lifetime"`). |
| `features[]` | Feature flags the plan includes. |
| `default_plan` | The plan of users without subscription. |
| `payment_providers` | The providers that are on, with their flows. |

**The sample plans.** When the table `plans` is empty at the first start, billing writes neutral samples for you to rename or replace
from the admin API (`tenshi/billing/PlanSeeder.ts`):

| Plan | Price | Limits | Features |
|------|-------|--------|----------|
| `free` (the default) | 0 | `exports_per_month` 5; in multi mode `members` 2 | — |
| `pro` | US$7.00 a month | `exports_per_month` 100; in multi mode `members` 10 | `branding` |
| `agency` (only with `TENANCY.SUB_ACCOUNTS`) | US$29.00 a month | `members` 10, `client_workspaces` 3, `exports_per_month` 500 | `branding`, `white_label` |

`exports_per_month` is a sample quota (`POST /examples/quota/export` spends it). In single mode there are no seats, so no plan has
a `members` limit.

**A paid subscription.** The amount is **always** read from the price, never from the request. `Idempotency-Key` is mandatory (explained in the [payments guide](payments.md)).

```bash
curl -X POST http://localhost:3000/me/subscription \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Idempotency-Key: {{unique_key}}" -H "Content-Type: application/json" \
  -d '{ "plan_code": "pro", "provider": "fake", "flow": "direct", "payment_method_token": "fake_tok_success" }'
```

The answer has the payment (`status: succeeded`, `amount: 700`, see the payments guide) and the subscription:

```json
{
  "subscription": {
    "id": 1041,
    "plan_code": "pro",
    "quantity": null,
    "status": "active",
    "current_period_start": "2026-11-30T00:09:36.000Z",
    "current_period_end": "2026-12-30T00:09:36.000Z",
    "cancel_at_period_end": false,
    "canceled_at": null,
    "past_due_since": null,
    "ended_at": null,
    "provider": "fake",
    "has_saved_payment_method": true,
    "created_date": "2026-11-30T00:09:36.000Z"
  }
}
```

(shown without the envelope and without `user_id`). `GET /me/usage` then shows the quota:

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "plan": "pro",
    "seats": null,
    "metrics": [
      { "metric": "exports_per_month", "period": "month", "limit": 100, "used": 0, "remaining": 100,
        "resets_at": "2027-01-01T00:00:00.000Z" }
    ]
  },
  "info": "Get Entry Successful"
}
```

Most metrics are **counters** of what was consumed in the period (`consumeQuota`). Two are a **stock** of the organization,
counted as they are now: `members` (its seats: active members plus pending invitations) and `client_workspaces` (the
workspaces an agency still owns). Their limit is checked where the rows are made, and `GET /me/usage` shows that same count:
the module that owns the rows registers how to count them (`registerLiveUsage` in `tenshi/billing/LiveUsage.ts`). A metric
of your own that is a stock (projects that exist, say) can do the same; without a counter it is read from the consumption
counters. Single mode has no organization, so every metric is a counter there, except a stock a person has too: the
sources of the RAG (`rag.documents`, `rag.storage_mb`) register with `{ everyMode: true }` and count for the person.

**Admin: a plan and a price.** The admin needs the permissions `plan.*` and `plan_price.*` (a customer gets `403`).

```bash
curl -X POST http://localhost:3000/plan/add -H "Authorization: Bearer {{admin_token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "code": "starter", "name": "Starter", "limits": { "exports_per_month": 10 }, "features": ["exports"], "credits": { "ai": 300 } }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 140, "code": "starter", "name": "Starter", "description": null,
    "price": 0, "price_display": "0.00", "per_seat": false, "currency": "USD", "interval": null, "trial_days": 0,
    "prices": [], "features": ["exports"],
    "limits": [{ "metric": "exports_per_month", "limit": 10, "period": "month" }],
    "credits": [{ "type": "ai", "credits": 300, "rollover_max": 0, "overage_max": 0 }],
    "is_default": false, "is_public": true, "status": "active", "sort_order": 0
  },
  "info": "Plan created"
}
```

```bash
curl -X POST http://localhost:3000/plan_price/add ... \
  -d '{ "plan_id": 140, "amount": 1000, "currency": "USD", "interval": "month", "trial_days": 14 }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 232, "plan_id": 140, "type": "recurring", "amount": 1000, "amount_display": "10.00", "per_seat": false, "currency": "USD",
    "interval": "month", "interval_count": 1, "period_count": null, "trial_days": 14,
    "provider_price_ids": {}, "status": "active", "sort_order": 0
  },
  "info": "Price created"
}
```

**A free trial, once per account.** Subscribing to a price with `trial_days` starts a trial and **no payment**:

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "subscription": {
      "id": 1045, "plan_code": "starter", "status": "trialing",
      "current_period_start": "2026-11-30T00:09:38.547Z", "current_period_end": "2026-12-14T00:09:38.547Z",
      "cancel_at_period_end": false, "provider": null, "has_saved_payment_method": false
    },
    "payment": null,
    "next_action": { "type": "none" }
  },
  "info": "The free trial started"
}
```

**Changing plan with proration.** A customer pays US$10 a month; 10 days of 30 are used; they move to the US$30 plan:

```bash
curl -X POST http://localhost:3000/me/subscription/change ... -H "Idempotency-Key: {{unique_key}}" \
  -d '{ "price_id": 233, "provider": "fake", "flow": "direct", "payment_method_token": "fake_tok_success" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "change": {
      "id": 96, "subscription_id": 1047, "from_price_id": 234, "to_price_id": 233, "from_quantity": null, "to_quantity": null,
      "kind": "upgrade", "status": "applied", "effective_at": "2026-11-30T00:09:39.000Z",
      "credit": 666, "charge": 2334, "payment_id": 2858
    },
    "subscription": { "id": 1047, "plan_code": "business", "status": "active", "...": "..." },
    "payment": { "id": 2858, "amount": 2334, "amount_display": "23.34", "status": "succeeded", "purpose": "change", "...": "..." },
    "next_action": { "type": "none" }
  },
  "info": "The plan changed now (with its prorated credit)"
}
```

(`...` marks fields removed for space.) The customer paid `3000 - 666 = 2334`: 666 is the credit for the 20 unused days of the old price: `floor(1000 × 20 / 30) = 666`. Going **down** is different: the change is `kind: "downgrade"`, `status: "scheduled"`, `charge: 0`, and `effective_at` is the end of the current period (`info: "The plan changes at the end of the current period"`).

**Coupons.** The admin creates a coupon limited to **3 redemptions** in total and 1 per customer:

```json
{
  "data": {
    "id": 140, "code": "TENOFF", "name": "Ten off", "discount_type": "percent", "percent_off": 10,
    "amount_off": null, "currency": null, "duration": "once", "duration_periods": null,
    "max_redemptions": 3, "redeemed_count": 0, "max_per_owner": 1, "expires_at": null,
    "applies_to_plans": [], "applies_to_prices": [], "status": "active"
  },
  "info": "Coupon created"
}
```

A new coupon whose `expires_at` has already passed is refused (`400`, `out_of_range` on `expires_at`, with `params.min`, the moment it must come after): nobody could ever redeem it. An edit may still set a past date, to end a coupon now.

A customer redeems it (`POST /me/coupons/redeem`, header `Idempotency-Key`, body `{ "code": "TENOFF" }`):

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 237, "coupon_id": 140, "code": "TENOFF", "name": "Ten off", "discount_type": "percent", "percent_off": 10,
    "amount_off": null, "currency": null, "duration": "once", "uses_left": 1, "status": "active"
  },
  "info": "Coupon redeemed: your next charges are discounted"
}
```

Redeeming it again answers `409`: `"You already redeemed this coupon as many times as it allows"`. The **next charge** of that customer is 10 % off, rounded down: the subscription to Pro costs `630` instead of `700` (`amount_display: "6.30"`), and the coupon then shows `uses_left: 0`.

**Who is the customer?** In `single` mode the owner of a subscription is the **user**. In `multi` mode ([multi-tenant guide](multi-tenant.md)) it is the **organization**: all members share its plan and its quotas, and only a member with the permission `organization.billing` (admin and owner roles) can pay, change or cancel. A plain member who tries to pay gets `403`; a member of the organization sees `"plan": "pro"`; **another** organization still sees the default plan with `"subscription": null`. When a project changes mode, `npm run tenancy:to-multi` and `tenancy:to-single` move the subscription, the counters, the trial and the credit wallet between the user and the organization that user owns (with `to-multi --strategy=per-user` every customer owns an organization of its own, so each customer's records follow it there), and list what is ambiguous instead of guessing ([multi-tenant guide](multi-tenant.md)).

## 3. How it works inside

**The tables** (migrations in `tenshi/migrations/billing/`):

| Table | What it holds |
|-------|---------------|
| `plans`, `plan_prices`, `plan_limits`, `plan_features`, `plan_credits` | The catalog. `plan_credits` is read by the [credits guide](credits.md). |
| `subscriptions` | One current subscription per owner (`current_owner`, `tenant_id`). |
| `usage_counters` | The quota counters per owner, metric and period. |
| `billing_trials` | One row per owner that had a trial (unique `owner_id`). |
| `subscription_changes` | Each change of plan, with its Idempotency-Key (unique). |
| `subscription_periods` | One row per period of a subscription (unique on subscription and start). Written when the period **starts** (3.7), never when it is paid. |
| `subscription_free_charges` | One row per charge of 0 (a coupon of 100 %, or credit that covers everything), unique on its Idempotency-Key. It is what a repeated request answers (3.7). |
| `coupons`, `coupon_redemptions` | The coupons and who redeemed them. |

**The catalog in memory.** `PlanCatalog` reads the five tables into memory, because quotas and feature flags are read on many requests. It reloads only when the version stamp `plans` moves (`PLANS.CACHE_CHECK_SECONDS`, 1 s), the same mechanism as the permissions ([ADR 0015](../adr/0015-cross-process-invalidation-stamps.md)). Every admin change runs in a transaction, moves the stamp and publishes an audited event (`plan.created`, `plan_price.archived`, `coupon.deleted`...).

**Price types** (`tenshi/billing/Periods.ts`): `recurring` has `interval` (day, week, month, year) and `interval_count`; `prepaid` pays `period_count` periods at once, the next period starts by itself and the subscription **expires** at the end (a notice event `subscription.expiring` goes out `PLANS.EXPIRY_NOTICE_DAYS` before); `lifetime` is one payment and never ends, with monthly periods inside (so a credit system can give credits each month). Period ends respect the calendar: a month after Jan 31 is the last day of February, and the zone is `PLANS.TIMEZONE`.

**Several months at once, with a discount.** A price is always the final amount, and a plan may have several. So "15 % off if they pay 6 months" is not a coupon nor a rule: it is one more price. With a month of 10.00, six months with 15 % off are 10.00 × 6 × 0.85 = 51.00:

```bash
curl -X POST http://localhost:3000/plan_price/add ... \
  -d '{ "plan_id": 140, "amount": 5100, "currency": "USD", "interval": "month", "interval_count": 6 }'
```

- A year is `"interval": "year"`. What the customer sees is what is charged, and it renews at that same price every 6 months, or every year.
- The web of Tenshi does the sum: in the editor of a plan you type the percent of 6 and of 12 months, and it makes those prices out of the monthly one. The page of prices shows the saving by itself, against the monthly price of the same plan ("Save 20 %, 8.00 a month").
- To change the discount, archive that price and make another one (see below). Who already pays it keeps it.
- **With credits in the plan, the discount has a limit.** The credits are given every month, also when the year is paid at once, so each month must pay its own AI. A plan or a price that would sell it at a loss answers `400` with `data.reason: "ai_at_a_loss"` and nothing is saved ([AI credits, "Never at a loss"](credits.md)).

| Which one do I choose? | Choose | Example |
|---|---|---|
| Who pays more months pays less, always and for everybody | A price of 6 or 12 months | "Save 20 % by the year" |
| A campaign, with a date or a number of uses | A coupon: a code the customer writes | "BLACK50", until Sunday, 100 uses |
| A special deal for one customer | A coupon of one use | 30 % off for the first client of an agency |

**A used price is never edited.** If a subscription or a payment points to a price, `PUT /plan_price/edit` answers `409` and tells you to **archive** it (`POST /plan_price/archive?id=`) and create a new one beside it. A plan in use cannot be deleted either. Old customers keep what they bought.

**Buying** (`POST /me/subscription`): the controller reads the owner (user, or organization in multi; with `organization.billing`), picks the price (`price_id`, or the plan's default price), applies the coupon if there is one, and calls `PaymentService.startPayment` with the owner's Idempotency-Key. If the final charge is **0** (a 100 % coupon, or credit left over), the plan starts without a payment (`SUBSCRIPTION_STARTED_FREE`). Otherwise the subscription starts **when the payment succeeds** (even later, by webhook).

**Trial once per owner.** The row of `billing_trials` has a unique `owner_id`, so the second request of the same owner cannot create another, even with 10 requests at once (the database decides). Canceling and subscribing again is a paid subscription. In `multi` the trial belongs to the organization. Whether the card is asked at the start or at the end of the trial is a setting: see [section 3.2](#32-the-trial-the-card-at-the-start-or-at-the-end).

**Change of plan** (`PlanChangeService`, rules in `Proration.ts`, integers and `BigInt`, never floating point):
1. Only between `recurring` prices of the **same currency**.
2. It is an **upgrade** if the new price costs more *per unit of time* (compared by cross-multiplying, no division).
3. Upgrade: applies now and the period starts again; `credit` is the unused part of **what was really paid** for the period (paid in full: `floor(old price × unused time / period)`; with a coupon, a refund or a credit: [3.15](#315-the-money-always-adds-up)); `charge = new price − credit`. If the credit is bigger than the price, the rest is credit of the owner for the next charges. One exception: **more seats on the same price** do not start a period, they pay only the added seats for the time left ([3.12](#312-per-seat-billing)). A prorated charge below `PLANS.MIN_PRORATED_CHARGE` (0.50 USD by default) is not charged and the change applies.
4. Downgrade: scheduled at the end of the period (`PLANS.DOWNGRADE_AT_PERIOD_END`, true); the renewal charges the new price.
5. In a free trial it changes without money.
6. One change per request: a row in `subscription_changes` with the unique key `<owner>:<Idempotency-Key>`, the subscription locked (`FOR UPDATE`) and the key checked again under the lock. Ten identical requests make 1 change and 1 payment.

**Coupons** (`CouponService`): redeeming locks the coupon row (`SELECT ... FOR UPDATE`) and checks the total limit and the per-owner limit **inside the same lock**, so the quota is exact under concurrency. A coupon lowers the **next** charge (signup or renewal); the use is counted when the payment succeeds. So a payment that fails leaves the coupon to the owner: typed again when it pays again, it is that same coupon (the quote and the purchase have it, and it is counted once), not "already redeemed". A coupon does not discount a prorated charge of a plan change (kept simple on purpose). On a price per seat it is taken off the total once, never once per seat.

**A coupon and a provider that renews by itself** (Stripe, PayPal "automatic"). That provider charges **its** price in full and does not know the coupon, so it only holds a subscription whose next charge is the full price. With a coupon **Tenshi renews instead**, for the discounted amount: a purchase with a coupon is one payment; a coupon redeemed later (`POST /me/coupons/redeem`) ends the subscription at the provider, charges nothing and keeps the dates. From then on `renews_automatically` is `false`, `next_charge` says the discounted total and the owner gets the notice to pay. Nobody is charged more than what the screen said; the cost is that the owner pays each renewal by hand. If the provider does not answer at that moment, Tenshi renews all the same and the job asks it again until it ends its own ([3.15](#315-the-money-always-adds-up)); a charge it makes meanwhile is credit of the owner.

**Maintenance.** The job `tenshi:subscriptions` runs every `PLANS.MAINTENANCE_INTERVAL_MINUTES` (60 by default, live): it asks the providers to end what must not charge any more, releases the changes whose payment closed, renews with a saved payment method (a queue job), sets `past_due` when the charge fails (a subscription the provider renews waits for the provider: [3.15](#315-the-money-always-adds-up)), expires after `PLANS.GRACE_DAYS` (3), cancels those marked `cancel_at_period_end`, rolls prepaid and lifetime periods, applies scheduled downgrades, and starts the periods paid ahead when their date comes (3.7). Each subscription runs inside `runWithTenant` of its organization.

**The event `billing.period_started`** goes out **once** per period (unique row in `subscription_periods`), with `periodId`, plan, price, owner and organization. A listener, such as the AI credits module, uses `periodId` as its idempotency key.

**Quotas.** A route protected with `requireQuota("exports_per_month", 1)` consumes the quota with one atomic `UPDATE` whose condition contains the limit, so 30 parallel requests never pass it. The answer has the headers `X-Quota-Limit`, `X-Quota-Remaining` and `X-Quota-Reset`. Over the limit it answers `402` ("upgrade your plan") when a better plan exists, or `429` when not (with `Retry-After`). Both carry `data: { reason: "quota_exceeded", metric, limit, resets_at }` (`resets_at` is an ISO date, `null` when the quota never resets).

**The rows of a table.** The generator writes this limit for you with `--plan-limit` ([how many a plan allows](../core/modules-and-generator.md#how-many-a-plan-allows)). It is one line in each route, and you can write it in a route of yours:

```ts
const requestHandler = new RequestHandlerBuilder(res, req)
    .setMethod("addOrder")
    .isValidateRole("ORDER")
    .spendQuota("orders_per_month")   // one for each row that is saved, in /add and in /add_multiple
    .build();
// .returnQuota("brands") in the routes that delete: only for a limit without a period
```

It is checked after the permission, so a call that is refused spends nothing, and what was not saved is given back before the answer. The refusal of a list has two more numbers: `requested` and `remaining`.

| Which one do I choose? | Use | Example |
|---|---|---|
| Each row that is saved counts | `spendQuota` in the builder (the generator writes it) | Orders, brands, projects |
| Each call counts, whatever it does | `requireQuota` before the handler | An export, a report |
| Your own code creates the rows, outside those routes (a job, an import) | `consumeQuota` before, `releaseQuota` if it fails | Orders that arrive from another system |

A limit added to a table that already has rows starts from zero: the old rows are not counted.

**Refused calls (402 and 429): the stable reason.**

A client decides what to show by `data.reason`, never by the text of `info`: the text is for humans and can change or be translated, a stable code does not (it is the industry standard for API errors). Every `402` and every `429` of a quota or a rate limit has one. `data` never carries a value of a row, a key or a message of the AI provider.

| Status | `data.reason` | Extra `data` | What the client shows |
|---|---|---|---|
| 402 | `insufficient_credits` | none (a run: the balance too) | Buy credits |
| 400 | `ai_at_a_loss` | none (`info` has the figures) | To who edits the plans: raise the price, or give fewer credits (see [credits](credits.md)) |
| 402 | `credit_cap` | `cap` (`wallet` or `person`), `source`, `limit`, `used`, `resets_at` | Wait until `resets_at`, or ask who manages the billing to raise the cap (see [credits](credits.md)) |
| 402 | `quota_exceeded` | `metric`, `limit`, `resets_at` | Change plan (a better plan allows more) |
| 429 | `quota_exceeded` | `metric`, `limit`, `resets_at`; header `Retry-After` | Wait until `resets_at` (no plan allows more) |
| 402 | `seats_limit`, `client_workspaces_limit` | `metric`, `limit`, `used`, `plan`... and `per_seat` in `seats_limit` | Change plan; with `per_seat: true`, buy more seats (`POST /me/subscription/seats`, [3.12](#312-per-seat-billing)) |
| 402 | `rag_limit` | `metric` (`rag.documents` or `rag.storage_mb`), `limit`, `used`, `plan`, `upgrade_available` | Delete a source, or change plan (see [embeddings-and-rag](embeddings-and-rag.md)) |
| 402 | `feature_not_in_plan` | `feature`, `plan`, `upgrade_available` | Change plan |
| 429 | `rate_limited` | header `Retry-After` | Wait a moment (too many requests) |
| 429 | `provider_rate_limited` | none | Try again later (the AI provider is limiting; it is not the quota of the person) |
| 429 | `account_locked` | header `Retry-After` | Wait (see [auth](auth.md)) |

The other answers of an AI call that fails (`limit`, `structured_output`, `unavailable`, `timeout`, `config`...) carry `data: { reason: <the code of the error> }` with no provider detail.

**Routes.**

| Route | Who |
|-------|-----|
| `GET /plans` | API key only |
| `GET /me/subscription`, `GET /me/usage`, `GET /me/coupons` | any user (in multi, of the organization) |
| `GET /me/subscription/quote`, `GET /me/coupons/quote`, `GET` and `PUT /me/billing_details` | any user; in multi `organization.billing` |
| `POST /me/subscription`, `/me/subscription/cancel`, `/me/subscription/change`, `/me/coupons/redeem` | any user; in multi `organization.billing` |
| `POST /me/subscription/seats`, `GET /me/subscription/seats/quote` (only in multi) | `organization.billing` |
| `/plan/*`, `/plan_price/*`, `/coupon/*` | admin permissions `plan.*`, `plan_price.*`, `coupon.*` |
| `GET/POST/PUT /subscriptions` | admin permission `subscription.*` (assign a plan by hand) |

**Config** (`PLANS`, all live): `GRACE_DAYS` 3, `CACHE_CHECK_SECONDS` 1, `DOWNGRADE_AT_PERIOD_END` true, `EXPIRY_NOTICE_DAYS` 7, `AUTO_RENEWAL_NOTICE_DAYS` 15, `TIMEZONE` `UTC`. See [the configuration reference](../CONFIGURATION.md). **Coming from an older 2.0 build:** `PLANS.CATALOG` and `PLANS.DEFAULT_PLAN` moved to the database; the first start imports the old catalog once and warns until you remove the keys ([UPGRADING](../UPGRADING.md)).


### 3.1 Resume, quote a change, and what happens when a charge fails

- **Resume** (`POST /me/subscription/resume`; in multi-tenant mode it needs `organization.billing`). It undoes the cancel at the end of the period while the period has not ended; nothing is charged. `409` with `reason` `nothing_to_resume` (no current subscription, or its period is over) or `closing_scheduled` (the organization is set to close: undo that first). A subscription that was not set to end answers `200` with `resumed: false`, so a retry after a timeout is safe. The event `subscription.resumed` is audited.
- **Quote a purchase** (`GET /me/subscription/quote?plan_code=&price_id=&quantity=&coupon_code=`). What `POST /me/subscription` would charge now, for someone who does not have the plan yet: see [3.15](#315-the-money-always-adds-up).
- **Quote a change** (`GET /me/subscription/change/quote?price_id=`). It writes nothing: no change, no payment, no subscription. It answers `kind`, `applies` (`now` or `period_end`), `in_trial`, the two prices, `credit`, `charge_now`, `leftover_credit`, the `*_display` texts, the dates of the new period and `added_seats_until` (only for more seats on the same price, 3.12). It runs the same function as the real change (`tenshi/billing/ChangeDecision.ts`, on top of `Proration.ts`), and a test checks that `charge_now` and `credit` equal what `POST /me/subscription/change` charges.
- **Clear dates in `GET /me/subscription`:** `trial_ends_at` (a free trial), `past_due_since` (when the renewal charge first failed), `next_retry_at` (when it is tried again; `null` when no retry is left or Tenshi cannot charge it by itself: no saved method, or the provider renews it) and `grace_ends_at` (`past_due_since` + `PLANS.GRACE_DAYS`: the plan keeps working until then, then it expires), plus `renewal_attempts`. All of them are computed from stored dates.
- **Retries of a failed charge.** Before, a failed renewal went to `past_due` and was never tried again. Now `PLANS.RETRY_DAYS` (default `[1, 2]`) lists the days after `past_due_since` on which the saved method is charged again; only days before `PLANS.GRACE_DAYS` count and `[]` turns the retries off. Retry number *i* is due when `past_due_since <= now - RETRY_DAYS[i]`; the job **claims** it with `UPDATE ... SET renewal_attempts = i + 1 WHERE renewal_attempts = i` (one process wins) and queues the charge with its own job key and payment key (`...:r<i+1>`). A job that runs late, or twice, makes the retry once. If a retry works the subscription renews and the late state is cleared.
- **Notices** (module notification, in the language of each person, in the app and by email): the **free trial ends** (`subscription.trial_ending`, once, `PLANS.TRIAL_NOTICE_DAYS` before, default 3, `0` = off) and a **charge failed** (`subscription.renewal_failed`, after the first failure and after each failed retry; the text says the date of the next retry, or that there is none, and until when the plan works). In single mode the user gets them; in multi-tenant mode the owners and admins of the organization.
- **How often the job runs.** `tenshi:subscriptions` follows `PLANS.MAINTENANCE_INTERVAL_MINUTES` (default **60**, like the hourly billing of Stripe). It changes **without a restart**: the hot reload publishes `config.changed` and the scheduler replaces the task (a function as the cron of a job, see [Queue and jobs](queue-and-jobs.md#31-a-pace-that-is-a-setting)). Everything the job does is **by due date and claimed once** (renewals: `current_period_end <= now`; retries and the end of the grace days: `past_due_since`; cancel at the end of the period and scheduled downgrades: the stored state; prepaid and lifetime periods catch up in a loop; the notices are marked with an `UPDATE`), never "it ran X minutes ago". A longer interval only delays what is due, up to the interval; nothing is skipped nor repeated, and the subscription keeps working meanwhile. The scheduled closing of an organization (`tenshi:organization-closings`) is a separate job, also by date.
- **Typed answers.** `/plans`, `/me/subscription`, `/me/usage`, subscribe, change, quote, cancel, resume, `/plan`, `/plan_price` and `/subscriptions` have schemas in `openapi.json` (`tenshi/builtin/billing/BillingSchemas.ts`). `GET /plan/get_all` and `GET /plan/get` add `active_subscribers` and `trial_subscribers`.
- **Billing pauses while a company is suspended** (the platform console, see [Multi-tenant](multi-tenant.md), section 3.5). The current subscription is marked paused (`subscriptions.paused_at`) and every job of billing skips it: no renewal, no retry of a failed charge, no dunning email, no expiry. When the company is reactivated the period end moves forward by the time spent suspended, so the paid days left at the suspension are still there: paid until 2026-12-31, suspended on 12-10 and reactivated on 12-15 is paid until 2027-01-05. A `past_due` subscription stays `past_due` and its dunning clock goes on from where it stopped. A period that had already ended stays ended (its renewal was in the air). The credits are kept. Without the module billing there is nothing to pause. A subscription managed by an external provider (Stripe) is not paused at the provider: Tenshi does not call it, and the provider keeps charging.

| File | Look for |
|------|----------|
| `test/integration/BillingRetries.test.ts` | the retry on day 1 and day 2 (once, even when the job is late or runs twice), the dates of the answer, no retry without a saved method, the trial notice once |
| `test/e2e/SubscriptionResumeQuote.e2e.test.ts`, `test/e2e/BillingPlans.e2e.test.ts` | resume; the quote equals the charge of the real change |
| `test/unit/ChangeDecision.test.ts`, `test/unit/RetrySchedule.test.ts`, `test/unit/JobInterval.test.ts` | the pure rules |
| `test/e2e/ContractResponsesBilling.e2e.test.ts` | real answers against the schemas |

### 3.2 The trial: the card at the start or at the end

**The trial with the card at the start or at the end** (`PLANS.TRIAL_PAYMENT_METHOD`, live; `GET /app/capabilities` shows it as `billing.trial_payment_method` so the web knows which screen to draw). The mode is stored on the trial (`billing_trials.card_mode`), so changing the setting later never changes a trial that already started.

- **`"end"` (the default).** `POST /me/subscription` on a plan with a trial starts the trial at once, with no payment method: the answer has `payment: null` and a `trialing` subscription. Before the trial ends the owner adds a payment method (the usual purchase routes). The notice `subscription.trial_ending` says "add a payment method before *date*". **If the trial ends and there is no payment method,** nothing is charged and nothing is lost: the subscription becomes `past_due`, keeps working for `PLANS.GRACE_DAYS`, the owner gets the failed-charge notice, and it expires after the grace days if nothing is fixed. Nothing is charged and no data is deleted.
- **`"start"`.** The same request answers a payment of purpose `trial_setup` with amount `0` and a `next_action`: the web follows it (the provider's checkout or the direct token) to **save a payment method without charging anything**. The subscription becomes `trialing` **only when the method is saved** (until then `subscription` is `null` and the owner has no trial). At the end of the trial the job charges the saved method: a refusal gives `past_due`, with the retries of `PLANS.RETRY_DAYS`. **Canceling during the trial charges nothing** and the access stays until the trial ends; Tenshi also asks the provider to stop the charges it would make (see [Payments](payments.md), "The trial setup", for how Stripe and PayPal do it). A canceled trial gets no end-of-trial notice; a resume before the end brings it back. The notice says "we will charge *amount* on *date* to the card ending *4242*". A provider that cannot save a method (`manual`) answers `400` and says to use another provider or `"end"`; Stripe needs `PROVIDER_PRICE_IDS.STRIPE` on the price, PayPal needs `RENEWAL: "automatic"` and a billing plan with a trial cycle in `PROVIDER_PRICE_IDS.PAYPAL` (with `"manual"` PayPal would hold the card with a subscription that charges by itself, so it answers `400` like `manual`), and Tilopay saves the card on its own page and Tenshi charges it when the trial ends (see [Payments](payments.md#tilopay-the-card-on-file)). **With a coupon and a provider that renews by itself** (Stripe, PayPal "automatic") the trial starts at once with no payment method, as in `"end"`: the answer has `payment: null`. The provider would charge the full price when the trial ends; this way the owner pays the discounted one.
- **Both modes** respect `PLANS.TRIAL_PER_OWNER_ACCOUNT` (one trial per owner account, decided by a unique index) and an Idempotency-Key that is repeated returns the same payment, never a second trial.

*Which one do I pick?*

| If... | Pick |
|-------|------|
| You want the most sign-ups and a visitor to try the product without a card | `"end"` |
| Your users are small businesses or students and a card at the door scares them away | `"end"` |
| You want the people who stay to pay by themselves, with no step in the middle | `"start"` |
| Your product costs you real money during the trial (AI calls, SMS) and you cannot afford people who never pay | `"start"` |
| You sell through a provider that cannot save a method (manual transfer) | `"end"` |
| Your prices are low and people decide alone (a personal tool, a small monthly plan) | `"end"` |
| You sell to companies (B2B) or your prices are high, and you want fewer but more serious trials | `"start"` |

Both are industry standard: many SaaS products start the trial without a card, and many B2B products ask for it at the start; neither is a workaround. The usual numbers: asking for the card at the start gives **fewer** trials but a **much higher share** of trials that become paid; not asking gives more trials and fewer payers, and needs the notice and the grace days to do their job. If you do not know yet, start with `"end"` and look at how many trials become paid before you change.

**Quote a coupon** (`GET /me/coupons/quote?code=&price_id=` or `?code=&pack_id=`). It says what a coupon would do to the first charge of a plan price or of a pack of AI credits: `price`, `discount_amount`, `total`, `currency` and the discount (`type`, `percent_off` or `amount_off`, `duration`, how many `charges` it lasts). It writes nothing: `redeemed_count` does not change and the owner does not "have" the coupon afterwards (redeem it with `POST /me/coupons/redeem`). A coupon that cannot be used answers with `data.reason`: `not_found` (`404`, also a deleted coupon), `not_redeemable` (archived or expired), `limit_reached` (no places, or the owner used it as many times as allowed) and `not_applicable` (it is for other plans or prices, an amount in another currency, a pack when the coupon is limited to plans, or a discount that would leave nothing to charge on a pack), all `409`. A coupon that is not limited to plans or prices **does** discount a pack of credits, and the purchase charges exactly what the quote said. Once it is redeemed, its only use is taken and this route answers `limit_reached`: the total of the pack is then in `GET /me/credits/packs/:id/quote`. `GET /me/coupons` says what each redeemed coupon is for in `limited_to_plans`: the codes of its plans, or `null` for every plan and the packs. The route has its own limit per user (30 per minute, shared with redeem) and in multi-tenant mode it needs `organization.billing`.

**Billing details** (`GET` and `PUT /me/billing_details`): the legal name, tax id, address (two lines, city, state, postal code, country in ISO 3166-1) and email that the receipts show as the buyer. They belong to the owner (the organization in multi-tenant mode, so it needs `organization.billing`). `PUT` is a partial update: a missing field keeps its value and `""` or `null` clears it; a bad field answers `400` with `data.errors`. Every change is audited as `billing_details.updated` with the **names** of the fields, never their values, and the privacy export and erase include them ([Privacy](privacy.md)). A receipt that was issued keeps the details it had; only the next ones use the new details.

The receipts of each payment are in the [payments guide](payments.md#32-receipts-and-the-trial-setup).

| File | Look for |
|------|----------|
| `test/e2e/TrialCardMode.e2e.test.ts` | both modes end to end with the fake provider: the method saved without charge, the charge at the end, `past_due` on a refusal, no charge on cancel, the one trial per owner account, the retry with the same key |
| `test/e2e/CouponQuote.e2e.test.ts` | every `reason`, `redeemed_count` unchanged, the pack with and without a redeemed coupon, the rate limit |
| `test/e2e/BillingDetailsMulti.e2e.test.ts` | the details, the receipts and the quote of an organization; the member without `organization.billing` gets `403`; another organization never sees them |
| `test/e2e/Receipts.e2e.test.ts` | the billing details (partial update, audit without values) and the receipts |

### 3.3 The renewals: who charges, and how the owner knows

**Two ways to renew, and the owner always knows which.** A recurring plan renews in one of two ways, and `GET /me/subscription` says which: `renews_automatically`.

| | Renews by itself (`renews_automatically: true`) | Paid by hand (`renews_automatically: false`) |
|---|---|---|
| Who charges | the provider (a Stripe or PayPal subscription) or Tenshi (a saved method: `stripe`, `tilopay`, `fake`) | the customer, each period |
| Providers | Stripe, PayPal with `RENEWAL: "automatic"`, Tilopay with its card on file | PayPal with `RENEWAL: "manual"` (default), `manual` transfers |
| Before the end | a period of 6 months or more: a notice `PLANS.AUTO_RENEWAL_NOTICE_DAYS` days before (default 15). A shorter one: nothing to say (the trial notice still applies) | a notice at `PLANS.RENEWAL_NOTICE_DAYS` days (default 7) and a reminder on the last day |
| If it is not paid | the charge is retried on `PLANS.RETRY_DAYS`, then `past_due` | `past_due` at once, the "pay to keep" notice |
| Then | after `PLANS.GRACE_DAYS` it expires | after `PLANS.GRACE_DAYS` it expires |

**The notice to pay each period** (`PLANS.RENEWAL_NOTICE_DAYS`, live, `0` = off). The job of the subscriptions finds the active subscriptions of a recurring paid price that nobody charges by themselves and publishes the event `subscription.renewal_due` (the notification module turns it into a notice and an email with a "Pay now" button that leads to `EMAIL.LINKS.BILLING`). It goes **once** when the end is `PLANS.RENEWAL_NOTICE_DAYS` days away and **once more** on the last day (the final 24 hours); each is claimed once per period end (`renewal_notified_for`, `renewal_reminded_for`), so two runs of the job, or a job that was down for a day, never send it twice, and a renewal (a new end) starts again. A job that runs late (the last day already) sends only the reminder. A subscription that is set to end at the period end gets no notice. The amount is the next price minus the coupon and the credit of the owner. When that is 0 the notice asks for nothing: it says that the plan renews by itself and that there is nothing to pay, without a button (see [3.15](#315-the-money-always-adds-up)). `GET /me/subscription` shows when the notice goes as `renewal_notice_at` (`null` when it renews by itself, ends at the period, or the notice is off).

*Example, with the defaults.* A plan paid by hand ends on **June 30**. On **June 23** the owner gets "Pay your pro plan before June 30" and, if there is no payment, once the end is less than 24 hours away (during **June 29**) "Last day to pay your plan". If nobody pays, the period ends and the subscription becomes `past_due` with the notice "Your period ended: pay to keep pro" (it says the plan keeps working until **July 3**, the end of the grace days); the owner can still pay until then, and on **July 3** it expires. A card that Tenshi or the provider charges has none of this: it is charged on **June 30**, a refusal gives `past_due`, and the retries of `PLANS.RETRY_DAYS` run on July 1 and July 2 (the retries of a subscription the provider renews are the ones of the provider).

**Pay before the end** (`POST /me/subscription/renew`, header `Idempotency-Key`, the same body as a purchase without the plan: `provider`, `flow`, `payment_method_token`, `manual_method`, `coupon_code`). It pays one more period of the **current** subscription (the web sends no plan or price) for what the notice said and `subscription.next_charge` shows (3.7), and adds it **from the current end, never from now**, so paying on June 23 for a plan that ends on June 30 makes the next period run from June 30 to July 30 and loses nothing. It also works while the subscription is `past_due` (the grace days): it becomes `active` again. Answers: `404` without a subscription and `400` when the provider already renews it by itself (a provider subscription that is not set to cancel). Paying with a method that Tenshi can charge saves it, and from then on the plan renews by itself.

**Cancel and resume reach the provider for every provider-renewed subscription**, not only for a trial. Before 2.1 canceling an active Stripe subscription left Stripe charging; now:

- *Stripe*: cancel asks Stripe to cancel **at the period end** (the access stays), resume undoes it, and when the period ends the subscription ends here and is ended at Stripe too (in case its cancel did not arrive).
- *PayPal (automatic)*: PayPal can only cancel **at once**; the access stays until the period ends and Tenshi forgets the link. PayPal cannot undo that: **resume** keeps the plan, and from then on the plan is paid by hand (the notice to pay applies).
- A provider that does not answer a resume changes nothing here and the answer is `502`; it is tried again. One that answers that it cannot go on leaves the renewal to Tenshi, and one that is down never blocks a cancel ([3.15](#315-the-money-always-adds-up)).

**The first charge of a PayPal subscription is not a renewal.** A PayPal subscription with no trial charges right when the customer approves it, and PayPal tells us with the same event it uses for every renewal. That charge is what opened the period, so it renews nothing: while an active subscription is in the first half of its period, an event the adapter marks as possibly opening is ignored (Stripe and the fake provider mark nothing, so they behave as before).

**Seeing it in the answers.** `GET /plans` lists, for each payment provider, `renews_automatically` (a recurring plan bought with it renews by itself) and `saves_card_for_trial` (it can hold the card of a free trial) so the web can say it before the checkout. `GET /app/capabilities` adds `billing.renewal_notice_days` and `billing.paypal_renewal`.

*Which one do I choose with PayPal?*

| If... | Pick |
|-------|------|
| You want the customer to decide each period and you do not want to depend on PayPal plans | `"manual"` |
| You do not want to keep a card nor a billing plan per price at PayPal | `"manual"` |
| You sell where people prefer to pay each time (a notice and one click) | `"manual"` |
| You want the least friction and the most renewals, and a monthly plan the customer forgets about | `"automatic"` |
| You can create one PayPal plan per price (`PROVIDER_PRICE_IDS.PAYPAL`) | `"automatic"` |

Both are industry standard. With `"manual"` some customers forget to pay and leave (that is why the notice and the grace days exist); with `"automatic"` PayPal does the charging and you need a PayPal plan per price. Changing the setting only changes the purchases made afterwards.

| File | Look for |
|------|----------|
| `test/e2e/RenewalNotices.e2e.test.ts` | the notice and the reminder once each, paying early from the end, `past_due` with the "pay to keep" text, cancel and resume with Stripe and PayPal, the first charge of PayPal, the card of Tilopay (save, charge, renew, decline, remove) |
| `test/unit/TilopayProvider.test.ts`, `test/unit/PayPalProvider.test.ts` | the requests of the card on file and of `RENEWAL`, against a fetch double |

### 3.4 A downgrade that waits, the card on file and why the owner cancels

Four things the web needs to show the subscription page, plus the reason of a cancel.

**The downgrade that waits, and how to undo it.** A downgrade does not apply at once: it waits for the end of the paid period (`PLANS.DOWNGRADE_AT_PERIOD_END`, default `true`), so the customer keeps what it paid for. `GET /me/subscription` shows it in `subscription.scheduled_change`:

```json
{ "price_id": 11, "plan_code": "starter", "plan_name": "Starter", "quantity": null, "amount": 300, "amount_display": "3.00",
  "currency": "USD", "interval": "month", "applies_at": "2027-01-01T09:00:00.000Z" }
```

(`quantity` is the number of seats it will have, in a plan paid per seat; `amount` is then their total, see [3.12](#312-per-seat-billing).)

It is `null` when nothing waits, when `PLANS.DOWNGRADE_AT_PERIOD_END` is `false` (a downgrade then applies at once, with its prorated credit, so there is nothing to wait for), and while the subscription is set to end at the period end (that end finishes it, so the downgrade would never apply; if the owner resumes, it shows again). `POST /me/subscription/change/cancel` (no body, no payment) undoes it: the subscription keeps the price it is on, the renewal charges that price, and the change row is marked `canceled`. Without a waiting change it answers `409` with `data.reason: "no_scheduled_change"` (so a retry after a timeout is harmless). Multi-tenant: it needs `organization.billing`. It is audited as `subscription.change_canceled`. Before this, changing back to the current price was refused (`400`), so a downgrade could not be taken back.

*Example.* A subscription on **Pro** (7.00 USD) renews on **January 1**. On **December 10** the owner changes to **Starter** (3.00 USD): the answer says `status: "scheduled"` and `GET /me/subscription` shows `scheduled_change.applies_at: "2027-01-01..."` and `amount: 300`. On **December 20** the owner changes its mind and calls `POST /me/subscription/change/cancel`: `scheduled_change` is `null`. On **January 1** the renewal charges **7.00**, the price of Pro. Had it done nothing, January 1 would have charged **3.00** and the plan would be Starter. Showing the change that waits and letting the customer undo it is standard in SaaS billing (Stripe's subscription schedules and the customer portals of most vendors do it).

**The card on file.** `subscription.payment_method` is `{ "type": "card", "brand": "visa", "last4": "4242" }` or `null`: the card that paid the subscription last (the saved card of a trial, a plan, a renewal or an upgrade), and **only** what the payment provider told, never more (no expiry, no name, no number). The fake provider says it for its test card, Tilopay for the card it saved (its return carries the brand and the last four digits), and since 2.1 Stripe and PayPal too; the PayPal wallet is `{ "type": "wallet", "brand": "paypal", "last4": null }` (a screen must not print "null"). `null` is normal: a bank transfer, a provider that tells nothing, or a subscription nobody paid (an admin gave it). A screen shows "Visa ending 4242" when it is there and nothing otherwise. Showing the brand and the last four digits is standard (every checkout and customer portal does) and is all the PCI rules allow you to keep.

**The price it is on.** `subscription.price` is the price the subscription is on: `{ "price_id": 12, "amount": 19000, "amount_display": "190.00", "per_seat": false, "total": 19000, "total_display": "190.00", "currency": "USD", "type": "recurring", "interval": "year", "interval_count": 1 }`, or `null` for a plan an admin assigned with no price (or a price that no longer exists). `total` is what the whole period costs: the same as `amount`, or `amount × seats` when the price is per seat. It is the price of the period the owner is in; what the next payment charges (a scheduled downgrade, the coupon and the credit included) is `subscription.next_charge` (3.7). Use it, **not** `plan`, to show "Pay 190.00 every year": `plan` in the same answer is the plan as `GET /plans` sells it, with its **first** price, so a yearly subscription of a plan sold monthly first would show the monthly amount there. *Example.* Pro sells 19.00 a month and 190.00 a year; a customer on the yearly price opens "Pay now": `plan.price` is `1900`, `subscription.price.amount` is `19000`, and the renewal charges 190.00.

**Is the free trial still there?** `GET /me/subscription` has `trial_available` next to `plan` and `subscription`. It is `true` when the owner never had a free trial (with `PLANS.TRIAL_PER_OWNER_ACCOUNT`, nor did any company of its account) and has no current subscription; so a plan with a trial would start it, and the web can say "Try it free" instead of showing a price. It uses the same check as the purchase (`hasHadTrial`), so what the web shows is what happens. It does not look at the plan: whether a given plan offers a trial is `trial_days` in `GET /plans`.

**Why the owner cancels.** `POST /me/subscription/cancel` accepts a body, always optional: `{ "reason": "too_expensive", "comment": "..." }`. `reason` is one of `too_expensive`, `missing_features`, `not_using`, `switching`, `other`; any other value is a `400` that names the field (`data.errors[0].field: "reason"`). `comment` is free text, trimmed and cut at 500 characters. Both travel in the event `subscription.canceled` (so the audit and the webhooks have them) and nothing is stored in the subscription. Without a body it works as before. Asking why a customer leaves is standard in SaaS (it is how you learn why you lose them).

**`POST /me/subscription` is typed.** Its body now says what the code already read: `price_id` (one of the active prices of the plan, for example the yearly one) and `coupon_code` (redeemed with the request), next to `plan_code`, `provider`, `flow`, `payment_method_token` and `manual_method`.

**The subscriptions of the platform, in a multi-tenant app.** `GET /subscriptions`, `POST /subscriptions` and `PUT /subscriptions/{id}` (module `SUBSCRIPTION`) used to see only the active company of whoever called, so the platform could not give a plan to the company it chose. Now they are routes **of the platform**: the **super admin**, and whoever acts outside every company (no active company in the token) with a platform role that holds the permission, reach the subscriptions of **every** company (the way the console of companies does). Whoever acts **inside** a company with a company role (its admin, a copy of a role, anyone) gets `403`, even if an old database still holds the grant. In single mode nothing changes.

**Security fix.** Before, `subscription.*` was a permission of the organization scope, so the admin of one company could give itself a paid plan without paying (`POST /subscriptions` to its own company) or stretch its period (`PUT`). Giving or extending a plan is a power of the platform, never of a company: `subscription.create`, `subscription.update` and `subscription.get_all` are now `scope: "platform"`. A new multi-tenant database does not give them to the admin, and the roles editor of a company cannot hand them out. An old database: the start-up updates the scope of the permission, and its warning (`adminRoleProblems`) asks you to run `npm run tenancy:to-multi`, which takes the platform grants from the admin; until then the route still answers `403` to anyone inside a company. This is the standard: what moves money or the plan of other tenants belongs to the operator of the platform.

- `GET /subscriptions` keeps `user_id`, `status`, `plan_code` and the paging, and adds `organization_id` and `q` (a text searched in the name of the company and in the name and email of its owner; the same text rules as the search of the members: `%` and `_` are not wildcards, 200 characters at most). Each row adds `organization_id` and `organization_name` (`null` in single mode), `owner` (`{ id, first_name, last_name, email }`: the owner of the company, the user in single mode) and `plan_name`. They are read in grouped queries for the whole page, never one per row.
- `POST /subscriptions` in multi-tenant mode takes `{ organization_id, plan_code, current_period_end? }` and gives the plan to **that** company; its owner is recorded as the payer (`user_id`). Without `organization_id` it is a `400 invalid_request` that names the field, never the active company of the caller. A company that does not exist is `404`, a closed one `409` with `reason: "organization_closed"`. In single mode the body is `{ user_id, plan_code, current_period_end? }`, as before.
- `PUT /subscriptions/{id}` changes the subscription of any company for the platform. `plan_code` and `quantity` are only for a **complimentary** one (its price goes with the plan). On a paid one they answer `409` with `data: { reason: "paid_subscription", errors: [{ field, code }] }` and nothing is saved: its renewal would charge the old price for another plan. The owner changes it (`POST /me/subscription/change`, `/me/subscription/seats`), or the platform gives a complimentary plan (`POST /subscriptions`), which ends the paid one. The dates, `cancel_at_period_end` and `status` work on both.
- Audit: everything the super admin does to a company that is not its active one carries `via: "platform"` in the event (`subscription.activated`, `subscription.canceled`, `subscription.expired`, and the new `subscription.updated`, which lists the names of the fields an admin changed by hand). The security audit also writes `tenant.bypassed` each time the super admin reaches across companies.

*Example.* The super admin, signed in with no company, opens the list of subscriptions with `?q=acme` and sees every company whose name or owner matches; it gives the **Pro** plan to company `0b9c...` with `POST /subscriptions { "organization_id": "0b9c...", "plan_code": "pro" }`; that company, and not any other, has Pro from now on, and its owner appears as the payer.

| File | Look for |
|------|----------|
| `test/e2e/BillingMulti.e2e.test.ts` | the super admin across companies, a role that is not the super admin kept to its company, the gift to the chosen company, `400` without `organization_id`, `409` for a closed one, the filters, `trial_available` with `TRIAL_PER_OWNER_ACCOUNT` |
| `test/e2e/BillingPlans.e2e.test.ts` | `scheduled_change`, undoing it, the renewal after undoing it, `payment_method`, `trial_available`, the reason of a cancel in the audit |

### 3.5 The plan chosen before paying

**The plan chosen before paying (`plan_intent`).** A visitor picks a plan on the pricing page, signs up and only then pays. So that the choice is not lost, the person (not the company: it exists before any company) has at most one remembered choice.

| Route | What it does |
|-------|--------------|
| `POST /auth/register` with `plan_intent: { plan_code, price_id?, quantity? }` | Saves it after the registration is committed. An invalid one is ignored and logged; the registration always succeeds. |
| `PUT /me/plan_intent` `{ plan_code, price_id?, quantity? }` | Saves or replaces it (restarts its time). `quantity` is the seats of a per-seat price. `400` with `data.errors` (`plan_code` or `price_id`: `required`, `not_found`, `invalid`; `quantity`: `invalid` when the price is not per seat, `out_of_range`) when it is not valid. |
| `DELETE /me/plan_intent` | Removes it. Always `200` with `{ "removed": true | false }`. |
| `GET /me/context` | `plan_intent: null | { plan_code, price_id, quantity, plan_name, created_date, has_plan }`. `has_plan` is `true` when who pays in this session has a plan already (bought, on trial or given by an admin): the choice is then only an idea, and the web does not send the person to choose a plan each time they sign in. |

Valid means: the plan exists, is `active` and public, and the price (if sent) is an active price of **that** plan. It lives `PLANS.INTENT_TTL_DAYS` days (default 7), then reading it answers `null` and deletes it (every write also cleans the expired rows, so no job is needed). It is removed when a subscription of the person is born (a paid one or a trial) and when the person changes plan. Remembering the plan through the sign-up is **industry standard**.

**`trial: true` is never a charge.** The pricing page has a "Start free trial" button and a "Subscribe" button; the first must not end in a payment if the trial is not available. `POST /me/subscription` accepts `trial?: boolean`:

- `trial: true` and a trial is available: it starts as always (`start` mode, status `trialing`, no payment).
- `trial: true` and none is available (already used, or the price has none): `409` with `data.reason: "trial_not_available"`. **No payment is created and no coupon is redeemed.**
- The same request again with the same `Idempotency-Key` while the trial runs answers the trial again (`200`), never a second one.
- Without `trial` (or `false`) nothing changes. `trial` is part of the idempotency fingerprint, so the same key with another `trial` is a conflict.

Telling the server what you meant, instead of letting it guess from the state, is the **common practice** for buttons that can cost money.

### 3.6 What the provider renews by itself

- **A subscription the provider renews by itself** (Stripe, PayPal "automatic") is now paused at the provider while the company is suspended, resumed (or ended, for PayPal) when it is reactivated, and ended when the company is closed. The maintenance job finishes what a failing provider did not (`subscriptions.provider_paused_at`; the job answers `providerSynced`). Event `subscription.provider_changed`, audited.
- **A change of plan** with Tilopay is charged with the card on file; with Stripe the subscription is re-priced so its next invoice is the price chosen (an upgrade after the difference is paid, with its next charge moved to the end of the new period; a downgrade when it is scheduled; and back when the downgrade is undone), or ended when the interval changes; with PayPal "automatic" the PayPal subscription is ended and Tenshi renews by hand (the notice to pay each period). The provider never goes on charging a price the customer did not choose. `POST /me/subscription/change` has the same body and the same `Idempotency-Key` rules; its `next_action` is `none` when nothing is charged now.
- **`subscription.payment_method`** is now filled for Stripe and PayPal and has `type` (`"card"` or `"wallet"`); `last4` is `null` for the PayPal wallet.
- **`GET /plans`** has `public_config` for each provider (the Stripe publishable key, the PayPal client id).

The details, the table of what each provider does and the reasons: [Payments 3.4](payments.md#34-pause-end-and-change-at-the-provider-and-what-the-front-end-receives) and [ADR 0027](../adr/0027-pause-and-end-subscriptions-at-the-provider.md).

### 3.7 Pay the next period, and the next charge

**Pay the next period: it charges what the notice said.** Until now `POST /me/subscription/renew` charged the current price: a customer told "pay 10.00" was charged 20.00. A single function (`nextChargeOf`) now answers "what does the next period cost?" for the notice (`subscription.renewal_due`), the charge Tenshi makes by itself, `/renew` and `subscription.next_charge`: the next price (the scheduled downgrade, if any), minus the coupon, minus the credit of the owner (`total = max(0, amount - discount - credit)`). `/renew` charges `total`, with `discount_amount = discount`; a total of 0 (a coupon of 100 %, or credit that covers it all) renews with no payment and takes only the credit it used. `/renew` needs an `Idempotency-Key`: the same key charges once, and the same key with another body is `422`. That includes a total of 0 (see "A charge of 0 answers its Idempotency-Key" below).

**`subscription.next_charge`** in `GET /me/subscription`: `{ price_id, plan_code, amount, discount, credit, total, total_display, currency, interval, interval_count, charged_by }`, the same numbers `/renew` will charge. It is `null` when there is no next charge: the subscription is set to end at the period end, the price is a lifetime one, or there is no price. Since 2.1 it is also there when the provider renews by itself (see [3.15](#315-the-money-always-adds-up)): `charged_by` says who charges it. A screen shows "Pay 10.00" from `total_display` and the line "20.00 - 5.00 coupon - 3.00 credit" from `amount`, `discount` and `credit`.

*Example.* A customer is on **Pro** (20.00 a month, the period ends on June 30) and scheduled a downgrade to **Basic** (10.00). On June 23 `next_charge` says `plan_code: "basic"`, `total: 1000`, and the notice says 10.00. Paying on June 23 charges **10.00** (not 20.00). The customer **keeps Pro until June 30** (`plan_code` and `price` do not change; `scheduled_change.applies_at` is June 30); the paid period starts on June 30. On June 30 the job applies the downgrade: no charge, plan Basic, the credits of Basic given once. The same happens when the downgrade is to the **same plan with another interval** (Pro monthly to Pro yearly): it charges the yearly price and Pro stays monthly until June 30. Undoing a downgrade that was already paid answers `409` with `data.reason: "next_period_paid"` (the plan and the paid price would be apart); a downgrade scheduled **after** paying waits for the new end and can be undone.

**Changing the plan "now" when the next period is already paid.** The credit is exact: what is left of the period in course plus the whole paid period (nothing the customer paid for and did not use is lost). If the period in course is not recorded exactly (an old subscription changed by hand), the quote and the change answer `409` with `reason: "next_period_paid"` and nothing is charged: change the plan when the paid period starts.

**A charge of 0 answers its Idempotency-Key.** A charge of 0 has no payment row, so it had nothing to answer a repeated request with: the same key again, once the credit was spent, would have started a real payment, and with a coupon of 100 % for ever it would have renewed another free period. Now every charge of 0 (`POST /me/subscription/renew`, `POST /me/subscription` with a coupon of 100 %, and the renewal Tenshi makes by itself) writes one row in `subscription_free_charges`, in the **same transaction** that renews, and **first**: the unique index on `idempotency_key` decides which of two requests with the same key wins, and the other one answers the first. The key is `<userId>:<Idempotency-Key>` for a request (the same as payments) and `renewal:<subscriptionId>:<current_period_end>` for the job, so two runs of the job renew once. The row keeps the user, the plan, the list price (`amount`), what the coupon took off (`discount`), what the balance gave (`credit`), the hash of the request and the period it paid. Before calculating anything, the same key again answers `200` `SUBSCRIPTION_STARTED_FREE` with the subscription as it is and applies nothing; the same key with another body is `422` `idempotency_key_reused` (the hash is of what the client sent, as with payments). A key that already has a **payment** goes on as before. `POST /me/subscription` now needs the header when the charge is 0 (it is a charge). Stripe stores the answer of every Idempotency-Key and the charges of 0 are invoices of 0: it is the same idea.

**A period starts when its date comes, never when it is paid.** Paying before the end (`/renew`) moves the window of the subscription to the period that is paid, which starts where the one in course ends. That period gets its row in `subscription_periods` and its event `billing.period_started` (the credits of the plan) **when its date comes**: a maintenance step of the job `tenshi:subscriptions` starts every active subscription whose current period already began and has no row, with the row of the subscription locked and the unique key (subscription, start), so two runs make one start (it counts in `periodsStarted` of the result). Before, the credits of the next period arrived at the moment of the payment, and a customer who then changed plan "now" (the paid period comes back as credit) kept the credits **and** the money. A paid downgrade is still started by its own step (it needs the plan to change first). Quotas and credits renewing at the start of the cycle, not at the payment, is what Stripe and most SaaS do.

*Example.* On June 23 a customer on Pro (period June 1 to June 30) pays July early. Nothing is written in `subscription_periods` and no credits are given. On June 30 the job starts July: one row, one `billing.period_started`, the credits of Pro. If the customer upgrades on June 25 instead, July never starts: the paid month comes back as credit and no row of it exists.

**Which one do I choose? (when should a screen offer "pay now"?)** Show it when `renews_automatically` is `false` and `next_charge` is not `null`: the customer pays by hand and you know the exact amount. With a saved card or a provider subscription the plan renews by itself and `next_charge` is only informative ("your next charge is 10.00 on June 30"). The same rule in one field: offer to pay when `next_charge.charged_by` is `customer` (never with `none`: there is nothing to pay). Paying early is what Stripe's customer portal and most SaaS "pay invoice now" buttons do, and adding the paid period from the end (not from now) is the industry standard: nobody loses days.

**OpenAPI.** The bodies of `POST /me/subscription/change` (`price_id` is an integer; `provider`, `flow`, `payment_method_token`, `manual_method`), `POST /privacy/consents/batch` (`{ consents: [{ type, version }] }`, from 1 to 20, all or none) and the admin of plans, prices and coupons are described; `nullable` (OpenAPI 3.0) is replaced everywhere by `type: [..., "null"]` (3.1), for example `billing.paypal_renewal` of `GET /app/capabilities`.

| File | What to look at |
|------|-----------------|
| `test/unit/NextCharge.test.ts` | the next charge with coupon, credit, scheduled downgrade, a coupon of 100 % and credit that covers everything; the credit of a change with the next period paid at the edges of the period |
| `test/e2e/BillingFreeCharges.e2e.test.ts` | a charge of 0 answers its key (credit that covers all, a coupon of 100 % for ever, another body is `422`, two requests at once, `subscribe` with a coupon of 100 %, the job twice), a period paid ahead starts on its date once, and a change "now" leaves no row of the period that never began |
| `test/e2e/BillingPayAhead.e2e.test.ts` | paying early with a scheduled downgrade (another plan and another interval), the job that applies it once, `409 next_period_paid`, `/renew` equal to the notice, `next_charge` in every case, a repeated key, the change "now" with the next period paid, and a schema-compliant body is not a `400` |

Reasons and alternatives: [ADR 0028](../adr/0028-one-next-charge-and-the-paid-next-period.md).

### 3.8 Business metrics

**The reason of a cancel is kept.** `POST /me/subscription/cancel { reason?, comment? }` used to send the reason only to the event and the audit, so nobody could count it. Now it is also written in the subscription (`cancel_reason`, `cancel_comment`, migration `SubscriptionCancelReason`, null for what was canceled before). A resume clears both in the row (the event and the audit keep the history). When the **platform** ends a subscription it writes its own reason: `organization_closed` (the company was closed, at the end of the period or now), `admin` (an admin canceled it, set it to end, or replaced it by assigning a plan), `plan_replaced` (a payment of another plan replaced it; the new subscription keeps `replaces_subscription_id`) and `provider_canceled` (Stripe or PayPal ended it). What the owner chose is never replaced by one of these.

**One list of reasons.** The only list is `CANCEL_REASONS` (`too_expensive`, `missing_features`, `not_using`, `switching`, `other`). Nobody read the `SUBSCRIPTION_CANCEL_REASON` list of the UDC (four rows with other names, no `switching`), so it was removed: the seed no longer writes it and billing no longer declares the UDC type (rows already in a database are not deleted). The cancel form reads the list from `GET /app/capabilities` in `billing.cancel_reasons` (it is `null` with the module off, like the rest of `billing`).

**`GET /subscriptions/metrics?from=&to=&mrr_past_due=`** is for the platform only: the permission `subscription.metrics_read` (scope `platform`, the admin gets it; assign it to a role to share it) and, in multi-tenant mode, no company role: whoever acts inside a company gets `403`, its admin too. It is separate from `subscription.get_all` because listing subscriptions does not need to show the revenue. Amounts are minor units **by currency** (`{ "USD": 12000, "CRC": 450000 }`): amounts of different currencies are never added, and the plan and the series are by currency too. `from` and `to` are ISO 8601 (a date alone is the whole day in UTC, so `to=2026-12-31` includes the 31st); the default is the last 30 days and the longest range is 366 days (`400` naming the field). The answer is kept 60 seconds when the module `cache` is on. Everything is counted in the database with `GROUP BY` and `SUM`; the only rows read one by one are the subscriptions whose owner holds a coupon, because their discount is the rule of `CouponService.discountFor` (the same function the renewal uses; it is not copied).

*What a count counts.* Every owner has at most one current subscription, so the counts are by **company** in multi-tenant mode and by **account** in single mode (`counted_by`). A subscription of a suspended company (`paused`) is only in `paused`.

| Metric | Definition |
|--------|------------|
| `mrr` | Monthly recurring revenue **now**, by currency: the sum, over every `active` subscription (and every `past_due` one still inside `PLANS.GRACE_DAYS`, unless `mrr_past_due=exclude`), of the **price it is on now** minus the **recurring discount** of the coupon of its owner, **normalized to a month**: month / count; year / (12 x count); week x 52 / (12 x count); day x 365 / (12 x count). Never minus `credit_balance` (a balance used once, not income that repeats). A price per seat counts times the seats that are paid now. A scheduled downgrade counts when it applies, not before. No trials, no paused companies, no lifetime or prepaid prices (they are not renewed). A coupon `once` is not a recurring discount: the MRR keeps the full price; `repeating` and `forever` are subtracted. A subscription set to end at the period end still pays until then, so it is in the MRR. It uses `nextChargeOf` (the next charge) with the scheduled price and the credit set aside. Each plan is rounded once and the total of a currency is the sum of its plans. |
| `arr` | `mrr` x 12. |
| `counts` | `active`, `trialing`, `past_due` (not paused), `cancel_scheduled` (`cancel_at_period_end`, also counted in its state) and `paused`. |
| `complimentary_active` | The complimentary plans active now, not paused (see [3.11](#311-complimentary-plans-and-the-billing-emails)). They are in no other metric: not in `counts`, `plans`, `mrr`, `new_subscriptions` or the churn. |
| `plans` | By plan: `subscribers` (active and `past_due`, not paused), the `paid_seats` of those that pay per seat, and their `mrr`. |
| `paid_seats` | How many seats are being paid for now: the sum of the seats of the active and `past_due` subscriptions on a plan paid per seat, not paused. A gift with seats does not count. `0` when no plan is per seat. |
| `new_subscriptions` | **New paid subscriptions** that started in the range: not one that started as a free trial (that is `trials_started`, and `trials_converted` when it pays) and not one that **replaces another** because its owner bought another plan (`replaces_subscription_id`). The **new customers that pay in the range** are `new_subscriptions + trials_converted`. |
| `trials_started` | Free trials that started in the range. |
| `trials_converted` | Free trials whose **first paid period started** in the range: the start of the second row of `subscription_periods` of the subscription. A period paid ahead counts on its date, never when it is paid. A trial that became paid with a **charge of 0** (a coupon of 100 % or credit that covers it) **is converted** too: that charge has no `payments` row but it starts a period. |
| `conversion_rate` | `trials_converted / trials_started` of the range (4 decimals); `null` when no trial started. It is a ratio of the range, not of a cohort: with a short range it can pass 1. |
| `churned` | Subscriptions that **ended** (`canceled` or `expired`) in the range. Not churn: a free trial that ended without ever paying (a trial that was lost) and a subscription that ended as `plan_replaced` (the customer is still there, on another plan). `admin`, `organization_closed` and `provider_canceled` do count. |
| `churned_by_reason` | `churned` by why, adding up to it: the five reasons of the owner, the three of the platform (`organization_closed`, `admin`, `provider_canceled`; `plan_replaced` is not a key), `unknown` (canceled with no reason), `expired_unpaid` (it expired after the renewal failed) and `expired` (a prepaid or lifetime subscription whose paid periods ended). |
| `churn_rate` | `churned / active_at_start` (4 decimals); `null` when there were none. `active_at_start` are the **paying** subscriptions on the first moment of the range: created before it, not ended before it and not in a trial then. A trial that was paid ahead is not counted before its paid period starts (`current_period_start` of a subscription paid ahead may be in the future, so the start of the periods is what is used). |
| `revenue` | What was charged with success in the range (`payments` `succeeded`, `partially_refunded` and `refunded`, by `succeeded_at`) **minus** what was refunded in it (`refunds` `succeeded`, by `created_date`), by currency: plans **and packs of credits** (it is what was charged). A charge of 0 has no payment and adds 0. Empty when the module `payments` is off. |
| `series` | The last 12 calendar months of the server's clock, the current one included: `new`, `churned` and `revenue` of each. The MRR of a past month is **not** given: periods do not keep the coupon or the credit of that moment, and an invented number is worse than none. |

**Are these the standard ones?** Yes in the main: MRR is the monthly-normalized value of the active and past-due subscriptions, with trials and free plans left out, and the discounts are an option, as in Stripe Billing analytics (<https://docs.stripe.com/billing/subscriptions/analytics>, read on 2026-12-07; its example: 100 x 100 USD per month + 50 x (600 USD / 12) = 12,500 USD). Two differences: Stripe divides the churn of 30 days by the subscribers at the start **plus** the new ones, and its trial conversion is "converted in 30 days / ended in 30 days"; here the base of churn is the subscribers at the start (the definition most dashboards give) and the conversion is by trials started, because the range is yours to choose. ARR as MRR x 12 is the usual shortcut.

**Which one do I choose?** *Count the grace days in the MRR?* The default (`mrr_past_due=include`) counts a `past_due` subscription while it keeps working: the customer can still pay, and Stripe counts `past_due` too. Use `exclude` for the conservative view (only what has been paid). *Which base for the churn rate?* The default is the subscribers at the start of the range, the simple standard. Stripe divides by the subscribers at the start **plus** the new ones of the period, which gives a lower rate when many joined. Tenshi uses the start only because it is the base you can check by hand (it is `active_at_start`, in the answer) and it does not change when you move the end of the range; if you want Stripe's number, divide `churned` by `active_at_start + new_subscriptions + trials_converted`. *Is the conversion of a cohort?* No: `conversion_rate` is the trials that converted in the range over the trials that started in it, so a short range can pass 1. *Subtract a coupon?* The recurring discount is subtracted (it is what the customer will pay); a coupon `once` is not. Stripe lets you choose; Tenshi chooses the conservative way for recurring coupons and the full price for `once`.

**Plan features that other modules read.** Two feature flags are read by the branding of a company when `TENANCY.ORG_BRANDING` is on: `branding` (logo, accent color, display name) and `white_label` (hide "powered by", a slug, the sender name). Add them to `features[]` of a plan like any other flag (`"features": ["branding"]`). With `ORG_BRANDING = basic` only `branding` counts; with `white_label` a plan with `white_label` gets everything and a plan with only `branding` gets the basic level. A company whose plan loses the feature keeps what it saved; it just stops applying. A save that needs a missing feature answers `402 feature_not_in_plan` with `data.upgrade_available`, true when some plan of the catalog has it. See [Multi-tenant 3.6](multi-tenant.md#36-branding-and-white-label). A third one, `custom_domain`, is read when `TENANCY.CUSTOM_DOMAINS` is on: the plan needs it next to `white_label` to let a company use a domain of its own. See [Multi-tenant 3.9](multi-tenant.md#39-custom-domain). A fourth one, `ai_advanced`, opens the advanced AI for a paid plan; a free plan only uses the AI models that cost nothing. See [AI and agents](ai-and-agents.md).

| File | What to look at |
|------|-----------------|
| `test/unit/BusinessMetrics.test.ts` | the price per month (month, year, week, day, counts), the rates, the range of the request, the months of the series, the rounding by currency |
| `test/integration/BusinessMetrics.test.ts` | the counts (a purchase that replaces another is neither churn nor new; a converted trial is not new), the MRR (coupons, credit, scheduled downgrade, grace, trials, two currencies), the trials and the conversion (a period as proof), churn by reason, a partial refund, an empty range and the series |
| `test/e2e/SubscriptionMetrics.e2e.test.ts` | `403` for a customer, `400` for a bad range, a cancel with a reason that shows in the metrics, a resume that clears it, the list in `/app/capabilities`; `BillingMulti.e2e.test.ts`: `403` for the admin of a company |

### 3.9 Agencies: who pays for each client

With `TENANCY.SUB_ACCOUNTS` on, a workspace of an agency can be covered by the **agency's subscription**. The subscription stays keyed by the organization: the workspace is a tenant of its own; only the **plan** comes from the agency.

- **`parent` billing.** The agency's plan covers the workspaces made while `TENANCY.SUB_ACCOUNT_BILLING` was `parent` (the mode is stored in `organizations.billing_mode` at creation, so a later change of the switch applies only to the next ones). The **limits are per workspace**: each one has its own `members` limit and its own counters, taken from the agency's plan. The plan credits go to the agency.
- **The limit `client_workspaces`** (a plan limit, metric `client_workspaces`) caps how many covered workspaces the agency may have. It is **opt-in**: a plan without it allows **0**, so an agency plan must say how many. Creating one more answers `402 client_workspaces_limit` with `data: { limit, used, plan, upgrade_available, metric }`. It counts the workspaces the agency still owns (not transferred and not closed); see `each` below for the other mode, and `TENANCY.MAX_CLIENT_WORKSPACES` without the billing module.
- **Inside a covered workspace**, `GET /me/subscription` answers `{ plan, subscription: null, seats, trial_available: false, covered_by_agency: true, agency_name }`: the plan the workspace gets, its own seats, the name of the agency that pays (as `GET /me/credits` names it) and nothing about the agency's payment. Subscribing there answers `409 covered_by_agency` (the agency does it).
- **`each` billing.** Each workspace pays for itself like any company (its own plan and payments). **The limit `client_workspaces` applies in both modes** with the billing module on: it counts the workspaces the agency still owns (not handed over, not closed), whoever pays for them. Without the billing module the cap is `TENANCY.MAX_CLIENT_WORKSPACES` (default 25, `0` = no limit).
- **No free trial while the agency owns the workspace.** A workspace the agency created and has not handed over never gets the free trial (`trial_available: false`), in `parent` and in `each`: otherwise an agency could open workspaces to collect trials. The agency may give a coupon. After a transfer the new owner has the trial rules of any company. *Owner decision, recommended: keep.*
- **A closed agency stops covering.** The coverage reads the state of the agency: from the moment the agency is closed, the workspaces it covered pay for themselves (the plan they get is the default one until their owner subscribes).
- **On a transfer**, the workspace stops being covered at once: it no longer counts against `client_workspaces`, it uses its own plan (the default one until its owner subscribes) and it can use the trial of a new company. Nothing is deleted and no payment is moved; the agency's subscription is untouched.

### 3.10 When what you have does not fit the plan

Two limits count what **exists now** (not a quota of a period): `members` (the seats: active members **plus** pending invitations that have not expired, with `TENANCY.SEATS` on) and `client_workspaces` (the client workspaces an agency owns that are not paused, handed over or closed). When a company moves to a plan with less room, Tenshi tells apart **who chose** the move ([ADR 0031](../adr/0031-plan-fit-block-voluntary-downgrade-pause-on-cancel.md)):

| How the plan shrinks | What happens |
|---|---|
| The owner chooses a smaller plan (`POST /me/subscription`, `POST /me/subscription/change`, a downgrade scheduled for the end of the period) | **Refused** with `409 plan_over_limit` and `data.over` (`[{ metric, limit, used, members?, invitations? }]`). The owner adjusts first: removes or suspends people, cancels invitations, pauses, hands over or closes client workspaces. |
| A cancel, an expiry, a failed renewal that ends, the platform changing the plan, a scheduled downgrade that applies | **Never refused** (cancelling is never blocked). What does not fit is **paused**, never deleted. |

**Ask before moving.** `GET /me/subscription/fit?plan_code=` (permission `organization.billing`) answers `{ plan_code, fits, over }`; `GET /me/subscription/change/quote` adds the same `over`, so the screen of plans can say "this plan allows 2 people and you have 3 plus 1 invitation" before the owner clicks. Both read the same counter (`tenshi/billing/PlanFit.ts`); the module that owns the rows registers how to count them (`registerPlanFit`), so billing never imports organizations.

**What is paused, in this order** (`tenshi/builtin/organization/services/PlanFitEnforcement.ts`, one central run, idempotent, after every subscription event):

1. the pending invitations, the newest first (they are canceled: an invitation is not data);
2. the members, the last who joined first, **never an owner** (`status: suspended`, `suspended_reason: "plan_limit"`; their sessions in that company end);
3. the client workspaces of an agency, the newest first (`paused: true`, `paused_reason: "plan_limit"`): nobody enters them (`409 workspace_paused`), they do not count against `client_workspaces`, and their data stays.

An agency on `parent` billing also fits the seats of each workspace it pays for. When the plan grows again, what the plan paused comes back **by itself** (the last paused first, as many as fit). What a **person** suspended or paused (`suspended_reason: null`, `paused_reason: "manual"`) never comes back by itself. The people who pay (owners and admins) get the notice `PLAN_FIT_PAUSED` (what was paused and how to bring it back) and each suspended member `PLAN_FIT_MEMBER_PAUSED`, in their language, in the app and by email.

**Choose yourself what stays.** An agency swaps which workspace is active with `POST /organization/clients/:id/pause` and `POST /organization/clients/:id/resume` (`organization.client_manage`; resume answers `402 client_workspaces_limit` when the plan is full). A paused workspace can still be handed over (that resumes it) or closed by the agency (`DELETE /organization/delete?id=`). A suspended member comes back with `PUT /organization_member/edit?id= { "status": "active" }` when there is a seat.

**Is this the standard?** Yes. Vercel and Atlassian ask you to adjust (remove members, projects) before they let you move to a smaller plan. Buffer lets you choose which channels stay when your plan shrinks, and Zapier turns off what goes over the limit; neither deletes anything. Blocking a cancel until the customer cleans up is a dark pattern that several countries forbid, so a cancel always goes through.

**Which one do I choose?** There is no switch: the rule is fixed because the alternatives lose. *Delete what is over?* An expired card would erase a customer's work. *Read only?* Every module would need a second mode, and the people over the limit would keep using the seats. *Block the cancel?* Not allowed in several countries and it angers the customer. A company that wants a different order changes it by hand before the change (pause or suspend whom it chooses): the run only touches what is still over.

| File | What to look at |
|------|-----------------|
| `test/unit/PlanFit.test.ts` | the fit (equal is fine, a missing limit, the opt-in `client_workspaces`), the order of what is paused and of what comes back, the notices in every language |
| `test/e2e/PlanFit.e2e.test.ts` | `409 plan_over_limit` with the same `over` as fit and quote; a cancel to the default plan with 3 members and 1 invitation; an agency with 3 workspaces moved to a plan with 1; the swap; entering a paused workspace; the transfer of a paused one; the kind; the default rule; the console |

### 3.11 Complimentary plans and the billing emails

**A complimentary plan** is a plan the platform gives without a payment: a partner, a reviewer, a customer you compensate. `POST /subscriptions` (permission `subscription.create`) always gives one, in three shapes:

| Body | What the owner gets |
|---|---|
| `{ "user_id": "...", "plan_code": "pro", "forever": true }` | The plan renews itself, free, each period, until the platform ends it. |
| `{ "user_id": "...", "plan_code": "pro", "current_period_end": "2027-06-30T00:00:00Z" }` | The plan until that day (it must be in the future). |
| `{ "user_id": "...", "plan_code": "pro" }` | One period of the plan. |

In multi-tenant mode the body names the company (`organization_id`) instead of the user. Any shape can carry `quantity`, the seats it gives ([3.12](#312-per-seat-billing)). `forever` and `current_period_end` together, a date in the past or a `forever` that is not a boolean answer `400` with `data.errors` naming the field.

- **It is never charged.** No renewal is queued, it never becomes `past_due`, and there is no renewal reminder: `next_charge` and `renewal_notice_at` are `null`. When it ends the platform publishes `subscription.expired`, the owner is on the default plan and the plan fit of 3.10 pauses what no longer fits.
- **Nothing to renew or change.** `POST /me/subscription/renew`, `POST /me/subscription/change` and the quote answer `409` with `data.reason: "complimentary"`. **Buying a plan replaces it** (like Chargebee): the purchase is a new paid subscription and the gift ends with `cancel_reason: "plan_replaced"`.
- **The web sees it.** Every subscription says `complimentary` and `ends_at` (the last day of a gift with an end, `null` when it renews itself or when it is paid); `GET /me/subscription` also says `complimentary` at the top, also inside a workspace covered by an agency that has a complimentary plan. The screen shows "Complimentary until {ends_at}" and hides the payment buttons.
- **The metrics count it apart.** A complimentary plan is not in `counts`, `plans`, `mrr`, `new_subscriptions`, the churn or `active_at_start`: it is in `complimentary_active`. A purchase that replaces a gift counts as a new paid subscription.

**The billing emails.** The customer emails of Stripe Billing are the model: each moment of the life of a plan sends **one** notice in the app and **one** email (the generic `notificationEmail`, in [the language of each person](i18n.md)) to the people who pay (`billingRecipients`: the user in single mode, the owners and admins of the company in multi mode), with a button to the billing page. `tenshi/builtin/notification/subscribers/SubscriptionNotices.ts`:

| Event | Notice | What it says |
|---|---|---|
| `subscription.activated` (a purchase), `subscription.renewed` with `fromTrial` (a trial that became paid) | `SUBSCRIPTION_ACTIVATED` | "Your plan {plan} is active" and the next payment (amount and date) when there is one. A complimentary plan: "You have the {plan} plan", until when, and never a word about payments. |
| `subscription.changed` | `SUBSCRIPTION_CHANGED` | An upgrade applied: the new plan from today. A downgrade scheduled: "Your plan changes to {plan} on {date}" and how to undo it. Only the seats changed: from how many to how many, and from when. |
| `subscription.canceled` at the end of the period | `SUBSCRIPTION_CANCELED` | "You canceled {plan}; it stays active until {date}", the plan the account moves to, and how to resume it. |
| `subscription.resumed` | `SUBSCRIPTION_RESUMED` | "Your plan is still active", whoever undid the cancel. With `paidByHand` (nobody charges the next period by itself, and there is something to pay) it also says to pay it before its date, or to save a card. |
| `subscription.expired` | `SUBSCRIPTION_ENDED` | "Your plan {plan} ended; you are now on {default plan}". Nothing was deleted. |
| `payment.refunded` | `PAYMENT_REFUNDED` | How much was refunded, all or part, and of which payment (its receipt number, else its reference). |

**Never two emails for the same thing.** The receipt already says what was paid, so no notice repeats an amount paid. A free trial that starts sends nothing (the reminder before it ends already exists). A cancel that applies now sends only "ended". A plan that ends because another one replaced it, and the cancel and the end that the closing of a company makes, send nothing. A scheduled downgrade is announced when it is scheduled, not again when it applies (the event carries `fromSchedule: true`). The reminders before a date, the failed payment and the paused seats keep their own notices (the next table, `PlanFitNotices.ts`).

**Before a date, and when a charge fails** (`BillingNotices.ts`). `NOTIFICATIONS.BILLING_UPDATES_ENABLED` does not touch these: each one has its own setting, and `0` days turns it off.

| Event | Notice | What it says | Setting |
|---|---|---|---|
| `subscription.trial_ending` | `SUBSCRIPTION_TRIAL_ENDING` | When the trial ends, and what is charged and to which card when there is one | `PLANS.TRIAL_NOTICE_DAYS` (3) |
| `subscription.renewal_due` | `SUBSCRIPTION_RENEWAL_DUE` | The customer pays by hand: pay the next period, with the button, and once more on the last day | `PLANS.RENEWAL_NOTICE_DAYS` (7) |
| `subscription.renewing_soon` | `SUBSCRIPTION_RENEWS_SOON` | A period of **6 months or more** that is charged by itself: the day, the amount, the card and how to cancel before it. Once per period; none when there is nothing to charge | `PLANS.AUTO_RENEWAL_NOTICE_DAYS` (15) |
| `subscription.expiring` | `SUBSCRIPTION_ENDS_SOON` | A plan **paid in advance** (`prepaid`) ends and does not renew: pay it again, with the button to the plans. Once | `PLANS.EXPIRY_NOTICE_DAYS` (7) |
| `subscription.renewal_failed` | `SUBSCRIPTION_PAYMENT_FAILED` | The charge failed (each try), or a period paid by hand ended without its payment: until when the plan works and what to do | `PLANS.RETRY_DAYS`, `PLANS.GRACE_DAYS` |
| `payment_method.backup_charged` | `PAYMENT_METHOD_BACKUP_CHARGED` | The main card failed and the backup one paid | none |

*Example.* A bakery pays Pro by the year with a saved card, and the year ends on June 30. On June 15 its owner reads "Your Pro plan renews on June 30", how much will be charged and to which card. If they no longer use it, they cancel in time. Without that notice the first thing they see is a charge they forgot, and they ask the bank for the money back: a dispute costs you the money and a fee.

**Which one do I choose? (the notice of a long plan)** Keep the 15 days. The card networks ask for a reminder before a long renewal: Mastercard asks for it between 7 and 30 days before, for plans of 6 months or more. The sources differ on the exact window, so check the current rule of your provider. Set `0` only when your provider already sends that reminder. A monthly plan gets none on purpose: twelve reminders a year teach people to ignore them, and its receipt already says what was paid.

The complete list, with the notices that are not about a plan: [which notices does your SaaS send](notifications-and-email.md#which-notices-does-your-saas-send).

**Which one do I choose?** Keep `NOTIFICATIONS.BILLING_UPDATES_ENABLED` `true` (the default) when the payment provider sends no emails of its own about the plan (Tilopay, a manual transfer, the fake provider). Set it to `false` when the payment provider already sends these emails to your customers (Stripe Billing can, from its dashboard), so nobody gets two. It is live: no restart. `npm run tenshi email preview` shows every billing notice in the five languages, light and dark.

**With your own words.** Each of these texts can be yours, language by language: "Welcome aboard! {plan} is yours" instead of "Your {plan} plan is active". How, with the variables of each one: [system notices](notifications-and-email.md#the-system-notices-with-your-own-text).

| File | What to look at |
|------|-----------------|
| `test/integration/SubscriptionComplimentary.test.ts` | the three shapes, never charged, the end to the default plan, the agency case |
| `test/e2e/SubscriptionComplimentary.e2e.test.ts` | the `400` of the body, `complimentary` and `ends_at` in every answer, the `409` to renew or change, buying replaces the gift, `complimentary_active` |
| `test/unit/SubscriptionNotices.test.ts` | the texts in every language, a complimentary plan without a word about payments, the preview has every notice |
| `test/e2e/SubscriptionNotices.e2e.test.ts` | each event sends one notice and one email, once: a purchase, a trial that becomes paid, an upgrade and a scheduled downgrade, a cancel and its resume, an end, a gift and the purchase over it, a refund, and nothing with the key off |

### 3.12 Per-seat billing

**A seat is the place of one person who can enter the company. If you buy 5 seats, 5 people enter.** A price can be **per seat** (`plan_prices.per_seat`): its `amount` is what one person costs each period, the company says how many seats it wants (`quantity`), and it pays `amount × quantity`. It is the model of GitHub and Google Workspace. It exists only in `multi` mode with `TENANCY.SEATS` on (there must be people to count), and never for a `lifetime` price.

*An example with numbers.* The plan **Team** costs **7.00 USD per person and month**.

| What happens | What is charged |
|---|---|
| The company has 3 people and buys **5 seats** | `7.00 × 5 = 35.00`. Five people fit: two more can be invited |
| It invites a 6th person | Nothing: `402 seats_limit` with `per_seat: true` ("buy more seats") |
| 10 of the 30 days have passed and it raises to **8 seats** | Only the 3 new seats, for the 20 days left: `7.00 × 3 × 20 / 30` = **14.00**. The billing date does not move |
| It lowers to **6 seats** | Nothing now. The 8 seats stay until the end of the period, then it has 6 |
| The renewal, on the date it always had | `7.00 × 6 = 42.00` |
| It has a coupon of 10 % | The coupon is taken off the total once: `42.00 − 4.20 = 37.80` |

**Create the price.** The plan and its limits are the usual ones; only the price says `per_seat`. The sample plans do not change: this is a plan of your own.

```bash
curl -X POST http://localhost:3000/plan_price/add ... \
  -d '{ "plan_id": 140, "amount": 700, "per_seat": true, "currency": "USD", "interval": "month" }'
```

**Buy.** `POST /me/subscription` with `quantity`. Without it, the company buys the seats it uses now (its active members plus its pending invitations, at least 1). Fewer than the ones in use answer `409 plan_over_limit`.

```bash
curl -X POST http://localhost:3000/me/subscription ... -H "Idempotency-Key: {{unique_key}}" \
  -d '{ "plan_code": "team", "price_id": 21, "quantity": 5, "provider": "fake", "flow": "direct", "payment_method_token": "fake_tok_success" }'
```

**Change the seats.** `POST /me/subscription/seats { "quantity": 8 }`, with `Idempotency-Key`. `quantity` is the **total** the company will have, not how many to add. `GET /me/subscription/seats/quote?quantity=8` answers the same numbers before anything is charged, from the same code:

```json
{
  "kind": "upgrade", "applies": "now", "in_trial": false, "from_price_id": 21, "to_price_id": 21, "to_plan_code": "team",
  "from_quantity": 5, "to_quantity": 8, "currency": "USD", "current_amount": 3500, "new_amount": 5600,
  "credit": 0, "charge_now": 1400, "charge_now_display": "14.00", "credit_display": "0.00", "leftover_credit": 0, "over": [],
  "effective_at": "2027-01-11T00:00:00.000Z", "added_seats_until": "2027-01-31T00:00:00.000Z",
  "new_period_start": "2027-01-01T00:00:00.000Z", "new_period_end": "2027-01-31T00:00:00.000Z"
}
```

`added_seats_until` is the day until which `charge_now` pays the added seats. It is `null` in every other change, so it is also how a screen knows what to write: "3 more seats until January 31: 14.00 today. From January 31: 56.00 per month".

| Change | When | What is charged |
|---|---|---|
| More seats | Now, when the payment succeeds | Only the added seats, for the time left of the period. The billing date stays |
| Fewer seats | At the end of the period (`PLANS.DOWNGRADE_AT_PERIOD_END`), and only if the people fit (`409 plan_over_limit` with `data.over`) | Nothing now; the renewal charges the new total. `POST /me/subscription/change/cancel` undoes it |
| Either, in a free trial | Now | Nothing |

**More seats, in simple words.** You pay 3 seats of $7 on the 1st of each month. On the 16th, with half the month left, you need 2 more. You pay those 2 seats for half a month: **$7.00 today**. On the 1st, the day you always pay, you pay the 5 seats: **$35.00**. Nothing else moves. Slack, GitHub, Linear and Notion do the same. The details:

- **To the cent.** The charge is what is left of the new total minus what is left of the current one, each rounded down: `floor(35.00 × 15/30) − floor(21.00 × 15/30) = 17.50 − 10.50 = 7.00`. Two raises on the same day cost what one does.
- **The next period is already paid** (the company renewed early): it pays the added seats for what is left of this period and for the whole paid one. The dates stay.
- **A charge too small to collect is free.** One more seat on the last day is 23 cents, and no card provider takes it (Stripe asks for at least 0.50 USD). Below `PLANS.MIN_PRORATED_CHARGE` nothing is charged and the seats are added at once: the purchase never fails because of some cents. The amount is remembered and the next raise of the same period pays it too ([3.15](#315-the-money-always-adds-up)), so many small raises are not a way to get seats for free. The amount is per currency ([CONFIGURATION](../CONFIGURATION.md)); the same rule covers the prorated charge of any change of plan.
- **A payment that arrives late** (a bank transfer approved after that date) does not add the seats, because the days it paid are gone: the money stays as a credit for the next charge.
- **A new period does start** when the change is to another plan, interval or price. The credit of that change is of all the seats the company has then, the added ones too.

It is a change of plan to the same price with another quantity, so it has the same rules: one change per key, and the notice by email ("The seats on your Team plan went from 5 to 8"). `POST /me/subscription/change` also takes `quantity`, to move from another plan to a per-seat one. A workspace its agency pays for answers `409 covered_by_agency`, and a complimentary plan `409 complimentary`.

**One number decides who fits.** In a per-seat plan the limit `members` **is** the number of seats, and the limit written in the plan does not count. `GET /me/subscription` and `GET /me/usage` say it in `seats` (`null` in single mode or with `TENANCY.SEATS` off):

```json
{ "per_seat": true, "quantity": 5, "limit": 5, "used": 3, "available": 2 }
```

`per_seat: true` is the sign for the screen: show "Buy more seats" instead of "Change plan". `limit` and `used` are there for every plan, per seat or not.

**One function computes the money.** `periodTotal` (`tenshi/billing/SeatPricing.ts`) is the only place that multiplies. The purchase, the renewals, the proration, the quotes, `next_charge`, the coupon, the receipt, the MRR and the payment providers all ask it, so no two of them can disagree by a cent. The receipt says it in words (`Team (monthly): 5 seats × $7.00`, and for the added ones `Team: 2 added seats × $7.00, until January 31, 2027 (prorated)`), and `GET /subscriptions/metrics` adds `paid_seats`. How each provider charges it: [payments 3.5](payments.md#35-per-seat-prices-at-each-provider).

**A gift with seats.** `POST /subscriptions` takes `quantity` too: a complimentary plan with 10 seats lets 10 people in, on any plan. Without it the limit of the plan applies. Only the platform changes it (`PUT /subscriptions/:id { "quantity": 15 }`); on a paid subscription that answers `409 paid_subscription`, because the owner buys the seats.

**From the price page to the checkout.** The visitor picks 5 seats before having an account. `PUT /me/plan_intent { "plan_code": "team", "price_id": 21, "quantity": 5 }`, or `plan_intent` in `POST /auth/register`, keeps the 5, and `GET /me/context` gives them back to the checkout. `quantity` is optional and is validated like the purchase.

**Which one do I choose? Tiers or seats.**

| If... | Choose |
|---|---|
| Your customers are few, small and similar, and you want a price they understand at a glance ("Pro: up to 10 people, 19.00") | **Tiers**: Free, Pro, Business, each with a limit `members` |
| Each customer has a team that grows month by month, and every person gets value from the product (a CRM, a help desk, a project tool) | **Per seat** |
| What costs you money is not the people (files, AI, messages) | **Tiers** with quotas or credits; a seat would charge the wrong thing |
| An agency pays for the workspaces of its clients | **Tiers** with `client_workspaces`: each workspace gets the seats of the agency, which is hard to explain per person |
| You do not know yet | **Tiers**: easier to explain and to change. Add a per-seat plan when customers ask for "one more person" |

Both are industry standard: GitHub, Slack, Notion and Google Workspace charge per seat, and many small SaaS products sell tiers. You can mix them: Free with 2 members, and Team per seat. The cost of seats: people share an account to save one, and the bill changes when the team does. The cost of tiers: the customer with 11 people pays a whole tier for one person.

**If you turn `TENANCY.SEATS` off later**, per-seat prices are no longer listed or sold, the subscriptions that have one keep being charged for the seats they bought, and `npm run doctor` says it (check `seat-prices`).

| File | What to look at |
|------|-----------------|
| `test/unit/SeatPricing.test.ts` | the total, the coupon over the total, when a price can be per seat, the receipt line in the five languages |
| `test/unit/ChangeDecision.test.ts` | the worked example of the added seats (7.00 today, same date), raising twice, the last minute of a period, months of 28 and 31 days, a currency without decimals, and the next period already paid |
| `test/e2e/SeatBilling.e2e.test.ts` | the whole life: buy 3, the 4th person gets `402`, raise to 5, lower (`409`, scheduled, undone), the renewals, the receipts, the coupon, the metrics, a trial, a gift, an agency |

### 3.13 Plans in the language of each customer, and the way back to their domain

**The plans.** You write the plan once. If you sell in more languages, add the others in the same plan:

```bash
curl -X POST http://localhost:3000/plan/add ... \
  -d '{ "code": "team", "name": "Team", "description": "For teams that grow.",
        "translations": { "es": { "name": "Equipo", "description": "Para equipos que crecen." } } }'
```

A customer who reads Spanish sees **Equipo** in the price list, in their subscription, in the page where they pay, in the emails and in the receipt. Everybody else sees **Team**. The customer never receives `translations`, only the text already chosen; the console receives both, to edit them. The three sample plans come in the five languages. The rules of an edit, and when a translation is worth it: [Languages](i18n.md#your-plans-packs-and-actions-in-several-languages).

**The way back.** A customer who works at their own domain (`app.agency.com`) pays at the page of Stripe. Without help they would come back to your main domain, where they have no session. The front end says where they are with `return_host`:

```json
{ "plan_code": "team", "provider": "stripe", "flow": "redirect", "return_host": "app.agency.com" }
```

It is optional in buying, renewing, changing the plan, the seats and the packs of credits. It counts only if that host opens the active company at that moment; if not, the customer pays the same and comes back to the main domain. The details: [multi-tenant 3.9](multi-tenant.md#39-custom-domain).

| File | What to look at |
|------|-----------------|
| `test/e2e/Translations.e2e.test.ts` | the plans, packs and actions in each language, the console with the original, the receipt that keeps its text |
| `test/e2e/ReturnHost.e2e.test.ts` | every payment comes back to the domain of the company; the one of another company, a made-up one or one that stopped working, never |

### 3.14 The plans in a file: `plans apply` and `plans export`

Everything you sell fits in one file without secrets: the plans with their prices, limits and features, the coupons, the packs of credits and the price in credits of each action. You write it (or the skill `tenshi-billing-setup` does, [Skills](../SKILLS.md)), you look at what would change, and you apply it:

```bash
npm run tenshi plans -- export --file=plans.json             # from the database to a file
npm run tenshi plans -- apply --file=plans.json --dry-run    # what would change; nothing is written
npm run tenshi plans -- apply --file=plans.json              # all or nothing, in one transaction
```

```json
{
  "plans": [
    { "code": "free", "name": "Free", "is_default": true, "limits": { "exports_per_month": 5 } },
    { "code": "pro", "name": "Pro", "translations": { "es": { "name": "Profesional" } }, "limits": { "exports_per_month": 100 },
      "prices": [{ "amount": 700, "currency": "USD", "interval": "month", "trial_days": 14 }] }
  ]
}
```

A complete file to copy: `automation/specs/plans.example.json`. The keys are the ones of `POST /plan/add`, `/plan_price/add`, `/coupon/add` and the admin of the credits, and the rules too, because it is the same code: the audit has every change, as made by the system, and the running servers read the new plans without a restart.

| The file says | What happens |
|---|---|
| The same as the database | Nothing. Run it twice and the second time it says `Nothing to change` |
| Another amount in a price nobody used | The price changes |
| Another amount in a price somebody pays | The old one is **archived**, and who pays it keeps it; a new one is created |
| `prices` without one that exists | That price is archived. `prices`, `limits` and `features` are the whole list |
| A plan with no `limits` (or any other field) | That field stays as it is |
| Nothing about a plan of the database | It stays as it is, and the command says it |
| `"status": "archived"` | The plan is not sold any more, the command says how many subscriptions keep it, and it cannot be undone |
| `"translations": { "es": null }` | Spanish is removed; the other languages stay. A language that is off is not written now, the command says it, and what the database has is kept |
| Other terms in a coupon (`percent_off`, `duration`...) | Refused: people have it already. Archive it and create another code |
| No plan with `is_default` | Refused: without a default plan, who does not pay has **no limit** |
| A typo, a secret, a plan twice | Refused, with every mistake in one list, and nothing is written |

**A product with no free plan** also has a default plan: `"is_default": true`, `"is_public": false` and its limits at `0`.

**Which one do I choose, the file or the screen of the platform?** The file to start, and to take the same plans from `dev` to `prod`: it can be reviewed and it is in your repository. The screen for one change on a Tuesday. If you use both, run `export` before you edit the file, so it does not undo what was changed on the screen. **Is it standard?** Yes: it is "configuration as code", what Terraform does with the servers and the Stripe CLI with its fixtures.

| File | What to look at |
|------|-----------------|
| `test/e2e/PlanFile.e2e.test.ts` | creating everything, the second run without changes, the price somebody pays, the archived plan, the translations, all or nothing |
| `test/unit/PlanFile.test.ts` | the options of the command and the secrets it refuses |

### 3.15 The money always adds up

One rule is above every other one of this module: **money that came in is never lost, and nobody pays for something they do not have.** Everything below is that rule in one case. Why: [ADR 0033](../adr/0033-money-that-came-in-is-never-lost.md).

**What was really paid.** Each period keeps a row in `period_payments` with two amounts: what it is **worth** at the list price and what was **paid** for it (the charge plus the credit the owner used, which had been paid before). Seats added in the middle have their own row. What a payment refunded is subtracted when the row is read. A change of plan gives back the part that was not used **of what was paid**, never of the list price. It is never more than the list price, never more than what was paid, and 0 when nothing was paid.

Moving from a plan of US$30.00 to one of US$90.00 on day 10 of 30 (20 days are left):

| What was paid for the period | What is left of it | Charge of the change |
|---|---|---|
| 30.00, the list price | `30.00 × 20/30 = 20.00` | `90.00 − 20.00 = 70.00` |
| 15.00, with a coupon of 50 % | `15.00 × 20/30 = 10.00` | 80.00 |
| 30.00, and 12.00 was refunded | `18.00 × 20/30 = 12.00` | 78.00 |
| 20.00, and 10.00 of credit of the owner | 20.00 (the credit was money too) | 70.00 |
| nothing: a coupon of 100 %, everything refunded, a period the platform gave | 0.00 | 90.00 |

The quote and the change run the same function, so the screen shows what is charged.

**The credit belongs to the owner, not to a subscription.** What is left over, and what paid for something that could not be delivered, is the **credit of the owner**. `GET /me/subscription` shows it by currency, also without a subscription:

```json
"owner_credit": [{ "currency": "USD", "amount": 2500, "amount_display": "25.00" }]
```

- **Every charge uses it**: a renewal, a purchase and paying early. With 25.00 of credit, buying a plan of 90.00 charges **65.00**. With 120.00 nothing is charged (`payment: null`) and 30.00 stay.
- **It never leaves less than a provider accepts.** A plan of 10.00 with 9.80 of credit would leave 0.20, which no card provider takes: 9.50 are used, **0.50** are charged and 0.30 stay (`PLANS.MIN_PRORATED_CHARGE`).
- **When it covers the whole period, the plan renews by itself**, paid by hand or with a saved card (see "Nothing to pay" below).
- **It pays once.** Two transfers of 2.00 opened with the same credit of 5.00 (the plan costs 7.00): the first one approved renews the plan; the second one, without that credit, does not pay another month, so its 2.00 are credit again.
- **It moves with the owner**: another plan, a plan that ended and is bought again months later, a complimentary plan.
- **Two currencies are never added up.** The credit in another currency (from before the project changed `PAYMENTS.CURRENCY`, see [3.17](#317-one-currency-for-the-whole-project)) stays with the owner and comes back when it buys in that currency.
- The time left of a plan that another **purchase** replaces becomes credit for the next charge. To use it in the same charge, change the plan (`POST /me/subscription/change`).
- With credit (as with a coupon) **Tenshi renews, not the provider**: the subscription of Stripe or PayPal always charges its full price.

**The total of a purchase, before buying.** With a credit the price of the plan is no longer what is charged, so the checkout asks `GET /me/subscription/quote`. It runs the **same code** as `POST /me/subscription` (`purchaseChargeOf`), so the number on the screen is the number of the payment, and it writes nothing: no coupon is redeemed and no trial starts. Team costs 7.00 per seat; a company with 10.00 of credit buys 5 seats with a coupon of 10 %:

```json
{ "plan_code": "team", "price_id": 14, "currency": "USD", "unit_amount": 700, "quantity": 5, "subtotal": 3500, "discount": 350, "coupon_code": "WELCOME10",
  "credit": 1000, "total": 2150, "total_display": "21.50", "renews_current": false, "period_start": "2026-12-01T10:00:00.000Z", "period_end": "2027-01-01T10:00:00.000Z", "trial": null }
```

- `total: 0` with `trial: null`: the credit (or the coupon) covers it, and the purchase starts with no payment.
- `total: 0` with `trial: { days: 14, first_charge_at, first_charge: 4500 }`: nothing today; 45.00 when the trial ends. `period_start` is that day.
- `renews_current: true`: the owner already has this plan, so it pays one more month after the one in course.
- The errors are the ones of the purchase, with the same texts: seats that do not fit answer `409 plan_over_limit`.

*Which one do I choose?* To buy a plan: `/me/subscription/quote`. To go from one plan to another with a subscription running: `/me/subscription/change/quote` (it gives back what was not used). To explain why a coupon is not valid: `/me/coupons/quote`.

**The same plan in another currency starts again.** Someone with Team in dollars who buys Team in euros gets a new subscription in euros, and what was left of the month in dollars is credit in dollars. Before, the two were one subscription and the dollars would have been given back as euros.

**A charge too small to collect is remembered.** With seats of US$7 and 2 days left of 30, one more seat costs 46 cents: no provider takes it, so it is added and nothing is charged. The next seat of the same period costs its 47 cents **plus those 46**: 0.93. Twenty raises of one seat pay what one raise of twenty pays; at most one minimum is given away in each period.

**When a subscription ends or is replaced, the provider stops charging it. Always.** It is one place (`ProviderEndings`): the ending is written in `provider_subscription_endings` in the same transaction that ends the subscription in Tenshi, the provider is asked after the commit, and the job asks again until the provider confirms it ("it does not exist" counts). It covers a complimentary plan on top of a paid one, another plan, the same plan with another provider, the cancel of the platform, the end of the grace days and the company that closes. A charge that was already on its way is kept: payment, receipt and credit of the owner.

**When the provider renews, the provider rules.** A subscription Stripe or PayPal renews by itself:

| When | What happens |
|------|--------------|
| The period ends | It stays `active`: the provider charges a little later (Stripe closes its invoice about an hour after) |
| The provider says it charged | The next period starts, with **the dates of the provider**: a month that started on January 31 ends on February 28 and then on March 31, not on March 28 |
| The provider says the charge failed | `past_due`, and the notice "we could not charge your plan" |
| 3 hours without news | Tenshi asks the provider (a webhook that never came) and applies what it answers |
| `PLANS.GRACE_DAYS` without an answer | `past_due`, and the notice asks to pay: it never says that a charge failed, because none did |

**"Your next charge is US$35.00 on January 10", also when the provider renews.** `subscription.next_charge` has the price × the seats (or the ones of the downgrade that waits), with `charged_by: "provider"`; the date is `current_period_end`. There is never a discount nor a credit in it, because the provider knows neither: when one applies, Tenshi ends the subscription there and charges the lower amount. In **one case** it is still `null`: a subscription with no price of its own (`price_id` null, made before the prices existed) that a provider renews. The amount lives only at the provider, and the price the plan sells today may be another one: a number that can be wrong is worse than none.

| `charged_by` | Who charges | What to show |
|---|---|---|
| `provider` | Stripe or PayPal, by themselves | "Your next charge is ... on ..." |
| `saved_method` | Tenshi, with the saved card | The same |
| `customer` | Nobody: the owner pays | "Pay ..." (`POST /me/subscription/renew`) |
| `none` | Nobody, because `total` is 0: the credit or the coupon covers it | "Your plan renews by itself on ...: nothing to pay" |

**Nothing to pay: it renews by itself.** A plan of 200.00 a month paid by hand, with 250.00 of credit. When the period ends, the job `tenshi:subscriptions` renews it with a charge of 0 (its row in `subscription_free_charges`, no payment) and 50.00 of credit stay. The next one costs 150.00: it is paid as always. Asking for a payment of 0.00, and ending the plan of a customer that has 250.00 with us, would make no sense.

| The credit or the coupon... | What happens at the end of the period |
|---|---|
| covers all of it | It renews by itself, and a saved card is not charged. Also at the end of a free trial |
| covers a part | As always: the rest is paid by hand or with the saved card |
| covers it later, when the plan is already `past_due` | It renews in the next run of the job |
| covers it, and the owner canceled | It ends on its day, and the credit is still the owner's |
| does not matter: the provider renews it, or it is a prepaid plan | Nothing changes |

**The same day everywhere.** A period that ends on December 24 at 9 pm in Costa Rica is already the 25th in UTC. The emails and the receipts write their dates in `PLANS.TIMEZONE`; a web that writes them with the time zone of its server, or of the browser, shows another day. `GET /app/capabilities` says the zone in `billing.timezone` (public: no sign-in), and every billing date is written with it:

```ts
new Intl.DateTimeFormat("es", { dateStyle: "long", timeZone: capabilities.billing.timezone }).format(new Date(subscription.current_period_end)); // 24 de diciembre de 2026
```

A notice of a failure that arrives **after** that period was paid changes nothing. The period and its payment are saved together, and the same invoice extends once, even if it is told twice at the same moment.

**The last purchase that was asked stays.** Two purchases can wait for their money at the same time (two transfers). What counts is the day each one was **asked**, never the day it was approved:

| Asked on Monday | Asked on Tuesday | Approved | What the company has | Credit |
|---|---|---|---|---|
| Big, a month (90.00) | Big, for life | in any order | Big for life | what was not used of the month |
| Big, a month (90.00) | Team, 3 seats (21.00) | in any order | Team with 3 seats | what was not used of the month |

A free trial is not a purchase, and a purchase that a coupon covered (no payment) is.

**Another price of the plan, bought during its free trial.** In the trial of Team by the month, the company buys Team by the year by transfer. Approved **during** the trial, the year starts when the trial ends and no free day is lost. Approved **after** it ended, the year starts at once. If the first month was paid in between, the year stays too and what was not used of the month is credit. It is saved as a purchase (`purpose: "subscription"`): only a payment of the price the subscription has is a `renewal`. One that was already waiting when you updated is read in the same way.

**What was paid late.** A payment can arrive after what it bought is not possible any more. It is always saved, with its receipt, and it buys what it can:

- **A change asked on day 10 and paid on day 35, after the renewal was paid too:** the new plan starts when it is paid, and what is left of the renewal goes back to the owner as credit.
- **Another plan took its place, the company closed, or the seats were for days that are gone:** the whole payment is credit of the owner, and an error in the log tells the platform which payment, why and how much.
- **A renewal of Team with 2 seats, approved after the company went up to Big:** nobody goes down. The 14.00 are credit, and the company keeps Big. The same when only the seats went up, and with a purchase of the same plan at a price that is not the one of the subscription any more: a payment renews only what the subscription has now, or the downgrade that waits for the next period.
- **Two changes asked from the same point, and both paid:** one from 2 to 10 seats and one from 2 to 4. The first one approved applies. The other started from 2 seats and there are 10 now, so its money is credit. A change applies only when the subscription is still the one it was asked for; twice "2 to 10" charges the raise once.
- **Approved while the company is suspended:** the clock is stopped. Suspended with 12 days left and reactivated two weeks later, the period has those 12 days, and then the month that was paid. Nothing is lost and no suspended day is given away.

**Another way to pay the same plan.** A customer with 20 days left of a month of 30.00 buys the same plan by the year. It is another price, so it starts now, and the 20.00 not used are credit for the next charge, as with any other plan (`renews_current: false` in the quote). Buying the **same** price again adds one more period after the one in course (`renews_current: true`). A plan **for life** has nothing left to buy: the purchase of that plan and its quote answer `409` with `data.reason: "lifetime_plan"`, whatever the price.

**Canceling at the end, and undoing it, reach the provider whoever does it.** The owner, the platform (`PUT /subscriptions/:id`) and the closing of a company use the same path:

| What is done | At the provider | In Tenshi |
|---|---|---|
| Cancel at the end of the period | It is told to stop at the end (Stripe), or it is ended now (PayPal, which has no "at the end") | It runs until the end of what was paid |
| Undo it, and the provider goes on | It renews again | Nothing else changes |
| Undo it, and the provider says it cannot (it already ended it) | It is left | **Tenshi renews.** The notice "your plan is still active" says that the next period is not charged by itself: pay it, or save a card |
| Undo it, and the provider does not answer | Unknown: it may have done it | Nothing changes: the answer is the error of the provider, and the owner can try again. If nobody does, the job tells the provider to end it again, so both say the same |

So there is never a subscription that Tenshi believes alive and its provider ends, nor one that Tenshi ends and its provider goes on charging.

**A refund takes back the credit that payment became.** `payment_credits` keeps, for each payment, how much of it became credit. A refund of that payment takes back, in the same transaction, the smallest of three numbers: what is refunded, what became credit, and the balance the owner has left. It is the same for a refund made in Tenshi and for one the provider reports (its dashboard), and a notice that comes twice counts once.

| A renewal of 56.00 that became credit | Balance before | Refunded | Balance after |
|---|---|---|---|
| Nothing was used | 56.00 | 56.00 | 0.00 |
| In two parts | 56.00 | 20.00 | 36.00 |
| 46.00 already paid something else | 10.00 | 56.00 | **0.00**, never less; the log of errors says that 46.00 were already used |

What was already used is not charged again by itself: the platform reads the error and decides. The same when the credit paid a change of plan at once.

**A refund counts once, whoever tells it.** A provider does not say "I refunded 10.00": it says "25.00 of this payment are refunded". Before writing anything new, Tenshi closes its own refunds that were still without an answer, and only the rest is a refund of the panel:

| Open in Tenshi | The provider says | What is written |
|---|---|---|
| 10.00 and 15.00 | 25.00 in total | Both are closed as done. Nothing new: 25.00 |
| 10.00 | 25.00 in total (15.00 were made in its panel) | The 10.00 are closed, and 15.00 are added: 25.00 |
| 10.00 | 10.00 in total | The 10.00 are closed |
| 15.00 and 15.00 | 15.00 in total, and it knows only the second one | The second one is closed. The first one stays open, and the reconciliation closes it as not done: 15.00 |

With more than one way to read the number, the provider is asked about each open refund. After that, or if it cannot answer, the oldest ones that fit are closed. What the payment has refunded is always the total the provider says, never more, and a refund that was closed is not asked nor counted again.

**An unpaid change blocks nobody.** When its payment fails, is canceled or expires, the change is released and the owner can ask for another one. The job releases the ones that were stuck before 2.1.

*Which one do I choose?*

| If you want to... | Do this |
|---|---|
| Give a customer its money back | Refund the payment. What is refunded stops being credit, in the balance and in a later change |
| Give a customer something for free | A coupon, or a complimentary plan ([3.11](#311-complimentary-plans-and-the-billing-emails)). Neither can be turned into credit |
| Move a customer to another plan and keep what it paid | `POST /me/subscription/change`: the time left pays the new plan in the same charge |

**A database that already had customers.** The migration `MoneyRules` writes what was paid for the periods that are not over, from the payments, the charges of 0, the changes and the recorded periods:

- the period in course, minus its coupon (a refund is read from its payment);
- the seats added in the middle of it, each raise with its own payment: one that was refunded does not come back as credit;
- **the next ones paid early, each one with its price**: a customer who paid January on December 20 keeps the credit of both months;
- every period of a prepaid plan that is not over;
- nothing for a gift or a free trial, because nobody paid.

The credit an older version left on a subscription that ended (there it was never used) goes to the current one **in the same currency**; without a current one it waits for the next purchase. When a provider renews that subscription, the job `tenshi:subscriptions` ends it there, because the provider would charge the full price and never use the credit. It can run again: what is written is not written twice.

**What it does not do.** A refund does not take back the credit that was already used: the log of errors says how much, and a person decides. A refund the provider has not confirmed yet does not count until it does. A lifetime plan gives nothing back when it changes. Canceling from the platform, or giving a complimentary plan, does not turn the days left into credit: refund the payment when you mean to.

Migration `MoneyRules`: the tables `period_payments`, `payment_credits` and `provider_subscription_endings` and the column `subscription_changes.paid_up_to`. It registers what was paid for the periods that are not over, moves the credit of the subscriptions that ended (see above) and deletes nothing.

| File | What to look at |
|------|-----------------|
| `test/e2e/MoneyAtTheProvider.e2e.test.ts` | a declined card and then one that pays in the same page, what cannot be delivered is credit, the provider stops charging in every ending, and is asked until it confirms |
| `test/e2e/MoneyPurchaseOrder.e2e.test.ts` | another price of the plan bought during its free trial (approved before its end, after it, with a month paid in between), and two purchases approved in both orders |
| `test/e2e/MoneyNothingToPay.e2e.test.ts` | the next period that a credit or a coupon covers: it renews by itself, its notices ask for nothing, and the cases that go on as before |
| `test/e2e/MoneyLatePayments.e2e.test.ts` | the renewal paid after the company went up, two changes paid from the same point, a payment approved during a suspension |
| `test/e2e/MoneyCancelAtTheProvider.e2e.test.ts` | canceling at the end and undoing it, by the owner, the platform and the closing: what the provider is told, and who renews when it cannot |
| `test/e2e/MoneyFormsAndRefunds.e2e.test.ts` | another way to pay the same plan, a plan for life, and the refund of a payment that became credit (in Tenshi, from the provider, twice, at the same moment); the refunds without an answer and the total the provider tells |
| `test/e2e/MoneyOfTheOwner.e2e.test.ts` | the credit with a coupon, a refund, seats and credit used; a change paid late; the credit that moves with the owner; twenty small raises; the unpaid change; the manual payments the platform decides |
| `test/e2e/PurchaseQuote.e2e.test.ts` | the quote and the payment of the purchase with the same number (seats, coupon, credit, trial, another currency), the same errors, and `next_charge` when the provider renews |
| `test/e2e/MoneyRulesMigration.e2e.test.ts` | the rows an older version did not write, rebuilt by the migration exactly as the code writes them, and its credit moved once |
| `test/e2e/MoneyRenewals.e2e.test.ts` | the period and its payment together, canceling a payment that was charged, the renewals of the provider, its dates, the late notice of a failure |
| `test/unit/PaidPeriods.test.ts` | what was paid for a period and what is left of it |
| `test/unit/PaymentEffect.test.ts` | what a payment does when it arrives: it starts, renews or replaces the subscription, or it is credit |

### 3.16 What a plan can include, by name

Nobody has to know a code by heart to make a plan. **Each module declares what it asks a plan for**, with its name and one line in every language, and the editor of plans of the platform shows the list: features as switches by group, limits as numbers that say what an empty field means, and the kinds of credits.

| Where it comes from | What it is |
|---|---|
| `planFeatures`, `planLimits`, `creditTypes` of `defineModule` | What the modules that are on declare. Tenshi's own ones write their texts in `tenshi/data/json/i18n/plans.<language>.json`. |
| `FEATURE_FLAGS` of the configuration | A plan may include a flag too: it appears under "Of your app" with its `DESCRIPTION`. |
| The plans that exist | A code a plan already has and nobody declares is **never lost**: it is listed with `declared: false`, apart. |

`GET /plan/options` (permission `plan.get_all`, texts by `Accept-Language`) answers it:

```json
{
  "groups": [{ "key": "company", "name": "The company and its brand" }],
  "features": [{ "code": "branding", "name": "Its logo and its colors", "description": "…", "group": "company", "declared": true, "available": true }],
  "limits": [{ "metric": "uploads.max_file_mb", "period": "lifetime", "name": "Largest file, in MB", "when_empty": "default", "default_value": 25, "max": null, "…": "…" }],
  "credit_types": [{ "type": "ai", "name": "AI credits", "…": "…" }]
}
```

`available: false` means the configuration of the project does not use it now (custom domains are off, webhooks are open to every plan…), so it changes nothing in a plan: the editor offers it only in a plan that already has it. `when_empty` says what a plan **without** that limit means: `unlimited`, `none` (it is not included) or `default` (the value of the configuration).

**Your application declares its own** in its module, and everything else follows: the editor lists it, and the price page, the usage page and the notices use its name in the language of who reads.

```ts
export const matchesModule = defineModule({
    name: "matches", version: "1.0.0", description: "…",
    planFeatures: [{
        code: "priority_matching",                       // what requireFeature("priority_matching") asks for
        texts: { en: { name: "Priority matching", description: "First in the line." }, es: { name: "Prioridad en las partidas" } },
    }],
    planLimits: [{
        metric: "matches_per_week",                      // what spendQuota or requireQuota counts; the end says the period
        texts: { en: { name: "Matches" } },
        // whenEmpty: "unlimited" (the default), "none" or "default" with defaultValue: () => number
    }],
    creditTypes: [{ type: "sms", texts: { en: { name: "Text messages" } } }],
});
```

English is required and is what a language without its text reads. `group` puts it under another heading (`company`, `connections`, `files`, `ai`, `app`, or one of yours), and `available: () => boolean` says when it counts. A wrong declaration stops the start with the name of the module. `GET /plans`, `GET /me/subscription` and `GET /me/usage` carry the same names (`feature_names`, and `name` in each limit and credit).

**Declaring a limit does not enforce it**: the route has to count. With `--plan-limit` the generator writes both things; in a route of yours, see [Quotas](#3-how-it-works-inside). A full example is in [SaaS models 2.5](../SAAS-MODELS.md#25-one-company-with-its-own-brands). A feature is one line in the route, and the ones whose plan does not have it get a `404`: `this.router.get("/reports", requireFeature("reports"), handler)`, from `@TenshiJS/middlewares/FeatureFlagMiddleware`. The periods of a limit (`_per_day`, `_per_week`, `_per_month`) begin at midnight **UTC**; the web shows that moment in `PLANS.TIMEZONE`.

> **Which one do I choose?** A **feature** when a plan has it or does not have it (reports, your own domain). A **limit** when every plan has it and the big ones have more (people, exports). A **kind of credits** when each use costs you money and you want to sell more of it (AI, SMS).

### 3.17 One currency for the whole project

Every plan price, pack of credits and coupon with an amount is in **one currency**, the one of the project: `PAYMENTS.CURRENCY`, US dollars (`USD`) by default. The forms of the platform show it as a text and never offer another one: `GET /app/capabilities` tells the web which one it is (`billing.currency`).

- **A customer pays with any card.** A customer in Costa Rica has a card in colones: the provider charges 7.00 US dollars and the bank of the customer turns them into colones on its statement. It is the usual way of a SaaS that sells in many countries: GitHub, for example, charges in US dollars everywhere.
- **Prices in the money of each customer are a setting of the provider, not of Tenshi.** Some providers can show the price in the local money and convert it underneath, for example the [Adaptive Pricing](https://docs.stripe.com/payments/checkout/adaptive-pricing) of Stripe. Turn it on at the provider: Tenshi keeps charging and counting in its one currency.
- **The API.** `currency` may be left out of `POST /plan_price/add`, `PUT /plan_price/edit`, `POST /credit_pack/add` and `POST /coupon/add` (an amount coupon): it is the one of the project. The same code in any case is accepted. Another one is refused with `400`, a message that says why, and `data.errors` `[{ "field": "currency", "code": "invalid", "params": { "currency": "USD" } }]`. The answers keep their `currency`.
- **Changing it.** `PAYMENTS.CURRENCY` is read live. What was sold before stays in its currency (nothing is converted): its subscriptions renew in it, and the credit of an owner in each currency is kept apart ([3.15](#315-the-money-always-adds-up)). New prices, packs and coupons are in the new one, so choose it before you sell.

```bash
curl -X POST http://localhost:3000/plan_price/add -H "Authorization: Bearer {{admin_token}}" -H "x-api-key: {{api_key}}" -H "Content-Type: application/json" \
  -d '{ "plan_id": 140, "amount": 700, "interval": "month" }'
# "currency": "USD" in the answer: 700 = 7.00 US dollars a month
```

> **Which one do I choose?** Keep `USD` when your customers are in several countries, or when you do not know yet: it is what they already pay for other software. Choose your local currency (`CRC`, `MXN`, `EUR`…) only when every customer pays in it, for example a SaaS for the shops of one country with a provider of that country.

## 4. Why it was built this way

- **The catalog is data, not configuration.** A price change in a JSON file needs a deploy and cannot be audited or run by an admin. In tables it is audited and live. Cost: a cache with an invalidation stamp, and rules such as "a used price is never edited", because old customers must keep what they bought.
- **Integers in minor units, `BigInt` in the middle.** `0.1 + 0.2` is not `0.3`. An amount times milliseconds can pass the safe range of a number. So the proration is exact to the cent and never gives a cent that was not paid (the credit is rounded **down**, and it comes from what was paid, not from the list price: [ADR 0033](../adr/0033-money-that-came-in-is-never-lost.md)).
- **The owner is a concept, not a user.** `current_owner` is the user in `single` and the organization in `multi`, so the same tables work in both modes ([ADR 0003](../adr/0003-same-schema-single-and-multi-tenant.md)). A subscription per user would make "my team has the Pro plan" impossible.
- **Quota inside the `UPDATE`.** "Read the counter, compare, then write" has a race: two requests read 49 and both write 50. Putting `used + n <= limit` in the `WHERE` of the `UPDATE` lets the database decide.
- **One trial per owner, enforced by a unique key.** A check in code ("did this user have a trial?") is a race when requests are parallel; the unique index is not. Discarded: one trial per plan (a user could try every plan for free).
- **A coupon locks its own row.** The alternative is "count the redemptions, then insert", which lets 10 parallel requests all see 2 of 3. Cost: redemptions of the same coupon wait for each other, which is fine for a rare action.
- **Billing never talks to Stripe or PayPal.** It asks `payments`, so billing can be tested with the fake provider, and payments serves other purposes (see the module's `registerPaymentPurpose`).

## 5. What it protects

- **Double charges and double changes**: the mandatory Idempotency-Key plus unique rows ([ADR 0005](../adr/0005-mandatory-idempotency-key.md)).
- **Price tampering**: the amount is never read from the request; an `amount` in the body changes nothing.
- **Over-consumption**: atomic quotas under 30 parallel requests.
- **Coupon abuse**: exact total and per-owner limits with 10 requests at once, expiry, plan and price targeting, and a redeemed coupon cannot be deleted (`409`).
- **Cross-tenant leaks**: subscription, counters, trials, changes, periods and redemptions are tenant tables; another organization's subscription answers `404`, also through the admin routes.
- **Orphan states**: a free trial, a failed renewal and an expired prepaid plan all have an explicit state (`trialing`, `past_due`, `expired`).
- **Rounding disputes**: the credit is `floor`, so the company never refunds a cent it did not collect.
- **Money without an owner**: a payment that cannot be delivered any more is credit of its owner, with its receipt and an error in the log; a subscription that ends in Tenshi ends at the provider too.
- **Common mistake avoided**: storing prices as floating point numbers.

## 6. Study the tests

| File | Look for |
|------|----------|
| `test/e2e/BillingPlans.e2e.test.ts` | `the admin creates plans and prices (a customer gets 403); every change is audited; a used price answers 409`; `a free trial is given once per account: 10 requests at the same time give 1, and canceling does not give another`; `10 redemptions of a coupon with 3 places at the same moment: exactly 3 enter; the discount is taken off the charge`; `a change of plan: 10 identical requests give 1 change and 1 payment, the prorated charge is exact; a downgrade waits for the end`; `a period publishes billing.period_started once, with its own id`. |
| `test/unit/BillingProration.test.ts` | `the unused part of the period is rounded down, never more than what was paid`; `upgrade = more per unit of time, compared crossing the products`; the calendar tests (`end of month, 29 February...`); `a percent is rounded down to whole cents`. |
| `test/e2e/BillingMulti.e2e.test.ts` | `the owner of A buys the plan of A; a member without organization.billing cannot pay; B does not see it`; `the counters are of the organization...`; `the coupons redeemed are of the organization...`. |
| `test/integration/Billing.test.ts` | `30 requests at the same time never go over the limit (the limit is in the condition of the UPDATE)`; `maintenance: canceled at the end, renewal queued with a saved method, past_due without one, expired after the grace days`. |
| `test/integration/BillingPeriods.test.ts` | `a prepaid subscription: its next period starts by itself until what is paid ends, then it expires...` and `a lifetime subscription never ends...`. |
| `test/integration/PlansCatalog.test.ts` | `a used price is never edited: archive it and create a new one beside it; a used plan is never deleted`. |
| `test/unit/BillingBasics.test.ts` | `the calendar (UTC)`: ISO weeks across the new year and the end-of-month rules; `quotas: the service and requireQuota`. |

## 7. For interviews

**Q:** Why store money as integers?
**A:** Floating point cannot represent most decimals exactly, and errors add up. Integers in the smallest unit (cents) are exact. Tenshi also uses `BigInt` in the proration because an amount times a time in milliseconds can exceed the safe integer range of a JavaScript number.

**Q:** How do you charge fairly when a customer upgrades in the middle of a month?
**A:** Compute the credit for the unused time of what was **paid** (`floor(paid × unused / period)`: with the list price, a coupon or a refund would become money nobody paid), start a new period now and charge `new price − credit`. The credit is rounded down so the company never returns money it did not collect; a credit larger than the price becomes balance for the next charge.

**Q:** Ten requests redeem a coupon with 3 places left. How do you make exactly 3 win?
**A:** Lock the coupon row with `SELECT ... FOR UPDATE`, check both limits and insert the redemption in the same transaction. The other requests wait for the lock and then see that no places are left. Counting first and inserting later would let all of them pass.

**Q:** How do you give a free trial only once?
**A:** A table with a unique key on the owner. The first insert wins even if 10 requests run at once; the rest hit the unique constraint. A check in application code would race.

**Q:** Why is the "owner" of a subscription not simply the user?
**A:** In a B2B app the plan belongs to the company. Tenshi stores `current_owner`: the user in single mode, the organization in multi mode, so the same code and tables serve both and the members share the plan and the quota.

## 8. Try it yourself

The money and the calendar are pure functions, so this needs no database:

```bash
npx jest test/unit/BillingProration.test.ts test/unit/BillingBasics.test.ts
```

Observe `the unused part of the period is rounded down, never more than what was paid` and `end of month, 29 February and counts of day, week, month and year` in the list of passing tests.

Then, with the app running (`npm run dev`, provider `fake` on, which is the case in the sample config): call `GET /plans`, subscribe to `pro` with `payment_method_token: "fake_tok_success"` and a fresh `Idempotency-Key`, and call `GET /me/subscription` and `GET /me/usage`. Repeat the same `POST` with the **same** key and body: you get the same payment, not a second charge. Change one field of the body and keep the key: `422`.

---
**Previous:** [Multi-tenant (organizations)](multi-tenant.md) · **Next:** [Payments and reconciliation](payments.md) · **Index:** [Documentation index](../README.md)
