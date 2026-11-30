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

Billing answers "what did this customer buy, until when, and what may they do with it?". It has **plans** (Free, Pro...), **prices** of each plan, **subscriptions** of customers, **limits** (quotas) such as "50 matches per week", **trials** and **coupons**.

Billing does **not** move money. When a plan must be paid, billing asks the `payments` module ([payments guide](payments.md)), and a successful payment starts the subscription. Plans, prices, limits and coupons are **rows in the database**, so you change them with the admin API, not with a deploy.

## 2. A small, complete example

**The public catalog.** `GET /plans` (API key only, no JWT) shows what can be bought. This is the plan Pro of a fresh database (the list also has `free`; shortened here):

```bash
curl http://localhost:3000/plans -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "plans": [
      {
        "id": 2, "code": "pro", "name": "Pro", "description": "Everything, every week",
        "price": 700, "price_display": "7.00", "currency": "USD", "interval": "month", "trial_days": 0,
        "prices": [
          { "id": 1, "type": "recurring", "amount": 700, "amount_display": "7.00", "currency": "USD",
            "interval": "month", "interval_count": 1, "period_count": null, "trial_days": 0, "status": "active" }
        ],
        "features": ["priority_matching"],
        "limits": [{ "metric": "matches_per_week", "limit": 50, "period": "week" }],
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
| `prices[].type` | `recurring` (renews), `prepaid` (N periods paid at once) or `lifetime` (one payment). |
| `limits[]` | Quotas. `metric` ends in the period: `matches_per_week`. |
| `features[]` | Feature flags the plan includes. |
| `default_plan` | The plan of users without subscription. |
| `payment_providers` | The providers that are on, with their flows. |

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
    "metrics": [
      { "metric": "matches_per_week", "period": "week", "limit": 50, "used": 0, "remaining": 50,
        "resets_at": "2026-12-07T00:00:00.000Z" }
    ]
  },
  "info": "Get Entry Successful"
}
```

**Admin: a plan and a price.** The admin needs the permissions `plan.*` and `plan_price.*` (a customer gets `403`).

```bash
curl -X POST http://localhost:3000/plan/add -H "Authorization: Bearer {{admin_token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" \
  -d '{ "code": "starter", "name": "Starter", "limits": { "matches_per_week": 10 }, "features": ["exports"], "credits": { "ai": 300 } }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "id": 140, "code": "starter", "name": "Starter", "description": null,
    "price": 0, "price_display": "0.00", "currency": "USD", "interval": null, "trial_days": 0,
    "prices": [], "features": ["exports"],
    "limits": [{ "metric": "matches_per_week", "limit": 10, "period": "week" }],
    "credits": [{ "type": "ai", "credits": 300 }],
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
    "id": 232, "plan_id": 140, "type": "recurring", "amount": 1000, "amount_display": "10.00", "currency": "USD",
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
      "id": 96, "subscription_id": 1047, "from_price_id": 234, "to_price_id": 233,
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

**Who is the customer?** In `single` mode the owner of a subscription is the **user**. In `multi` mode ([multi-tenant guide](multi-tenant.md)) it is the **organization**: all members share its plan and its quotas, and only a member with the permission `organization.billing` (admin and owner roles) can pay, change or cancel. A plain member who tries to pay gets `403`; a member of the organization sees `"plan": "pro"`; **another** organization still sees the default plan with `"subscription": null`.

## 3. How it works inside

**The tables** (migrations in `tenshi/migrations/billing/`):

| Table | What it holds |
|-------|---------------|
| `plans`, `plan_prices`, `plan_limits`, `plan_features`, `plan_credits` | The catalog. `plan_credits` is read by the [credits guide](credits.md). |
| `subscriptions` | One current subscription per owner (`current_owner`, `tenant_id`). |
| `usage_counters` | The quota counters per owner, metric and period. |
| `billing_trials` | One row per owner that had a trial (unique `owner_id`). |
| `subscription_changes` | Each change of plan, with its Idempotency-Key (unique). |
| `subscription_periods` | One row per period of a subscription (unique on subscription and start). |
| `coupons`, `coupon_redemptions` | The coupons and who redeemed them. |

**The catalog in memory.** `PlanCatalog` reads the five tables into memory, because quotas and feature flags are read on many requests. It reloads only when the version stamp `plans` moves (`PLANS.CACHE_CHECK_SECONDS`, 1 s), the same mechanism as the permissions ([ADR 0015](../adr/0015-cross-process-invalidation-stamps.md)). Every admin change runs in a transaction, moves the stamp and publishes an audited event (`plan.created`, `plan_price.archived`, `coupon.deleted`...).

**Price types** (`tenshi/billing/Periods.ts`): `recurring` has `interval` (day, week, month, year) and `interval_count`; `prepaid` pays `period_count` periods at once, the next period starts by itself and the subscription **expires** at the end (a notice event `subscription.expiring` goes out `PLANS.EXPIRY_NOTICE_DAYS` before); `lifetime` is one payment and never ends, with monthly periods inside (so a credit system can give credits each month). Period ends respect the calendar: a month after Jan 31 is the last day of February, and the zone is `PLANS.TIMEZONE`.

**A used price is never edited.** If a subscription or a payment points to a price, `PUT /plan_price/edit` answers `409` and tells you to **archive** it (`POST /plan_price/archive?id=`) and create a new one beside it. A plan in use cannot be deleted either. Old customers keep what they bought.

**Buying** (`POST /me/subscription`): the controller reads the owner (user, or organization in multi; with `organization.billing`), picks the price (`price_id`, or the plan's default price), applies the coupon if there is one, and calls `PaymentService.startPayment` with the owner's Idempotency-Key. If the final charge is **0** (a 100 % coupon, or credit left over), the plan starts without a payment (`SUBSCRIPTION_STARTED_FREE`). Otherwise the subscription starts **when the payment succeeds** (even later, by webhook).

**Trial once per owner.** The row of `billing_trials` has a unique `owner_id`, so the second request of the same owner cannot create another, even with 10 requests at once (the database decides). Canceling and subscribing again is a paid subscription. In `multi` the trial belongs to the organization.

**Change of plan** (`PlanChangeService`, rules in `Proration.ts`, integers and `BigInt`, never floating point):
1. Only between `recurring` prices of the **same currency**.
2. It is an **upgrade** if the new price costs more *per unit of time* (compared by cross-multiplying, no division).
3. Upgrade: applies now and the period starts again; `credit = floor(old price × unused time / period)`; `charge = new price − credit`. If the credit is bigger than the price, the rest is saved in `credit_balance` for the next charges.
4. Downgrade: scheduled at the end of the period (`PLANS.DOWNGRADE_AT_PERIOD_END`, true); the renewal charges the new price.
5. In a free trial it changes without money.
6. One change per request: a row in `subscription_changes` with the unique key `<owner>:<Idempotency-Key>`, the subscription locked (`FOR UPDATE`) and the key checked again under the lock. Ten identical requests make 1 change and 1 payment.

**Coupons** (`CouponService`): redeeming locks the coupon row (`SELECT ... FOR UPDATE`) and checks the total limit and the per-owner limit **inside the same lock**, so the quota is exact under concurrency. A coupon lowers the **next** charge (signup or renewal); the use is counted when the payment succeeds. A coupon does not discount a prorated charge of a plan change (kept simple on purpose).

**Maintenance.** The job `tenshi:subscriptions` runs every 10 minutes: it renews with a saved payment method (a queue job), sets `past_due` when the charge fails, expires after `PLANS.GRACE_DAYS` (3), cancels those marked `cancel_at_period_end`, rolls prepaid and lifetime periods, and applies scheduled downgrades. Each subscription runs inside `runWithTenant` of its organization.

**The event `billing.period_started`** goes out **once** per period (unique row in `subscription_periods`), with `periodId`, plan, price, owner and organization. A listener, such as the AI credits module, uses `periodId` as its idempotency key.

**Quotas.** A route protected with `requireQuota("matches_per_week", 1)` consumes the quota with one atomic `UPDATE` whose condition contains the limit, so 30 parallel requests never pass it. The answer has the headers `X-Quota-Limit`, `X-Quota-Remaining` and `X-Quota-Reset`. Over the limit it answers `402` ("upgrade your plan") when a better plan exists, or `429` when not.

**Routes.**

| Route | Who |
|-------|-----|
| `GET /plans` | API key only |
| `GET /me/subscription`, `GET /me/usage`, `GET /me/coupons` | any user (in multi, of the organization) |
| `POST /me/subscription`, `/me/subscription/cancel`, `/me/subscription/change`, `/me/coupons/redeem` | any user; in multi `organization.billing` |
| `/plan/*`, `/plan_price/*`, `/coupon/*` | admin permissions `plan.*`, `plan_price.*`, `coupon.*` |
| `GET/POST/PUT /subscriptions` | admin permission `subscription.*` (assign a plan by hand) |

**Config** (`PLANS`, all live): `GRACE_DAYS` 3, `CACHE_CHECK_SECONDS` 1, `DOWNGRADE_AT_PERIOD_END` true, `EXPIRY_NOTICE_DAYS` 7, `TIMEZONE` `UTC`. See [the configuration reference](../CONFIGURATION.md). **Coming from an older 2.0 build:** `PLANS.CATALOG` and `PLANS.DEFAULT_PLAN` moved to the database; the first start imports the old catalog once and warns until you remove the keys ([UPGRADING](../UPGRADING.md)).

## 4. Why it was built this way

- **The catalog is data, not configuration.** A price change in a JSON file needs a deploy and cannot be audited or run by an admin. In tables it is audited and live. Cost: a cache with an invalidation stamp, and rules such as "a used price is never edited", because old customers must keep what they bought.
- **Integers in minor units, `BigInt` in the middle.** `0.1 + 0.2` is not `0.3`. An amount times milliseconds can pass the safe range of a number. So the proration is exact to the cent and never gives a cent that was not paid (the credit is rounded **down**).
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
**A:** Compute the credit for the unused time of the old price (`floor(price × unused / period)`), start a new period now and charge `new price − credit`. The credit is rounded down so the company never returns money it did not collect; a credit larger than the price becomes balance for the next charge.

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
