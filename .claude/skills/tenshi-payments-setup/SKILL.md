---
name: tenshi-payments-setup
description: Connect the payments of a Tenshi project, Stripe, PayPal, Tilopay, bank transfer or SINPE Movil, with their test keys, webhooks and return pages, and test them. Use when the user wants to charge, choose or change a payment provider, fix a webhook, set the data of the receipts, or go from test to real payments. The user writes every key in `.env`; the script writes the rest with `npm run tenshi config set`.
---

# Connect the payments

Follow the conventions of Tenshi (docs/en/CONVENTIONS.md). Where each key lives at each provider, step by step, is in
`docs/en/PAYMENTS-SANDBOX.md` (section 4): read only the part of the provider they choose.

## Rules (always)

1. **Script first, LLM second.** `npm run tenshi config set` writes the configuration: do not edit `tenshi-config*.json` by hand.
2. **Never a secret.** You say the **name** of the variable and where the key is found. The user writes the value in `.env`. Do not ask
   for it, do not read `.env`, and if one is pasted in the chat, say it is now exposed and must be changed at the provider.
3. **Never delete data.** A provider that is turned off keeps its payments and its customers.
4. **One question at a time**, in the language of the user, with your recommendation and why. Skip what they already said.
5. **Use the aliases** (`@TenshiJS/*`, `@modules/*`, `@entity/*`, `@index/*`) if you write code.
6. **Test keys first.** Real ones only when the test passes and the user asks for it.

## Steps

1. **See what there is:** `npm run tenshi config get -- PAYMENTS.DEFAULT_PROVIDER PAYMENTS.RETURN_URL PAYMENTS.CANCEL_URL MODULES.payments MODULES.billing`.
   If the module is off: `npm run tenshi module enable payments`, then `npm run setup`.
2. **Ask where the company that charges is registered, and how its customers pay.**

   | Provider | Choose it when | What to know |
   |---|---|---|
   | `STRIPE` | Your country is on its list: the usual choice of a SaaS | Cards, renewals, trials and price per seat |
   | `PAYPAL` | Stripe is not in your country, or your customers ask for it | `RENEWAL`: `manual` (the customer pays each period) or `automatic` (a plan created at PayPal for each price) |
   | `TILOPAY` | You charge cards in Central America | Tenshi renews with the saved card |
   | `MANUAL` | Transfer or SINPE Movil, and few customers | The customer uploads the receipt and a person approves it |
   | `FAKE` | Only to develop | It stops the start in production |

   One is enough to start; `MANUAL` goes well next to any other.
3. **The keys.** Tell the user which variables to write in `.env`, and where each one is at the provider:
   - Stripe: `TENSHI_PAYMENTS_STRIPE_SECRET_KEY`, `TENSHI_PAYMENTS_STRIPE_PUBLISHABLE_KEY`, `TENSHI_PAYMENTS_STRIPE_WEBHOOK_SECRET`
   - PayPal: `TENSHI_PAYMENTS_PAYPAL_CLIENT_ID`, `TENSHI_PAYMENTS_PAYPAL_CLIENT_SECRET`, `TENSHI_PAYMENTS_PAYPAL_WEBHOOK_ID`
   - Tilopay: `TENSHI_PAYMENTS_TILOPAY_API_USER`, `TENSHI_PAYMENTS_TILOPAY_API_PASSWORD`, `TENSHI_PAYMENTS_TILOPAY_API_KEY`
4. **The webhook** is how the provider says "it was paid". Its address is `https://<your server>/payments/webhooks/<stripe|paypal|tilopay>`.
   On a computer it needs a tunnel (`cloudflared tunnel --url http://localhost:<port>`), or the CLI of Stripe
   (`stripe listen --forward-to localhost:<port>/payments/webhooks/stripe`), which prints the webhook secret the user copies to `.env`.
5. **Write the rest:** one `npm run tenshi config set -- ... --dry-run`, show it, ask for a yes, and run it without `--dry-run`:
   - `PAYMENTS.PROVIDERS.STRIPE.ENABLED=true PAYMENTS.DEFAULT_PROVIDER=stripe` (the same shape for the others), and
     `PAYMENTS.PROVIDERS.PAYPAL.RENEWAL` and `PAYMENTS.PROVIDERS.PAYPAL.MODE` with PayPal;
   - `PAYMENTS.RETURN_URL` and `PAYMENTS.CANCEL_URL`: the two pages of the web where the customer comes back;
   - the receipts: `PAYMENTS.RECEIPTS.SELLER.LEGAL_NAME`, `.TAX_ID`, `.ADDRESS`, `.EMAIL`;
   - transfer: `PAYMENTS.PROVIDERS.MANUAL.METHODS.BANK_TRANSFER.IBAN`, `.BANK_NAME`, `.ACCOUNT_NAME`, and
     `PAYMENTS.PROVIDERS.MANUAL.METHODS.SINPE_MOVIL.PHONE`. Turn off the method they do not use (`.ENABLED=false`): they come with sample data.
6. **Test it.**
   - `npm run tenshi config check` says which variable is missing, never its value. With PayPal `automatic`, add `-- --online`: it
     compares the trials with the plans at PayPal.
   - `npm run test:sandbox -- --provider=stripe` pays, receives the webhook, refunds and changes the plan with test keys (the user
     runs it: `docs/en/PAYMENTS-SANDBOX.md`).
7. **To charge for real:** the same keys in their live version in the `.env` of the server,
   `npm run tenshi config set -- --env=prod PAYMENTS.PROVIDERS.FAKE.ENABLED=false PAYMENTS.PROVIDERS.PAYPAL.MODE=live`, pages with `https`, the
   webhook of the real server, and `npm run tenshi config check -- --env=prod`. The start refuses test keys in production.
8. **Finish** with the skill `tenshi-verify`. Say what is left: the plans and prices (skill `tenshi-billing-setup`), and the
   checkout and its texts in the web, with the skills of the web project.
