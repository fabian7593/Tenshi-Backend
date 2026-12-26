# 0025. Receipts as snapshots with a gap-free number, and the trial with the card at the start or at the end

**Status:** accepted

## Context

A SaaS that charges people needs two things the first versions of billing did not have. First, a **receipt** for every payment: a document with a number, the seller, the buyer, what was bought and the total, that the customer can download and that the business can show to an accountant. Second, a choice about the **free trial**: some products ask for the card when the trial starts (people who stay pay by themselves), others ask only before it ends (more people try it). Both questions look like details, but both have traps: a receipt must never change after it was issued and its number must not have holes or repeats even when payments arrive at the same moment, and a trial that asks for the card at the start must not charge the person, must not start until the card is really saved, and must not charge anything if the person cancels.

## Decision

- **A receipt is a snapshot, written in the transaction of the payment.** When a payment becomes `succeeded` the receipt is created in the same transaction as the state change, with a JSON copy of everything it shows (seller, buyer, lines, discount, totals, method, language). Changing the billing details, the plan or the price later never changes a receipt. A refund is not an edit: it is added as a note when the receipt is read. A payment of amount `0` has no receipt.
- **The number is taken from a counter row that is locked first.** `<PREFIX><YEAR>-<6 digits>`, one counter per prefix and year, taken with locking statements before the transaction reads anything. If the transaction rolls back the counter rolls back, so there are **no gaps**; two payments at the same moment wait for each other, so there are **no repeats**. The unique key on `payment_id` makes issuing idempotent.
- **The PDF is made on demand from the snapshot** with `pdfkit` (in memory, in the language of the payer, with the standard font, so a letter it cannot print shows as `?` and the tests can read the text back). It is never stored: the snapshot is the truth, the file is a view of it.
- **Billing details belong to the owner** (the user in single mode, the organization in multi-tenant mode), are saved by `PUT /me/billing_details` as a partial update and audited with the names of the fields only.
- **The trial mode is a setting that is copied onto each trial.** `PLANS.TRIAL_PAYMENT_METHOD` is `"end"` (default) or `"start"` and is live, but `billing_trials.card_mode` keeps the mode a trial started with, so a change of the setting never changes a trial in progress.
- **`"start"` is a payment of amount 0 and purpose `trial_setup`.** It goes through the same state machine and the same webhooks as any payment: the provider saves a payment method **without charging**, and **only when that succeeds**, inside the transaction of the payment, billing creates the trial and the `trialing` subscription. Providers say whether they can do it (`setupPaymentMethod`: fake, Stripe and PayPal yes; manual and Tilopay no. [ADR 0026](0026-card-on-file-and-the-two-ways-to-renew.md) changed it: Tilopay yes with its card on file, and PayPal only with `RENEWAL: "automatic"`). Canceling during the trial charges nothing and asks the provider to stop its own charges.
- **`"end"` starts the trial with no payment** and only notices that a method is needed. A trial that ends without one becomes `past_due`, charges nothing and loses nothing; the grace days and the retries do the rest.
- **Both modes keep the trial rule of the owner** (`PLANS.TRIAL_PER_OWNER_ACCOUNT`), decided by a unique index, and an Idempotency-Key that is repeated returns the same payment.

## Alternatives considered

- **Generate the receipt from live data every time.** Simple, but a receipt would change when the customer edits their billing details or the plan is renamed, which is exactly what an accountant must never see.
- **A number from `AUTO_INCREMENT` or a sequence.** It can skip numbers (a rolled-back insert still uses one), and many tax rules ask for numbers without holes. The locked counter costs a small wait between payments of the same prefix and year, which is nothing next to the cost of a payment.
- **Store the PDF file.** It needs storage, backups and a way to regenerate it when the layout improves. A view made from the snapshot is cheaper and always has the latest layout.
- **Start the trial first and attach the card later, in `"start"` mode.** It would give a trial to people whose card was refused. Making the trial depend on the saved method keeps the promise of the mode: everyone in a trial has a card.
- **Two separate code paths for the two modes.** Twice the tests and twice the bugs. `trial_setup` reuses the payment machine, so idempotency, webhooks and reconciliation already work for it.

## Consequences

- Every payment that succeeds has a receipt, an audited event (`receipt.issued`) and, when `PAYMENTS.RECEIPTS.EMAIL` is on, an email with the PDF that can fail without failing the payment.
- The receipts of a person are in the privacy export. When the account is erased the receipt stays (the accounting of a business usually has to be kept) and, in single mode, the buyer inside it is removed; in multi-tenant mode the buyer is the company and stays.
- A project must fill `PAYMENTS.RECEIPTS.SELLER` before it takes real payments; Tenshi cannot know the legal data of the seller.
- The trial with the card at the start needs a plan that the provider knows (a price id for Stripe, a billing plan with a trial cycle for PayPal) and a provider that can save a method. Only the fake provider is proven end to end by the tests: the real ones need an account of the provider.
- Stopping the charges of a trial that was canceled is best effort: it depends on the provider answering, a failure is logged, and the subscription is ended at the provider again when the trial ends. Stripe stops the charges at the end of the trial (`cancel_at_period_end`, so a resume can undo it); PayPal has no such option, so its subscription is canceled at once and a resumed trial asks for a payment method when it ends. Check at the provider that a canceled trial has no subscription left.
- `pdfkit` is pinned to the 0.17 line: from 0.21 it needs an ES module that the test runner of the framework cannot load yet.
- New migrations: `TrialCardMode` (`billing_trials.card_mode`), `BillingDetails` and `Receipts` (`receipts` and `receipt_counters`).

## Related guides and tests

- [Billing](../modules/billing.md#32-the-trial-the-card-at-the-start-or-at-the-end) (both trial modes, "Which one do I pick?", the quote of a coupon, billing details) and [Payments](../modules/payments.md#32-receipts-and-the-trial-setup) (receipts, the trial setup).
- [ADR 0004](0004-unknown-payment-state.md) and [ADR 0005](0005-mandatory-idempotency-key.md): the payment machine that `trial_setup` reuses.
- `test/e2e/Receipts.e2e.test.ts`, `test/unit/ReceiptPdf.test.ts`, `test/e2e/TrialCardMode.e2e.test.ts`.
