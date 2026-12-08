# 0028. One function says what the next period costs, and a period paid ahead keeps its plan until the old end

**Status:** accepted

## Context

Until phase 2.1n.2 three places answered "what does the next period cost?" each in its own way. The notice to pay (`subscription.renewal_due`) and the charge Tenshi makes by itself used the scheduled downgrade, the coupon and the credit of the owner. `POST /me/subscription/renew` (paying by hand before the end) charged the **current** price: a customer told "pay 10.00" was charged 20.00, and the credit and the downgrade were ignored. Paying early also left two questions open: what plan does the customer have between the payment and the old end, and what happens to a downgrade that was already paid?

## Decision

- **One function** (`nextChargeOf`, `tenshi/billing/NextCharge.ts`) returns the next price (the scheduled one, if any), the coupon, the credit and the `total`. The notice, the charge by itself, `POST /me/subscription/renew` and `subscription.next_charge` of `GET /me/subscription` all call it, so they cannot differ.
- **`/renew` charges `total`** with `discount_amount = discount`; a total of 0 is a free renewal (no payment row). The payment carries the next period's price and plan, `purpose: "renewal"` and the current `subscription_id`; a renewal payment of that subscription renews it whatever plan it carries.
- **A period paid ahead keeps the plan and the price until the old end** (`current_period_start` is the old end). A scheduled downgrade that was paid stays scheduled: the job applies it at the old end with no charge, gives the credits of the new plan once, and claims the change row so two runs never apply it twice. `scheduled_change.applies_at` is that old end. Undoing a paid downgrade answers `409 next_period_paid` (the plan and the paid price would be apart); a downgrade scheduled after paying waits for the new end.
- **Change the plan "now" with the next period already paid** (point 4): the credit is **exact** when the period in course is known (`subscription_periods`): what is left of it plus the whole paid period (`prorateWithPaidPeriod`). When it cannot be known exactly (no record, or the records do not meet), the answer is `409 next_period_paid` with `reason`, and nothing is charged: "change the plan when the paid period starts".

- **A charge of 0 answers its Idempotency-Key.** A free charge (a coupon of 100 %, or credit that covers it) writes a row in `subscription_free_charges`, first and in the same transaction that renews; its unique key decides a race and a repeat answers the first charge (`200`, or `422` for another body). The job that renews by itself uses `renewal:<subscription>:<end>`, so two runs renew once. Why: a charge of 0 moves money too (it spends credit and a coupon use, and the repeat could start a real payment or renew another free period), and "an Idempotency-Key is answered from what was stored" is how Stripe does it.
- **A period starts when its date comes, never when it is paid.** Paying ahead moves the window but writes no row and publishes no `billing.period_started`; a maintenance step starts every active subscription whose period began and has no row (locked, unique per subscription and start). Why: the credits belong to the period that uses them; giving them at the payment let a customer who changed plan "now" keep the credits of the period that came back as credit, and left a phantom row of a period that never began.

## Alternatives considered

- **Always 409 for a change "now" with the next period paid.** Simple, but a customer who paid early and wants a bigger plan the next day would have to wait up to a month. The data to be exact exists, so exact is better; 409 stays only for what cannot be known.
- **Credit the unused part of the current window only.** The window is the paid period that has not started: the customer would lose what was paid for the period in course and for the paid one. Money the customer did not use must come back as credit.
- **Apply the downgrade at once when it is paid.** The customer paid the lower price but would lose the days of the plan they still have.
- **Let undo a paid downgrade and refund.** A refund needs the provider and a decision about its fees; it is not Tenshi's call to make silently.

## Consequences

- A stale in-course period (changed by hand in the database, or by an admin extending `current_period_end`) makes a change "now" answer 409 instead of guessing.
- Archived prices can be renewed by hand: the subscription keeps its price.
- `/renew` needs an `Idempotency-Key` (it moves money).
- A charge of 0 has its own row (`subscription_free_charges`), so its repeat is answered from what was stored.
- `POST /me/subscription` needs the `Idempotency-Key` when the charge is 0.
- The credits of a period paid ahead arrive when the job starts it (up to `PLANS.MAINTENANCE_INTERVAL_MINUTES` after its date), not at the payment.
