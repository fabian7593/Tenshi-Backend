# 0033. Money that came in is never lost, and nobody pays for what they do not have

**Status:** accepted

## Context

A review of the money of 2.1 found fourteen cases with one cause: each path decided by itself what to do when the provider and Tenshi did not agree.

- A declined card closed the payment, the second card was charged, and nothing was delivered.
- A complimentary plan replaced a paid one in Tenshi while Stripe went on charging the old one.
- A yearly plan bought with a coupon of 100 %, or refunded, gave back its list price in the next change of plan.
- A credit stayed in the row of a subscription that had ended, so its owner lost it by buying another plan.

Patching each case leaves the next one open. The question was which rule decides when nobody foresaw the case.

## Decision

**Money that came in is never lost, and nobody pays for something they do not have.** Every path of billing and payments applies that rule, with one place for each decision:

- **The provider decides whether it charged.** When it confirms a charge (its signed webhook, or the reconciliation that asks it; never a person), a `failed` or `canceled` payment becomes `succeeded` and is delivered. A try that failed in a page that is still open does not close the payment. Tenshi asks before it closes one, and what is not clear is `unknown`. (`PaymentStateMachine`, `PaymentService.close`)
- **What cannot be delivered is credit of the owner**, with its receipt and an error in the log. Never a payment that disappears, never a plan that came back to life. (`SubscriptionService.keepAsCredit`)
- **The credit comes from what was paid.** `period_payments` keeps, for each period and each raise of seats, what it was worth and what was paid (the charge plus the credit used). What was refunded is subtracted when it is read. With nothing registered there is nothing to give back. (`PaidPeriods`)
- **A payment buys only what still makes sense when it arrives.** It renews what the subscription has now, or the downgrade that waits; a change applies only when the subscription is still the one it was asked for. Anything else is credit: a late payment never takes down a customer who went up. (`paymentEffect`, `changeStillApplies`)
- **Of two purchases, the last one that was asked stays**, in whatever order their money comes in. What the owner wanted last is when it asked, not when somebody approved a transfer. Only a payment of the price the subscription has is a renewal; another price bought in a free trial is a purchase, so it still starts when the trial is over. (`SubscriptionRepository.decidedSince`)
- **The credit belongs to the owner**, in each currency, and moves to the subscription it has. (`OwnerCredit`)
- **A refund takes back the credit that payment became.** `payment_credits` says how much of each payment is in the balance. The refund and the balance change in one transaction, with the rows locked, and never below zero. What was already used is told to the platform, which decides. (`OwnerCredit.takeBack`)
- **A refund counts once, whoever tells it.** The provider says the total refunded of a payment: the open refunds of Tenshi that are part of it are closed first, and only the rest is a new one. (`registerProviderRefund`)
- **What costs nothing is not asked.** When the credit or a coupon covers the whole next period, Tenshi renews it with a charge of 0, paid by hand or with a saved card. Never when the owner canceled, nor when the provider renews. (`renewsForFree`, `renewFree`)
- **What ends in Tenshi ends at the provider.** The ending is a row written in the same transaction, done after the commit and asked again by the job until the provider confirms it. Canceling at the end, and undoing it, go there too, whoever does them; when the provider cannot go on, Tenshi renews and the owner is told. (`ProviderEndings`, `cancelAtProvider`, `resumeAtProvider`)
- **When the provider renews, the provider rules:** its charge starts the period, its dates are the dates, its failure is the only one that says "we could not charge your plan". Silence is asked about, and ends in `past_due` only after the grace days.

A payment and what it buys are written in the same transaction. No provider is called inside one.

This is the standard of the industry: Stripe Billing also keeps a customer balance by currency, gives proration credit from the invoices, and tells the developer that the end of a Checkout, not a declined try, is the end of the payment.

## Alternatives considered

- **Refund by itself what cannot be delivered.** It gives money back without a person looking, costs the fee of the provider, and a transfer cannot be refunded by an API. The credit loses nothing, and the platform, which is told, can still refund.
- **Deliver it anyway** (start the plan that was bought, whatever the owner has now). It would replace a newer plan with an older one.
- **Work out what was paid from the rows of `payments`.** A payment can pay seats, a change that used a credit, or a period that a coupon paid in part; a suspension moves the dates. Each reader would have to rebuild that history in the same way. One row per period says it once.
- **A wallet of money per owner** (a table of movements, as the AI credits have). It is the next step if the credit ever needs a statement. Today one balance per currency is enough, and the column that exists (`credit_balance`) already holds it.
- **Ask the provider to end before it ends in Tenshi.** A provider that is down would keep a company from closing, or the platform from canceling.

## Consequences

- Migration `MoneyRules`: three tables and a column. It registers what was paid for every period that is not over, moves the credit left on a subscription that ended to the current one of its owner, and asks the provider to end the subscriptions that had ended only in Tenshi. Nothing is deleted.
- The credit of a change can be lower than before: a coupon or a refund no longer becomes money.
- A subscription the provider renews stays `active` for a while after its period ends (about an hour with Stripe), until the provider says what happened.
- A charge of the provider that is late, or of a subscription that ended, has a place: the credit of its owner. The error in the log is what the platform watches.
- The price of a plan is no longer what a purchase charges, so `GET /me/subscription/quote` says the total first. It runs the code of the purchase: a second sum would drift.
- `GET /me/subscription` shows `owner_credit`, and `next_charge` also when the provider renews (`charged_by`). The cancel of a payment can answer `succeeded` or `unknown`.
- A refund of a payment whose credit was already used gives both: the owner keeps what it bought with it. The log of errors says how much, and taking it back is the decision of a person.
- Another way to pay the same plan (by the year, for life) starts now, and the time not used is credit. A plan for life is not sold twice.
- **The limit of an answer that gets lost.** When the undo of a cancel reaches Stripe and its answer does not come back, the subscription stays canceled in Tenshi, and the job (every hour) tells Stripe to end it again. Between the two, Stripe could charge only if the period ends in that hour, or if the process dies after the answer and before it is written. That charge is not lost: it is one more period, or credit of the owner, and the subscription is ended at Stripe all the same. Closing that gap would need the intention written before each call to the provider; it is not worth it for one charge that has its place.

See [Billing 3.15](../modules/billing.md#315-the-money-always-adds-up-21v) for the numbers and [Payments](../modules/payments.md#3-how-it-works-inside) for the states. It completes [ADR 0028](0028-one-next-charge-and-the-paid-next-period.md) and [ADR 0027](0027-pause-and-end-subscriptions-at-the-provider.md).
