import { decideChange, assertChangeAllowed } from '@TenshiJS/billing/ChangeDecision';
import { PaidTime } from '@TenshiJS/billing/PaidAhead';
import { decidePaidChange, fullyPaid, paidPeriod } from '../support/paidTime';

const DAY = 86_400_000;
const price = (id: number, amount: number, perSeat = false): any => ({ id, amount, perSeat, currency: 'usd', type: 'recurring', interval: 'month', intervalCount: 1 });
const sub = (now: Date, status = 'active', quantity: number | null = null): any => ({
    status, quantity, current_period_start: new Date(now.getTime() - 10 * DAY), current_period_end: new Date(now.getTime() + 20 * DAY),
});

describe('decideChange (B1: one decision for the quote and the change)', () => {
    const now = new Date('2026-06-15T12:00:00Z');
    it('an upgrade applies now: the unused part is a credit, the rest is charged', () => {
        const decision = decidePaidChange(sub(now), price(1, 1000), price(2, 3000), null, now, true);
        expect(decision).toEqual(expect.objectContaining({ kind: 'upgrade', when: 'now', trial: false, credit: 666, charge: 2334 }));
        expect(decision.newPeriodStart).toEqual(now);
    });
    it('a downgrade waits for the end of the period (or applies now when the setting is off)', () => {
        const waiting = decidePaidChange(sub(now), price(2, 3000), price(1, 1000), null, now, true);
        expect(waiting).toEqual(expect.objectContaining({ kind: 'downgrade', when: 'period_end', charge: 0, credit: 0 }));
        expect(waiting.effectiveAt).toEqual(new Date(now.getTime() + 20 * DAY));
        expect(decidePaidChange(sub(now), price(2, 3000), price(1, 1000), null, now, false).when).toBe('now');
    });
    it('in a trial there is no money and the dates stay', () => {
        const trial = sub(now, 'trialing');
        const decision = decidePaidChange(trial, price(1, 1000), price(2, 3000), null, now, true);
        expect(decision).toEqual(expect.objectContaining({ trial: true, credit: 0, charge: 0, leftover: 0 }));
        expect(decision.newPeriodEnd).toEqual(trial.current_period_end);
    });
    it('assertChangeAllowed explains why a change is not possible', () => {
        expect(() => assertChangeAllowed(null, null, price(2, 1), null)).toThrow(/no current subscription/);
        expect(() => assertChangeAllowed(sub(now), price(1, 1), price(1, 1), null)).toThrow(/already on that price/);
        expect(() => assertChangeAllowed(sub(now), price(1, 1), { ...price(2, 1), currency: 'eur' }, null)).toThrow(/currency/);
        expect(() => assertChangeAllowed(sub(now), { ...price(1, 1), type: 'prepaid' }, price(2, 1), null)).toThrow(/recurring/);
    });
});

describe('decideChange with seats (2.1r): the same price with another number of seats', () => {
    const now = new Date('2026-06-15T12:00:00Z');
    const team = price(21, 700, true);

    /** A subscription of [quantity] seats with [left] days of a period of [days] days left. */
    const withLeft = (quantity: number, left: number, days = 30, at = now): any => ({ status: 'active', quantity,
        current_period_start: new Date(at.getTime() - (days - left) * DAY), current_period_end: new Date(at.getTime() + left * DAY) });

    it('more seats apply now, charge only the added ones for the time left and the billing date stays (the worked example)', () => {
        // 7.00 per seat, 3 -> 5 seats, half the month left: 2 x 7.00 x 15/30 = 7.00 now; the next renewal, on the same date, is 35.00
        const current = withLeft(3, 15);
        const decision = decidePaidChange(current, team, team, 5, now, true);
        expect(decision).toEqual({ kind: 'upgrade', when: 'now', trial: false, credit: 0, charge: 700, owed: 700, leftover: 0, effectiveAt: now,
            newPeriodStart: current.current_period_start, newPeriodEnd: current.current_period_end, addedSeatsUntil: current.current_period_end });
    });

    it('the charge is the unused part of the new total minus the one of the current total, each rounded down once', () => {
        // 8 x 1.01 x 20/30 = 5.38 (5.3867) and 7 x 1.01 x 20/30 = 4.71 (4.7133): 0.67
        const cents = price(21, 101, true);
        expect(decidePaidChange(withLeft(7, 20), cents, cents, 8, now, true).charge).toBe(538 - 471);
    });

    it('raising twice in one period charges each raise for what is left then, never more than raising once', () => {
        expect(decidePaidChange(withLeft(3, 15), team, team, 5, now, true).charge).toBe(700);
        // Ten days later, 5 of 30 days left: 42.00 x 5/30 = 7.00 minus 35.00 x 5/30 = 5.83
        expect(decidePaidChange(withLeft(5, 5), team, team, 6, now, true).charge).toBe(700 - 583);
        // Two raises at the same moment cost what one does: 3 -> 4 -> 6 is 3 -> 6
        const twice = decidePaidChange(withLeft(3, 7), team, team, 4, now, true).charge + decidePaidChange(withLeft(4, 7), team, team, 6, now, true).charge;
        expect(twice).toBe(decidePaidChange(withLeft(3, 7), team, team, 6, now, true).charge);
    });

    it('after a raise, the credit of a change of plan is of the seats it has then', () => {
        // 5 seats with 5 of 30 days left: 35.00 x 5/30 = 5.83 of credit, and a new period from now
        const decision = decidePaidChange(withLeft(5, 5), team, price(30, 10_000), null, now, true);
        expect(decision).toEqual(expect.objectContaining({ kind: 'upgrade', credit: 583, charge: 10_000 - 583, newPeriodStart: now, addedSeatsUntil: null }));
    });

    it('in the last minute the charge is nothing, or a few cents no provider takes: the seats are added at once', () => {
        const minute = 1 / (24 * 60);
        expect(decidePaidChange(withLeft(3, minute), team, team, 5, now, true).charge).toBe(0);
        // 100 more seats: the last minute of 700.00 a month is one cent; under the floor nothing is charged
        expect(decidePaidChange(withLeft(3, minute), team, team, 103, now, true, null, 0).charge).toBe(1);
        const floored = decidePaidChange(withLeft(3, minute), team, team, 103, now, true, null, 50);
        expect(floored).toEqual(expect.objectContaining({ kind: 'upgrade', when: 'now', charge: 0 }));
        expect(floored.addedSeatsUntil).not.toBeNull();
        // Exactly the floor is charged, and so is any change of plan over it; under it the change of plan is free too
        expect(decidePaidChange(withLeft(3, 15), team, team, 5, now, true, null, 700).charge).toBe(700);
        expect(decidePaidChange(withLeft(3, 15), team, team, 5, now, true, null, 701).charge).toBe(0);
        expect(decidePaidChange(sub(now), price(1, 1000), price(2, 1001), null, now, true, null, 400)).toEqual(expect.objectContaining({ credit: 666, charge: 0, newPeriodStart: now }));
    });

    it('in months of 31 and 28 days the time left is measured in the real length of the period', () => {
        // January 31 to February 28: 28 days, half of it on February 14
        const february = { status: 'active', quantity: 3, current_period_start: new Date('2026-01-31T12:00:00Z'), current_period_end: new Date('2026-02-28T12:00:00Z') } as any;
        expect(decidePaidChange(february, team, team, 5, new Date('2026-02-14T12:00:00Z'), true).charge).toBe(700);
        // February 28 to March 31: 31 days, 10 left: 35.00 x 10/31 = 11.29 minus 21.00 x 10/31 = 6.77
        const march = { status: 'active', quantity: 3, current_period_start: new Date('2026-02-28T12:00:00Z'), current_period_end: new Date('2026-03-31T12:00:00Z') } as any;
        expect(decidePaidChange(march, team, team, 5, new Date('2026-03-21T12:00:00Z'), true).charge).toBe(1129 - 677);
    });

    it('a currency without decimals keeps whole units', () => {
        const yen = { ...price(21, 333, true), currency: 'jpy' };
        // 5 x ¥333 x 15/30 = ¥832 (832.5) minus 3 x ¥333 x 15/30 = ¥499 (499.5)
        expect(decidePaidChange(withLeft(3, 15), yen, yen, 5, now, true).charge).toBe(832 - 499);
    });

    describe('with the next period already paid', () => {
        // Half the period in course is left, and the next one (the dates of the subscription) is paid
        const inCourse = { price: team, quantity: 3, start: new Date(now.getTime() - 15 * DAY), end: new Date(now.getTime() + 15 * DAY) };
        const ahead: any = { status: 'active', quantity: 3, current_period_start: inCourse.end, current_period_end: new Date(now.getTime() + 45 * DAY) };
        const raise = (paid: any, paidQuantity: number | null, scheduledPaid = false) =>
            decidePaidChange(ahead, team, team, 5, now, true, { inCourse, paid, paidQuantity, scheduledPaid });

        it('charges the added seats of what is left plus the ones of the whole paid period, and no date moves', () => {
            const decision = raise(team, 3);
            expect(decision).toEqual(expect.objectContaining({ credit: 0, charge: 700 + 1400, leftover: 0, addedSeatsUntil: ahead.current_period_end }));
            expect([decision.newPeriodStart, decision.newPeriodEnd]).toEqual([ahead.current_period_start, ahead.current_period_end]);
        });

        it('a paid period of fewer seats (a downgrade) is completed; one of as many seats, or at another price, keeps what was paid', () => {
            expect(raise(team, 2, true)).toEqual(expect.objectContaining({ charge: 700 + (3500 - 1400), addedSeatsUntil: ahead.current_period_end }));
            expect(raise(team, 6)).toEqual(expect.objectContaining({ charge: 700, addedSeatsUntil: inCourse.end }));
            expect(raise(price(11, 300), null, true)).toEqual(expect.objectContaining({ charge: 700, addedSeatsUntil: inCourse.end }));
        });
    });

    it('once the period ended there is no time left to charge: a new period starts now with every seat', () => {
        const late = { status: 'past_due', quantity: 3, current_period_start: new Date(now.getTime() - 31 * DAY), current_period_end: new Date(now.getTime() - DAY) } as any;
        expect(decidePaidChange(late, team, team, 5, now, true)).toEqual(expect.objectContaining({ credit: 0, charge: 3500, newPeriodStart: now, addedSeatsUntil: null }));
    });

    it('fewer seats are a downgrade: nothing is charged and they wait for the end of the period', () => {
        const decision = decidePaidChange(sub(now, 'active', 5), team, team, 4, now, true);
        expect(decision).toEqual(expect.objectContaining({ kind: 'downgrade', when: 'period_end', credit: 0, charge: 0 }));
        expect(decision.effectiveAt).toEqual(new Date(now.getTime() + 20 * DAY));
    });

    it('from a plan of tiers to one paid per seat the totals are compared, not the amounts', () => {
        // 10.00 a month against 7.00 per person: one seat costs less, two cost more
        expect(decidePaidChange(sub(now), price(1, 1000), team, 1, now, true).kind).toBe('downgrade');
        expect(decidePaidChange(sub(now), price(1, 1000), team, 2, now, true)).toEqual(expect.objectContaining({ kind: 'upgrade', credit: 666, charge: 1400 - 666 }));
    });

    it('in a trial the seats change now and nothing is charged', () => {
        expect(decidePaidChange(sub(now, 'trialing', 3), team, team, 5, now, true)).toEqual(expect.objectContaining({ when: 'now', trial: true, credit: 0, charge: 0 }));
        expect(decidePaidChange(sub(now, 'trialing', 3), team, team, 2, now, true)).toEqual(expect.objectContaining({ when: 'now', trial: true, credit: 0, charge: 0 }));
    });

    it('the same number of seats is refused, and a per-seat price always needs its seats', () => {
        expect(() => assertChangeAllowed(sub(now, 'active', 3), team, team, 3)).toThrow(/already has that number of seats/);
        expect(() => assertChangeAllowed(sub(now, 'active', 3), team, team, null)).toThrow(/how many seats/);
        expect(() => assertChangeAllowed(sub(now, 'active', 3), team, team, 4)).not.toThrow();
    });
});

describe('decideChange gives back what was really paid (ADR 0033)', () => {
    const now = new Date('2026-06-15T12:00:00Z');
    const current = sub(now);
    const start = new Date(current.current_period_start);
    const end = new Date(current.current_period_end);
    const team = price(21, 700, true);
    const paidTime = (inCourse: PaidTime['inCourse']): PaidTime => ({ ahead: null, inCourse, next: null, upTo: 1 });

    it('20 of 30 days left of 10.00: all paid 6.66, half of it paid 3.33, a coupon of 100 %, a refund or no row 0', () => {
        const credit = (time: PaidTime) => decideChange(current, price(1, 1000), price(2, 3000), null, now, true, time).credit;
        expect(credit(fullyPaid(current, price(1, 1000)))).toBe(666);
        expect(credit(paidTime(paidPeriod(1, 1000, start, end, 500)))).toBe(332);
        expect(credit(paidTime(paidPeriod(1, 1000, start, end, 0)))).toBe(0);
        expect(credit(paidTime(null))).toBe(0);
    });

    it('a raise of seats pays the ones before it that were too small to be charged, and says what it owes when it is too small too', () => {
        const four = { ...current, quantity: 4 };
        const waived = { id: 2, paymentId: null, amount: 30, paid: 0, ms: 20 * DAY };
        const period = [...paidPeriod(1, 2100, start, end), waived];
        // One seat more for 20 of 30 days: 28.00 -> 35.00 is 4.67, and 0.30 from before
        expect(decideChange(four, team, team, 5, now, true, paidTime(period), 50)).toEqual(expect.objectContaining({ charge: 467 + 30, owed: 467 + 30 }));
        expect(decideChange(four, team, team, 5, now, true, paidTime(period), 600)).toEqual(expect.objectContaining({ charge: 0, owed: 467 + 30 }));
        // Once a payment paid it, it is not charged again
        expect(decideChange(four, team, team, 5, now, true, paidTime([period[0], { ...waived, paymentId: 9, paid: 30 }]), 50).charge).toBe(467);
    });
});
