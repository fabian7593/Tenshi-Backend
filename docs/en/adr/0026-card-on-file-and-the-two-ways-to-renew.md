# 0026. Tenshi charges the card on file for providers with no subscriptions, and a recurring plan renews by itself or is paid by hand

**Status:** accepted

## Context

A recurring plan has to be paid every period, and providers differ. Stripe and PayPal have subscriptions that charge by themselves. Tilopay (the card processor of Costa Rica) has none that fit: plans, prices, coupons, credits and trials live in Tenshi. PayPal can do both: a subscription that charges by itself, or one order at a time. Two problems follow. A plan paid **one payment at a time** has nobody charging the next period, so the customer forgets, and a good product tells them in time and gives a few days to fix it. And a provider that **keeps the card for us** gives us a charge API with no idempotency key, so a retry after a timeout could charge a person twice.

## Decision

- **Tilopay keeps the card on file and Tenshi charges every period.** The customer saves the card on Tilopay's page (`processTokenize`); back in the app, the token of the query is saved and charged at once for the first period (`processRecurrentPayment`); the renewal job charges it again each period with the same rules as every renewal (`past_due`, `PLANS.RETRY_DAYS`, `PLANS.GRACE_DAYS`). The plans stay in Tenshi, never as Tilopay recurring plans. What is kept is `<token>|<email>` and the brand and last 4 digits, never the number; the token is removed at Tilopay when the subscription ends and when the account is erased.
- **A charge with no idempotency key is claimed before it is made.** The payment goes `pending` to `unknown` (locked) first, so two confirms at the same moment cannot both charge. A clear answer finishes it; **no clear answer** (a timeout, a network error, an answer that is not the documented one) leaves it `unknown` with the card next to it and it is **never sent again**: the reconciliation reads the order with `consult` and finishes it.
- **PayPal renews in one of two ways, chosen by `PAYMENTS.PROVIDERS.PAYPAL.RENEWAL`** (`"manual"` by default, live). `"manual"`: one order per payment, the customer pays each period. `"automatic"`: a PayPal subscription of the plan you made for the price charges by itself. Only `"automatic"` holds the card of a free trial that asks for it at the start: PayPal holds it with a subscription that charges by itself when the trial ends, which `"manual"` promises not to do, so with `"manual"` such a trial needs another provider. The setting only changes purchases made afterwards: a subscription keeps the way it renews, which is read from the subscription (`provider_subscription_id`, a saved method Tenshi can charge), not from the setting.
- **A plan paid by hand is not left to chance.** `PLANS.RENEWAL_NOTICE_DAYS` (7; `0` = off) days before the end the owner gets a notice with a "Pay now" button, and a reminder on the last day, **once each per period end** (the end that was announced is stored, so two runs of the job or a job that was down never send it twice and a renewal starts again with no reset). If the period ends unpaid the subscription is `past_due` with a text that says to pay, and ends after `PLANS.GRACE_DAYS`. The owner may pay **before the end** with `POST /me/subscription/renew`: the next period is added from the current end, never from now, so paying early loses nothing.
- **Cancel and resume reach every provider that renews by itself,** on an active subscription too, not only in a trial: Stripe at the period end, PayPal at once (it cannot undo, so a resume keeps the plan paid by hand), and the end of a canceled subscription is ended at the provider again.
- **The first charge of a PayPal subscription with no trial is not a renewal.** It arrives with the same event as every renewal, right when the subscription is approved. The adapter marks the event as possibly opening the period and an active subscription in the first half of its period ignores it. Only the adapter that has the problem marks it, so Stripe and the fake provider are unchanged.
- **The answers say it** (`renews_automatically`, `renewal_notice_at`, `saves_card_for_trial`, `billing.renewal_notice_days`, `billing.paypal_renewal`) so a web can draw the screen before the checkout.

## Alternatives considered

- **Use a Tilopay recurring plan.** It would move the plans, prices, coupons and credits out of Tenshi, and a change of plan or a coupon on a renewal would have no place to live. Charging the saved card keeps one source of truth.
- **Retry a charge that got no answer.** It is the simple choice and the dangerous one: with no idempotency key at the provider, a timeout after a charge that worked would charge the customer twice. Waiting for `consult` costs minutes and never money.
- **One setting for all PayPal customers, applied to existing subscriptions.** Switching to `"automatic"` would have to move people who never approved a PayPal subscription. Reading how each subscription renews from the subscription itself is the only honest rule.
- **A flag "notified" that is reset on renewal.** A reset can be forgotten or run twice. Storing the end that was announced (`renewal_notified_for`) needs no reset: a new end is a new period.
- **Charge the customer of a manual plan anyway.** There is nothing to charge with: that is what "paid by hand" means. A notice, a button and a few days are what is left.

## Consequences

- Tilopay joins Stripe and PayPal (with `RENEWAL: "automatic"`) as a provider that can hold a card for a trial and charge renewals. The cost is that Tenshi, not the provider, is responsible for the retries and for never charging twice.
- A plan paid by hand costs more support than one that renews by itself (some people forget); the notice, the reminder, the grace days and the early payment are the answer. `PLANS.RENEWAL_NOTICE_DAYS` and `PLANS.GRACE_DAYS` are the knobs.
- Two renewal paths exist for PayPal and the docs say how to choose. A change of plan with PayPal `"automatic"` or with Tilopay is not done through the provider in this phase.
- Four facts of Tilopay are not in its public documentation (the `OrderHash`, the codes of `consult`, the meaning of HTTP `300` in the charge, whether the USD 0.10 validation can be turned off). The adapter does not rely on them and lists them in its header.

## Related guides and tests

- [Payments](../modules/payments.md#33-the-card-on-file-and-the-renewals) (the card on file, the USD 0.10 of the validation, PayPal `RENEWAL` and "Which one do I choose?") and [Billing](../modules/billing.md#33-the-renewals-who-charges-and-how-the-owner-knows) (the two ways to renew, the notice, paying early, grace days).
- [ADR 0004](0004-unknown-payment-state.md) and [ADR 0005](0005-mandatory-idempotency-key.md): the `unknown` state and the keys that this decision relies on.
- `test/unit/TilopayProvider.test.ts`, `test/unit/PayPalProvider.test.ts`, `test/e2e/RenewalNotices.e2e.test.ts`.
