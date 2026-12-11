/*
    The money of a change of plan, exact to the minor unit (integers; BigInt in the middle,
    because amount x milliseconds can pass the safe range of a number).

    THE RULE
      1. Only between recurring prices of the same currency (a lifetime or prepaid subscription is
         paid in advance: it is not changed, a new one is bought when it ends).
      2. Upgrade or downgrade: the new price is an UPGRADE when it costs more per unit of time than the
         current one: newAmount / newPeriod > currentAmount / currentPeriod (compared crossing the
         products, never dividing). The same cost per time, or less, is a DOWNGRADE.
      3. An upgrade applies NOW and the period starts again from now with the new price:
             credit = floor(paid x unused / period)   the part of the current period not used yet
             charge = newAmount - credit              (when that is negative, charge = 0 and
                                                       the rest stays as a credit of the owner
                                                       for the next charges: leftover)
         "paid" is what was REALLY paid for the period (ADR 0033, PaidPeriods.ts): the charge, with its coupon, plus the credit of the
         owner it used, minus what was refunded; never the list price, and 0 when nothing was registered. Seats added in the middle
         count for what was paid for them too. Example: $20.00 paid with a coupon of 50 % ($10.00), half the period left: credit $5.00.
         The credit is rounded DOWN, so the owner never gets a cent that was not paid, and the charge is exact.
      4. A downgrade applies at the END of the current period (nothing is charged now; the renewal
         charges the new price), unless PLANS.DOWNGRADE_AT_PERIOD_END is false: then it applies now
         like an upgrade (credit, charge, leftover).
      5. During a free trial nothing was paid: the change applies now without credit nor charge and
         the trial keeps its end (the first charge is the new price).
      6. The next period was already paid (before the end): a change now gives back what was paid and not used,
         the unused part of the period in course plus the whole paid period. The period
         in course comes from the periods recorded, so it is exact; when it is not known, the change waits
         (409 next_period_paid) until the paid period starts.
      7. MORE SEATS ON THE SAME PRICE (2.1r) never move the billing date: they apply now, the period in course
         keeps its dates and only the added seats are charged, for the time left:
             charge = floor(newTotal x unused / period) - floor(currentTotal x unused / period)
         (the totals of a whole period, periodTotal of SeatPricing.ts). There is no credit: the seats it had are already
         paid until the same date. Both parts are rounded the way of rule 3, so what was paid before plus this charge is
         exactly the unused part of the new total, and a later change gives that same amount back.
         Example: $7 a seat each month, 3 seats, half the month left, 5 seats wanted: 1750 - 1050 = $7.00 now, and $35.00 on the same
         date as always.
         When the next period is already paid for fewer seats, its added seats are charged too, for the whole period:
         charge = the above + (newTotal - paidTotal). Once the period ended nothing is left of it, so rule 3 applies: the new period
         starts now with every seat.
      8. A prorated charge under PLANS.MIN_PRORATED_CHARGE is not charged (payment providers refuse very small amounts): the change
         applies at once (see decideChange of ChangeDecision.ts). What was not charged is remembered for the rest of the period: it is
         added to the next raise of seats, so many small raises pay what one big raise pays (at most one minimum is given away).
*/

/** The part of [amount] (paid for the period [start, end)) that was not used at [now], rounded down. */
export function unusedCredit(amount: number, start: Date, end: Date, now: Date): number {
    const total = BigInt(Math.max(0, end.getTime() - start.getTime()));
    if (total === 0n || amount <= 0) return 0;
    const unused = BigInt(Math.min(Math.max(0, end.getTime() - now.getTime()), end.getTime() - start.getTime()));
    return Number((BigInt(amount) * unused) / total);
}

/** Whether [newAmount] per [newPeriodMs] costs more than [currentAmount] per [currentPeriodMs] (exact, crossing the products). */
export function isUpgrade(currentAmount: number, currentPeriodMs: number, newAmount: number, newPeriodMs: number): boolean {
    return BigInt(newAmount) * BigInt(currentPeriodMs) > BigInt(currentAmount) * BigInt(newPeriodMs);
}

export interface Proration {
    /** What was paid and not used */
    credit: number;
    /** What is charged now (0 or more) */
    charge: number;
    /** The credit that is left after the charge (it stays with the owner for the next charges) */
    leftover: number;
}

/** What the seats added at [now] cost for the time left of the period [start, end), which keeps its dates (rule 7). Both amounts are the totals of a whole period. */
export function addedSeatsCharge(currentTotal: number, newTotal: number, start: Date, end: Date, now: Date): number {
    return Math.max(0, unusedCredit(newTotal, start, end, now) - unusedCredit(currentTotal, start, end, now));
}

/** The charge of a change to [newAmount] that gives back [credit], and what is left of it (rule 3). */
export function settleChange(credit: number, newAmount: number): Proration {
    return { credit, charge: Math.max(0, newAmount - credit), leftover: Math.max(0, credit - newAmount) };
}
