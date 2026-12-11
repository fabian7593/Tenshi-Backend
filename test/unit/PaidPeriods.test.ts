/**
 * Without a database: what was really paid for each period of a subscription and what is left of it (ADR 0033, tenshi/billing/PaidPeriods.ts).
 */
import { PaidRow, creditOf, paidPeriodsOf, sourcesOf, unusedPaid, unusedParts, waivedOf } from '@TenshiJS/billing/PaidPeriods';

const DAY = 86_400_000;
const start = new Date('2026-06-01T00:00:00Z');
const end = new Date(start.getTime() + 30 * DAY);
const half = new Date(start.getTime() + 15 * DAY);

const row = (id: number, amount: number, paid: number, extra: Partial<PaidRow> = {}): PaidRow => ({
    id, period_payment_id: null, payment_id: id, amount, paid, period_start: start, period_end: end, refunded: 0, ...extra,
});
/** What is left at the middle of one period of [rows], whose list price is [list] */
const left = (list: number, ...rows: PaidRow[]) => unusedPaid(paidPeriodsOf(rows)[0], list, start, end, half);

describe('what is left of what was paid', () => {
    it('is the unused part of what came in: the list price, a coupon, a refund in part, all of it, nothing registered', () => {
        expect(left(2800, row(1, 2800, 2800))).toBe(1400);
        expect(left(2800, row(1, 2800, 1400))).toBe(700);
        expect(left(2800, row(1, 2800, 2800, { refunded: 1400 }))).toBe(700);
        expect(left(2800, row(1, 2800, 2800, { refunded: 2800 }))).toBe(0);
        expect(left(2800, row(1, 2800, 0, { payment_id: null }))).toBe(0);
        expect(unusedPaid(null, 2800, start, end, half)).toBe(0);
        expect(unusedPaid([], 2800, start, end, half)).toBe(0);
    });

    it('seats added in the middle count for what was paid for them, and a refund of their payment takes only them', () => {
        const seats = { period_payment_id: 1, period_start: half };
        // 2 seats (14.00), and 2 more at the middle (7.00): 7.00 + 7.00 are left
        expect(left(2800, row(1, 1400, 1400), row(2, 700, 700, seats))).toBe(1400);
        expect(left(2800, row(1, 1400, 1400), row(2, 700, 700, { ...seats, refunded: 700 }))).toBe(700);
        // A raise that was too small to be charged was not paid
        expect(left(2800, row(1, 1400, 1400), row(2, 40, 0, { ...seats, payment_id: null }))).toBe(1360);
    });

    it('is never more than the list price nor than what was paid, and never less than 0; a cent is never invented', () => {
        expect(left(1000, row(1, 1000, 3000))).toBe(500);
        expect(left(9000, row(1, 1000, 100))).toBe(100);
        for (const paid of [1, 333, 500, 999]) {
            const credit = left(1000, row(1, 1000, paid));
            expect(credit).toBeLessThanOrEqual(Math.floor(paid / 2));
            expect(credit).toBeGreaterThanOrEqual(Math.floor(paid / 2) - 1);
        }
    });

    it('a payment that paid two rows and was refunded in part gives back the time that is further away first', () => {
        const [inCourse, next] = paidPeriodsOf([
            row(1, 1400, 1400), row(2, 1400, 1400, { payment_id: 2, period_start: end, period_end: new Date(end.getTime() + 30 * DAY) }),
            row(3, 700, 700, { period_payment_id: 1, payment_id: 9, period_start: half, refunded: 1000 }), row(4, 1400, 1400, { period_payment_id: 2, payment_id: 9, refunded: 1000 }),
        ]);
        expect(inCourse.map(part => part.paid)).toEqual([1400, 700]);
        expect(next.map(part => part.paid)).toEqual([1400, 400]);
    });
});

describe('what another plan replaces', () => {
    it('adds up every period that was paid and has time left, and skips the ones already counted', () => {
        const after = new Date(end.getTime() + 30 * DAY);
        const periods = paidPeriodsOf([row(1, 1400, 1400), row(2, 1400, 1400, { period_start: end, period_end: after })]);
        const left = (...args: Parameters<typeof unusedParts>) => creditOf(unusedParts(...args));
        // Half of the one in course, and all of the next one
        expect(left(periods, end, after, half)).toBe(700 + 1400);
        // A change asked when only the first one was there counted it in its credit
        expect(left(periods, end, after, half, 1)).toBe(1400);
        expect(left(periods, end, after, half, 2)).toBe(0);
        expect(left([], start, end, half)).toBe(0);
        expect(left(periods, start, end, after)).toBe(0);
    });
});

describe('the payments a credit came from', () => {
    const after = new Date(end.getTime() + 30 * DAY);
    const periods = paidPeriodsOf([row(1, 1400, 1400), row(2, 700, 700, { period_payment_id: 1, payment_id: 5, period_start: half }), row(3, 1400, 1400, { payment_id: 6, period_start: end, period_end: after })]);

    it('says what is left of each payment, the time that is further away first', () => {
        const first = periods[0][0].paymentId;
        expect(unusedParts(periods, end, after, half)).toEqual([{ paymentId: 6, amount: 1400 }, { paymentId: first, amount: 700 }, { paymentId: 5, amount: 700 }]);
    });

    it('when only a part became credit, it is the time that is further away', () => {
        const parts = [{ paymentId: 6, amount: 1400 }, { paymentId: null, amount: 700 }, { paymentId: 5, amount: 700 }];
        expect(sourcesOf(parts, 2000)).toEqual([{ paymentId: 6, amount: 1400 }, { paymentId: null, amount: 600 }]);
        expect(sourcesOf(parts, 9999)).toEqual(parts);
        expect(sourcesOf(parts, 0)).toEqual([]);
    });
});

describe('the raises that were too small to be charged', () => {
    it('are the parts nobody paid after the first one', () => {
        const seats = { period_payment_id: 1, payment_id: null, period_start: half };
        const [period] = paidPeriodsOf([row(1, 1400, 1400), row(2, 30, 0, seats), row(3, 40, 0, seats), row(4, 70, 70, { ...seats, payment_id: 8 })]);
        expect(waivedOf(period)).toEqual({ ids: [2, 3], amount: 70 });
        expect(waivedOf(paidPeriodsOf([row(1, 1400, 0, { payment_id: null })])[0])).toEqual({ ids: [], amount: 0 });
        expect(waivedOf(null)).toEqual({ ids: [], amount: 0 });
    });
});
