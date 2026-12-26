# AI credits

> **Modules covered:** `credits`
> **Level:** intermediate  ·  **Reading time:** 14 min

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

Calling an AI model costs real money, so a SaaS needs to limit how much each customer can spend. The module `credits` gives every owner (a user, or an organization in multi-tenant mode) a **wallet** of "AI credits". Before each AI call Tenshi **holds** some credits, and after the call it **charges** what was really used.

If the wallet is empty, the call is refused with HTTP **402 Payment Required** and the model is never called. Credits come from the plan of the subscription (every billing period), from packs bought with the [payments module](payments.md), or from an admin.

## 2. A small, complete example

A new user has no credits. The module is off by default: turn it on with `MODULES.credits = true` in `tenshi-config.json` (it depends on `billing`), run the migrations and restart.

**Step 1. The wallet is empty.**

```bash
curl http://localhost:3000/me/credits \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "owner": { "type": "user", "id": "1ef469bf-877e-4a9a-b78f-897a81b1afb8" },
    "balance": 0,
    "reserved": 0,
    "available": 0,
    "total": 0,
    "expiring_soon": []
  },
  "info": "Get Entry Successful"
}
```

| Field | Meaning |
|---|---|
| `owner` | Who owns the wallet: `user`, or `organization` in multi-tenant mode. |
| `balance` | All credits the owner has, including the ones held right now. |
| `reserved` | Credits held by AI calls that are running. |
| `available` | `balance - reserved`: what can still be spent. |
| `total` | What the available ones are part of, to draw "820 of 1,000 left": the credits given for this period, used or not, plus the packs that still have something left. What was used on credit (the overage) is not in it. |
| `expiring_soon` | Credits that expire within `CREDITS.EXPIRING_SOON_DAYS` (`[{ credits, expires_at }]`). |
| `low` | Whether most of the credits are used (`CREDITS.LOW_NOTICE_PERCENT`, 80 %): the screen warns with the same rule as the notice. |
| `paid_by_agency` | `null` almost always. In the workspace of a client whose agency pays the credits, the name of the agency: then `balance`, `reserved`, `available` and `total` are `null` ([below](#the-clients-of-an-agency)). |

**Step 2. An AI call without credits is refused.**

```bash
curl -X POST http://localhost:3000/ai/chat \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}" \
  -H "Content-Type: application/json" -d '{ "message": "Hello" }'
```

```json
{
  "status": { "id": 18, "message": "Payment Required", "http_code": 402 },
  "data": { "reason": "insufficient_credits" },
  "info": "This needs 5 AI credits and 0 are available: buy a pack (GET /me/credits/packs) or wait for the next period of the plan"
}
```

The `info` says what to do, for humans. A client shows a "buy credits" button when `data.reason` is `insufficient_credits`: the text can change or be translated, the code does not (branching on a stable code is the industry standard for API errors). Every way to run out of credits answers it: an AI call, a run of an agent, the credits routes, `requireCredits(n)` and `.requireCredits(n)`. The full table of reasons is in [billing, refused calls](billing.md).

**Step 3. An admin adds credits.** The call needs an `Idempotency-Key` header (see [idempotency](../GLOSSARY.md#idempotency)): sending the same request twice adds the credits once.

```bash
curl -X POST http://localhost:3000/credits/wallets/user/<user-id>/adjust \
  -H "Authorization: Bearer {{admin_token}}" -H "x-api-key: {{api_key}}" \
  -H "Idempotency-Key: gift-2026-001" -H "Content-Type: application/json" \
  -d '{ "amount": 5000, "reason": "welcome gift" }'
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "entry": {
      "id": 1302,
      "type": "adjust",
      "amount": 5000,
      "balance_after": 5000,
      "reserved_after": 0,
      "available_after": 5000,
      "reason": "welcome gift",
      "reference": "admin:7e4d560b-5d2a-4fde-8965-f499f36e1ebf",
      "created_date": "2026-11-30T00:04:47.000Z"
    },
    "credits": {
      "owner": { "type": "user", "id": "1ef469bf-877e-4a9a-b78f-897a81b1afb8" },
      "balance": 5000, "reserved": 0, "available": 5000, "total": 5000, "expiring_soon": []
    }
  },
  "info": "Credits adjusted"
}
```

| Field | Meaning |
|---|---|
| `entry.type` | The kind of movement (`adjust` here). |
| `entry.amount` | Signed number: positive adds, negative takes. |
| `balance_after`, `reserved_after`, `available_after` | The wallet numbers right after this row. |
| `entry.reference` | Where it came from: `admin:<id>`, `reservation:<id>`, `ai_usage:<id>`, `payment:<id>`. |
| `credits` | The wallet after the change (same shape as `GET /me/credits`). |

**Step 4. The same chat now works, and the ledger tells what happened.**

```bash
curl "http://localhost:3000/me/credits/history?size=10" \
  -H "Authorization: Bearer {{token}}" -H "x-api-key: {{api_key}}"
```

```json
{
  "status": { "id": 1, "message": "Success", "http_code": 200 },
  "data": {
    "rows": [
      { "id": 1306, "type": "consume", "amount": -1, "balance_after": 4999, "reserved_after": 0, "available_after": 4999,
        "reason": "chat fake/fake-chat", "reference": "ai_usage:2792", "created_date": "2026-11-30T00:04:47.000Z" },
      { "id": 1305, "type": "release", "amount": 5, "balance_after": 5000, "reserved_after": 0, "available_after": 5000,
        "reason": "chat fake/fake-chat", "reference": "reservation:295", "created_date": "2026-11-30T00:04:47.000Z" },
      { "id": 1303, "type": "reserve", "amount": -5, "balance_after": 5000, "reserved_after": 5, "available_after": 4995,
        "reason": "chat", "reference": "reservation:295", "created_date": "2026-11-30T00:04:47.000Z" },
      { "id": 1302, "type": "adjust", "amount": 5000, "balance_after": 5000, "reserved_after": 0, "available_after": 5000,
        "reason": "welcome gift", "reference": "admin:7e4d560b-5d2a-4fde-8965-f499f36e1ebf", "created_date": "2026-11-30T00:04:47.000Z" }
    ],
    "pagination": { "total": 4, "page": 1, "size": 10, "total_pages": 1 }
  },
  "info": "Get Entries Successful"
}
```

Read it from the bottom (oldest) to the top (newest). The call **reserved** 5 credits (the estimate), then **released** them, then **consumed** 1 (what the model really used). The balance went from 5000 to 4999. This is the whole idea in four rows.

**The payment of a purchase.** Every row has `payment`: `null`, except a `purchase` row (a pack bought), which carries the payment that bought it, so the history can show "bought with the Visa ending 4242" and open its receipt without another request per row (the whole page is read in one query):

```json
{ "id": 1290, "type": "purchase", "amount": 500, "reference": "payment:812", "action": null,
  "payment": { "id": 812, "reference": "pay_8f2c...", "amount": 150, "amount_display": "1.50", "currency": "USD", "status": "succeeded",
               "method": { "type": "card", "brand": "visa", "last4": "4242" }, "receipt_id": 77 } }
```

| Field | What it is |
|---|---|
| `amount`, `currency` | Minor units and the ISO code, as in `GET /me/payments` (`150` + `USD` = 1.50 dollars). `amount_display` is the text `/me/payments` writes (`"1.50"`). |
| `status` | The payment now: a refunded purchase says `refunded` or `partially_refunded`. |
| `method` | The card or wallet that paid (`type` `card` or `wallet`, `brand`, `last4`), the same shape as `subscription.payment_method`; `null` when the provider did not say (a transfer). |
| `receipt_id` | The id `GET /me/receipts/get?id=` and `GET /me/receipts/pdf?id=` take. `null` without a receipt, and when the viewer may not read the receipts (multi-tenant: no `organization.billing`). The admin wallet shows it always (`GET /payments/{id}/receipt`). |

Other routes of the module (the admin also manages them with the usual CRUD: `/credit_pack/*`, `/ai_credit_rate/*`):

| Route | Who | What |
|---|---|---|
| `GET /me/credits/packs` | any user | The packs on sale (`name`, `credits`, `price` in minor units, `currency`). |
| `GET /me/credits/packs/:id/quote` | the same as the purchase | What that purchase would charge now: `price`, `discount` (of the coupon already redeemed, `coupon_code`) and `total`, each one with its text. It buys nothing. |
| `POST /me/credits/packs/:id/purchase` | any user (`organization.billing` in multi-tenant) | Starts a payment for a pack. `Idempotency-Key` required. |
| `GET /credits/wallets/:ownerType/:ownerId` | `credits.read` | Any wallet and its ledger. |
| `POST /credits/wallets/:ownerType/:ownerId/adjust` | `credits.adjust` | Add or take credits; always audited (`credits.adjusted`). |

## 3. How it works inside

Three ideas: a **wallet**, an **append-only ledger** (rows are only inserted, never edited) and **lots** (where the credits came from and how many are left in each).

```mermaid
sequenceDiagram
    participant C as Client
    participant AI as AIClient
    participant M as Credit meter
    participant W as Wallet (locked)
    participant P as Model provider
    C->>AI: POST /ai/chat
    AI->>M: reserve(estimate)
    M->>W: lock wallet, available >= estimate?
    alt not enough
        M-->>C: 402, provider never called
    else enough
        M->>W: reserved += estimate (ledger: reserve)
        AI->>P: call the model
        P-->>AI: answer + real token usage
        AI->>M: settle(real usage)
        M->>W: release the hold, consume the real cost (ledger: release, consume)
        AI-->>C: 200 answer
    end
```

Step by step:

1. **Estimate.** Before the call, the worst case: the most tokens its input can be (its UTF-8 bytes, plus a little for each message and for the call) and its `max_tokens`, converted to credits with the rate of the model. The real cost is never higher (rule 3 of "Never at a loss", below).
2. **Reserve.** In **one transaction** the wallet row is locked (`SELECT ... FOR UPDATE`). If `amount > balance - reserved` Tenshi throws `insufficient_credits`, which becomes the 402. Otherwise a `credit_reservations` row and a `reserve` ledger row are written.
3. **Call the model.** The provider answers with the real token usage (`ai_usage` row).
4. **Settle.** Again in one transaction: the hold is freed (`release` row) and the **real** cost is charged (`consume` row, with `reference = ai_usage:<id>`). It is rounded **up**, so a call with tokens never costs 0, and it is capped at what is available, so the balance never goes below 0.
5. **If the call fails**, everything is released. If the settle itself fails, the call still returns its answer; the reservation expires by itself after `CREDITS.RESERVATION_MINUTES` and the job `tenshi:credits` (every 5 minutes) frees it.

**Where credits come from**

- **Plan credits.** When the billing module starts a period it publishes `billing.period_started`. The module gives `plan_credits.ai` once per period (the ledger key is `period:<id>`, so a repeated event adds nothing). It uses the durable queue when the module `queue` is on (see [Queue and jobs](queue-and-jobs.md)).
- **The total of a pack, before buying.** `GET /me/credits/packs/:id/quote` runs the sum of the purchase, so the screen shows what is charged. A pack of 19.99 with a coupon of 50 % that was redeemed: `price: 1999`, `discount: 999`, `total: 1000`. A coupon limited to plans or prices takes nothing off a pack, and neither does one that would leave nothing to pay: it stays for another charge. A pack does **not** use the credit of the owner (`owner_credit`), which is for its plan. *Which one do I ask?* `GET /me/coupons/quote?code=&pack_id=` before redeeming a coupon ("what would it do"), this one when it is already redeemed ("what do I pay").
- **Packs.** `credit_packs` are what the admin sells, always in the one currency of the project (`PAYMENTS.CURRENCY`, see [One currency for the whole project](billing.md#317-one-currency-for-the-whole-project)): `currency` may be left out of `POST /credit_pack/add`, and another one is refused with `400`. A purchase starts a payment with the purpose `credit_pack`; the credits are added **inside the same transaction** that marks the payment as succeeded, whichever way it was confirmed (see [Payments](payments.md)). Its name can have [one version per language](i18n.md#your-plans-packs-and-actions-in-several-languages), and `return_host` brings back who buys at the [domain of a company](multi-tenant.md#39-custom-domain).
- **Adjustments.** An admin adds or takes credits with a reason.

**Lots and expiry.** Each period or pack becomes a `credit_lots` row with `remaining`. Consumption takes first from the lots that expire first. With `CREDITS.ROLLOVER = false` (default) the credits of a period end with the period: the job writes an `expire` row. A pack expires `CREDITS.PACK_EXPIRY_MONTHS` after its payment (12 by default; `0` = never); adjustments never expire.

**Only the lots of the packs.** A free plan that uses a model that costs money (`AI.FREE_PLAN_PAID_MODELS` "packs", see [AI and agents](ai-and-agents.md)) holds its reservation with `lot_source = "purchase"`: it is held only while the lots of the packs have enough free credits, nothing is lent for it, and the settlement takes only from those lots. The credits of the plan never pay a model that costs money on a free plan.

**Rollover per plan.** A plan may keep the credits a period did not use: `credits_rollover: { "ai": 1000 }` in `POST /plan/add` or `PUT /plan/edit` (and in the plans file) is the most credits that pass to the next period. When a period ends, the job moves what is free, up to that number counting what the wallet already carries, to a lot `rollover` that lasts until the end of the next month; the rest expires (`expire`, with "N passed to the next period" in its reason). It only happens while the subscription is paid and active on that plan, or on one that gives at least as many credits. A free trial, a free period, a downgrade, a cancellation or the end of the plan keep nothing (`subscription.changed` downgrade, `subscription.canceled` now, `subscription.expired` expire the lots `rollover`). `GET /plans` shows `rollover_max` in each credit.

**Periods longer than a month.** The credits of a plan are given each month: an annual price gives the first month when the period starts and the job gives the next ones (keys `period:<id>:m<k>`, once each), each one expiring a month later. **Free trials** give the credits of the plan only while every model costs nothing; with paid models, as many as `CREDITS.TRIAL_AI_BUDGET_USD` pays (0 by default: none). `GET /ai/margins` shows `trial_budget_usd` and `trial_credits_max`, the cost of getting a customer, apart from the margin.

**The credits of the free plan.** The plan everybody starts with (`is_default`) can give credits too: write them in the plan, as in any other. Who never paid has no subscription, so its month is counted from the day the company was created (without companies, the day of the person): created on November 3, its credits come on the 3rd of each month. A new company has them at once; the job gives the next ones.

- *Once a month, never twice*: the ledger has the key `free:<owner>:<first day>`, also with two servers at the same time.
- *They do not pile up*: what is left ends with the month, also with `CREDITS.ROLLOVER`. A month the platform was turned off is not given later.
- *Not in a month a paid plan already gave credits*: who goes down to the free plan keeps what it had, and the free ones start with its next month. Going up and down does not make credits.
- *Not to the clients an agency pays for*: they have the plan of the agency.
- *Example.* The number is the one the super admin writes in each plan: the sample free plan gives `0`, and `0` turns it off. Say the super admin writes 50 in the free plan: a bakery signs up on the 3rd, uses 20 and has 30 left on the 2nd; on the 3rd it has 50 again, not 80.

#### The clients of an agency

An agency that pays the plan of its clients (`TENANCY.SUB_ACCOUNT_BILLING: "parent"`) also pays the credits they use. That is `TENANCY.SUB_ACCOUNT_CREDITS: "shared"`, the default: there is **one wallet, the one of the agency**, and every client uses it.

```text
Café Norte (client) asks the AI, 12 credits  ->  the wallet of Agencia Horizonte: -12, "used by Café Norte"
```

- **The agency sees how much each client used** this month (`GET /me/credits/clients`), and each row of its history says which client used it (`used_by`). It gets the notices (80 % used, none left), buys the packs and sets the caps.
- **The client buys nothing.** `GET /me/credits` answers `paid_by_agency` with the name of the agency and no numbers of its wallet; the history shows only what the client used. The packs, the automatic payment and the caps answer `409 credits_paid_by_agency`. When none are left, the `402` carries `paid_by_agency`, so the screen says who to ask.
- **Only who the agency pays for.** A client that pays for itself (`each`, or handed over) uses its own wallet; so does everybody else. The payer is decided when the credits are held, with the wallet locked, so two clients at once never use the same credit.
- **What comes back goes where it came from**: a call that failed, or was cheaper than expected, returns the credits to the wallet that paid them, even when the client was handed over in the middle.
- **Its own credits wait.** What a client bought before stays in its wallet for the day it pays for itself.

**Which one do I choose?**

| You want | `TENANCY.SUB_ACCOUNT_CREDITS` | Example |
|---|---|---|
| The agency resells your product and pays one bill | `"shared"` (default) | GoHighLevel style: the agency has 20 000 credits for its 12 clients |
| Each client buys what it uses, though the agency pays the plan | `"own"` | The plan is in the bill of the agency; the AI is paid by who uses it |

It is the same question in both cases: who gets the bill of the AI? Changing the switch moves no credits: from then on, calls are paid by the other wallet.

**When the credits run out: automatic payments.** Each owner may choose one way for its wallet to pay by itself, with its principal card (a card that can be charged by itself; a bank transfer or SINPE stay for packs bought by hand). `GET /me/credits/auto-pay` says what it chose and what it may choose; `PUT` chooses, `DELETE` turns it off, `POST /me/credits/auto-pay/retry` charges again what failed (multi-tenant: `organization.billing`; the member who chooses pays the charges). When the company changes hands and its principal card was of who leaves, it is turned off: the new owner turns it on again with their card ([payments](payments.md#36-saved-payment-methods-principal-and-backup)).

- **Top-up** (`mode: "top_up"`, on for the platform by default with `CREDITS.AUTO_TOP_UP.ENABLED`): when the available credits go below `threshold`, the pack `pack_id` is bought, at most `max_per_month` times a month (up to `CREDITS.AUTO_TOP_UP.MAX_PER_MONTH`). It is still prepaid: the platform risks nothing.
- **Overage** (`mode: "overage"`, off by default with `CREDITS.OVERAGE.ENABLED`, and only for plans with `credits_overage`): when the credits run out, a call is lent what it misses (a ledger row `overage`) up to `overage_limit`, never more than the `overage_max` of the plan. It is charged at the price per credit of the pack: a pack each time the debt reaches its credits, and the rest when the month ends. `max_loss_usd` says what the AI of the limit costs the platform if it is never paid, before turning it on.
- **A charge that fails** pauses it and tells the payer (notice and email). A top-up keeps the AI working with the credits left; an overage owed also pauses the AI (`402`, `data.paused: "payment_failed"`) until the retry pays it. A charge the bank asks to confirm counts as failed (nobody is there to confirm it).
- **The rules**, checked by the code (the screens and the skills follow them): one way at a time; the way must be offered (`409 auto_pay_unavailable`); a principal card that can be charged by itself (`409 no_payment_method`); a pack on sale; `threshold` at least 1, `max_per_month` from 1 to the platform maximum, `overage_limit` from 1 to the plan maximum (`400`). Only one charge is on its way at a time, each with its own Idempotency-Key.

**Which one do I choose? (when the credits run out)**

| You want | Choose | Risk for the platform |
|---|---|---|
| The AI stops and the customer buys a pack by hand | nothing (the default for each customer) | none |
| The customer never runs out and never gets a bill later | `top_up`: when 200 are left buy 1 000, at most 3 a month | none: it is prepaid (OpenAI and Anthropic do this) |
| A big customer that wants to pay at the end of the month | `overage` with a small `overage_limit`, on the plans you choose | the cost of the limit if the card fails (shown as `max_loss_usd`) |
| Transfer or SINPE | packs by hand | none: these cannot charge by themselves |

**The notices about credits.** Nobody has to open a screen to find out. Each one goes in the app and by email, in the language of the person:

| When | Notice | Who gets it |
|---|---|---|
| the credits of a company ran out (event `credits.exhausted`) | `CREDITS_EXHAUSTED`: how many are left, how many were needed, and what to do | the active owners and admins of the company |
| most of the credits are used (event `credits.low`) | `CREDITS_LOW`: how many are left of how many | the same people; without companies, the person |
| credits that were **bought** expire soon (event `credits.expiring`) | `CREDITS_EXPIRING`: how many and from which day | the same people; without companies, the person |
| somebody reached a monthly cap | `CREDITS_CAP_REACHED` (below) | that person; the cap of the whole account, also who pays |
| the automatic purchase failed | `CREDITS_AUTO_PAY_FAILED` | who turned it on, and who pays |

- **Ran out, once.** The first call that does not fit tells them, and nothing else is sent until credits come in again. It is not sent while an automatic purchase is on its way. When one is on but cannot help, the notice says why: it reached its `max_per_month`, or its `overage_limit`. The member who was using the AI gets no notice, because they read it on the screen; the owner was somewhere else. Without companies it is the same person, so there is no notice.
- **Few left, once.** At `CREDITS.LOW_NOTICE_PERCENT` (80; `0` = off) of the credits that count now (the ones of the period and the packs with something left). It is sent again only after there were enough again. Not while an automatic purchase takes care of it.
- **Expire soon, once for each pack.** `CREDITS.EXPIRY_NOTICE_DAYS` (30; `0` = off) says how many days before. A pack that lasts 25 days is told in the last third of its life, not the day it is bought. Packs that expire together go in one notice. The monthly credits of a plan are never announced: they come back every month, and a notice every month is noise.
- *Example.* A bakery has 3 credits left and a question needs 12. The member who asked sees "there are no credits left". The owner gets "The bakery ran out of AI credits" with a button that opens the credits of the bakery, even if they were working in another company of theirs.

All the notices of your SaaS and how to write them in your own words: [which notices does your SaaS send](notifications-and-email.md#which-notices-does-your-saas-send).

**Monthly caps.** The owner of a wallet decides how much may be used in a calendar month (UTC), so one person or one month never spends everything. `GET /me/credits/caps` answers every person its own cap and what it used (`mine`); who manages the billing (multi-tenant: `organization.billing`) also gets the cap of the whole account (`wallet`), the roles below its own level (`roles`) and the exceptions of people (`people`). `PUT /me/credits/caps { scope, subject, monthly_credits }` sets one cap; `monthly_credits: null` removes it.

- **The whole account** (`scope: "wallet"`): every person and every action together. In a personal wallet it is the only cap (a person who limits itself).
- **Each person of a role** (`scope: "role"`, `subject` = the code of the role): what each member of the role may use on its own. `0` = the role uses no credits ("no AI"), not even a model that costs nothing.
- **One person** (`scope: "user"`, `subject` = the id of a member): an exception that wins over the cap of its role, higher or lower.
- **Who can set what**: only roles and people below the level of who sets it (`403`), as everywhere in Tenshi; nobody caps itself. `400` names the wrong field; `404` a role or a person that is not in the company; `409 caps_unavailable` when the platform turned them off (`CREDITS.CAPS.ENABLED: false`).
- **How it is checked**: before every reservation, with the wallet locked, so two calls never decide at the same time. "Used" is what the calls of the month charged plus what the running ones hold; a call that failed used nothing. A call whose estimate would pass a cap is refused before anything is used or sent to a model: `402` with `data: { reason: "credit_cap", cap: "wallet" | "person", source: "wallet" | "role" | "user", limit, used, resets_at }`, the same for the AI and for the actions that cost credits. It may stop a little before the cap, never after it.
- **Nothing stops halfway without saying it**: a run of agents pauses (`budget`, saying the cap and when it starts again) and the person is told once a month (notice and email, `CREDITS_CAP_REACHED`); the cap of the whole account also tells who manages the billing. The event `credits.cap_reached` carries the same data for webhooks and your own code.

**Which one do I choose? (monthly caps)**

| You want | Set | Example |
|---|---|---|
| The company never spends more than its budget, whatever happens | `wallet`: the budget of a month | 2 000 credits a month for the whole bakery |
| Each salesperson has its share, so one person cannot use everything | `role` `sales`: 300 | each person of Sales, 300 a month |
| The customers of a portal do not use AI at all | `role` `client`: 0 | "no AI" for that role |
| One person needs more (or less) than its role | `user`: that person, 800 | A heavy user gets 800 instead of 300 |
| No limits: the balance is the only limit | nothing (the default) | a small team that trusts each other |

Caps by role with an exception per person is what Microsoft 365 Copilot and GitHub Copilot do for companies; a budget for the whole account is what OpenAI and Anthropic offer as a monthly spend limit.

**Which one do I choose? (what is kept)**

| You want | Set | Example |
|---|---|---|
| Simple and predictable: each month starts again | nothing (`rollover_max` 0) | Adobe Firefly, Cursor |
| A customer who paid does not lose what they did not use | `credits_rollover: { "ai": <the credits of a month> }`: at most twice a month | ElevenLabs keeps up to two months |
| Credits that never expire (a law asks for it) | `CREDITS.ROLLOVER: true` and `CREDITS.PACK_EXPIRY_MONTHS: 0` | prepaid balances in some countries |
| An annual plan that cannot spend the year in a day | nothing: an annual price gives its credits every month | industry standard |
| A trial with paid AI | `CREDITS.TRIAL_AI_BUDGET_USD: 2` | two dollars of AI per new customer |

**Rates.** `ai_credit_rates` say how many credits one million tokens cost (input, output, optionally cached input). The lookup order is: the exact provider and model, then the provider with model `*`, then `*` with the model, then the default row `*`/`*` (seeded with 250/1250, cannot be deleted). It is a starting point for a cheap model: a question costs about 1 credit, and one that uses the app about 2. A more expensive model needs a row of its own, or its tokens are sold below what they cost: `GET /ai/margins` suggests it (`min_rate`), and a model without its margin is blocked. The editor of the rates chooses from lists: `GET /ai_credit_rate/options` (the permission of `get_all`) answers every provider Tenshi knows and, for each one, the models the AI profiles of the app use (`configured: true`, first) and the ones that already have a rate; `*` is not listed, the screen says "every provider" and "every model" in words.

**Refunds.** A refund of a pack payment takes back the same share of the credits as the share of money refunded, rounded up, but never more than what is left unused of that pack and never more than what is available now.

**Pause by percent.** The hook `setReservationCheck` runs before every reservation, with the wallet locked. `tenshi/credits/CreditBudget.ts` uses it so that a long agent run pauses before using more than `AI.CREDITS.PAUSE_AT_PERCENT` (90) of the credits of the period.

**Guard a route.** `RequestHandlerBuilder.requireCredits(n)` (or the middleware `requireCredits(n)`) answers 402 before doing work if fewer than `n` credits are available. It only checks; the AI calls reserve and charge their own.

**Charge credits for any action.** Credits are not only for AI: any action of your application can have a price, like a contact revealed in Apollo or an image in Midjourney. Give a price to what costs you money each time. A file does not: a PDF or an Excel is written by code, no model works on it, so it costs 0 credits (the [reports](reports.md) of Tenshi charge nothing for theirs); to limit how many, use a quota of the plan.

The example is "Write a product description": the person presses a button in the form of a product, the AI writes the text, and it always costs 5 credits, however long the answer is. Three steps, end to end:

1. **Declare the action** in the routes file of your module, at the top level (so it exists before the start seeds the prices). The code never changes; the price is only the starting one:

```ts
import { declareCreditAction } from "@TenshiJS/credits/CreditActions";

export const PRODUCT_DESCRIPTION = declareCreditAction({
    code: "product_description", credits: 5, name: "Write a product description",
    description: "The AI writes the text of one product",
    // Optional: who reads Spanish sees "Escribir la descripción de un producto (5 créditos)"; everybody else, the texts above
    translations: { es: { name: "Escribir la descripción de un producto", description: "La IA escribe el texto de un producto" } },
});
```

2. **Charge it on the route** with the builder (checked after the permission) or with the middleware (after `StartMiddleware`):

```ts
this.router.post("/products/describe", (req: Request, res: Response) =>
    controller().describe(new RequestHandlerBuilder(res, req).setMethod("describeProduct").spendCredits(PRODUCT_DESCRIPTION.code).build()));
// or: this.router.post("/products/describe", spendCredits("product_description"), handler);
```

   The price already pays the model, so the call to the AI says it with `free`: its tokens are measured (`ai_usage`) and not charged on top of the price.

```ts
import { coveredByAction } from "@TenshiJS/credits/SpendCredits";

// res: reqHandler.getResponse()
const answer = await getAIClient().chat({ messages }, { purpose: "product_description", userId, free: coveredByAction(res) });
```

   `coveredByAction(res)` is `true` while the price of the action is reserved. If the platform turns the action off, or sets it at `0`, nothing is reserved, it says `false`, and the tokens are charged like in any call of the AI. Without a request (a job), `spendCreditsFor(userId, "product_description", credits => ...)` gives the work what was reserved: `free: credits > 0`.

3. **That is all.** Before the work the price is **reserved** (two requests at once never both pass with credits for one). An answer `< 400` **charges** it: a `consume` row of the ledger with the name of the action, and `GET /me/credits/history` says `action: "product_description"` on it. An answer `>= 400` **releases** it: a failure never costs credits. What decides is **the work, not the connection**: the charge is made when your route answers, also when the customer already closed the page. Without enough credits the answer is `402` and the work never runs:

```json
{ "status": 402, "data": { "reason": "insufficient_credits", "action": "product_description", "credits": 5, "available": 3 } }
```

| What happens | The credits (the action costs 5 and the wallet has 8) |
|---|---|
| The text is written and the answer arrives | 5 charged, 3 left |
| The text is written, and the customer closed the page a second before | 5 charged, 3 left: the work was done |
| The work fails (`500`), with the page open or closed | 0 charged, 8 left |
| The server stops in the middle and nobody answers | the 5 wait reserved, and the job gives them back after `CREDITS.RESERVATION_MINUTES` |

`credits` is what it costs and `available` what the wallet has, so the screen says "It costs 5 credits and you have 3" without another request.

**The platform sets the price.** The start writes each declared action once in `credit_action_prices` and never overwrites it. The platform reads and edits prices with `GET /credit_action_price/get_all`, `GET /credit_action_price/get?id=` and `PUT /credit_action_price/edit?id=` `{ credits?, name?, description?, translations?, is_active? }` (permission `credit_action_price.*`, scope `platform`, audited `credit_action_price.updated`); the next request already uses the new price. An action turned off (`is_active: false`) or with price `0` is **free**: nothing is charged for it. If it calls the AI with `free: coveredByAction(res)`, its tokens are charged then; to give it away and pay the model yourself, write `free: true`. There is no add or delete: the code declares the actions. The same prices, and the packs, can be written in a file with the plans ([Billing 3.14](billing.md#314-the-plans-in-a-file-plans-apply-and-plans-export)). A code that was never declared answers `500` (it fails closed, it never gives the action away). The screens read what each action costs with `GET /me/credits/prices` (`[{ code, name, description, credits }]`, only active actions, in the language of the person) to show "Write it (5 credits)" before the click; the contract marks a charged route with `x-credit-action` and its `402`.

**Which one do I choose?**

| You want | Use | Example | Answer when it is not possible |
|---|---|---|---|
| A number of uses **per period, included in the plan** ("100 exports a month on Pro") | `--plan-limit` in the generator for the rows of a table, `requireQuota(metric, n)` for a route ([billing](billing.md)) | Zapier tasks, Vercel builds | `402` (a better plan exists) or `429`, `reason: "quota_exceeded"` |
| A **price in credits per run**, paid from the wallet (plan credits or packs) | `spendCredits(code)` | Clay, Apollo, Midjourney | `402`, `reason: "insufficient_credits"`, with `action`, `credits` and `available` |
| Only to **check** there are `n` credits before work that charges by itself (an AI call charges its tokens) | `requireCredits(n)` | a long AI route | `402`, `reason: "insufficient_credits"` |

They combine: a route may have a quota of the plan **and** a price in credits. Never put `spendCredits` on a route whose AI calls already charge their tokens, or the customer pays twice: choose one, a fixed price (`spendCredits`, and `free: coveredByAction(res)` in the calls) or the tokens (`requireCredits`, and the calls as they are).

| Which one do I choose for an AI button? | Choose | Example |
|---|---|---|
| The work is always about the same size | A fixed price: the customer knows it before the click | "Write a product description": 5 credits |
| It may be ten times bigger for one person than for another | The tokens, with `requireCredits(n)` to stop who has almost none | "Summarize this document": 2 pages or 200 |

`GET /ai/margins` checks the models, the plans, the packs and the search of the web, not the price of your own actions. Check it yourself: a credit worth US$ 0.001 and an action of 5 bring US$ 0.005, so its model must cost you less than that each time.

**Configuration** (see [CONFIGURATION](../CONFIGURATION.md)):

| Key | Default | Meaning |
|---|---|---|
| `MODULES.credits` | `false` | Turns the module on. Off: AI works with no credits; routes answer 404 `CREDITS_DISABLED`; the data stays. |
| `CREDITS.ROLLOVER` | `false` | `true`: credits of a period carry over instead of expiring (all of them, every plan; a plan can keep a part with `credits_rollover`). |
| `CREDITS.PACK_EXPIRY_MONTHS` | `12` | The months a pack lasts after its payment; `0` = never. |
| `CREDITS.TRIAL_AI_BUDGET_USD` | `0` | The US dollars of paid AI a free trial may cost. |
| `CREDITS.AUTO_TOP_UP` | `{ ENABLED: true, MAX_PER_MONTH: 10 }` | Whether customers may choose the top-up, and the most purchases a month they may choose. |
| `CREDITS.OVERAGE` | `{ ENABLED: false }` | Whether customers of plans with `credits_overage` may use credits and pay them later. |
| `CREDITS.RESERVATION_MINUTES` | `15` | How long an unfinished hold lives before the job frees it. |
| `CREDITS.EXPIRING_SOON_DAYS` | `7` | The window of `expiring_soon`. |
| `CREDITS.EXPIRY_NOTICE_DAYS` | `30` | Days before credits that were **bought** expire when their owner is told (the notice `CREDITS_EXPIRING`, event `credits.expiring`), once per pack. A pack that lasts little is told in the last third of its life, never the day it is bought. `0` = never. |
| `CREDITS.LOW_NOTICE_PERCENT` | `80` | The percent of the credits that must be used for the notice `CREDITS_LOW` (event `credits.low`) and for `low` in `GET /me/credits`; `0` = never. |
| `TENANCY.SUB_ACCOUNT_CREDITS` | `"shared"` | Who pays the credits a client of an agency uses: `shared`, the agency; `own`, each client. |
| `AI.CREDITS.PAUSE_AT_PERCENT` | `90` | Agent runs pause before passing this percent. |

**Never at a loss.** With the module on, an AI call can never cost the platform more than it charges. Five rules, checked by the server:

1. **A price per model, with its day.** Every paid model (any provider that is not local: Ollama, LM Studio, vLLM, an OpenAI-compatible server and the fake one are local and cost 0) needs `AI.PRICES.<model>` with `INPUT_PER_MILLION`, `OUTPUT_PER_MILLION`, optionally `CACHED_INPUT_PER_MILLION`, and `SINCE` (the day you checked it). Without it the start stops (`config check`). A price older than `AI.MARGIN.PRICE_REVIEW_DAYS` is marked to review.
2. **A rate keeps the minimum margin.** A credit is worth what the cheapest credit sold brings: the cheapest active pack, or the paid plan that gives the most credits per dollar (other currencies through `AI.MARGIN.USD_RATES`). The margin of a model is `1 - cost / charged` for its input, output and cached input; the smallest counts. A rate (`/ai_credit_rate/add` or `edit`) that leaves a model below `AI.MARGIN.MIN_PERCENT` answers `400` and says the smallest rate that keeps it. Deleting a rate that would leave a model on a cheaper one answers `400` too.
3. **The hold is the worst case.** Before a call, the input is counted as its UTF-8 bytes (a token is never less than one byte) plus 16 tokens per message and 64 per call, and the output as `max_tokens`. The charge after the call is never cut in favor of the customer.
4. **A plan never gives AI away.** The credits of a plan, spent in the most expensive model that is not blocked, cost at most `AI.MARGIN.PLAN_MAX_PERCENT` of the price of one month of it. A year gives its credits twelve times, so its price counts divided by twelve: a year of 190.00 has 15.83 for the credits of each month. A price of a month or less counts whole. A free plan, or one paid once (lifetime), only gives credits when every model costs 0. A plan, a price or a pack that breaks it answers `400`, and so does `plans apply` (nothing is written). For a plan and its prices the answer says `data.reason: "ai_at_a_loss"`, so the editor tells it in its own words, and `info` has the figures. Example: a plan whose credits cost you at most US$ 10 a month.

| Price | Is for each month | The AI takes | With the limit of 35 % |
|---|---|---|---|
| 29.00 a month | 29.00 | 34 % | Saved |
| 348.00 a year | 29.00 | 34 % | Saved |
| 290.00 a year ("two months free") | 24.16 | 41 % | Refused: `400`, `ai_at_a_loss` |
| 174.00 for 6 months | 29.00 | 34 % | Saved |

   To give two months free here, lower the credits of the plan, or its advanced model, or raise `PLAN_MAX_PERCENT` knowing what you lose.
5. **No debt.** A model with no price, with no value for a credit, or below the margin is **blocked**: its calls answer `503` `model_blocked`, nothing is held, the error goes to the log and the super admins get a notice (`AI_MODEL_BLOCKED`, once per process). It is used again as soon as its rate or price is fixed.

**A cap for a piece of work.** Work that nobody watches needs its own limit. `withCreditScope({ cap, used: 0, refused: false }, work)` (`tenshi/credits/CreditScope.ts`) counts every charge made inside `work`, whatever it calls: the model, the check of the rules, a search of the web. The call that would pass the cap is refused before it is sent (`RunCapPauseError`). The [schedules](schedules.md) use it. Outside a request, an action that costs credits is charged with `spendCreditsFor(userId, code, work)`.

`GET /ai/margins` (only the super admin) shows all of it: `credit_value_usd` and the `cheapest_source`, each model with its `price`, `price_stale`, `rate`, `margin_percent`, `min_rate` and `status`, and each plan with its `price_usd` (for a price longer than a month, what is for each month), `max_ai_cost_usd`, `percent` and `ok`.

**Which one do I choose? (the margins)**

| You sell | Set | Example |
|---|---|---|
| Only local models (Ollama) | Nothing: they cost 0, every rate is pure margin | an internal assistant |
| Paid models, credits in packs | `AI.PRICES` of each model, then the rates `GET /ai/margins` suggests (`min_rate`) | US$ 10 for 10 000 credits: a credit is worth US$ 0.001 |
| Paid models, credits in the plan | The same, and plans whose credits stay under 35 % of the price | Pro at US$ 29 with 14 000 credits when a credit costs at most US$ 0.0007 |
| A free plan with AI | Nothing: the credits a free plan gives are only for the models that cost 0 ([levels of AI](ai-and-agents.md)) | 5 000 free credits of Ollama |

Raising `MIN_PERCENT` protects more against a provider that raises its price; 30 % is the usual floor of AI SaaS. Prices in other currencies need their rate in `AI.MARGIN.USD_RATES` (`{ "CRC": 0.002 }`), or the value of a credit is unknown and paid models are blocked.

**Multi-tenant.** The wallet, ledger, reservations and lots are tenant entities: in multi mode `/me/credits` is the wallet of the **active organization**, and a call outside any organization fails closed (403). When a project moves between `single` and `multi`, `npm run tenancy:to-multi` and `tenancy:to-single` move the wallet with its ledger, reservations and lots between the user and the organization that user owns (with `to-multi --strategy=per-user` every customer owns an organization of its own, so each customer's records follow it there) (never merging two wallets; the ambiguous cases are listed, see the [multi-tenant guide](multi-tenant.md)).

## 4. Why it was built this way

**Decision: an append-only ledger.** Every movement is a new row; nothing is updated or deleted. The wallet numbers can always be explained by adding the rows. See [ADR 0006](../adr/0006-append-only-credit-ledger.md).

- *Discarded:* a single `balance` column that is updated. It is simpler, but when a customer asks "why do I have 12 credits?" there is no answer, and a bug leaves no trace.
- *Cost:* three rows per AI call (reserve, release, consume) and a separate `credit_lots` table, because lots change and the ledger cannot.

**Decision: 402 for "no credits".** The client can solve it by buying or waiting, so 402 Payment Required is the honest status. 409 stays for state conflicts (an idempotency key reused, adjusting below zero). See [ADR 0007](../adr/0007-402-insufficient-credits.md).

**Decision: reserve first, charge later.** We do not know the real cost until the model answers, but we must not call it when the user cannot pay. So we hold an estimate, then settle the real value. *Discarded:* charge only after the call, which lets a user with 0 credits run up the bill, and charge the estimate, which overcharges.

**Decision: the pack credits are added inside the payment transaction** (not in a handler of the event `payment.succeeded`). The payment and its credits change together or not at all; there is no window between commit and event. The registry `registerPaymentPurpose` is generic, so your own app can add its own purposes.

**Decision: the rollover is off, and each plan may keep a part.** `CREDITS.ROLLOVER` is one rule for every plan, easy to explain; a plan that wants more says it with `credits_rollover`, the most credits that pass to the next period. *Discarded:* credits that never end for everybody, because what people save for months is a debt of the platform.

## 5. What it protects

- **Double spending (concurrency).** The wallet is locked with `FOR UPDATE` in every movement, then the reservation or lot, always in that order (no deadlocks). 10 simultaneous reservations with credits for 3 give exactly 3.
- **Double charging.** The ledger has a **unique idempotency key** per row: `period:<id>`, `payment:<id>`, `refund:<id>`, `reserve:<id>`, `consume:<id>`, or the admin's own `Idempotency-Key`. A repeated webhook, retry or click cannot add or charge twice. The same key with a different request answers 422.
- **Negative balance.** Consumption, expiry, refunds and negative adjustments are capped to what is available (a negative adjustment above that answers 409).
- **Tampering.** There is no `UPDATE` or `DELETE` of the ledger in the code and no PUT/PATCH/DELETE route on it (a unit test scans for it).
- **Leaks between customers.** Two owners never share credits; in multi-tenant mode the wallet is of the organization and the filter fails closed ([ADR 0018](../adr/0018-tenant-filter-fails-closed.md)).
- **Leaks inside an agency.** A client is answered only what it used: never how many credits its agency has, what it bought, nor what another client used.
- **Privacy.** The export has a `credits` section and deleting an account anonymizes the wallet; the ledger rows are not rewritten.
- **Selling at a loss.** A rate, pack or plan that leaves a model under the minimum margin is not saved, and a model that falls under it is blocked (`503 model_blocked`) instead of going into debt.

Common mistakes it avoids: charging an AI call twice after a retry, losing a credit when the process dies mid-call (the hold expires), and giving a pack twice because three things confirm a payment.

## 6. Study the tests

| File | What to look for |
|---|---|
| `test/unit/Credits.test.ts` | `describe('The arithmetic of the credits')`: rounding up and cached rates. `describe('The ledger is insert only')`: no SQL or route edits the ledger. `describe('AIClient holds, settles and releases ...')`: the order reserve, call, settle. |
| `test/integration/Credits.test.ts` | `10 reservations at the same moment with credits for 3 give exactly 3`; `the same period twice gives its credits once`; `a refund of a pack takes back its share`; `two owners never share credits`. |
| `test/e2e/Credits.e2e.test.ts` | `without credits the AI answers 402 and the model is never called`; `a pack confirmed by the answer, a webhook and the reconciliation gives its credits once`; `with MODULES.credits false the AI works as before`. |
| `test/unit/AIMargins.test.ts` and `test/e2e/AIMargins.e2e.test.ts` | `the value of a credit`, `the smallest rate that keeps 30 %`, `a plan never gives more AI than it pays`; end to end, `a rate below the minimum margin is not saved`, `a pack that makes credits too cheap is not saved`, `a paid model without price is blocked and the super admins are told once`. |
| `test/e2e/CreditsMulti.e2e.test.ts` | `A member of A spends the credits of A; B never sees nor spends them`. |
| `test/e2e/CreditsAgency.e2e.test.ts` | Two clients spending at once, a client of another agency, one that pays for itself, what comes back, and what a client may not see nor buy. |
| `test/integration/FreePlanCredits.test.ts` | Once a month with two servers, nothing piles up, and none in a month a paid plan already gave credits. |
| `test/e2e/CreditPackQuote.e2e.test.ts` | The quote of a pack and its payment with the same number: no coupon, one of 50 %, one limited to plans, one that covers everything, yen. |
| `test/integration/CreditActions.test.ts` | The price of an action: the seed never overwrites a price; reserve then charge with the action in the ledger; released on a `500`; charged when the work was done and the page was closed, and held for the job when nobody answers; turned off or `0` is free; two requests at once with credits for one: exactly one passes; an undeclared code fails closed. |
| `test/e2e/CreditActions.e2e.test.ts` | `GET /me/credits/prices`, the `402` with `action`, `credits` and `available`, the charge in the history, and the platform editing a price that the next request already uses. |

## 7. For interviews

**Q:** Why an append-only ledger instead of updating a balance?
**A:** Because it is auditable and safe: every movement is a row with a reason and a reference, so any balance can be explained and nothing is overwritten. In Tenshi the wallet row is a cache of the sum of the ledger, and the integration tests check that the two agree after every step.

**Q:** How do you stop two requests spending the same credits?
**A:** Every movement runs in a transaction that locks the wallet row with `SELECT ... FOR UPDATE`, so movements of one wallet are serialized. The test fires 10 reservations at once with credits for 3 and exactly 3 succeed.

**Q:** Why reserve before the AI call and adjust after?
**A:** The real cost is known only after the answer, but the decision to call must be made before. Holding an estimate protects the business; settling the real usage is fair to the customer. If the process dies, the hold expires and a job frees it.

**Q:** Which HTTP status do you return when there are no credits, and why?
**A:** 402 Payment Required, because the client can fix it by paying. 409 would mean a conflict in state, which is not the case.

**Q:** How do you avoid giving the same pack twice when the payment is confirmed by the response, a webhook and a reconciliation job?
**A:** The credits are written inside the transaction that sets the payment to succeeded, and the ledger key `payment:<id>` is unique. Whoever arrives second finds the key and does nothing.

## 8. Try it yourself

Run the tests that prove the 402 and the idempotent adjustments (they need the test database, see [TESTING](../TESTING.md)):

```bash
npx jest test/e2e/Credits.e2e.test.ts --runInBand
```

Observe that `without credits the AI answers 402 and the model is never called` passes, then open the test and find the line `expect(fake.requests.length).toBe(calls)`: the model was not called. Then, in your own copy, turn the module on (`MODULES.credits = true`), call `GET /me/credits` and add credits with the `adjust` route twice using the **same** `Idempotency-Key`: the balance changes once.

---
**Previous:** [Payments and reconciliation](payments.md) · **Next:** [Cache](cache.md) · **Index:** [Documentation index](../README.md)
