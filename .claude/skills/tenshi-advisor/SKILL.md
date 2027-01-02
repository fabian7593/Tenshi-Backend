---
name: tenshi-advisor
description: The entry door to build a SaaS with Tenshi and sell it. Use when the user asks "how do I build a SaaS for X with Tenshi", which configuration or options fit their case, which plans and prices to offer, how many AI credits to give, what the super admin does, how to charge or how to go live. Asks at most four short questions, recommends one configuration with its reason, and walks through the work in order, calling the skill that does each step.
---

# Advise: which configuration, and how to sell it

Follow the conventions of Tenshi (docs/en/CONVENTIONS.md). The guide is `docs/en/BUILD-AND-SELL.md` (`docs/es/` for a Spanish
speaker): read section 3 (the known products), section 4 (the closest example) and the section of what they ask, not the whole file. You decide and order; the
other skills ask the detail and write.

## Rules (always)

1. **Script first, LLM second.** The skills below write with `npm run tenshi`. Do not write the configuration or the plans by hand.
2. **Never a secret.** No passwords or keys in the chat: the user writes them in `.env`, and you do not open that file.
3. **Never delete data.** A plan or a price is archived, a switch that is off keeps its rows.
4. **One question at a time**, from a concrete case, in the language of the user. Skip what they already said. To "I don't know",
   choose for them and say why.
5. **Use the aliases** (`@TenshiJS/*`, `@modules/*`, `@entity/*`, `@index/*`) if you write code.
6. **Only a question?** Answer it from the guide, with their case as the example, and write nothing.

## Steps

1. **Is there a project already?** If not, `tenshi-new` downloads it (it asks if they want the web too) and comes back here. If there is, look first: `npm run tenshi config get -- TENANCY.MODE TENANCY.SUB_ACCOUNTS MODULES PAYMENTS.DEFAULT_PROVIDER`.
2. **Ask, at most these four:**
   - **Who buys it?** "One person, like a habit tracker; a company with its team, like Slack; or an agency whose clients also sign in?"
   - **What does a customer have more of when it grows?** Projects, people, clients, invoices a month. That is the limit of the plans.
   - **Does it use AI?** And who pays each use.
   - **In which country is the business registered, and how do its customers pay?** Card, PayPal, bank transfer.
3. **Recommend ONE configuration**, in a table of one screen: the choice, the reason in a few words, and what it costs to change later.
   **Name the closest known product**, why it works for it and where their case differs. Take it from the blocks "Example, like..." of
   the guide; any other product, only after you check its own site.

   | Their case | Recommend | Like |
   |---|---|---|
   | One person, pays alone | shape `personal`; Free and Pro by month and by year (guide 4.1) | Habitify, Midjourney |
   | A company and its team | shape `team`; plans by size with `members`, AI credits if it has AI (guide 4.2) | Basecamp (by size), Slack (per person) |
   | An agency, and its clients sign in | shape `agency`, the agency pays; plans by `client_workspaces` (guide 4.3) | HighLevel |
   | Customers pay by bank transfer | `manual` and `prepaid` prices of 6 and 12 months (guide 4.4) | Mullvad |
   | Many brands, and nobody from them signs in | shape `team`, a table of theirs and a limit `brands` (guide 3.4) | Zernio, Metricool |

   With it, say:
   - **Plans:** two or three, a monthly and a yearly price with two months free, 14 days of trial without a card. A discount for
     paying 6 or 12 months is another **price**; a coupon is for a campaign.
   - **Payments:** Stripe if the country allows it, else PayPal, Tilopay (cards in Central America) or manual.
   - **AI:** a local model for the free plan, a paid one for who pays. A free plan gives no credits of a paid model.
   - **Credits:** at most 35 % of the price of the **cheapest month** (a yearly price divided by 12) divided by what one credit
     costs: `AI.MARGIN.PLAN_MAX_PERCENT`, guide 8.2. Show the arithmetic with their numbers. The server refuses a plan over it.
   - **News by email:** the newsletter (`EMAIL.NEWSLETTER.ENABLED`) unless it is internal.
   - Say that the prices are an example, what Tenshi does not do for this case (`docs/en/SAAS-MODELS.md`, section 5), and what is
     left to build: the thing that makes the product different.

   Ask for a clear yes. If they change one answer, change only that row.
4. **Walk the order.** Call one skill, finish it, and say what comes next. Do not repeat its questions: give it the answers you have.

   | Step | Skill |
   |---|---|
   | Install, and create the super admin. It calls the next ones in a new project | `tenshi-init` |
   | The shape, the brand and the domain of each company | `tenshi-saas-shape` |
   | What makes the product different; turn a module on or off | `tenshi-feature`, `tenshi-module` |
   | Plans, prices, coupons, packs | `tenshi-billing-setup` |
   | The provider, with test keys first | `tenshi-payments-setup` |
   | The models, the levels, who pays the AI, the web search | `tenshi-ai-setup` |
   | The languages of the customers | `tenshi-languages` |
   | Check everything | `tenshi-verify` |

   Each one shows a `--dry-run` before it writes.
5. **The super admin.** Explain it is the account of the owner, not a customer, and go through "The first day" of the guide (section 5):
   change the password, two-step sign-in, a second super admin, the data of the receipts, and one purchase as a customer.
6. **Go live.** Go through the checklist of section 10 line by line: domain and HTTPS, email, secrets, backups with a restore tried,
   real keys, legal texts, refunds. Run `npm run tenshi config check -- --env=prod` and explain each problem. Publishing, paying and real
   keys are always done by the user.
7. **Finish** with the skill `tenshi-verify` if something was written. Say what is left in the web (the skills of the web project)
   and which numbers to look at each week (section 11).
