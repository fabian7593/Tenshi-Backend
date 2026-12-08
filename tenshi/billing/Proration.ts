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
             credit = floor(currentAmount x unused / period)   the part of the current period not used yet
             charge = newAmount - credit                       (when that is negative, charge = 0 and
                                                                the rest stays as a credit of the owner
                                                                for the next charges: leftover)
         The credit is rounded DOWN (never more than what was paid for the time left), so the owner
         never gets a cent that was not paid, and the charge is exact.
      4. A downgrade applies at the END of the current period (nothing is charged now; the renewal
         charges the new price), unless PLANS.DOWNGRADE_AT_PERIOD_END is false: then it applies now
         like an upgrade (credit, charge, leftover).
      5. During a free trial nothing was paid: the change applies now without credit nor charge and
         the trial keeps its end (the first charge is the new price).
      6. The next period was already paid (before the end): a change now gives back what was paid and not used,
         the unused part of the period in course plus the whole paid period (prorateWithPaidPeriod). The period
         in course comes from the periods recorded, so it is exact; when it is not known, the change waits
         (409 next_period_paid) until the paid period starts.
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
    /** The unused part of the current period */
    credit: number;
    /** What is charged now (0 or more) */
    charge: number;
    /** The credit that is left after the charge (it stays with the owner for the next charges) */
    leftover: number;
}

/**
 * The credit, the charge and the leftover of a change applied at [now] when the NEXT period is already paid (the owner paid it before
 * the end, POST /me/subscription/renew). The credit is what was paid and not used: the unused part of the period in course (at its
 * price) and the whole paid period (at the price paid). The same rounding down and the same rule 3 as prorate.
 */
export function prorateWithPaidPeriod(inCourseAmount: number, inCourseStart: Date, inCourseEnd: Date, now: Date, paidAmount: number, newAmount: number): Proration {
    const credit = unusedCredit(inCourseAmount, inCourseStart, inCourseEnd, now) + Math.max(0, paidAmount);
    return { credit, charge: Math.max(0, newAmount - credit), leftover: Math.max(0, credit - newAmount) };
}

/** The credit, the charge and the leftover of a change applied at [now] (rule 3). */
export function prorate(currentAmount: number, start: Date, end: Date, now: Date, newAmount: number): Proration {
    const credit = unusedCredit(currentAmount, start, end, now);
    return { credit, charge: Math.max(0, newAmount - credit), leftover: Math.max(0, credit - newAmount) };
}
