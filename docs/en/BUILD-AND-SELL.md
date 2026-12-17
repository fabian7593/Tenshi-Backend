# Build your SaaS and sell it: from zero to the first sale

> Español: [versión en español](../es/BUILD-AND-SELL.md)
> **Level:** beginner  ·  **Reading time:** 30 min

You have an idea and you want to sell it. This guide says **which options to choose for your case**, in which order to do the work, what the owner of the platform does on the first day, and what to check before you charge real money.

It decides and orders. It does not repeat the other guides: each step links to the one with the detail.

> **If you are an AI agent** and the person asks "how do I build a SaaS for X with Tenshi", "which configuration do I need", "which plans do I offer" or "how do I sell it": ask the four questions of [section 1](#1-four-questions-decide-almost-everything) (only the ones they have not answered), recommend **one** configuration with its reason, taking the closest example of [section 4](#4-four-complete-examples), and follow the order of [section 2](#2-the-order-of-the-work). The skill `tenshi-advisor` (`.claude/skills/tenshi-advisor/SKILL.md`) does exactly this.

## Contents

- [1. Four questions decide almost everything](#1-four-questions-decide-almost-everything)
- [2. The order of the work](#2-the-order-of-the-work)
- [3. Choose the shape](#3-choose-the-shape)
- [4. Four complete examples](#4-four-complete-examples)
- [5. The super admin](#5-the-super-admin)
- [6. Plans and prices](#6-plans-and-prices)
- [7. Getting paid](#7-getting-paid)
- [8. The AI, without losing money](#8-the-ai-without-losing-money)
- [9. The languages](#9-the-languages)
- [10. Going live: the checklist](#10-going-live-the-checklist)
- [11. After the launch](#11-after-the-launch)
- [12. Where to read more](#12-where-to-read-more)

## 1. Four questions decide almost everything

| # | Question | What it decides |
|---|---|---|
| 1 | **Who buys?** One person, a company with its team, or an agency whose clients also sign in | The shape ([section 3](#3-choose-the-shape)) |
| 2 | **What grows when a customer grows?** Projects, people, clients, invoices a month | The limit that separates one plan from the next ([section 6](#6-plans-and-prices)) |
| 3 | **Does it use AI?** And does each use cost you money | The credits and the models ([section 8](#8-the-ai-without-losing-money)) |
| 4 | **In which country is your business registered, and how do your customers pay?** | The payment provider ([section 7](#7-getting-paid)) |

**You do not know yet?** Start with this. It is the smallest thing you can sell, and nothing in it has to be thrown away later:

- The shape `personal`, or `team` if your customer is clearly a company.
- Two plans: Free with a small limit, and one paid plan by month and by year.
- A trial of 14 days that does not ask for a card.
- Stripe if it works in your country. If not, PayPal, or a bank transfer that you approve by hand.
- No AI, or a local model that costs nothing.

## 2. The order of the work

Each step has a skill that asks and writes for you, and a command that does the same without an agent.

| Step | What you do | Skill | Command | It is done when |
|---|---|---|---|---|
| 1 | Install, and create the super admin | `tenshi-init` | `npm run tenshi init` | `GET /health` answers and you sign in |
| 2 | Choose the shape (the installer asks it) | `tenshi-saas-shape` | `npm run tenshi config set` | You can say who signs in and who pays |
| 3 | Build what makes your product different, and charge its limit | `tenshi-feature` | `npm run tenshi generate` | The free plan stops at its limit |
| 4 | Plans, prices, coupons and packs | `tenshi-billing-setup` | `npm run tenshi plans -- apply --file=plans.json` | The pricing page shows them |
| 5 | The payment provider, with test keys | `tenshi-payments-setup` | `npm run tenshi config set` | A test purchase ends with a receipt |
| 6 | The AI, if you use it | `tenshi-ai-setup` | `npm run tenshi config set` | `GET /ai/margins` shows nothing blocked |
| 7 | The languages of your customers | `tenshi-languages` | `npm run tenshi config set` | The emails arrive in the language of each person |
| 8 | Turn a module on or off, when you need it | `tenshi-module` | `npm run tenshi module status` | |
| 9 | Check everything | `tenshi-verify` | `npm run tenshi config check` | No problems |
| 10 | Go live | | [section 10](#10-going-live-the-checklist) | You buy your own plan with a real card, and refund it |

The screens (the pricing page, the checkout, the platform area) come from **Tenshi Web**, another repository with its own skills. It reads the plans, the providers and the languages from the backend, so a change here shows there.

Every `npm run tenshi config set` and every `plans -- apply` takes `--dry-run`: it shows what would change and writes nothing. Use it first, always. On Windows, run the commands of this guide in Git Bash: PowerShell takes the quotes out of the values and splits the lists.

## 3. Choose the shape

The shape says who owns the account and who pays. It is the most important choice, and you can change it later without losing data ([how](PRODUCT-SHAPES.md#9-change-the-shape-later)).

| Your SaaS is like this | Choose | What it turns on |
|---|---|---|
| One person uses it and pays alone: a habit tracker, a notes app, a course | `personal` | `TENANCY.MODE=single` |
| A company pays and its team works together: a CRM, a help desk, a project tool | `team` | `TENANCY.MODE=multi`, `TENANCY.SIGNUP_CREATES_ORGANIZATION=true`, `TENANCY.SEATS=true` |
| The same, and one person alone buys it too: invoices for freelancers and for shops | `team-solo` | The same as `team`, and one plan with the limit `members: 1` |
| Your customer serves clients, and **those clients sign in** to a space of their own | `agency` | The same as `team`, with `TENANCY.SUB_ACCOUNTS=true` |
| Your customer handles many brands or stores, and nobody from them signs in | `team`, and a table of yours | The plan limit `brands`, charged with `requireQuota("brands", 1)` |
| A tool for your own company: nothing is sold | `personal` | The installer shortcut `basic`, without plans or payments |

**Which one do I choose?** The simplest one that covers your first ten customers. Between `agency` and a table of brands there is one question: does somebody from that brand sign in? If not, the table is half the work.

Real products of each shape, with what is good and bad about each, are in [SaaS models](SAAS-MODELS.md#2-the-five-models).

## 4. Four complete examples

Take the closest one and change the names and the numbers. The prices are examples, not advice about your market. All the amounts of `plans.json` are in **minor units**: `600` is 6.00 USD.

A new project already has sample plans: `free` (the default one), `pro` and, in the shape `agency`, `agency`. The examples reuse `free`, and archive the ones they do not sell. Archiving cannot be undone, so use other codes for your own plans if you are not sure.

### 4.1 An app for one person, without AI

*A habit tracker. Anybody signs up, uses it for free and pays to have more habits.*

| | |
|---|---|
| Shape | `personal`: nobody shares an account |
| What grows | The habits. The free plan allows 3 |
| Way of charging | By month, every 6 months and by year |
| Provider | Stripe: it renews by itself |
| AI | None |

```bash
npm run tenshi init -- --preset=saas --shape=personal --payments=fake,stripe
npm run tenshi config set -- PLANS.TRIAL_PAYMENT_METHOD=end PAYMENTS.DEFAULT_PROVIDER=stripe --dry-run
```

```json
{
    "plans": [
        {
            "code": "free", "name": "Free", "is_default": true, "is_public": true,
            "limits": { "habits": 3 }, "prices": []
        },
        {
            "code": "pro", "name": "Pro", "is_public": true, "features": [],
            "limits": { "habits": 100 },
            "prices": [
                { "type": "recurring", "amount": 600, "currency": "USD", "interval": "month", "trial_days": 14 },
                { "type": "recurring", "amount": 3300, "currency": "USD", "interval": "month", "interval_count": 6 },
                { "type": "recurring", "amount": 6000, "currency": "USD", "interval": "year" }
            ]
        }
    ]
}
```

| Plan | By month | Every 6 months | By year | Habits |
|---|---|---|---|---|
| Free | 0 | | | 3 |
| Pro | 6.00 | 33.00 (5.50 a month) | 60.00 (5.00 a month) | 100 |

**Why.** A free customer costs you almost nothing and tells others, so the free plan does the selling, and the 14 days of trial let people feel Pro. There is one paid plan, so nobody has to compare. The limit is a number the person feels on the fourth habit. There is no "unlimited": 100 is more than anybody needs, and it protects you from abuse.

### 4.2 A tool for companies, with AI

*A help desk where the AI drafts the answers. A company signs up, invites its team and pays one bill.*

| | |
|---|---|
| Shape | `team`: the customer is the company |
| What grows | The people, the projects and the AI it uses |
| Way of charging | By month and by year, plus packs of credits |
| Provider | Stripe |
| AI | Two levels: a cheap model for everybody who pays, a bigger one in the top plan |

```bash
npm run tenshi init -- --preset=saas-ai --shape=team --payments=fake,stripe --ai-provider=anthropic --credits=true
npm run tenshi config set -- AI.MODEL=cheap-model AI.TIERS.advanced=smart,default AI.PLAN_FEATURES=agents CREDITS.TRIAL_AI_BUDGET_USD=1 \
  'AI.PROFILES.smart={"PROVIDER":"anthropic","MODEL":"big-model"}' \
  'AI.PRICES={"cheap-model":{"INPUT_PER_MILLION":1,"OUTPUT_PER_MILLION":5,"SINCE":"2026-12-01"},"big-model":{"INPUT_PER_MILLION":3,"OUTPUT_PER_MILLION":15,"SINCE":"2026-12-01"}}' --dry-run
```

`cheap-model` and `big-model` stand for the exact names of two models of your provider, and the prices (US dollars for each million tokens) are the ones of its page on the day you write in `SINCE`. The level «standard» already uses `AI.MODEL` (the profile `default`).

```json
{
    "plans": [
        {
            "code": "free", "name": "Free", "is_default": true, "is_public": true,
            "limits": { "members": 2, "projects": 2 }, "prices": []
        },
        {
            "code": "team", "name": "Team", "is_public": true, "features": ["branding"],
            "limits": { "members": 10, "projects": 50 }, "credits": { "ai": 2000 },
            "prices": [
                { "type": "recurring", "amount": 2900, "currency": "USD", "interval": "month", "trial_days": 14 },
                { "type": "recurring", "amount": 29000, "currency": "USD", "interval": "year" }
            ]
        },
        {
            "code": "business", "name": "Business", "is_public": true, "features": ["branding", "ai_advanced", "ai_agents"],
            "limits": { "members": 30, "projects": 500 }, "credits": { "ai": 5000 },
            "prices": [
                { "type": "recurring", "amount": 7900, "currency": "USD", "interval": "month" },
                { "type": "recurring", "amount": 79000, "currency": "USD", "interval": "year" }
            ]
        },
        { "code": "pro", "status": "archived" }
    ],
    "credit_packs": [
        { "name": "1,000 credits", "credits": 1000, "price": 1200, "currency": "USD" }
    ]
}
```

| Plan | By month | By year | People | Projects | AI credits a month | Level of AI |
|---|---|---|---|---|---|---|
| Free | 0 | | 2 | 2 | 0, or a pack | Standard, only with a pack |
| Team | 29.00 | 290.00 | 10 | 50 | 2,000 | Standard |
| Business | 79.00 | 790.00 | 30 | 500 | 5,000 | Standard and advanced, and the agents |

**Why.** Two people on Free can see that it works, and the third one makes the company pay. The plans go by size, so the customer knows the bill before it arrives. The credits pass the margin rule also in the yearly price ([the arithmetic](#82-how-many-credits-a-plan-can-give)). The Free plan gives no credits because both models cost you money. With a local model, add `"credits": { "ai": 100 }` to Free and that model to `AI.TIERS.standard`.

**One more step for the big model.** It costs three times more, so it needs its own rate: 750 credits for each million input tokens and 3,750 for each million output tokens, on the screen `/platform/credit-rates` (or `POST /ai_credit_rate/add`). Until you write it, Tenshi keeps that model **blocked**, because with the default rate it would leave no margin.

### 4.3 An agency that manages clients

*A platform for marketing agencies. The agency pays one bill, and each of its clients signs in to approve the posts, with the brand of the agency.*

| | |
|---|---|
| Shape | `agency`, and the agency pays for all its clients |
| What grows | The client workspaces |
| Way of charging | By month and by year |
| Provider | Stripe, or PayPal where Stripe does not work |
| AI | For the team of the agency |

```bash
npm run tenshi init -- --preset=saas-ai --shape=agency --payments=fake,stripe --ai-provider=anthropic --credits=true
npm run tenshi config set -- TENANCY.SUB_ACCOUNT_BILLING=parent TENANCY.ORG_BRANDING=white_label --dry-run
```

```json
{
    "plans": [
        {
            "code": "free", "name": "No plan", "is_default": true, "is_public": false,
            "limits": { "members": 1, "client_workspaces": 0 }, "prices": []
        },
        {
            "code": "starter", "name": "Starter", "is_public": true, "features": ["branding"],
            "limits": { "members": 3, "client_workspaces": 3 }, "credits": { "ai": 1500 },
            "prices": [
                { "type": "recurring", "amount": 2900, "currency": "USD", "interval": "month", "trial_days": 14 },
                { "type": "recurring", "amount": 29000, "currency": "USD", "interval": "year" }
            ]
        },
        {
            "code": "studio", "name": "Studio", "is_public": true, "features": ["branding", "white_label"],
            "limits": { "members": 10, "client_workspaces": 10 }, "credits": { "ai": 4000 },
            "prices": [
                { "type": "recurring", "amount": 7900, "currency": "USD", "interval": "month" },
                { "type": "recurring", "amount": 79000, "currency": "USD", "interval": "year" }
            ]
        },
        {
            "code": "scale", "name": "Scale", "is_public": true, "features": ["branding", "white_label", "ai_advanced"],
            "limits": { "members": 25, "client_workspaces": 30 }, "credits": { "ai": 10000 },
            "prices": [
                { "type": "recurring", "amount": 19900, "currency": "USD", "interval": "month" },
                { "type": "recurring", "amount": 199000, "currency": "USD", "interval": "year" }
            ]
        },
        { "code": "pro", "status": "archived" },
        { "code": "agency", "status": "archived" }
    ],
    "credit_packs": [
        { "name": "1,000 credits", "credits": 1000, "price": 1200, "currency": "USD" }
    ]
}
```

| Plan | By month | By year | Clients | People of the agency | AI credits a month | Brand |
|---|---|---|---|---|---|---|
| Starter | 29.00 | 290.00 | 3 | 3 | 1,500 | Its logo and color |
| Studio | 79.00 | 790.00 | 10 | 10 | 4,000 | White label: yours disappears |
| Scale | 199.00 | 1,990.00 | 30 | 25 | 10,000 | White label |

The models, their prices and the levels of AI are set as in [4.2](#42-a-tool-for-companies-with-ai).

**Why.** An agency counts its clients, so it knows its plan at a glance, and each client costs it less when it grows (9.67, 7.90, 6.63). There is no free plan: each agency brings many people, so you give a trial. A product without a free plan still needs a **default plan**, because whoever has no subscription is on it: here it is hidden and gives nothing.

**Three things to know.**

- Without the limit `client_workspaces` a plan allows **no** client at all.
- The limits are for each workspace: on Studio, each client may have up to 10 people of its own, apart from the 10 of the agency.
- The credits of the plan go to the workspace of the **agency**. A client workspace has a wallet of its own that starts empty. If the AI is used inside it, a pack is bought there by whoever may pay in that workspace.

### 4.4 A product for local shops, paid by bank transfer

*An invoicing tool for shops of one country, where few people pay with a card on the internet.*

| | |
|---|---|
| Shape | `team-solo`: a shop with its employees, or one person |
| What grows | The invoices of each month |
| Way of charging | **Prepaid**: 6 or 12 months in one payment |
| Provider | Manual: the customer uploads the receipt and you approve it |
| AI | None |

```bash
npm run tenshi init -- --preset=saas --shape=team-solo --payments=manual
npm run tenshi config set -- PAYMENTS.PROVIDERS.MANUAL.METHODS.SINPE_MOVIL.ENABLED=false \
  PAYMENTS.PROVIDERS.MANUAL.METHODS.BANK_TRANSFER.BANK_NAME="Your bank" \
  PAYMENTS.PROVIDERS.MANUAL.METHODS.BANK_TRANSFER.ACCOUNT_NAME="Your company" \
  PAYMENTS.PROVIDERS.MANUAL.METHODS.BANK_TRANSFER.IBAN="your account" --dry-run
```

```json
{
    "plans": [
        {
            "code": "free", "name": "Free", "is_default": true, "is_public": true,
            "limits": { "members": 1, "invoices_per_month": 10 }, "prices": []
        },
        {
            "code": "shop", "name": "Shop", "is_public": true,
            "limits": { "members": 5, "invoices_per_month": 500 },
            "prices": [
                { "type": "prepaid", "amount": 9000, "currency": "USD", "interval": "month", "period_count": 6 },
                { "type": "prepaid", "amount": 15000, "currency": "USD", "interval": "month", "period_count": 12 }
            ]
        },
        { "code": "pro", "status": "archived" }
    ]
}
```

| Plan | 6 months | 12 months | People | Invoices a month |
|---|---|---|---|---|
| Free | 0 | | 1 | 10 |
| Shop | 90.00 (15.00 a month) | 150.00 (12.50 a month) | 5 | 500 |

**Why.** Approving a transfer takes a person a few minutes. With prepaid prices you do it once or twice a year for each customer, not twelve times. Nothing renews by itself: `PLANS.EXPIRY_NOTICE_DAYS` (7) days before the end, the customer is told to pay again. Paying early loses nothing: the new months start when the old ones end. There is no trial with a card, because a transfer saves no card.

When you have more customers, turn on a card provider **next to** the manual one. Each customer chooses, and nobody has to change.

## 5. The super admin

The super admin is **you**: the account that runs the platform. It is not a customer: it buys no plan, and with companies it does not need one of its own.

### How it is created

1. The installer asks for the email and for a hidden password. If you leave the password empty, you write it yourself in `.env`, as `TENSHI_SUPER_ADMIN_PASSWORD`.
2. `npm run setup` (`npm run setup:prod` on the server, after the build) creates the account when it **does not exist**. It never changes one that exists, so editing `.env` later does not change the password.
3. Nobody becomes super admin by signing up. Only a super admin gives that role to another account.

Use an email that your business controls, not one you will also use to try the product. To see what a customer sees, sign up another account.

### What it sees and does

| Screen of Tenshi Web | What it is for |
|---|---|
| `/platform/metrics` | The income, the new customers and the ones who left |
| `/platform/organizations` | The companies: suspend, reactivate, enter as support |
| `/platform/users`, `/platform/roles` | The accounts, and what each role may do |
| `/platform/plans`, `/platform/coupons` | What you sell and the discounts |
| `/platform/subscriptions` | Who has which plan. Here you give a plan for free to a partner |
| `/platform/payments` | Every payment. Approve or reject a transfer, refund |
| `/platform/credit-packs`, `/platform/credit-rates`, `/platform/credit-prices` | What a pack costs, and how many credits each model and each action spends |
| `/platform/ai` | The AI: its pieces, and what each model leaves you |
| `/platform/notification`, `/platform/audit` | Write to your customers, and see who did what |

**What it does not do.** It does not read the data of a company without leaving a trace: it enters as support, with a reason, only to read (`TENANCY.SUPPORT_ACCESS` is `"read"`), and the company sees who entered. And no screen shows or changes a key or a secret: they are only in the `.env` of the server.

### The first day

- [ ] Sign in and **change the password** you wrote in the installer.
- [ ] Turn on the two-step sign-in and keep its recovery codes somewhere safe. To make it obligatory for this role: `npm run tenshi config set -- TWO_FACTOR.REQUIRED_ROLES=super_admin` (the installer already wrote `TENSHI_TWO_FACTOR_ENCRYPTION_KEY` in `.env`).
- [ ] Give the role to a **second account** of somebody you trust (`/platform/users`, or `PUT /users/:id/role`). If you lose access to yours, the platform still has an owner. Tenshi never allows zero super admins.
- [ ] For whoever only helps you, create a smaller role (`/platform/roles/new`). To approve transfers it needs `payment.get_all` and `payment.update`, and nothing else.
- [ ] Write who sells, for the receipts: `PAYMENTS.RECEIPTS.SELLER.LEGAL_NAME`, `.TAX_ID`, `.ADDRESS` and `.EMAIL`.
- [ ] Apply your `plans.json` and look at the pricing page without signing in.
- [ ] **Buy as a customer**: another account, the test provider, the cheapest plan. Find that payment in `/platform/payments` and refund it.

More: [roles and permissions](modules/roles-and-permissions.md), [support visits](modules/multi-tenant.md), [the configuration of the account](CONFIGURATION.md#super_admin).

## 6. Plans and prices

### 6.1 How many plans

Two or three on the page. One free plan (or a trial), the plan you want most people to buy, and a bigger one that makes it look reasonable. More than three and people compare instead of buying.

Change **one limit** that the customer understands, not ten. For the rest use `features`, which are yes or no. A limit you do not write has **no limit**, so write every one that costs you money in every plan.

| Free plan or trial? | Choose |
|---|---|
| A free customer costs you almost nothing and brings others | A free plan |
| Each customer costs you money from the first day, or brings a whole team | A trial of 14 days |
| Both are true | Both: the trial ends and the customer stays on Free |

### 6.2 The ways of paying

A plan can have several prices. The pricing page groups them, and the customer chooses how often to pay.

| The customer pays | In `plans.json` | Use it when |
|---|---|---|
| Every month | `"type": "recurring", "interval": "month"` | Always: it is the easiest yes |
| Every 3 or 6 months | `"type": "recurring", "interval": "month", "interval_count": 6` | Your customers think in quarters or in seasons |
| Every year | `"type": "recurring", "interval": "year"` | Always, next to the monthly one, with a discount |
| Several months in one payment, without renewing | `"type": "prepaid", "interval": "month", "period_count": 6` | Bank transfer, or customers who do not want automatic charges |
| Once, forever | `"type": "lifetime"` | A launch offer with few places. That customer costs you money every year. It cannot give credits of a paid AI model |
| For each person | `"per_seat": true` in a recurring or prepaid price | Every new person gets value from it. It needs companies and `TENANCY.SEATS` |

**Which one do I choose?** By month and by year. Two prices cover almost everybody, and it is the standard of the industry. Add 6 months only if your customers ask for it.

Someone who already pays keeps the price they have. When you change it, the old price is archived and only new customers see the new one. The detail is in [Billing 3.14](modules/billing.md#314-the-plans-in-a-file-plans-apply-and-plans-export-21u) and [per person in 3.12](modules/billing.md#312-per-seat-billing-21r).

### 6.3 A discount for paying 6 or 12 months, or a coupon

They look the same and they are not.

| | A cheaper price for 6 or 12 months | A coupon |
|---|---|---|
| What it is | Another price of the same plan, always on the page | A code that the customer types |
| Who gets it | Everybody who pays ahead | Who has the code |
| What you get | The money of 6 or 12 months today, and fewer people who leave | A reason to buy now |
| Automatic renewals | They work as always | With Stripe, or PayPal in automatic, the provider does not know the coupon. Tenshi renews instead, and the customer pays each period by hand |
| Use it for | Your normal offer | A campaign, a first month at half price, one special customer |

How much to take off, with a plan of 10.00 a month:

| | Price | A month | Discount |
|---|---|---|---|
| By month | 10.00 | 10.00 | |
| Every 6 months | 54.00 | 9.00 | 10 % |
| By year | 100.00 | 8.33 | 2 months free (16.7 %) |

**Which one do I choose?** For "pay ahead and it costs less", always a **price**, never a coupon forever. For a campaign, a coupon with `"duration": "once"`, an end date (`expires_at`) and one use for each customer (`"max_per_owner": 1`). To give a whole plan for free to a partner, neither: the platform gives it in `/platform/subscriptions`.

With a price of 6 or 12 months, the credits of the AI still arrive **each month**.

### 6.4 Write it and see it

```bash
npm run tenshi plans -- apply --file=plans.json --dry-run
npm run tenshi plans -- apply --file=plans.json
```

It is all or nothing, and the second run says "Nothing to change". A plan that would lose money with the AI is refused here too.

## 7. Getting paid

| Provider | Good for | What to know |
|---|---|---|
| **Stripe** | The usual choice, if your country is on its list | Cards, Apple Pay and Google Pay. It renews by itself, saves the card of a trial and charges for each person |
| **PayPal** | Stripe is not in your country, or your customers trust PayPal more | `PAYMENTS.PROVIDERS.PAYPAL.RENEWAL`: `manual` (the customer pays each period and gets a reminder) or `automatic` (it needs a plan created at PayPal for each price) |
| **Tilopay** | Cards in Central America | Tenshi renews with the saved card |
| **Manual** | Bank transfer or SINPE Móvil, few customers, big amounts | No fees. A person approves each payment, and nothing renews by itself |
| **Fake** | Your computer | It charges nothing. The server does not start in production with it |

**Which one do I choose?** One that charges cards and renews by itself, and the manual one next to it if your customers ask for it. Each provider has a fee: look at it before you fix a price under 5.00.

**The detail that people forget with Stripe.** It only renews by itself when the Tenshi price knows its twin at Stripe. Create there one price for each price of yours, with the same amount and the same period, and write its id in `plans.json`:

```json
{ "type": "recurring", "amount": 2900, "currency": "USD", "interval": "month", "provider_price_ids": { "STRIPE": "price_..." } }
```

Without it the purchase works, but the customer has to pay each period by hand.

**A transfer approved by hand**, step by step:

1. The customer chooses the plan and sees your account and a reference.
2. They pay at their bank and upload the receipt.
3. You open `/platform/payments`, look at the receipt **and at your bank**, and press Approve. The plan starts, and the customer gets a receipt.
4. If something is wrong, you press Reject with a reason that the customer reads.

**Test mode first.** With the test keys of the provider nothing is charged. `npm run test:sandbox -- --provider=stripe` pays, receives the webhook, refunds and changes the plan. Where each key lives is in [Payments sandbox](PAYMENTS-SANDBOX.md), and everything else in [Payments](modules/payments.md).

**What Tenshi does not do:** it does not calculate taxes and does not issue the official electronic invoice of a country. It gives a numbered receipt in PDF. Ask your accountant what else you need.

## 8. The AI, without losing money

The AI is the only part that costs you money **each time** somebody uses it. Tenshi counts it in credits, and checks that you never sell it under its cost.

### 8.1 A local model or a paid provider

| | Local (Ollama) | Paid (OpenAI, Anthropic, Gemini) |
|---|---|---|
| Cost | Nothing for each use. You pay for a server with enough memory | For each use, by tokens |
| Quality | Enough to classify, summarize and simple questions | Better for writing, reasoning and using your app |
| Privacy | Nothing leaves your server | The text goes to the provider: say it in your terms |
| Free plan | It can give credits | It gives none: whoever is on Free buys a pack |

**Which one do I choose?** Both. The local model in `AI.TIERS.standard` for the free plan, and a paid one for who pays. If you do not have a server for a local model, only the paid one, and a Free plan without credits. Before you let a model work inside your app, measure it: `npm run ai:exam -- --profile=<name>`.

### 8.2 How many credits a plan can give

Two rules, and both are checked by the server, also in `plans -- apply`:

- **The plan.** All its credits, spent in the most expensive model it can use, cost at most **35 %** of its price (`AI.MARGIN.PLAN_MAX_PERCENT`).
- **The model.** What a credit brings leaves at least **30 %** of margin (`AI.MARGIN.MIN_PERCENT`).

The arithmetic, with the example model of section 4: 1.00 USD for each million input tokens and 5.00 for each million output tokens. The default rate is 250 credits for each million input tokens and 1,250 for each million output tokens.

```text
a credit costs you   = the bigger of 1.00 / 250 and 5.00 / 1250  = 0.004 USD
the month you charge = the cheapest one: 290.00 a year / 12       = 24.16 USD   (not 29.00)
the most credits     = 35 % of 24.16 / 0.004                      = 2,114       -> give 2,000
```

The yearly price is the one that decides, because it has the cheapest month. All the plans of section 4:

| Plan | Cheapest month | The most it can give | It gives | If the customer spends them all | Of the cheapest month |
|---|---|---|---|---|---|
| Team | 24.16 | 2,114 | 2,000 | 8.00 USD | 33.1 % |
| Business | 65.83 | 5,760 | 5,000 | 20.00 USD | 30.4 % |
| Starter | 24.16 | 2,114 | 1,500 | 6.00 USD | 24.8 % |
| Studio | 65.83 | 5,760 | 4,000 | 16.00 USD | 24.3 % |
| Scale | 165.83 | 14,510 | 10,000 | 40.00 USD | 24.1 % |

The pack of 1,000 credits for 12.00 sells each credit at 0.012. It costs 0.004, so it leaves 66.7 %, well over the 30 %.

As a guide for your customers: with a cheap model a question spends about 1 credit, and one that looks for data in your app about 2.

**What the rule does not see.** The **coupons**: with 30 % off, a plan that was at 35 % is at 50 %, and near 65 % off the AI alone eats the whole price. The fee of the payment provider and your server are not in it either. Leave room.

### 8.3 Who pays, and what happens at the end

| Decision | Recommended | Key |
|---|---|---|
| Credits in the plan, packs, or both | Both: the plan for the normal use, packs for the rest | `credits` in the plan and `credit_packs` |
| The credits run out | A pack, or a pack bought by itself | `CREDITS.AUTO_TOP_UP.ENABLED=true` (the default) |
| Use now and pay at the end of the month | No, until your customers are companies with a card on file | `CREDITS.OVERAGE.ENABLED=false` (the default) |
| What is left at the end of the month | It is lost. The credits of a pack last 12 months | `CREDITS.ROLLOVER=false`, `CREDITS.PACK_EXPIRY_MONTHS=12` |
| AI in the trial | A small budget in dollars: with 1.00, a trial gives 250 credits of the example model | `CREDITS.TRIAL_AI_BUDGET_USD=1` (the default 0 gives no paid AI) |
| A free customer who buys a pack | They may use the paid models with those credits | `AI.FREE_PLAN_PAID_MODELS=packs` (the default) |

### 8.4 The search of the web

By default the AI does not search the web (`AI.WEB.PROVIDER=none`). `wikipedia` is free and needs no key, only a contact in `AI.WEB.CONTACT`; it has no news and no prices. A paid search finds today's answers, and each search costs you money. Its price in credits is the action `ai.web_search`, and while that price does not cover the cost, the search stays off.

**Which one do I choose?** `wikipedia` or nothing to start. A paid one when your customers ask about things of today. The table of every search is in [AI and agents](modules/ai-and-agents.md).

Look at `GET /ai/margins` (or `/platform/ai`) after every change. The details are in [AI credits](modules/credits.md).

## 9. The languages

Tenshi comes with five: English, Spanish, Brazilian Portuguese, Simplified Chinese and Japanese. **Which ones do I choose?** Only the ones where you can answer a customer: each one is one more text to keep right.

```bash
npm run tenshi config set -- PREFERENCES.LANGUAGES=en,es SERVER.DEFAULT_LANGUAGE=es --dry-run
npm run tenshi email preview
```

The names of your plans, packs and actions go in each language with `translations` in `plans.json`. The second command writes all the emails to a folder so you can read them. See [Languages](modules/i18n.md).

## 10. Going live: the checklist

Do it in this order. The technical detail of each line is in [Deployment](DEPLOYMENT.md#production-checklist).

**The server**

- [ ] A server and a domain for the backend and one for the web, both with HTTPS.
- [ ] `tenshi-config.prod.json` has no secrets. They are in the `.env` of the server, and they are different from the ones of your computer.
- [ ] `COMPANY.BACKEND_HOST`, `COMPANY.FRONT_END_HOST` and `SERVER.CORS.ALLOWED_ORIGINS` say the real addresses.
- [ ] Backups of the database every day, and **you restored one** to see that it works. Keep a copy of the encryption keys somewhere else.
- [ ] `npm run tenshi config check -- --env=prod` has no problems. The server refuses to start with test keys, the fake provider or addresses without `https`.

**The emails**

- [ ] `EMAIL.PROVIDER` is `resend`, `brevo` or `smtp` (not `log`), and your domain is verified there: without that, the emails end up in spam.
- [ ] You received the sign-up email, the password email and a receipt in a real mailbox.

**The money**

- [ ] The real keys of the provider in `.env`, its webhook at `https://<your server>/payments/webhooks/<stripe|paypal|tilopay>`, and the test provider off:

```bash
npm run tenshi config set -- --env=prod PAYMENTS.PROVIDERS.FAKE.ENABLED=false PAYMENTS.DEFAULT_PROVIDER=stripe \
  PAYMENTS.RETURN_URL=https://app.example.com/billing/return PAYMENTS.CANCEL_URL=https://app.example.com/billing/plans?canceled=1 --dry-run
```

- [ ] The plans are in the database of production: `npm run plans:apply:prod -- --file=plans.json`.
- [ ] The receipts say who sells ([the first day](#the-first-day)).
- [ ] You bought the cheapest plan with **your own card**, the receipt arrived, and you refunded it.

**The legal texts**

- [ ] The pages `/terms` and `/privacy` of the web have your texts, checked by somebody who knows the law of your country. If you use AI, they say which providers receive the data.
- [ ] People accept them when they sign up, with their version: `PRIVACY.REQUIRED_CONSENTS`.
- [ ] **The refunds are written down** before the first customer asks: how many days, all or a part, and what happens with a yearly price. You give them in `/platform/payments`. The refund of a transfer is only recorded: you send the money back yourself.
- [ ] An email where people ask for help, and somebody who reads it.

**The first sale.** Give five people you know a link to the pricing page and look at where each one stops. Fix that, and then announce it.

## 11. After the launch

Ten minutes a week in `/platform/metrics` (`GET /subscriptions/metrics`) tell you almost everything:

| Number | What it says | If it looks bad |
|---|---|---|
| **MRR**, the income of a month | If the business grows | Look at the next ones to know why |
| **Trial conversion** | How many trials end up paying | People do not see the value in time: improve the first ten minutes before you touch the price |
| **Churn**, and its reasons | How many leave, and why | `/platform/metrics` groups the reasons they chose. Write to the last five who left |
| **Revenue** | What was really charged, without the refunds | Many failed payments: ask for a second card, check `PLANS.RETRY_DAYS` |
| **Margins of the AI** (`GET /ai/margins`) | If a provider raised its price | Update `AI.PRICES` and its `SINCE`; then the rate or the credits of the plan |

And once in a while:

- **Transfers that wait**, every day if you sell that way: a person is waiting for their plan.
- **Prices.** Raise them for the new customers when nobody says it is expensive. Who already pays keeps theirs.
- **The AI prices**, every 90 days: `AI.MARGIN.PRICE_REVIEW_DAYS` marks the old ones.
- **A plan nobody buys.** Archive it: one choice less.

The definition of each number is in [Billing 3.8](modules/billing.md#38-what-phase-21o-added-to-billing-business-metrics).

## 12. Where to read more

| You want | Read |
|---|---|
| The models with real products, and what Tenshi does not do | [SaaS models](SAAS-MODELS.md#5-what-you-can-do-and-what-you-cannot) |
| The same without technical words | [What you can build with Tenshi](WHAT-YOU-CAN-BUILD.md) |
| Install it step by step | [Getting started](GETTING-STARTED.md) |
| The skills, one by one | [The skills](SKILLS.md) |
| Every key of the configuration | [Configuration](CONFIGURATION.md) |
| Plans, payments, credits and AI in detail | [Billing](modules/billing.md), [Payments](modules/payments.md), [AI credits](modules/credits.md), [AI and agents](modules/ai-and-agents.md) |
| Put it on a server | [Deployment](DEPLOYMENT.md) |
