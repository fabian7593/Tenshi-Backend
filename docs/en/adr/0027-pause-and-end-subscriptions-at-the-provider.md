# 0027. A subscription the provider renews is paused, re-priced or ended at the provider, and a failure there never blocks the company

**Status:** accepted

## Context

Stripe, and PayPal with `RENEWAL: "automatic"`, renew a subscription **by themselves**. Tenshi pauses billing when a company is suspended (`paused_at`), but until phase 2.1n that stopped only Tenshi's own jobs: the provider went on charging a company that was suspended, and kept charging one that was closed at once. A change of plan had the same hole: a customer who upgraded and paid the difference could still be charged the old price by the provider, and Tilopay (no subscriptions of its own) could not charge the difference at all. The providers also differ in what they can do: Stripe can pause and move its next charge; PayPal can suspend and activate, but its activate has no date, so it would charge on the old date, for days Tenshi gave back.

## Decision

- **Optional capabilities of the provider** (`IPaymentProvider`): `pauseRecurring`, `resumeRecurring(id, { nextBillingAt })`, `changeRecurringPlan`. A provider without them is **ended** (`cancelSubscription`) and Tenshi renews by hand from then on (the notice to pay); nothing is lost.
- **Suspend** pauses at the provider (Stripe `pause_collection[behavior]=void`; PayPal `suspend`). **Reactivate** resumes it: Stripe removes the pause and puts the next charge on the end of the new period (`trial_end` with `proration_behavior=none`); **PayPal is ended**, because activating it could charge for days the customer did not have. **Closing** ends the subscription at the provider (at once for a closing now; `cancel_at_period_end` for a scheduled one).
- **A provider that fails never stops the suspension, the reactivation or the closing.** The failure is logged and the job tries again: `subscriptions.provider_paused_at` says what the provider already did, so each run does what is missing and a second run does nothing (idempotent).
- **A change of plan** must leave the provider charging the price chosen, never the old one. Tilopay charges the difference with the card on file, with the rules of any charge (a payment with no clear answer stays `unknown`, never sent twice). **Stripe re-prices** its subscription item with `proration_behavior=none` (nothing charged now, the next invoice is the new price on the same date): after an upgrade is paid (the upgrade starts a new period in Tenshi, so the next charge also moves to its end with `trial_end`), when a downgrade is scheduled, and back when that downgrade is undone. A change of interval, or a price with no Stripe price, **ends** the Stripe subscription, because Stripe bills the whole new price at once when the interval changes. **PayPal "automatic" is ended** on any change and Tenshi renews by hand.
- **When the provider fails during a change**, the change still happens in Tenshi and the provider's subscription is ended instead (a failure to end it is logged as an error): a provider must never keep charging a price the customer did not choose.
- **Audit and event**: `subscription.provider_changed` (`paused`, `resumed`, `ended`), audited.
- **Public values for the front end** (`public_config` in `GET /plans`: the Stripe publishable key, the PayPal client id) are only what the provider documents as public; a test checks that no secret is in that answer.
- **The brand and last 4 digits** are read from what Stripe and PayPal already answer; the PayPal wallet has no digits (`type: "wallet"`, `last4: null`).
- **The trial cycle of a PayPal plan** must equal `trial_days` of the price: it is checked at creation (`400 plan_trial_mismatch`) and by `config check --online`.

## Alternatives considered

- **Activate the PayPal subscription again.** It is the symmetric choice, and it charges on PayPal's old date. The customer would pay for days that were given back. Ending it costs a notice to pay; the other costs money that is not owed.
- **Do nothing at the provider and tell the owner.** It was the old behaviour. The customer of a suspended company keeps paying.
- **Fail the suspension when the provider fails.** A suspension is often an emergency (abuse, a chargeback). It must not depend on a third party being up.
- **Cancel the Stripe subscription and rebuild it.** It loses the history and the payment method link; `pause_collection` and `trial_end` do the job.
- **Revise the PayPal subscription to the new plan** (`POST .../revise`). It needs the buyer's approval at PayPal; a buyer who never approves keeps the old plan and PayPal charges the old price (more than chosen after a downgrade). Tenshi cannot know in time whether the approval happened. Ending it never charges a wrong amount; the cost is a notice to pay each period.
- **Leave Stripe as it is** (the behaviour before 2.1n). Stripe would charge the old price at the next invoice: less than chosen after an upgrade, more after a downgrade.

## Consequences

- A reactivated PayPal customer, or one who changes plan, is asked to pay the next period by hand (the notice of 2.1k2) instead of being charged by PayPal.
- A Stripe customer who changes plan keeps the automatic renewal when both prices have a Stripe price and the same interval; otherwise they pay by hand from then on.
- The sandbox of each provider (phase 2c) must confirm the replacement of `application_context` (`subscriber.payment_source.paypal.experience_context`) and the exact answers of pause and resume: the guide `docs/en/PAYMENTS-SANDBOX.md` lists what to check.
