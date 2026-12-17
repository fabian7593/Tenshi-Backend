# The skills: set up your SaaS by answering questions

> Español: [versión en español](../es/SKILLS.md)
> **Level:** beginner  ·  **Reading time:** 8 min

A **skill** is a recipe that an AI agent follows (Claude Code, or any tool that reads `.claude/skills/`). You say what you want in your own words. The skill asks you **one question at a time**, with a recommendation and the reason, and then a **script** of Tenshi writes the result. You never edit the configuration by hand, and it spends few tokens, because the agent runs a command instead of rewriting files.

## Contents

- [1. Which skill for what](#1-which-skill-for-what)
- [2. The order in a new project](#2-the-order-in-a-new-project)
- [3. What each one asks and what it writes](#3-what-each-one-asks-and-what-it-writes)
- [4. An example](#4-an-example)
- [5. The same without an agent](#5-the-same-without-an-agent)
- [6. What they never do](#6-what-they-never-do)
- [7. Where to read more](#7-where-to-read-more)

## 1. Which skill for what

| You want | Skill | What writes it |
|---|---|---|
| Know which options fit your case, which plans to offer and how to sell | `tenshi-advisor` | nothing: it recommends and calls the others |
| Start a project | `tenshi-init` | `npm run tenshi init` |
| Decide the model of your SaaS: one person, teams, agencies; the brand of each company | `tenshi-saas-shape` | `npm run tenshi config set` |
| Plans, prices, trial, coupons, credits, in each language | `tenshi-billing-setup` | `npm run tenshi plans apply` |
| Charge with Stripe, PayPal, Tilopay or a transfer | `tenshi-payments-setup` | `npm run tenshi config set` |
| The AI: which pieces, which models, who pays it, what a free plan may use | `tenshi-ai-setup` | `npm run tenshi config set` |
| Choose the languages | `tenshi-languages` | `npm run tenshi config set` |
| A new function: tables, endpoints, permissions | `tenshi-feature` | `npm run tenshi generate` |
| Turn a module on or off | `tenshi-module` | `npm run tenshi module` |
| Check that everything is right | `tenshi-verify` | nothing: it runs the checks |
| Come from 1.x | `tenshi-upgrade` | the migrations |

You do not have to remember the names. Say "I want to charge per person" or "I want it like GoHighLevel", and the agent picks the skill.

**Which one do I choose, a skill or the command?** The skill when you do not know yet what you want: it explains, gives examples of real products and recommends. The command when you do: it is faster ([section 5](#5-the-same-without-an-agent)). Both write the same thing.

## 2. The order in a new project

If you are not sure what you need, start with `tenshi-advisor`: it asks at most four questions, recommends one configuration with its reason, and calls the others in order. It follows the guide [Build your SaaS and sell it](BUILD-AND-SELL.md).

If you already know, `tenshi-init` is the only one you call. It calls the others, in this order:

1. The shortcut (Basic, SaaS, SaaS with AI) and the database.
2. `tenshi-saas-shape`: who signs in and who pays. Its answer goes to the installer.
3. The installer writes the configuration, you write your passwords in `.env`, and `npm run setup` creates the tables.
4. `tenshi-billing-setup`, if you sell plans.
5. `tenshi-payments-setup`, if you charge.
6. `tenshi-ai-setup`, if the project has AI.
7. `tenshi-languages`.
8. `tenshi-verify`.

You can leave any of them for later: a new project already has sample plans, a test payment provider and five languages. Each one also works alone, months later, when you change your mind.

## 3. What each one asks and what it writes

| Skill | What it asks | What changes |
|---|---|---|
| `tenshi-saas-shape` | Who signs in? Who pays? Does each customer see its own brand, or use its own domain? | `TENANCY.MODE`, `SEATS`, `SUB_ACCOUNTS`, `SUB_ACCOUNT_BILLING`, `ORG_BRANDING`, `CUSTOM_DOMAINS` |
| `tenshi-billing-setup` | What grows when a customer grows? By size or per person? A free plan or a trial? Does something cost you money each time? | The plans, prices, limits, coupons and packs of the database, and `PLANS.*` |
| `tenshi-payments-setup` | Where is your company registered? How do your customers pay? | `PAYMENTS.*`. You write the keys in `.env` |
| `tenshi-ai-setup` | Does the project use AI? What does it do? Which models? Who pays it? What happens when the credits run out? May a free plan use the paid models with credits it bought? | `MODULES.ai`, `AI.FEATURES`, `AI.PLAN_FEATURES`, `AI.TIERS`, `AI.FREE_PLAN_PAID_MODELS`, `CREDITS.*`. The keys of the providers you write in `.env` |
| `tenshi-languages` | Where are your first customers? | `PREFERENCES.LANGUAGES`, `SERVER.DEFAULT_LANGUAGE`, `PAYMENTS.RECEIPTS.FONTS` |

The five work the same way: they read what you have, ask, **show what would change** (`--dry-run`), wait for your yes, write, and end with `tenshi-verify`. At the end they tell you what is left in the web, which has its own skills.

## 4. An example

> **You:** I want something like Zapier, but I do not know how to charge.
>
> **Agent:** What grows when a customer grows? For Zapier it is the tasks of each month. I recommend that: a limit per plan is easy to understand.
>
> **You:** Yes, automations each month.
>
> **Agent:** A free plan or a trial? If a free customer costs you almost nothing and brings others, free, as Slack does. If each one costs you money, a trial, as Shopify does. Your automations are cheap: I recommend the free plan, and 14 days of trial in the paid one.
>
> **You:** Both.
>
> **Agent:** This is what would change:

```text
Tenshi plans apply: plans.json
  + plan free: "Free", the default plan, automations_per_month 100
  + plan pro: "Pro", automations_per_month 5000
  + price of pro: 19.00 USD every month, 14 days of trial
Dry run: 3 change(s), nothing was written.
```

> **Agent:** Shall I write it?

## 5. The same without an agent

The scripts are normal commands. They do not open `.env` to show it, they say what changes, and they refuse a mistake before writing.

```bash
npm run tenshi config get -- TENANCY                                # what a group has today
npm run tenshi config set -- TENANCY.SEATS=false --dry-run          # the before and after, and nothing is written
npm run tenshi config set -- --env=prod PLANS.GRACE_DAYS=5          # writes tenshi-config.prod.json and keeps a copy

npm run tenshi plans -- export --file=plans.json                    # the plans of the database, in a file
npm run tenshi plans -- apply --file=plans.json --dry-run           # what would change
npm run tenshi plans -- apply --file=plans.json                     # all or nothing
```

Everything about the first two is in [Configuration](CONFIGURATION.md#change-a-key-with-a-command), and about the plans in [Billing 3.14](modules/billing.md#314-the-plans-in-a-file-plans-apply-and-plans-export-21u).

## 6. What they never do

- **They never ask for, read or write a secret.** Passwords and keys are written by you in `.env`. If a file of plans or a key has something that looks like one, the script refuses it and does not repeat it.
- **They never delete.** A plan that somebody pays is archived and that customer keeps it; a switch that is off keeps its data.
- **They never write without showing it first** and waiting for your yes.
- **They never do the work of the web.** Tenshi Frontend has its own skills for the colors, the texts and the home page.

**Is it standard in the industry?** Questions that end in files, yes: `npm init` and the wizards of the cloud providers do it. The difference is who asks, an agent that understands "like Slack", and who writes, a script with tests.

## 7. Where to read more

- Which options to choose and how to sell: [Build your SaaS and sell it](BUILD-AND-SELL.md).
- The models with real examples: [SaaS models](SAAS-MODELS.md).
- How to work with an agent, and a whole session: [Working with Claude](WORKING-WITH-CLAUDE.md).
- The languages: [Languages](modules/i18n.md).
- Test keys and webhooks, provider by provider: [Payments sandbox](PAYMENTS-SANDBOX.md).
