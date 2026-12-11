import { unusedCredit } from "tenshi/billing/Proration";

/*
    What was REALLY paid for each period of a subscription (table period_payments, ADR 0033), and what is left of it.

    A change of plan gives back the part that was not used of what was paid, never of the list price: a coupon, a refund or a small raise that
    was not charged is money that never came in. Each period has a row for itself (a purchase, a renewal, a change, a charge of 0 that the
    credit of the owner covered) and one more for each raise of seats in the middle of it:

        amount   what it is worth at the list price
        paid     what was paid for it: the charge plus the credit of the owner it used (that credit had been paid before)

    and what its payment refunded is subtracted when it is read. No row = nothing was paid = nothing to give back.

    The periods are told apart by their ORDER, never by their dates: the last one is the period of the dates of the subscription (a suspension
    moves those dates, and the rows stay as they were paid). When the next period is already paid, the one before it is the period in course.
*/

/** A row of period_payments with what its payment refunded. */
export interface PaidRow {
    id: number;
    /** null: the row of the period; otherwise seats added to the period of that row */
    period_payment_id: number | null;
    payment_id: number | null;
    amount: number;
    paid: number;
    period_start: Date;
    period_end: Date;
    /** What the payment of the row refunded (the whole payment: it can have paid more than one row) */
    refunded: number;
}

/** One thing that was paid (or not) inside a period. */
export interface PaidPart {
    id: number;
    paymentId: number | null;
    amount: number;
    /** What was paid and not refunded */
    paid: number;
    /** The time it pays, in milliseconds: the whole period, or what was left of it when the seats were added */
    ms: number;
}

/** A period: its own part first, then the ones of the seats added to it. */
export type PaidPeriod = PaidPart[];

/** The periods of the rows of one subscription (ordered by id), the last one at the end. */
export function paidPeriodsOf(rows: PaidRow[]): PaidPeriod[] {
    const left = new Map<number, number>();
    const paid = new Map<number, number>();
    // A refund of a payment that paid several rows is taken from the last one first: the time that is further away
    for (const row of [...rows].sort((a, b) => b.id - a.id)) {
        const refunded = row.payment_id === null ? 0 : left.get(row.payment_id) ?? row.refunded;
        const taken = Math.min(refunded, row.paid);
        if (row.payment_id !== null) left.set(row.payment_id, refunded - taken);
        paid.set(row.id, row.paid - taken);
    }
    const periods = new Map<number, PaidPeriod>();
    for (const row of rows) {
        const part: PaidPart = { id: row.id, paymentId: row.payment_id, amount: row.amount, paid: paid.get(row.id) ?? 0,
                                 ms: Math.max(1, new Date(row.period_end).getTime() - new Date(row.period_start).getTime()) };
        if (row.period_payment_id === null) periods.set(row.id, [part]);
        else periods.get(row.period_payment_id)?.push(part);
    }
    return [...periods.values()];
}

/** [amount] x [part] / [whole], rounded up. */
function shareUp(amount: number, part: number, whole: number): number {
    const total = BigInt(Math.max(1, Math.round(whole)));
    return Number((BigInt(amount) * BigInt(Math.max(0, Math.min(Math.round(part), Math.round(whole)))) + total - 1n) / total);
}

/**
 * What is left at [now] of what was paid for [period], whose dates are [start, end) and whose list price is [listTotal]. Everything paid at the
 * list price: exactly unusedCredit(listTotal) (rule 3 of Proration.ts). The part that was not paid is subtracted, rounded up, so the owner
 * never gets a cent that was not paid: at most the list price, at most what was paid, and 0 when nothing was registered.
 */
export function unusedPaid(period: PaidPeriod | null | undefined, listTotal: number, start: Date, end: Date, now: Date): number {
    if (!period || period.length === 0) return 0;
    const whole = end.getTime() - start.getTime();
    const unused = Math.max(0, Math.min(end.getTime() - now.getTime(), whole));
    let credit = unusedCredit(listTotal, start, end, now);
    let paid = 0;
    period.forEach((part, index) => {
        paid += part.paid;
        const missing = part.amount - part.paid;
        if (missing > 0) credit -= shareUp(missing, unused, index === 0 ? whole : part.ms);
    });
    return Math.max(0, Math.min(credit, paid));
}

/** Money of a payment that is not used, so it is (or becomes) a credit of its owner: the payment (null: nothing was charged, a credit paid it) and how much. */
export interface CreditSource {
    paymentId: number | null;
    amount: number;
}

/** The total of [sources]. */
export function creditOf(sources: CreditSource[]): number {
    return sources.reduce((sum, source) => sum + source.amount, 0);
}

/**
 * What is left at [now] of every period of [periods] that was paid after the row [afterId] (0: all of them) and up to [upToId], payment by payment, the time that is
 * further away first. [start, end) are the dates of the last one; the ones before it are the time before, as long as each was when it was paid.
 * For the periods another plan replaces.
 */
export function unusedParts(periods: PaidPeriod[], start: Date, end: Date, now: Date, afterId: number = 0, upToId: number = Infinity): CreditSource[] {
    const parts: CreditSource[] = [];
    let from = start.getTime();
    let to = end.getTime();
    for (let index = periods.length - 1; index >= 0 && to > now.getTime(); index--) {
        const period = periods[index];
        if (period[0].id > afterId && period[0].id <= upToId) {
            const unused = to - now.getTime();
            for (const [position, part] of period.entries()) {
                const whole = position === 0 ? to - from : part.ms;
                parts.push({ paymentId: part.paymentId, amount: unusedCredit(part.paid, new Date(to - whole), new Date(to), new Date(to - Math.min(unused, whole))) });
            }
        }
        to = from;
        from = to - (periods[index - 1]?.[0].ms ?? 0);
    }
    return parts;
}

/** Which payments [credit] came from, when only a part of what was not used ([parts]) became credit: the first ones of the list (the time further away) first. */
export function sourcesOf(parts: CreditSource[], credit: number): CreditSource[] {
    let left = credit;
    return parts.map(part => {
        const amount = Math.min(part.amount, left);
        left -= amount;
        return { paymentId: part.paymentId, amount };
    }).filter(part => part.amount > 0);
}

/** The raises of seats of [period] that were too small to be charged (PLANS.MIN_PRORATED_CHARGE): the next raise of the same period charges them too. */
export function waivedOf(period: PaidPeriod | null | undefined): { ids: number[]; amount: number } {
    const parts = (period ?? []).slice(1).filter(part => part.paymentId === null && part.paid === 0 && part.amount > 0);
    return { ids: parts.map(part => part.id), amount: parts.reduce((sum, part) => sum + part.amount, 0) };
}
