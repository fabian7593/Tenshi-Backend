---
name: tenshi-billing-setup
description: Set what a SaaS sells, plans and prices, free plan or trial, price per seat, limits and features, coupons, packs of credits and the price in credits of each action, with their translations. Use when the user wants to create or change plans, prices, a trial, a discount or credits, or does not know how to charge. Interviews, proposes a table, and writes it with `npm run tenshi plans apply` (no SQL, no secrets).
---

# Set the plans and the prices

Follow the conventions of Tenshi (docs/en/CONVENTIONS.md). Everything that is sold lives in the database and is written from one
file, `plans.json`. The guide is section 4 of `docs/en/SAAS-MODELS.md`; a complete file is `automation/specs/plans.example.json`.

## Rules (always)

1. **Script first, LLM second.** `npm run tenshi plans` writes the plans and `npm run tenshi config set` the configuration: no SQL,
   and `tenshi-config*.json` is not edited by hand.
2. **Never a secret.** The file of the plans refuses one. The keys of Stripe or PayPal are written by the user in `.env`.
3. **Never delete data.** Nothing is deleted: a plan, a price or a coupon is archived, and who pays it keeps it. Archiving a plan
   **cannot be undone**: say it before.
4. **One question at a time**, in the language of the user, with your recommendation and why. Skip what they already said.
5. **Use the aliases** (`@TenshiJS/*`, `@modules/*`, `@entity/*`, `@index/*`) if you write code.

## Steps

1. **See what there is:** `npm run tenshi config get -- TENANCY.MODE TENANCY.SEATS TENANCY.SUB_ACCOUNTS PREFERENCES.LANGUAGES MODULES.credits`
   and `npm run tenshi plans -- export --file=plans.json` (it needs the database: `npm run setup` first).
2. **Ask, in this order.** To "I don't know", answer with the example and choose for them.
   - **What grows when a customer grows?** That is the limit of each plan: exports, projects, people, client workspaces.
   - **Plans by size or a price per person?** Per person when each new person gets value (Slack, GitHub); by size when the use is
     what costs you, or when in doubt. Per person needs companies and `TENANCY.SEATS`.
   - **A free plan or a trial?** Free when a free customer costs you almost nothing and brings others (Slack, Notion); a trial when
     each one costs you money from the first day (Shopify). Both can go together. Recommend 14 days.
   - **The card at the end or at the start of the trial?** `end` while the product is new; `start` when a trial costs you money
     (`PLANS.TRIAL_PAYMENT_METHOD`).
   - **How many plans, the price and the currency?** One free and one paid by month are enough to start; a yearly price at ten
     months is the usual discount. The whole project charges in one currency (`PAYMENTS.CURRENCY`, `USD` by default): keep `USD`
     when the customers are in several countries (their bank converts it); a local currency only when every customer pays in it.
   - **Does something cost you money each time** (AI, SMS, a data search)? Then credits, as Midjourney: the module `credits`,
     `credits` in the plans, `credit_packs` and `credit_actions`. If not, a limit of the plan is simpler.
   - **A discount?** A coupon for a campaign. A plan given for free to a partner is a **complimentary plan**: the platform gives it
     on its screen, it is not in the file.
3. **Show the proposal as a table** (plan, price as people read it, limits, features, trial) and offer the names and descriptions
   in the other active languages (`PREFERENCES.LANGUAGES`, words of `docs/en/i18n-glossary.md`). Ask for a yes.
4. **Edit `plans.json`.** What to know:
   - `amount` is in minor units: 700 is 7.00 USD. `trial_days` goes in the price. `per_seat: true` is a price per person.
   - `limits` is a number for each metric, 0 gives none, and a metric that is not there has **no limit**. `features` are names:
     `branding`, `white_label`, `custom_domain` and the ones of the project.
   - One plan has `is_default: true`: the plan of who pays nothing, so **there is always one**. With no free plan, it is not public
     (`is_public: false`) and its limits are 0.
   - A field that is not there keeps its value. `prices` and `limits` are the whole list. A plan that is not in the file stays as
     it is; `"status": "archived"` stops selling it.
   - `translations` are merged; `null` in a language removes it.
   - `credit_actions` only sets the price of an action the code declares (`declareCreditAction`, skill `tenshi-feature`).
5. **Preview and write:** `npm run tenshi plans -- apply --file=plans.json --dry-run`. Show what it says, notes included, and ask for a
   clear yes; then the same without `--dry-run`. Run it once more: it must say `Nothing to change`. A price that somebody pays is
   archived and a new one is created: who pays it keeps the old price.
6. **The rest is configuration:** `npm run tenshi config set -- PLANS.TRIAL_PAYMENT_METHOD=end --dry-run`, then without it. Others:
   `PLANS.GRACE_DAYS` (days a failed payment keeps the plan), `PLANS.TIMEZONE`, `PLANS.TRIAL_PER_OWNER_ACCOUNT`.
7. **Finish:** the plans are live without a restart; run the skill `tenshi-verify`. Say what is left:
   - nobody can pay until a provider is on: skill `tenshi-payments-setup`;
   - the code charges the limit (the rows of a table: `planLimit` in the spec of the generator; a call: `requireQuota`), asks for the
     feature (`requireFeature`) or charges the action (`spendCredits`): skill `tenshi-feature`. A limit nobody charges stops nobody, and
     a limit that is not in a plan is no limit in that plan;
   - the pricing page of the web reads the plans by itself; its texts are changed with the skills of the web project.
   - another environment takes the same file: run the same command against its database.
