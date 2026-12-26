# SaaS models: who uses it, who pays and what to turn on

> Español: [versión en español](../es/SAAS-MODELS.md)
> **Level:** beginner to intermediate  ·  **Reading time:** 30 min

There are only a few ways to organize a SaaS, and almost every product you know uses one of them. This guide shows each one with a real product that everybody can look at, how it works in Tenshi, the **exact switches** to write, what is good and bad about it, and whether it is an industry standard. Then it does the same with the ways to charge.

It is the technical guide. If you want the same without technical words (to decide the business, or to show it to somebody), read [What you can build with Tenshi](WHAT-YOU-CAN-BUILD.md). The details of the installer are in [Choose the shape of your product](PRODUCT-SHAPES.md).

The real products below are **examples of the model**. None of them uses Tenshi, and their prices change: look at their pages.

## Which one do I choose

Two questions decide it, in this order:

1. **Who signs in?** One person alone, a team, or an agency that also lets its clients in.
2. **Who pays you?** That person, the company, or the agency for all its clients.

| Your customer is... | Model | Shape of the installer |
|---|---|---|
| One person who uses it alone and pays alone | [Personal](#21-personal) | `--shape=personal` (the default) |
| A company that invites its team | [Team](#22-team-one-account-many-companies) | `--shape=team` |
| A team, and sometimes one person alone | [Team, also sold to one person](#23-team-also-sold-to-one-person) | `--shape=team-solo` |
| An agency that gives **each client its own space**, and the client signs in too | [Agency](#24-agency-with-client-workspaces) | `--shape=agency` |
| A company that manages many brands, stores or projects, and **nobody from them signs in** | [One company with its own brands](#25-one-company-with-its-own-brands) | `--shape=team` (or `personal`) |

Not sure? Take the simplest one that covers your **first ten customers**, or let the skill `tenshi-saas-shape` ask you and set the switches ([The skills](SKILLS.md)). You can go from `personal` to companies later without losing data, and turn on the agency switch whenever you want ([section 6](#6-change-the-model-later)).

## Contents

- [Which one do I choose](#which-one-do-i-choose)
- [1. Who is who](#1-who-is-who)
- [2. The five models](#2-the-five-models)
- [3. A full example: a social media platform for agencies](#3-a-full-example-a-social-media-platform-for-agencies)
- [4. How to charge](#4-how-to-charge)
- [5. What you can do and what you cannot](#5-what-you-can-do-and-what-you-cannot)
- [6. Change the model later](#6-change-the-model-later)
- [7. Where to read more](#7-where-to-read-more)

## 1. Who is who

Most mistakes start here, so fix these names first.

| Who | What they can do | What they should do | Do they pay? |
|---|---|---|---|
| **Super admin** | The owner of the SaaS: you. Creates the plans and the prices, sees every company, every payment and the metrics, can suspend a company or enter it as support | Run the business: plans, prices, credits, support. Never work inside a customer's company without a reason | No. **They collect** |
| **Owner of a company** | A person who signs up in your SaaS to get what it offers: your customer. Creates the company, chooses the plan and, if your SaaS has teams, invites the team. Can own several companies with the same account | Choose the plan, invite the team, decide the settings of the company (its AI, its integrations) | **Yes**, for each company |
| **Admin of a company** | Helps the owner: invites and removes people, gives roles, changes the settings of the company. Cannot delete the company nor change its owner | Keep the team and the settings in order, so the owner does not have to | No |
| **Member** | Does the work the SaaS is for, with the permissions of their role. In a SaaS for one person there are no members | Use the product. Ask an admin for what their role does not include | No, unless they create a company of their own |
| **Owner of an agency** | Only in a SaaS where one account manages several businesses. The same as an owner, but the company has clients, and each client gets a workspace | Create a workspace per client and decide who of the agency works in each | **Yes**, one plan that covers its clients (or each client pays: you decide) |
| **People of a client** | Only with agencies. Sign in to the workspace of their own business. They never see the agency, nor the other clients | Work in their own workspace | Not to you. They pay the agency, outside Tenshi (unless `SUB_ACCOUNT_BILLING` is `each`) |
| **The customer of your customer** | Has **no account and no role**. Visits the website of a company and uses what the company puts there, such as the chat for customers | Ask; leave their email when the AI cannot answer | Not to you: they are the customers of the company |

Four rules that clear almost every doubt:

1. **Nobody signs in "as a company".** A person always signs in, with their email. Then they choose which company they are working in.
2. **The company owns the plan and the data, not the person.** If a person of the team leaves, the plan and the work stay. (In the `personal` model there are no companies: there, the person owns both.)
3. **A client workspace is a company that belongs to another one.** Inside it there are people, data and roles of its own. The client is not the owner of the agency and cannot see it.
4. **A seat is the place of one person who can enter.** Buy 5 seats, and 5 people enter. A pending invitation also holds a seat.

### Which kind of SaaS is yours

| Kind | Who pays and who uses it | Real examples | Shape in Tenshi |
|---|---|---|---|
| **B2C** (to people) | One person pays and uses it | Spotify, Duolingo, Canva for one person | `personal` |
| **B2B** (to companies) | A company pays; its team uses it | Slack, Notion, HubSpot | `team` |
| **B2B for agencies** | An agency pays and serves its clients, who sign in too | GoHighLevel | `agency` |
| **B2B2C** (to companies and their customers) | A company pays; its own customers use a part of it, without an account | Shopify, Intercom, Calendly | `team` with the chat for customers and webhooks |

An example of B2B2C: a SaaS for restaurants. The restaurant pays you (B2B); the people who visit its website ask the
chat "do you have gluten-free dishes?" (the customers of your customer). Who decides what each one sees is in
[Who decides what](WHO-DECIDES-WHAT.md).

### Who pays whom

```mermaid
flowchart LR
    T["Team of a company"] -.->|"pays nothing"| C["Company: its owner"]
    C -->|"pays its own plan"| S["You: the owner of the SaaS"]
    K["Client of the agency"] -.->|"pays the agency, outside Tenshi"| A["Agency: its owner"]
    A -->|"pays one plan that covers all its clients"| S
    G["Complimentary: a partner, a reviewer"] -.->|"pays nothing, until you say so"| S
```

A full line is money that Tenshi collects for you. A dotted line is not.

### Per company or per agency

| | Per company | Per agency |
|---|---|---|
| Real example | Slack, Notion, GitHub | GoHighLevel |
| Who pays | Each company pays for itself | The agency pays for all its clients |
| The screen says | "3 of 10 people" | "2 of 3 client workspaces" (it has 2, the plan allows 3) |
| An example | A company pays Pro. A second company of the same owner pays its own plan, or is free | An agency pays the Agency plan once, and it covers its 3 clients |

## 2. The five models

The switches are keys of `TENANCY` in `tenshi-config.json` ([every key](CONFIGURATION.md#tenancy)). `MODE` needs a restart; the others apply at once. Turning one off never deletes data.

| | Personal | Team | Team and one person | Agency | Own brands |
|---|---|---|---|---|---|
| `MODE` | `single` | `multi` | `multi` | `multi` | `multi` (or `single`) |
| Who owns the plan | The person | The company | The company | The agency, or each client | The company |
| People working together | No | Yes | Yes | Yes | Yes |
| The end client signs in | No | No | No | **Yes** | No |
| Real example | Midjourney | Slack, GitHub | Notion, Canva | GoHighLevel | Mailchimp, Hootsuite |
| Work to build on it | The least | Little | Little | More | Little, plus your table |

### 2.1 Personal

**Real example.** Midjourney, or the individual plan of Grammarly: one person, one account, one subscription.

**In one sentence.** Each account is one person with their own plan, their own data and their own limits.

**How it works in Tenshi.** It is the default. There are no companies, invitations or seats, and those routes answer `404`. The subscription, the credits and the quotas belong to the user.

```json
{ "TENANCY": { "MODE": "single" } }
```

**The plans.** Limits of use, for example `exports_per_month`, and credits if each action costs you money. Seats do not exist here.

| For | Against |
|---|---|
| The simplest and the cheapest to run | The day a customer asks "can my partner use it too?" you have to move to companies (there is a command for that) |
| The customer buys alone, in a minute | Each customer pays little: you need many |

**Standard?** Yes, for products for one person.

### 2.2 Team: one account, many companies

**Real example.** Slack, Notion, GitHub and Linear: you sign in once with your email, and you move between the companies you belong to.

**In one sentence.** The customer is a company; its owner invites people, gives them roles and pays.

**How it works in Tenshi.** A person has **one** account and can belong to many companies with a different role in each one. Every company has its own data, people, plan, limits and credits. Tenshi filters every query by the active company, so a row of another company does not exist for you (`404`).

```json
{
  "MODULES": { "organizations": true, "billing": true, "payments": true },
  "TENANCY": {
    "MODE": "multi",
    "SIGNUP_CREATES_ORGANIZATION": true,
    "SEATS": true,
    "ORG_CUSTOM_ROLES": false
  }
}
```

| Switch | Default | When to change it |
|---|---|---|
| `SIGNUP_CREATES_ORGANIZATION` | `false` (the installer writes `true`) | `true`: after the sign-up, the web asks for the name of the first company |
| `USERS_CAN_CREATE_ORGANIZATIONS` | `true` | `false` for an invite-only product: you create the companies |
| `MAX_OWNED_ORGANIZATIONS` | `5` | How many companies one person may own. `0` = no limit |
| `SEATS` | `true` | The plan limit `members` counts the people and the pending invitations. Needs `billing` |
| `ORG_CUSTOM_ROLES` | `false` | `true`: each company makes its own roles ("Support", "Cashier") |
| `ORG_BRANDING` | `"off"` | `"basic"`: the logo, the color and the name of the company. `"white_label"`: it also hides "powered by" |

**The plans.** The sample plans of a new database fit this model: Free (2 people) and Pro (7.00 USD a month, 10 people, with the brand of the company). Rename them, change them, or make yours.

| For | Against |
|---|---|
| A company pays more than a person, and stays longer | You have to explain roles and invitations |
| It grows by itself: each customer invites people | The first screen asks for a company name: one more step |

**Standard?** Yes. It is the most common model in software for companies.

### 2.3 Team, also sold to one person

**Real example.** Notion and Canva: you can use them alone, or pay for the plan of a team.

**In one sentence.** The same as Team, with one more plan for one person.

**How it works in Tenshi.** A person alone gets a company of one. The switches are the same as in 2.2. The only difference is a plan whose limit is `members: 1`:

```json
{ "code": "solo", "name": "Solo", "limits": { "members": 1 } }
```

When that person wants help, they move up to the team plan: the data is already in a company, so nothing moves.

| For | Against |
|---|---|
| You sell to both without two products | A person alone sees words such as "company" that they do not need. A good name for that plan and a simple first screen fix it |
| Going from one person to a team is only a change of plan | |

**Standard?** Yes. And it is safer than `personal` if you already suspect that teams will come.

### 2.4 Agency with client workspaces

**Real example.** GoHighLevel: a marketing agency has one account, and inside it a sub-account for each client, with the brand of the agency.

**In one sentence.** A company serves its own clients and gives each one a space, with its people and its data apart.

**How it works in Tenshi.** On top of Team, you turn on `SUB_ACCOUNTS`:

```json
{
  "TENANCY": {
    "MODE": "multi",
    "SIGNUP_CREATES_ORGANIZATION": true,
    "SEATS": true,
    "SUB_ACCOUNTS": true,
    "SUB_ACCOUNT_BILLING": "parent",
    "ORG_BRANDING": "white_label"
  }
}
```

- **A client workspace is a whole company**, with its data, its people, its roles and its limits. There is **one level**: a client cannot have clients.
- **The team of the agency enters by rules, not by copies.** "The admin role of the agency enters every client as admin" is one rule. "The member role enters only the clients assigned to that person" is another. Take the person out of the agency, and they are out of every client at once. From the first client, the owner of the agency enters all of them (`AGENCY_OWNER_ACCESS`, `"all"` by default).
- **The team of the agency does not use seats in the clients.** A person of the agency takes one seat in the agency and enters its clients without taking more.
- **The people of the client never see the agency**, nor its other clients.
- **A client can be handed over.** The client becomes the owner, starts paying for itself (the cards the agency saved in it are taken out), and the agency can stay as a collaborator or leave.

| Switch | Default | When to change it |
|---|---|---|
| `SUB_ACCOUNTS` | `false` | `true` turns the model on |
| `SUB_ACCOUNT_BILLING` | `"parent"` | `"parent"`: the agency pays for all. `"each"`: each client pays for itself. It is fixed when a workspace is created, so a change only reaches the next ones |
| `SUB_ACCOUNT_CREDITS` | `"shared"` | Who pays the AI of a client the agency pays for. `"shared"`: the credits of the agency, which sees what each client used. `"own"`: each client buys its own |
| `AGENCY_OWNER_ACCESS` | `"all"` | `"none"`: not even the owner of the agency enters until someone writes the rule |
| `MAX_CLIENT_WORKSPACES` | `25` | Only read when the module `billing` is off. With billing, the plan limit `client_workspaces` decides |
| `ORG_BRANDING` | `"off"` | `"white_label"`: the clients see the brand of the agency |
| `CUSTOM_DOMAINS` | `false` | `true`: the agency opens the app on a domain of its own (`app.agency.com`). Also needs `CUSTOM_DOMAIN_TARGET` and the feature `custom_domain` in the plan |

**The plans.** A plan needs the limit `client_workspaces`. **Without that limit the plan allows no client workspace**, in both billing modes. The sample plan Agency costs 29.00 USD a month and has 10 people, 3 client workspaces, the brand and the white label. It is only created in a new database that starts with this model on: if you turn it on later, create the plan yourself.

| For | Against |
|---|---|
| An agency brings you many clients with one sale | More to explain: agency, client, team, rules |
| The agency resells your product with its own name | With `parent`, the final client is the agency's, not yours |
| An agency does not leave easily: its clients work there | One more thing to test in your own features: the same screen, inside and outside a client |

**Standard?** Yes, in tools for agencies. Keep it off in the rest.

**Which one do I choose, `parent` or `each`?** `parent`, unless your real customer is the client and the agency only helps. If you do not know, `parent`: an agency can hand a client over later, and then that client pays.

### 2.5 One company with its own brands

**Real example.** Mailchimp (a plan includes a number of audiences) and Hootsuite (a plan includes a number of social accounts). The brands, the audiences or the accounts are **data of the company**, not companies.

**In one sentence.** A company manages many brands, stores or projects, and nobody from them signs in.

**How it works in Tenshi.** It is the Team model plus a table of yours and a limit in the plan. Nothing of the agency is needed.

1. Create the table. `--tenant` makes it belong to the active company, and `--plan-limit` counts each brand against the plan:

   ```bash
   npm run tenshi -- generate module Brand --tenant --plan-limit=brands '--fields=name:string!'
   ```

   In a spec it is `"planLimit": "brands"` in the table. There is nothing to write by hand: the generator puts the limit in the two routes that create brands (one by one, and many at once), gives the place back when a brand is deleted, and adds `brands` to the limits a plan can have.

2. Give the limit a number in each plan, in Platform › Plans or in the file of your plans: `{ "limits": { "members": 10, "brands": 5 } }`. **A plan without that number has no limit.**
3. If you want another name on the price page, change it in `planLimits` of `BrandModule.ts`: the generator writes "Brands" in each language you gave it.

**What counts.** Only the brands that are saved. A brand refused for a missing field spends nothing, and in a list of five where one is wrong, four count. A list that does not fit is refused whole, so nobody ends with half of it.

**How it behaves.** A limit that does not end in `_per_day`, `_per_week` or `_per_month` never starts again from zero, which is what a number of brands needs. With 5 in the plan, the sixth brand is refused with `quota_exceeded` (`402` when a better plan exists, `429` when none allows more), and `GET /me/usage` gives the numbers for "4 of 5".

**What Tenshi does not do for you here.** It does not know what a brand is. When the plan goes down, the brands that no longer fit stay as they are (only new ones are refused): pausing the extra ones is a rule of your app. With client workspaces, Tenshi does that part.

| For | Against |
|---|---|
| Much simpler: one company, one bill, one list | The client cannot sign in to see only its brand |
| You decide what a brand is | No people, roles, brand look or records apart for each one |

**Standard?** Yes. It is the most common way when the brands never sign in.

**Which one do I choose, brands or client workspaces?** One question: **will somebody from that brand sign in one day?** No: a table. Yes: client workspaces.

## 3. A full example: a social media platform for agencies

You want to build a platform to plan and publish posts. Your customers are marketing agencies, and each agency handles several brands. This is how the pieces fit:

| In your product | In Tenshi |
|---|---|
| The main profile: the agency | A company with `SUB_ACCOUNTS` on |
| Each brand it handles | A client workspace: its posts, its files and its networks are apart |
| The community manager | A person **of the agency**, with a role, who enters by rule. With the scope `assigned`, only the brands assigned to them |
| The owner of the brand, who approves the posts | A person invited to that client workspace. They see only their brand |
| The plan | The agency pays one, by number of brands or by person |
| What you write | The posts, the calendar, the connection with each network. Tenshi does not bring them |

**The role.** The super admin creates a role "Community manager" once, for every agency (`POST /roles`, marked as one a company may give: `is_org_assignable`). Or each agency makes its own, if you turn on `ORG_CUSTOM_ROLES`.

### By number of brands

Three plans, each one with its limit `client_workspaces`. These numbers are an example, not a suggestion of price:

| Plan | A month | Brands | People of the agency | Each brand costs |
|---|---|---|---|---|
| Starter | 29.00 | 3 | 3 | 9.67 |
| Studio | 79.00 | 10 | 10 | 7.90 |
| Scale | 199.00 | 30 | 25 | 6.63 |

```json
{ "code": "studio", "name": "Studio", "limits": { "client_workspaces": 10, "members": 10 }, "features": ["branding", "white_label"] }
```

An agency with 8 brands and 4 people pays **79.00**. With the 11th brand, the app says that the plan is full and offers Scale.

With `parent`, each brand takes its limits from the plan of the agency: here, up to 10 people **of the client** in each one, apart from the 10 of the agency.

### By person

One plan with a price per seat, 15.00 USD a person, and a high limit of brands:

- The same agency, 4 people: `15.00 × 4 = 60.00`, with 8 brands or with 25.
- It hires 2 more people when 15 of the 30 days have passed: it pays `15.00 × 2 × 15 / 30 = 15.00` now, and `15.00 × 6 = 90.00` from the next month.

The plan still needs `client_workspaces` (a high number): without it, no brand can be created.

### Which one do I choose

| If... | Choose |
|---|---|
| What costs you money is the brands (more posts, more files, more connections) | **By number of brands.** The price grows with your cost |
| Agencies have many people and few brands | **By person** |
| You do not know yet | **By number of brands.** It is easier to explain, and an agency can tell which plan it needs by counting its clients |

**A fixed price for each brand ("5.00 for each one you add") does not exist** in Tenshi: a price is for a plan or for a seat. The plans by tiers do the same job.

### The simple alternative

If the brands never sign in, do not use client workspaces. Use [one company with its own brands](#25-one-company-with-its-own-brands): the same three plans with a limit `brands`, and half of the work. The question is the same one: will the owner of the brand sign in to approve posts? If the answer is "send them a link", a table is enough.

## 4. How to charge

You create the plans and the prices in the database, with the platform screens or the API: changing a price is not a deploy. A price that somebody already pays is never edited: you archive it and create another, and who had it keeps it. The details are in [Billing](modules/billing.md).

### 4.1 Per company or per agency

| If... | Choose |
|---|---|
| Each customer works for itself | **Per company** (the default in `multi`) |
| A customer serves others and wants one bill | **Per agency**: `SUB_ACCOUNT_BILLING: "parent"` |
| There are agencies, but each client must pay you | `SUB_ACCOUNT_BILLING: "each"` |

A person with three companies pays three plans: one for each company, as in Slack. A plan for "all my companies" is the agency model.

### 4.2 Plans by tiers or per seat

**By tiers**: Free, Pro, Business, each one with its limits. **Per seat**: a price for each person.

*An example per seat.* The plan costs 7.00 USD a person each month.

| When | What happens | What is charged |
|---|---|---|
| Day 1 | 5 seats | `7.00 × 5 = 35.00` |
| Day 11 (10 of 30 days used) | 3 more seats | Only the days left: `7.00 × 3 × 20 / 30 = 14.00` |
| Day 20 | Goes down to 6 | Nothing. The 8 stay until the end of the month |
| Next month | 6 seats | `7.00 × 6 = 42.00` |

| If... | Choose |
|---|---|
| Your customers are small and you want a price they understand at a glance | **By tiers** |
| Every new person gets value (a CRM, a help desk, a project tool) | **Per seat** |
| What costs you money is the use (files, AI, messages) | **By tiers**, with quotas or credits |
| You do not know yet | **By tiers**. Add the per seat plan when they ask for "one more person" |

Per seat only exists in `multi` with `SEATS` on, and the sample plans do not use it: you create the price with `per_seat: true` ([Billing 3.12](modules/billing.md#312-per-seat-billing)). **Standard?** Both. GitHub, Slack, Notion and Google Workspace charge per seat.

### 4.3 A limit of the plan or credits

| | Limit of the plan (quota) | Credits |
|---|---|---|
| The customer reads | "100 exports a month" | "Write a product description: it costs 5 credits and you have 40" |
| How you write it | `--plan-limit` in the generator, or `requireQuota("exports_per_month", 1)` in a route of yours | `declareCreditAction` once, and `spendCredits("product_description")` in the route |
| When it ends | It starts again next month, or the customer moves up a plan | The customer buys a pack, or waits for the credits of the next period |
| Module | `billing` | `credits` (**off by default**) |
| Good for | Actions that cost you little or nothing | Actions that cost you money each time: AI, SMS, a data search |

*An example with credits.* Generating an image costs 5 credits. The plan gives 300 a month: 60 images. Who needs more buys a pack of 500: 100 images more. A failed image costs nothing: the credits are held before the work and given back if it fails. The credits of the plan end with the period (unless you set `CREDITS.ROLLOVER`); the ones that were bought stay. You change the price of each action from the platform, without touching the code ([Credits](modules/credits.md)).

**Standard?** Both, and they are often together. OpenAI sells prepaid credits for its API, and Midjourney gives an amount of use in each plan.

### 4.4 Free plan or free trial

| | Free plan | Free trial |
|---|---|---|
| What it is | A plan at 0 that never ends, with small limits | The paid plan, whole, for some days |
| In Tenshi | The default plan (the sample one is Free). Who has no subscription is there | `trial_days` in the price. The sample prices have **0** days |
| Real example | Slack, Notion, GitHub | Shopify |
| Good for | Products that spread from one person to another | Products whose value is seen in a few days |
| The risk | People who stay free forever, and cost you | People who forget they had it |

**Which one do I choose?** If a free customer costs you almost nothing and brings others, a free plan. If each customer costs you money from the first day (AI, people who help them), a trial. They can go together: the trial of Pro ends, and the person stays in Free without losing anything.

A trial is given **once per owner** (`PLANS.TRIAL_PER_OWNER_ACCOUNT`, `true`): opening a second company does not give another one.

### 4.5 The card at the start or at the end of the trial

`PLANS.TRIAL_PAYMENT_METHOD`:

| | `"end"` (the default) | `"start"` |
|---|---|---|
| The person | Tries it without giving a card | Gives the card first. Nothing is charged until the trial ends |
| You get | More people who try | Fewer who try, and more of them stay |
| Choose it when | The product is new, and you want to learn | A trial costs you money, or you get many false accounts |

### 4.6 Give it free: a complimentary plan or a coupon

| | Complimentary plan | Coupon |
|---|---|---|
| What it is | A whole plan without paying, given by the platform | A discount that the customer types |
| How long | Forever, until a date, or one period | One charge, several, or always |
| For | A partner, a reviewer, your own company, a customer you owe something to | A campaign, the first month at half price, a special price for one customer |
| In the metrics | Counted apart. It is never in the income | The income already has the discount |

*An example.* You give Pro to a partner forever: it is never charged, it never fails, and it gets no payment reminders. If one day they buy a plan, the purchase takes its place. To give a **special price** to one customer, create a coupon with one use: a plan that is not public cannot be bought.

### 4.7 By month, by year, prepaid or for life

| Type of price | What it is | Choose it when |
|---|---|---|
| `recurring` | It renews each day, week, month or year, or every several months | Almost always. A price of 6 or 12 months with a discount gives you the money before |
| `prepaid` | It is paid for some periods and does not renew by itself | The customer pays by transfer, or wants no automatic charges |
| `lifetime` | One payment, forever | A launch offer. Be careful: the customer costs you money every year. It cannot be per seat |

**A discount for who pays more months, or a coupon?** For who pays 6 months or a year at once, make another price of the same plan with the total already lowered: everybody sees it, and it renews the same. In the web you type the percent and the price is made for you. A coupon is a code, for a campaign or for one customer ([Billing](modules/billing.md#3-how-it-works-inside)).

*An example.* Pro costs 10.00 a month. A year with 20 % off is a price of 96.00 a year, and the page of prices says "Save 20 %, 8.00 a month".

**How they pay you.** Stripe, PayPal, Tilopay, or by hand: a bank transfer or SINPE Móvil, where the customer uploads the receipt and a person of your team approves it. The module `payments` is off until you turn it on, and the provider `fake` is only to develop ([Payments](modules/payments.md)).

### 4.8 How to charge the AI

The AI is the one thing that costs you money each time somebody uses it. Tenshi measures it in credits, as GitHub Copilot or Cursor do: each plan brings some credits a month, and each model spends a different amount (a local model almost nothing, a big paid one more).

- **Two levels.** «Standard AI» answers with the cheap or the local model; «Advanced AI» with a bigger one, only in the paid plans. The customer buys a level, never a model: you can change the model later.
- **What the plan brings.** The credits of the month, the level, and the pieces you choose to keep for the paid plans (agents, Complete with AI, sharing). A free plan chats; Pro also automates.
- **When the credits run out.** A pack (always), a pack bought by itself when they are low, or "use now, pay at the end of the month" with a cap. Without any of them, the AI waits until next month.
- **A free customer who buys a pack.** By default the credits they bought may use the paid models, and only those credits pay them: the free credits of the plan keep using only the free model. So a free customer never costs you money, and one who wants more can pay for it without changing plan. You can turn it off: then a free plan stays on the free model.
- **Never at a loss.** Tenshi pauses a model whose price no longer leaves you a margin, and does not let you save a plan whose AI could cost more than what it charges. It looks at **one month**: a year of 290.00 that gives its credits every month has 24.16 for each one, so a discount that is too big is refused.
- **Put credits on what a model does, not on files.** "Write a product description" costs credits because a model works each time. An export to PDF or Excel is written by code and costs you nothing: limit it with a quota of the plan (4.3), if you want to limit it.

| Which one do I choose? | Choose | Example |
|---|---|---|
| You are starting | Credits included in each plan, plus packs | A writing tool: Free with 200 credits, Pro with 5 000, packs of 500 |
| Your customers are companies with a card on file | Add "pay at the end of the month" with a cap | An agency that does not want the AI to stop in the middle of a campaign |
| You do not want free customers on the paid models, ever | Turn off the packs on a free plan | The paid models need a contract with each customer |

The skill `tenshi-ai-setup` asks all of this one question at a time, and the details are in [AI and agents](modules/ai-and-agents.md) and [Credits](modules/credits.md).

## 5. What you can do and what you cannot

### You can

| You want | How |
|---|---|
| One person in several companies, with a different role in each | The Team model, with nothing else |
| Only you create the companies | `USERS_CAN_CREATE_ORGANIZATIONS: false` |
| Each company makes its own roles | `ORG_CUSTOM_ROLES: true` |
| The logo and the color of each company | `ORG_BRANDING: "basic"` and the feature `branding` in the plan |
| An agency with its own name, without yours | `ORG_BRANDING: "white_label"` and the feature `white_label` |
| The app on the domain of the customer (`app.agency.com`) | `CUSTOM_DOMAINS`, `CUSTOM_DOMAIN_TARGET` and the feature `custom_domain`. The customer creates two DNS records and presses "Verify" ([Multi-tenant 3.9](modules/multi-tenant.md#39-custom-domain)) |
| The names of your plans, packs and actions in each language | `translations`, in each one ([Languages](modules/i18n.md#your-plans-packs-and-actions-in-several-languages)) |
| The system notices in your own words, per language, and go back to the original | [Notifications](modules/notifications-and-email.md#the-system-notices-with-your-own-text) |
| Prices in several currencies | A price for each currency. A change of plan is only between prices of the same one |
| Look at what a customer sees, to help them | "Enter as support": only to read by default, with a reason, and the company sees who entered |
| Use the AI now and pay at the end of the month | `CREDITS.OVERAGE.ENABLED: true` (off by default) and the feature `credits_overage` in the plan. Each customer turns it on and chooses a limit ([AI credits](modules/credits.md)). You take the risk of that limit: if the card fails, the AI of that customer stops until they pay |
| Give plans, refund, suspend a company | The platform screens, with a record of who did it |

### You cannot, and why

| You want | Why not | What to do |
|---|---|---|
| **Charge at the end of the month for something that is not the AI** (messages sent, storage, hours) | Tenshi only does it with the AI credits, where it knows what each use cost and stops at a limit | A quota of the plan (4.3), or an action that spends prepaid credits |
| **A marketplace** where others sell and you pay them their part | It needs the identity of each seller, splitting the money and its taxes. It is another product | A specialized service, such as Stripe Connect, in your own code |
| **A store**: a catalog of products, stock and a cart | Each app sells different things | Tenshi charges plans, seats and packs of credits. A one-time charge of something else is code of yours on top of the module `payments` |
| **One super admin for several SaaS products** | Each SaaS is an installation with its own database: simpler and safer | One installation for each product. If you want to resell the same one with other brands, use the agency with white label |
| **A price for each client workspace** | A price is for a plan or for a seat | Plans by tiers with `client_workspaces` |
| **An agency inside another agency** | One level only: with two, nobody could tell who pays or who sees what | One agency for each reseller |
| **Send emails from the domain of the customer** | Each customer would have to prove its domain to your email service | The name of the sender is the one of the company. The address is yours |
| **The main domain of the customer** (`agency.com`) | The rules of the DNS do not allow it with this record | A subdomain (`app.agency.com`) |
| **Corporate sign-in (SAML) and accounts created by the customer's directory (SCIM)** | Only big companies ask for it, and each one configures it differently | Sign-in with Google, GitHub and LinkedIn exists (module `oauth`, off by default), and you can add a provider that speaks OpenID Connect |
| **Calculate the taxes or issue the electronic invoice of a country** | Each country has its own rules | The receipt is a numbered PDF with your tax data and the customer's. For the official invoice, connect the service of your country |
| **Arabic, Hebrew and other languages written from right to left** | The emails and the PDF receipts are not ready for them | The five languages of Tenshi, or another one that is written from left to right |

## 6. Change the model later

| From | To | How | What you lose |
|---|---|---|---|
| Personal | Team, each customer gets a company | `npm run tenancy:to-multi -- --strategy=per-user`, then `MODE: "multi"` and restart | Nothing: the plan, the credits and the data go to the company of each customer |
| Personal (an internal tool) | Team, everybody in one company | The same, with `--strategy=shared` | Nothing |
| Team | Agency | `SUB_ACCOUNTS: true`, and a plan with `client_workspaces` | Nothing. The companies you had stay as they are |
| Agency | Team | `SUB_ACCOUNTS: false` | No data, but the team of the agency stops entering its clients and those routes answer `404`. With the switch on again, everything comes back |
| Team | Personal | `npm run tenancy:to-single` | Only possible with **one** company. With more, the command refuses |
| Plans by tiers | Per seat | Create the new price | Nothing: who was in a plan stays there until they change |

Look first with `npm run tenancy:status`: it changes nothing. The whole process, with the backup, is in [Choose the shape of your product](PRODUCT-SHAPES.md#9-change-the-shape-later).

## 7. Where to read more

- [What you can build with Tenshi](WHAT-YOU-CAN-BUILD.md): the same, for people who decide the business.
- [Choose the shape of your product](PRODUCT-SHAPES.md): the installer, its options and what the web shows in each shape.
- [Multi-tenant](modules/multi-tenant.md): companies, [agencies](modules/multi-tenant.md#37-agencies-client-workspaces), [brand](modules/multi-tenant.md#36-branding-and-white-label), [custom domain](modules/multi-tenant.md#39-custom-domain).
- [Billing](modules/billing.md): plans, [seats](modules/billing.md#312-per-seat-billing), [when the plan does not fit](modules/billing.md#310-when-what-you-have-does-not-fit-the-plan), [complimentary plans](modules/billing.md#311-complimentary-plans-and-the-billing-emails).
- [Credits](modules/credits.md) and [Payments](modules/payments.md).
- [Roles and permissions](modules/roles-and-permissions.md): what each person can do.
- [Configuration](CONFIGURATION.md#tenancy): every key, with its default.
