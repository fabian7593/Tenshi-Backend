# Build your SaaS and sell it: from zero to the first sale

> Español: [versión en español](../es/BUILD-AND-SELL.md)
> **Level:** beginner  ·  **Reading time:** 45 min

You have an idea and you want to sell it. This guide says **which options to choose for your case**, in which order to do the work, what the owner of the platform does on the first day, and what to check before you charge real money.

It decides and orders. It does not repeat the other guides: each step links to the one with the detail.

> **If you are an AI agent** and the person asks "how do I build a SaaS for X with Tenshi", "which configuration do I need", "which plans do I offer" or "how do I sell it": ask the four questions of [section 1](#1-four-questions-decide-almost-everything) (only the ones they have not answered), recommend **one** configuration with its reason and the known product it looks like ([section 3](#3-choose-the-shape)), taking the closest example of [section 4](#4-four-complete-examples), and follow the order of [section 2](#2-the-order-of-the-work). The skill `tenshi-advisor` (`.claude/skills/tenshi-advisor/SKILL.md`) does exactly this.

**The blocks that start with "Example, like..."** show a known product that already took the same decision: what it does, why it works, and how to get it in Tenshi. None of them uses Tenshi. Each fact comes from the site of that company, in December 2026, and it can change: open the link.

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

**Example: how known products answer them.**

| # | Three different answers |
|---|---|
| 1 | [Habitify](https://habitify.me/pricing): one person. [Slack](https://slack.com/help/articles/218915077-Slacks-Fair-Billing-Policy): a company with its team. [HighLevel](https://www.gohighlevel.com/pricing): an agency, and its clients sign in too |
| 2 | Slack: the people. [Metricool](https://metricool.com/pricing/): the brands. [Alegra](https://www.alegra.com/costarica/precios/) in Costa Rica: the invoices of each month |
| 3 | [GitHub Copilot](https://docs.github.com/en/copilot/concepts/billing-and-usage/individuals/billing): yes, and each plan brings credits. [DuckDuckGo](https://duckduckgo.com/duckduckgo-help-pages/duckai): yes, small models for everybody and the big ones for who subscribes. [Mullvad](https://mullvad.net/en/pricing), a VPN: no, it only sells time |
| 4 | [Freshdesk](https://www.freshworks.com/freshdesk/pricing/): only with a card. [Slack](https://slack.com/help/articles/360002038947-Supported-payment-methods): with a card, and the big customers of a year by invoice. Mullvad: card, PayPal, bank transfer and even cash |

**Why it works for them.** Each one charges for something its customer already counts. Nobody has to ask which plan they need.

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
| 1 | Install, and create the super admin | `tenshi-new` (downloads the backend and the web too) or `tenshi-init` (in a clone) | `npm run tenshi init` | `GET /health` answers and you sign in |
| 2 | Choose the shape (the installer asks it) | `tenshi-saas-shape` | `npm run tenshi config set` | You can say who signs in and who pays |
| 3 | Build what makes your product different, and charge its limit | `tenshi-feature` | `npm run tenshi generate` | The free plan stops at its limit |
| 4 | Plans, prices, coupons and packs | `tenshi-billing-setup` | `npm run tenshi plans -- apply --file=plans.json` | The pricing page shows them |
| 5 | The payment provider, with test keys | `tenshi-payments-setup` | `npm run tenshi config set` | A test purchase ends with a receipt |
| 6 | The AI, if you use it | `tenshi-ai-setup` | `npm run tenshi config set` | `GET /ai/margins` shows nothing blocked |
| 7 | The languages of your customers | `tenshi-languages` | `npm run tenshi config set` | The emails arrive in the language of each person |
| 8 | Turn a module on or off, when you need it | `tenshi-module` | `npm run tenshi module status` | |
| 9 | The landing page, if you sell to people who do not know you | `tenshi-frontend-landing` (of the web) | `npx tsx scripts/tf.ts landing` (in the web) | A visitor understands what you sell and finds the button |
| 10 | Check everything | `tenshi-verify` | `npm run tenshi config check` | No problems |
| 11 | Go live | | [section 10](#10-going-live-the-checklist) | You buy your own plan with a real card, and refund it |

**The same eleven steps in one example.** *Tukan Desk* is invented for this guide: a help desk where small companies answer the messages of their customers. It is the configuration of [4.2](#42-a-tool-for-companies-with-ai).

| Step | In Tukan Desk |
|---|---|
| 1 | The owner installs it on their computer and signs in as super admin |
| 2 | The shape is `team`: a dental clinic pays, and its three receptionists sign in |
| 3 | The inbox is built. Each project is one inbox, and on Free the third one is refused |
| 4 | Free, Team (29.00) and Business (79.00), by month and by year, and a pack of 1,000 credits |
| 5 | Stripe with test keys: a pretend clinic buys Team, and its receipt arrives |
| 6 | The AI drafts each answer: a cheap model in Team, and a bigger one in Business with its own rate |
| 7 | English and Spanish: a clinic in Mexico gets its emails in Spanish |
| 8 | The module `oauth` is turned on, so people can sign in with Google |
| 9 | A page of the kind "they create their account": the inbox drawn on it, the three plans and four questions |
| 10 | The check finds an address without `https`. The owner fixes it and runs it again |
| 11 | The owner buys Team with a real card, refunds it, and sends the link to five clinics |

> **Example, like Buffer.** Before it had a product, its founder published one page with the idea and another with the plans, to see if anybody chose one. Then he built it, and the first customer paid four days after the launch ([the story](https://buffer.com/resources/idea-to-paying-customers-in-7-weeks-how-we-did-it/)). It works because you learn if people would pay before you build everything. In Tenshi: do steps 1, 2, 4 and 9 with a landing page of the kind "waiting list", see who leaves their email ([Platform › Contacts](modules/leads.md)), and then build step 3.

The screens (the pricing page, the checkout, the platform area) come from **Tenshi Frontend**, another repository with its own skills. It reads the plans, the providers and the languages from the backend, so a change here shows there.

Every `npm run tenshi config set` and every `plans -- apply` takes `--dry-run`: it shows what would change and writes nothing. Use it first, always. On Windows, run the commands of this guide in Git Bash: PowerShell takes the quotes out of the values and splits the lists.

## 3. Choose the shape

The shape says who owns the account and who pays. It is the most important choice, and you can change it later without losing data ([how](PRODUCT-SHAPES.md#9-change-the-shape-later)).

| Your SaaS is like this | Choose | What it turns on |
|---|---|---|
| One person uses it and pays alone: a habit tracker, a notes app, a course | `personal` | `TENANCY.MODE=single` |
| A company pays and its team works together: a CRM, a help desk, a project tool | `team` | `TENANCY.MODE=multi`, `TENANCY.SIGNUP_CREATES_ORGANIZATION=true`, `TENANCY.SEATS=true` |
| The same, and one person alone buys it too: invoices for freelancers and for shops | `team-solo` | The same as `team`, and one plan with the limit `members: 1` |
| Your customer serves clients, and **those clients sign in** to a space of their own | `agency` | The same as `team`, with `TENANCY.SUB_ACCOUNTS=true` |
| Your customer handles many brands or stores, and nobody from them signs in | `team`, and a table of yours | The plan limit `brands`: the generator writes it with `--plan-limit=brands` |
| A tool for your own company: nothing is sold | `personal` | The installer shortcut `basic`, without plans or payments |

**Which one do I choose?** The simplest one that covers your first ten customers. Between `agency` and a table of brands there is one question: does somebody from that brand sign in? If not, the table is half the work.

Real products of each shape, with what is good and bad about each, are in [SaaS models](SAAS-MODELS.md#2-the-five-models).

### 3.1 One person: `personal`

> **Example, like Midjourney.** One person makes images with AI.
>
> - **Who pays and who signs in:** the same person, with one subscription.
> - **Inside the account:** their images, and the time of use of the month.
> - **How it charges:** by month, or by year for 20 % less ([plans](https://docs.midjourney.com/hc/en-us/articles/27870484040333-Comparing-Midjourney-Plans)). Each plan brings an amount of fast time. When it runs out, they [buy more hours](https://docs.midjourney.com/hc/en-us/articles/33570952624141-Purchasing-Extra-Fast-Time).
> - **Why it fits:** nobody shares the work, so there is nobody to invite and nothing to explain.
> - **In Tenshi:** the shape `personal`, a price by month and one by year, credits in the plan and a pack.

### 3.2 A company and its team: `team`

> **Example, like Slack.** The people of a company talk to each other.
>
> - **Who pays and who signs in:** the company pays, and each worker signs in with their own email.
> - **Inside the account:** the channels, the messages and the files of that company.
> - **How it charges:** for each person who uses it. Who joins in the middle of the month pays only the days left ([how it counts them](https://slack.com/help/articles/218915077-Slacks-Fair-Billing-Policy)).
> - **Why it fits:** the work belongs to the company. A person leaves, and the messages stay.
> - **In Tenshi:** the shape `team` and a price with `"per_seat": true`, which charges the days left in the same way. One difference: Slack gives a credit for who stops using it, and in Tenshi the company itself lowers its seats.

> **Example, like Basecamp.** The same shape, charged by size: each package brings a number of people and of projects, and there is no price for each person ([packages](https://basecamp.com/pricing)). It works because the customer knows the bill before it arrives. In Tenshi: the limits `members` and `projects` in each plan, as in [4.2](#42-a-tool-for-companies-with-ai).

### 3.3 A team, and one person alone too: `team-solo`

> **Example, like Canva.** People design alone or with their team.
>
> - **Who pays and who signs in:** in Canva Pro, one person. In Canva Business, a team, and each one with their own account.
> - **Inside the account:** the designs, and the colors and logos of the brand.
> - **How it charges:** a free plan, a price for one person, and a price for each person of a team ([the plans compared](https://www.canva.com/learn/canva-pro-vs-canva-enterprise/)).
> - **Why it fits:** somebody starts alone and then takes it to their work. You sell to both with one product.
> - **In Tenshi:** the shape `team-solo`, with one plan that has `members: 1` and another for the team. When that person wants help they only change the plan: their data does not move.

### 3.4 One account with many companies inside: `agency`, or `team` with a table

This is the customer who pays **one account and has many companies or brands inside**: an agency with its clients, an accountant with the businesses they keep, a person with four shops. Known products give different answers to two questions: does the client sign in, and what is charged.

| Product | What lives inside the account | Does the client sign in? | What it charges for | In Tenshi |
|---|---|---|---|---|
| [HighLevel](https://www.gohighlevel.com/pricing) | A sub-account for each client | Yes, only to theirs | A number in the plan: three in the first one, no limit in the bigger ones | `agency`, with the limit `client_workspaces` |
| [AgencyAnalytics](https://agencyanalytics.com/pricing) | The reports of each client | Yes, to a portal with the brand of the agency | **Each client**, every month. The people are free | `agency`, with plans by number of clients |
| [QuickBooks Online](https://quickbooks.intuit.com/learn-support/en-us/help-article/payroll-subscriptions/add-clients-quickbooks-online-accountant/L6OvGOw2L_US_en_US), for accountants | The books of each business | Yes, each business to its own books | The accountant pays for the client, or the client pays its own | `agency`, with `TENANCY.SUB_ACCOUNT_BILLING` in `parent` or in `each` |
| [Metricool](https://metricool.com/pricing/) | A brand with its social networks | Only if it is invited, with the [role Client](https://help.metricool.com/roles-and-permissions-in-metricool-rhljq) of the bigger plans | A number in the plan: the brands | `team`, with the limit `brands` |
| [Zernio](https://zernio.com/pricing) | A profile for each brand, with its social accounts | It does not need to | **Each social account** that is connected | `team`, with the limit `social_accounts` |

> **Example, like HighLevel (`agency`).** A marketing agency runs the sales of its clients.
>
> - **Who pays and who signs in:** the agency pays one subscription. Its team enters the clients, and a person can be given [only one of them](https://help.gohighlevel.com/support/solutions/articles/48000982600-user-access).
> - **Inside the account:** a sub-account for each client, with its contacts and its people.
> - **How it charges:** by the plan. Then the agency charges its clients [what it decides](https://help.gohighlevel.com/support/solutions/articles/155000002095-rebilling-wallets-faqs), and the bigger plans show them the logo of the agency.
> - **Why it fits:** one sale brings many clients, and an agency does not leave easily, because its clients work there.
> - **In Tenshi:** the shape `agency` with `TENANCY.SUB_ACCOUNT_BILLING=parent`, the limit `client_workspaces` in each plan and the feature `white_label` in the bigger ones ([4.3](#43-an-agency-that-manages-clients)). What the client pays the agency stays outside Tenshi.

> **Example, like Zernio (`team` with a table).** A platform to publish on many social networks.
>
> - **Who pays and who signs in:** one workspace pays, and its team signs in. A person can be [limited to some profiles](https://docs.zernio.com/security), but is still somebody of that team, not a client with a space of their own.
> - **Inside the account:** one [profile](https://docs.zernio.com/glossary) for each brand or each customer. The client opens a link, connects their social account and has nothing else to do.
> - **How it charges:** for each connected account, and each one costs less when there are more. There are no plans and no price for each person.
> - **Why it fits:** what grows is the accounts, not the people.
> - **In Tenshi:** the shape `team`, a table of brands, and the limits `brands` and `social_accounts`. Tenshi has no price for each account or for each client: sell steps, for example 10, 50 and 200 accounts.

**Which one do I choose?** If somebody of each company signs in to see only theirs, `agency`. If not, the table. And the agency pays for all (`parent`), unless the one who really buys from you is each client (`each`). The day the clients of a table want to sign in, you can turn `agency` on.

### 3.5 A tool for your own company: `personal`, with `basic`

> **Example, like Basecamp in its first days.** A studio of web design built it to organize its own projects. Its clients saw it and wanted it too, so the studio finished it and sold it. About a year later it earned more than the design ([the story](https://basecamp.com/about)). It works because you use it every day before anybody pays. In Tenshi: start with the shortcut `basic`, and [change the shape](PRODUCT-SHAPES.md#9-change-the-shape-later) the day you sell it.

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

> **Example, like Habitify.** Its free plan follows 3 habits, and the paid one has no limit ([prices](https://habitify.me/pricing)). It works because the person finds the limit at the moment they want more. **Where it differs:** Habitify also sells one payment for life. Here there is a price of 6 months in its place, because a customer for life costs you money every year.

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

> **Example, like Freshdesk.** A help desk with 14 days of trial that charges for each person who answers. Its AI is paid apart: the assistant has a price for each person, and the automatic answers are sold in packs ([prices](https://www.freshworks.com/freshdesk/pricing/)). **Where it differs:** here the plans go by size, as in Basecamp, and the credits come inside. A small company sees one number. To charge like Freshdesk, use `"per_seat": true`.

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

> **Example, like HighLevel.** Three clients in the first plan, 14 days of trial, no free plan, and the first plan by year costs ten months ([prices](https://www.gohighlevel.com/pricing)). **Where it differs:** from its second plan, HighLevel does not limit the clients. Here every plan has a number, because each client uses files and AI that you pay.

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

> **Example, like Alegra.** Invoices for small companies of Latin America. Its plans go by invoices a month and by people: in Costa Rica, 10 invoices and 1 person in the first one, 50 and 3 in the second ([plans](https://www.alegra.com/costarica/precios/)). **Where it differs:** Alegra [charges a saved card](https://ayuda.alegra.com/col/como-pagar-tu-plan) by itself. Here the customer pays months ahead by transfer, as in Mullvad ([6.2](#62-the-ways-of-paying)).

When you have more customers, turn on a card provider **next to** the manual one. Each customer chooses, and nobody has to change.

## 5. The super admin

The super admin is **you**: the account that runs the platform. It is not a customer: it buys no plan, and with companies it does not need one of its own.

### How it is created

1. The installer asks for the email and for a hidden password. If you leave the password empty, you write it yourself in `.env`, as `TENSHI_SUPER_ADMIN_PASSWORD`.
2. `npm run setup` (`npm run setup:prod` on the server, after the build) creates the account when it **does not exist**. It never changes one that exists, so editing `.env` later does not change the password.
3. Nobody becomes super admin by signing up. Only a super admin gives that role to another account.

Use an email that your business controls, not one you will also use to try the product. To see what a customer sees, sign up another account.

### What it sees and does

| Screen of Tenshi Frontend | What it is for |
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

> **Example, like Zendesk.** Its support team enters the account of a customer only if the customer allows it. It comes turned off, and the customer chooses for how long: a day, a week, a month or more ([how](https://support.zendesk.com/hc/en-us/articles/4408824477082-Granting-Zendesk-temporary-access-to-assume-your-account)). It works because people trust who asks first. In Tenshi: `TENANCY.SUPPORT_ACCESS` in `"read"`, or in `"off"` if you promise that nobody enters.

### The first day

- [ ] Sign in and **change the password** you wrote in the installer.
- [ ] Turn on the two-step sign-in and keep its recovery codes somewhere safe. To make it obligatory for this role: `npm run tenshi config set -- TWO_FACTOR.REQUIRED_ROLES=super_admin` (the installer already wrote `TENSHI_TWO_FACTOR_ENCRYPTION_KEY` in `.env`).
- [ ] Give the role to a **second account** of somebody you trust (`/platform/users`, or `PUT /users/:id/role`). If you lose access to yours, the platform still has an owner. Tenshi never allows zero super admins.
- [ ] For whoever only helps you, create a smaller role (`/platform/roles/new`). To approve transfers it needs `payment.get_all` and `payment.update`, and nothing else.
- [ ] Write who sells, for the receipts: `PAYMENTS.RECEIPTS.SELLER.LEGAL_NAME`, `.TAX_ID`, `.ADDRESS` and `.EMAIL`.
- [ ] Apply your `plans.json` and look at the pricing page without signing in.
- [ ] **Buy as a customer**: another account, the test provider, the cheapest plan. Find that payment in `/platform/payments` and refund it.

> **Example, like Google Workspace.** Its advice to every company: more than one super admin, each one a different person, with two-step sign-in, and another account for the daily work ([the page](https://knowledge.workspace.google.com/admin/users/security-best-practices-for-administrator-accounts?hl=en)). It works because one lost telephone does not close the company. In Tenshi: the second account and `TWO_FACTOR.REQUIRED_ROLES`, in the list above.

> **Example, like Stripe.** It has a role only to refund: that person sees the payments and gives the money back, but does not see the balance, the keys or the settings ([roles](https://docs.stripe.com/get-started/account/teams/roles)). It works because a mistake, or a stolen password, does little harm. In Tenshi: the small role of the list above.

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

> **Example, like Todoist.** Three plans. Free has 5 personal projects, Pro has 300, and Business is for teams and charges for each person ([prices](https://www.todoist.com/pricing)). It works because one number explains the difference. In Tenshi: the same limit, `projects`, with another number in each plan.

> **Example, like Slack and like Shopify.** Slack has both things: a trial of the paid plan without a card, and at the end the company goes back to Free ([how](https://slack.com/help/articles/202878523-Try-a-paid-Slack-plan-for-free)). Shopify has no free plan: a few days of trial, also without a card, and then you pay ([prices](https://www.shopify.com/pricing)). Slack spreads from person to person, so a free customer brings others. A shop that sells can already pay. In Tenshi: `trial_days` in the price, and a default plan that is Free or hidden.

### 6.2 The ways of paying

A plan can have several prices. The pricing page groups them, and the customer chooses how often to pay.

| The customer pays | In `plans.json` | Use it when | Like |
|---|---|---|---|
| Every month | `"type": "recurring", "interval": "month"` | Always: it is the easiest yes | [Todoist](https://www.todoist.com/pricing) |
| Every 3 or 6 months | `"type": "recurring", "interval": "month", "interval_count": 6` | Your customers think in quarters or in seasons | [Babbel](https://support.babbel.com/hc/en-us/articles/205600328-Timing-of-subscription-payments) |
| Every year | `"type": "recurring", "interval": "year"` | Always, next to the monthly one, with a discount | Todoist |
| Several months in one payment, without renewing | `"type": "prepaid", "interval": "month", "period_count": 6` | Bank transfer, or customers who do not want automatic charges | [Mullvad](https://mullvad.net/en/pricing) |
| Once, forever | `"type": "lifetime"` | A launch offer with few places. That customer costs you money every year. It cannot give credits of a paid AI model | [Plex](https://www.plex.tv/blog/new-lifetime-plex-pass-pricing/) |
| For each person | `"per_seat": true` in a recurring or prepaid price | Every new person gets value from it. It needs companies and `TENANCY.SEATS` | [Slack](https://slack.com/help/articles/218915077-Slacks-Fair-Billing-Policy) |

**Which one do I choose?** By month and by year. Two prices cover almost everybody, and it is the standard of the industry. Add 6 months only if your customers ask for it.

> **Example, like Babbel.** It teaches languages and sells periods of several months. Six months are charged whole at the start, and they renew by themselves ([how it charges](https://support.babbel.com/hc/en-us/articles/205600328-Timing-of-subscription-payments)). It works because learning takes months, not days. In Tenshi: `"interval_count": 6`.

> **Example, like Mullvad.** It sells time: you pay, and the months are added to your account. New customers have no automatic renewal, and the reason is [to keep less data](https://mullvad.net/en/blog/were-removing-the-option-to-create-new-subscriptions). Nothing has to be charged again, so a bank transfer works as well as a card. In Tenshi: a `prepaid` price.

> **Example, like Plex.** It sells by month, by year and for life. In July 2026 the payment for life went up from [249.99 USD](https://www.plex.tv/blog/important-2025-plex-updates/) to [749.99](https://www.plex.tv/blog/new-lifetime-plex-pass-pricing/). The lesson: who paid once does not pay again, and the product still costs money. In Tenshi: `lifetime` only for a launch, with few places.

Someone who already pays keeps the price they have. When you change it, the old price is archived and only new customers see the new one. The detail is in [Billing 3.14](modules/billing.md#314-the-plans-in-a-file-plans-apply-and-plans-export) and [per person in 3.12](modules/billing.md#312-per-seat-billing).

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

> **Example, like DuckDuckGo: a price.** Its subscription costs 9.99 USD a month or 99.99 a year in the United States, in December 2026: twelve months for the price of ten ([prices](https://duckduckgo.com/duckduckgo-help-pages/get-duckduckgo/how-much-does-duckduckgo-cost)). Everybody sees it, and there is no code to look for. In Tenshi: one more price of the same plan, with `"interval": "year"`.

> **Example, like Squarespace: a coupon.** Its codes lower only the first payment. The renewals have the normal price ([the rule](https://support.squarespace.com/hc/en-us/articles/206566697-Redeem-an-offer-code-for-Squarespace)). It works because the code helps to decide today and does not cost you every year. In Tenshi: a coupon with `"duration": "once"`.

> **Example, like Canva: a plan for free.** It gives its paid tools to nonprofit organizations, for a team of up to 50 people ([the program](https://www.canva.com/help/canva-for-nonprofits/)). It is not a code that anybody can copy: each request is checked. In Tenshi: a complimentary plan, in `/platform/subscriptions`.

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

> **Example, like Freshdesk.** Only cards, not even PayPal ([what it accepts](https://www.freshworks.com/freshdesk/pricing/)). It works because one method that renews by itself is less to look after. In Tenshi: one provider turned on, and nothing more until somebody asks.

> **Example, like Slack.** A card for everybody. An invoice, paid by check or deposit, only for who pays the whole year and has many people ([the rules](https://slack.com/help/articles/360002038947-Supported-payment-methods)). It works because each payment by hand takes the time of a person, so it has to be a big one. In Tenshi: Stripe, and the manual provider next to it with a `prepaid` price of 12 months.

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

> **Example, like JetBrains.** In its free AI plan, the models of the cloud have a small amount a month, and the ones that run on your own computer (with Ollama, for example) are not counted ([how](https://youtrack.jetbrains.com/articles/SUPPORT-A-1903/How-to-use-JetBrains-AI-Assistant-with-local-models-for-free)). It works because the free customer costs almost nothing. In Tenshi: the local model in the standard level.

> **Example, like DuckDuckGo.** Its chat has small models for free, bigger ones for who subscribes, and the biggest in the highest plan ([the models](https://duckduckgo.com/duckduckgo-help-pages/duckai)). The customer buys a level, so the models can change without touching the price. In Tenshi: `AI.TIERS` and the feature `ai_advanced` in the paid plan.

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

> **Example, like GitHub Copilot.** A short question and a work of hours could cost the customer the same. In June 2026 it changed to credits that count the tokens and the price of each model, to charge what is really used ([why](https://blog.github.com/news-insights/company-news/github-copilot-is-moving-to-usage-based-billing/)). Each plan brings its credits a month, and a big model spends more. In Tenshi: the rate of each model and the two rules of above do this from the first day.

### 8.3 Who pays, and what happens at the end

| Decision | Recommended | Key | Like |
|---|---|---|---|
| Credits in the plan, packs, or both | Both: the plan for the normal use, packs for the rest | `credits` in the plan and `credit_packs` | [Midjourney](https://docs.midjourney.com/hc/en-us/articles/33570952624141-Purchasing-Extra-Fast-Time): time in the plan, and more hours apart |
| The credits run out | A pack, or a pack bought by itself | `CREDITS.AUTO_TOP_UP.ENABLED=true` (the default) | [The API of OpenAI](https://help.openai.com/en/articles/8264644-setting-up-and-managing-prepaid-api-billing): it buys more under the balance you choose, with a limit a month |
| Use now and pay at the end of the month | No, until your customers are companies with a card on file | `CREDITS.OVERAGE.ENABLED=false` (the default) | [GitHub Copilot](https://docs.github.com/en/copilot/concepts/billing-and-usage/individuals/billing): only up to the budget that the customer writes |
| What is left at the end of the month | It is lost. The credits of a pack last 12 months | `CREDITS.ROLLOVER=false`, `CREDITS.PACK_EXPIRY_MONTHS=12` | GitHub Copilot loses what is left. [JetBrains](https://www.jetbrains.com/help/ai-assistant/licensing-and-subscriptions.html) keeps 12 months what you buy |
| AI in the trial | A small budget in dollars: with 1.00, a trial gives 250 credits of the example model | `CREDITS.TRIAL_AI_BUDGET_USD=1` (the default 0 gives no paid AI) | [Freshdesk](https://www.freshworks.com/freshdesk/pricing/): 500 free sessions of its AI, once for each account |
| A free customer who buys a pack | They may use the paid models with those credits | `AI.FREE_PLAN_PAID_MODELS=packs` (the default) | JetBrains does the opposite: on its free plan nobody buys credits. In Tenshi that is close to `never` |

### 8.4 The search of the web

By default the AI does not search the web (`AI.WEB.PROVIDER=none`). `wikipedia` is free and needs no key, only a contact in `AI.WEB.CONTACT`; it has no news and no prices. A paid search finds today's answers, and each search costs you money. Its price in credits is the action `ai.web_search`, and while that price does not cover the cost, the search stays off.

**Which one do I choose?** `wikipedia` or nothing to start. A paid one when your customers ask about things of today. The table of every search is in [AI and agents](modules/ai-and-agents.md).

> **Example, like the API of Claude.** Each search is charged apart from the tokens: 10 USD for each 1,000 searches in December 2026 ([prices](https://platform.claude.com/docs/en/about-claude/pricing#web-search-tool)). And what it finds is also read by the model, which counts as more tokens. That is why it needs a price of its own. In Tenshi: give `ai.web_search` at least what `GET /ai/margins` says.

Look at `GET /ai/margins` (or `/platform/ai`) after every change. The details are in [AI credits](modules/credits.md).

## 9. The languages

Tenshi comes with five: English, Spanish, Brazilian Portuguese, Simplified Chinese and Japanese. **Which ones do I choose?** Only the ones where you can answer a customer: each one is one more text to keep right.

```bash
npm run tenshi config set -- PREFERENCES.LANGUAGES=en,es SERVER.DEFAULT_LANGUAGE=es --dry-run
npm run tenshi email preview
```

The names of your plans, packs and actions go in each language with `translations` in `plans.json`. The second command writes all the emails to a folder so you can read them. See [Languages](modules/i18n.md).

> **Example, like Basecamp.** Its screens are only in English, and people write in them in any language ([its help](https://5.basecamp-help.com/article/1166-using-basecamp-in-other-languages)). It works because one language done well is better than five by halves. In Tenshi: `PREFERENCES.LANGUAGES=en`, and the others the day you can answer in them.

> **Example, like Alegra.** It speaks Spanish, and each country has its own page, with its plans and its prices: [Costa Rica](https://www.alegra.com/costarica/precios/), [Mexico](https://www.alegra.com/mexico/precios/) and more. It works because the rules of the invoices and the money change from one country to another, although the language is the same. In Tenshi: `PREFERENCES.LANGUAGES=es`, and one price for each currency.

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
- [ ] Will you write news or offers to your customers? Turn [the newsletter](modules/notifications-and-email.md#33-the-newsletter-news-only-for-who-says-yes) on **before the first sign-up**: `npm run tenshi config set -- EMAIL.NEWSLETTER.ENABLED=true`. From then on each person is asked, and you keep the proof of their yes. Later, you start from zero.

> **Example, like GitLab in 2017.** Somebody deleted the main database by mistake. The daily copies were failing, and the emails that said so were rejected, so nobody knew. It came back from a copy made six hours before, and what was written in between was lost ([its own report](https://about.gitlab.com/blog/postmortem-of-database-outage-of-january-31/)). That is why this list asks you to **restore** a copy and to **receive** an email, not only to set them up.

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

> **Example, like 37signals, the company of Basecamp.** Its refund policy is a public page with cases: when it gives back everything, when a part, and what happens with a product paid by the year ([the page](https://37signals.com/policies/refund)). It works because the customer buys without fear and nobody argues later. In Tenshi: write yours, link it from `/terms`, and refund all or a part in `/platform/payments`.

**The first sale.** Give five people you know a link to the pricing page and look at where each one stops. Fix that, and then announce it.

> **Example, like Basecamp.** The first people who wanted it were the clients who already saw it working in their own projects ([the story](https://basecamp.com/about)). It works because who knows you forgives what is missing and tells you the truth. In Tenshi: a complimentary plan of one month for those five, in exchange for a call.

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

> **Example, like Buffer.** It publishes its numbers for everybody, also the income of the month ([its page](https://buffer.com/open)). And it decided to count who leaves on the day they cancel, not when the paid month ends, although the number looks worse ([why](https://buffer.com/resources/lower-mrr-arr/)). It works because bad news seen early can still be fixed. In Tenshi: `/platform/metrics`, every week.

> **Example, like Stripe.** When a customer cancels, its page can ask why, with a short list: too expensive, something is missing, I found another ([how](https://docs.stripe.com/customer-management/cancellation-page)). One click is easier to answer than a survey. In Tenshi: the question already comes in the cancellation, and the metrics count the answers.

> **Example, like Canva.** It promised to tell its customers at least 60 days before a change of price ([the promise](https://www.canva.com/newsroom/news/pricing-promise/)). And it closed its plan Teams to new customers, but who had it keeps it at their price ([how](https://www.canva.com/help/about-canva-teams/)). It works because who arrived first does not feel punished. In Tenshi: archiving a plan or a price does the second part. The notice is yours to write.

> **Example, like Cursor: what not to do.** In June 2025 it changed how it charges the AI, because the new models spend much more in a long task. It explained it badly, said so, and gave back the charges nobody expected ([its post](https://cursor.com/blog/june-2025-pricing)). In Tenshi: update `AI.PRICES`, and tell your customers in `/platform/notification` **before** a credit buys less.

The definition of each number is in [Billing 3.8](modules/billing.md#38-business-metrics).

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
