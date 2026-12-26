# Testing the payment providers against their sandbox

> **Level:** advanced  ·  **For:** whoever connects Stripe, PayPal or Tilopay to a Tenshi project for the first time.

The unit tests of the providers use fetch doubles: they prove that Tenshi sends what the documentation says, not that the provider accepts it. This guide runs the **real test environment** of one provider, step by step. It is **off by default**: `npm test` never runs it, and it never uses a real key.

## 1. What it checks

For the provider you choose (`stripe`, `paypal` or `tilopay`), in this order:

1. **A payment.** Stripe: a test card token, no human step. PayPal and Tilopay: the test prints a URL, **you** open it and pay with a test account or a test card, and the test waits.
2. **The real webhook.** A small server listens on your computer; the provider calls it through a tunnel; the test checks that the signature (or the API read) is accepted.
3. **The brand and the last 4 digits** of the card (or the PayPal wallet, with no digits).
4. **A partial refund** of half the amount.
5. **Pause and resume** of a subscription the provider renews (Stripe and PayPal; Tilopay has none, Tenshi charges it).
6. **A change of plan** (Stripe: the subscription item is re-priced to a second price of the same interval, nothing charged now; PayPal: the subscription is ended, and ending one that step 5 already ended is still a success; Tilopay: a charge of the card on file).

A step that needs a value you did not give (a Stripe price, a PayPal plan) says so and is skipped. It is never faked.

## 2. The command

```bash
npm run test:sandbox -- --provider=stripe
```

- **On Windows PowerShell**, write the double dash between quotes, or use the variable:

```powershell
npm run test:sandbox '--' --provider=stripe
$env:TENSHI_SANDBOX_PROVIDER = "stripe"; npm run test:sandbox
```

- **The keys** are never in the command. Put them in a file **outside the repository** (`KEY=VALUE` lines) and point to it:

```powershell
$env:TENSHI_SANDBOX_ENV_FILE = "$HOME\secrets\tenshi-sandbox.env"
```

The file holds the usual `TENSHI_PAYMENTS_<NAME>_<KEY>` variables and the optional `TENSHI_SANDBOX_*` ones of the next table. A variable already set in the environment wins over the file. The runner checks that the keys exist (it prints only their names) and nothing is ever printed.

| Variable | Default | What for |
|----------|---------|----------|
| `TENSHI_SANDBOX_PROVIDER` | none | `stripe`, `paypal` or `tilopay` (instead of the flag) |
| `TENSHI_SANDBOX_ENV_FILE` | none (required) | The file with the keys |
| `TENSHI_SANDBOX_PORT` | `3920` | The port of the local server that gets the webhooks and the return of the pages |
| `TENSHI_SANDBOX_WAIT_SECONDS` | `300` | How long a step that needs a person waits |
| `TENSHI_SANDBOX_CURRENCY`, `TENSHI_SANDBOX_AMOUNT` | `USD`, `1000` | The test payment (minor units) |
| `TENSHI_SANDBOX_EMAIL` | `sandbox@example.com` | The customer of the test |
| `TENSHI_SANDBOX_STRIPE_PAYMENT_METHOD` | `pm_card_visa` | The test payment method of Stripe |
| `TENSHI_SANDBOX_STRIPE_PRICE_ID`, `TENSHI_SANDBOX_STRIPE_PRICE_ID_2` | none | Two **monthly** test prices (`price_...`): the first for step 5, the second for step 6 |
| `TENSHI_SANDBOX_PAYPAL_PLAN_ID` | none | A test plan (`P-...`) for steps 5 and 6 |

## 3. A free tunnel for the webhooks

The providers call a public address; your computer has none. A tunnel gives it one. For the test, point the tunnel at the port of the sandbox server (`3920`), not at the app.

- **Cloudflare Tunnel** (`cloudflared tunnel --url http://localhost:3920`) is free, needs **no account** for a quick tunnel and prints an address like `https://something.trycloudflare.com`. It is the one this guide uses.
- **ngrok** is the best-known one (`ngrok http 3920`); its free plan needs an account. Both are fine and common in the industry.

Use the printed address (any path) as the webhook URL at the provider. For a real project the URL is `POST /payments/webhooks/<provider>` of your server.

## 4. Where each test key lives

The pages of the dashboards change; if a name below does not match, look for the same word. Take screenshots of your own dashboard for your team: the keys never go into the repository.

### Stripe ([dashboard](https://dashboard.stripe.com/test/apikeys))

1. Turn on **test mode** (or use a sandbox account) and open **Developers → API keys**.
2. Copy the **Publishable key** (`pk_test_...`) and the **Secret key** (`sk_test_...`): `TENSHI_PAYMENTS_STRIPE_PUBLISHABLE_KEY` and `TENSHI_PAYMENTS_STRIPE_SECRET_KEY`.
3. **Developers → Webhooks → Add endpoint**: the tunnel address, and the events of payments, refunds and subscriptions. Copy its **Signing secret** (`whsec_...`) to `TENSHI_PAYMENTS_STRIPE_WEBHOOK_SECRET`. Set on the endpoint the same API version as `PAYMENTS.PROVIDERS.STRIPE.API_VERSION`.
4. (Steps 5 and 6) **Product catalog**: create a product with two **recurring monthly** test prices (another amount each) and copy their `price_...` to `TENSHI_SANDBOX_STRIPE_PRICE_ID` and `..._PRICE_ID_2`.

*Standard alternative:* the Stripe CLI (`stripe listen --forward-to localhost:3920`) needs no tunnel and prints its own `whsec_...`; use that value as the webhook secret.

### PayPal ([developer dashboard](https://developer.paypal.com/dashboard/))

1. **Apps & Credentials**, switch to **Sandbox**, **Create App**. Copy the **Client ID** and **Secret**: `TENSHI_PAYMENTS_PAYPAL_CLIENT_ID` and `TENSHI_PAYMENTS_PAYPAL_CLIENT_SECRET`.
2. In the app, **Add Webhook**: the tunnel address and the events `PAYMENT.CAPTURE.COMPLETED`, `PAYMENT.CAPTURE.REFUNDED`, `BILLING.SUBSCRIPTION.ACTIVATED`, `BILLING.SUBSCRIPTION.CANCELLED`, `BILLING.SUBSCRIPTION.PAYMENT.FAILED` and `PAYMENT.SALE.COMPLETED`. Its **Webhook ID** is `TENSHI_PAYMENTS_PAYPAL_WEBHOOK_ID`.
3. **Testing tools → Sandbox accounts**: use the *personal* test account to approve the payments.
4. (Steps 5 and 6) Create a **plan** (Subscriptions API; the plan of a trial needs a trial cycle as long as `trial_days` of the price) and put its id in `TENSHI_SANDBOX_PAYPAL_PLAN_ID`. Your project needs `PAYMENTS.PROVIDERS.PAYPAL.RENEWAL = "automatic"` for its plans to be used.

### Tilopay

1. In the Tilopay panel, open the **API credentials** of your integration (the pages are not public: if a name differs, ask your Tilopay contact). You need the **API user**, the **API password** and the **API key**: `TENSHI_PAYMENTS_TILOPAY_API_USER`, `..._API_PASSWORD`, `..._API_KEY`.
2. Ask Tilopay for **test cards** and for a sandbox merchant. The test prints the URL of the page that saves the card; after you pay, the page sends you to `http://127.0.0.1:3920/return?...` and the test continues with what came back.
3. Tilopay's webhook is only a hint (the payment is read again with its API), so the test accepts any call as long as the read works.

## 5. After the run

Write down what differed from the documentation. These points come from the documentation of each provider and **have not been confirmed with a real test account yet**. Look at them in your run, before you charge a customer:

- PayPal: that `subscriber.payment_source.paypal.experience_context` is accepted in a subscription (it replaces the deprecated `application_context`), and that a suspended subscription answers `204`.
- Stripe: that a paused subscription resumed with `trial_end` charges on that date and not before, and that the item re-priced with `proration_behavior=none` makes no invoice now (the next one has the new price).
- Stripe and PayPal: the exact answer when a subscription that is already over is canceled again (Tenshi reads the subscription after any refusal, so the code does not depend on it).
- Tilopay: that a token can (or cannot) be checked without charging it, the algorithm of `OrderHash` and what an HTTP `300` means (the questions are listed in `TilopayProvider.ts`).

Sources of the provider calls, all read on 2026-12-07: the Stripe pages [pause payment collection](https://docs.stripe.com/billing/subscriptions/pause-payment) and [update a subscription](https://docs.stripe.com/api/subscriptions/update); the PayPal [Subscriptions API](https://developer.paypal.com/docs/api/subscriptions/v1/) and [Orders API](https://developer.paypal.com/docs/api/orders/v2/); the Tilopay [OpenAPI](https://tilopay.com/developers/openapi.json).
