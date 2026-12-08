import { CANCEL_REASONS, SYSTEM_CANCEL_REASONS } from '@TenshiJS/events/TenshiEvents';
import {
    CHURN_REASON_KEYS, METRICS_DEFAULT_RANGE_DAYS, METRICS_MAX_RANGE_DAYS, METRICS_SERIES_MONTHS, metricsRangeOf, monthKey, monthlyEquivalent, rateOf, roundedByCurrency, seriesMonths,
} from '@TenshiJS/billing/BusinessMetrics';

/*
    The rules of the business metrics that need no database: the normalization of a price to a month, the rates, the range of a request,
    the months of the series and the rounding by currency.
*/

describe('monthlyEquivalent: a price per month', () => {
    it('a month stays, a year is divided by 12, and the interval count divides it again', () => {
        expect(monthlyEquivalent(1200, 'month', 1)).toBe(1200);
        expect(monthlyEquivalent(1200, 'month', 3)).toBe(400);
        expect(monthlyEquivalent(12000, 'year', 1)).toBe(1000);
        expect(monthlyEquivalent(24000, 'year', 2)).toBe(1000);
        expect(monthlyEquivalent(700, 'month', 6)).toBeCloseTo(116.6667, 3);
    });

    it('a week is 52/12 of a month and a day 365/12 (a year has 52 weeks and 365 days)', () => {
        expect(monthlyEquivalent(1200, 'week', 1)).toBe(5200);
        expect(monthlyEquivalent(1200, 'week', 2)).toBe(2600);
        expect(monthlyEquivalent(1200, 'day', 1)).toBe(36500);
        expect(monthlyEquivalent(1200, 'day', 5)).toBe(7300);
    });

    it('no interval (lifetime) is not recurring: 0; a count that is 0 or broken counts as 1; a free price is 0', () => {
        expect(monthlyEquivalent(5000, null, 1)).toBe(0);
        expect(monthlyEquivalent(900, 'month', 0)).toBe(900);
        expect(monthlyEquivalent(900, 'month', Number.NaN)).toBe(900);
        expect(monthlyEquivalent(0, 'year', 1)).toBe(0);
    });
});

describe('rates', () => {
    it('are a part of a whole with 4 decimals, and null (not 0 %) when the whole is 0', () => {
        expect(rateOf(1, 3)).toBe(0.3333);
        expect(rateOf(2, 3)).toBe(0.6667);
        expect(rateOf(3, 3)).toBe(1);
        expect(rateOf(0, 5)).toBe(0);
        expect(rateOf(4, 0)).toBeNull();
        expect(rateOf(0, 0)).toBeNull();
    });
});

describe('the range of the request', () => {
    const now = new Date('2026-12-07T15:30:00.000Z');

    it('without from and to it is the last 30 days up to now', () => {
        expect(metricsRangeOf(null, null, now)).toEqual({ from: new Date(now.getTime() - METRICS_DEFAULT_RANGE_DAYS * 86_400_000), to: now });
    });

    it('a date alone is the whole day in UTC: to=2026-12-31 includes the 31st (the end is the start of the next day)', () => {
        expect(metricsRangeOf('2026-12-01', '2026-12-31', now)).toEqual({ from: new Date('2026-12-01T00:00:00.000Z'), to: new Date('2027-01-01T00:00:00.000Z') });
        // A moment is used as it is
        expect(metricsRangeOf('2026-12-01T10:00:00.000Z', '2026-12-02T10:00:00.000Z', now)).toEqual({ from: new Date('2026-12-01T10:00:00.000Z'), to: new Date('2026-12-02T10:00:00.000Z') });
    });

    it('only from: it goes up to now; only to: it starts 30 days before it', () => {
        expect(metricsRangeOf('2026-12-01', null, now)).toEqual({ from: new Date('2026-12-01T00:00:00.000Z'), to: now });
        expect(metricsRangeOf(null, '2026-12-31', now)).toEqual({ from: new Date('2026-12-02T00:00:00.000Z'), to: new Date('2027-01-01T00:00:00.000Z') });
    });

    it('names the field that is wrong: a text that is not a date, from after to, or more than 366 days', () => {
        expect(metricsRangeOf('yesterday', null, now)).toEqual(expect.objectContaining({ invalid: 'from' }));
        expect(metricsRangeOf(null, 'tomorrow', now)).toEqual(expect.objectContaining({ invalid: 'to' }));
        expect(metricsRangeOf('2026-12-31', '2026-12-01', now)).toEqual(expect.objectContaining({ invalid: 'from' }));
        expect(metricsRangeOf('2026-12-07T15:30:00.000Z', null, now)).toEqual(expect.objectContaining({ invalid: 'from' }));
        expect(metricsRangeOf('2024-01-01', '2026-01-01', now)).toEqual(expect.objectContaining({ invalid: 'from', why: expect.stringContaining(String(METRICS_MAX_RANGE_DAYS)) }));
        // The longest range is accepted
        expect('invalid' in metricsRangeOf(new Date(now.getTime() - METRICS_MAX_RANGE_DAYS * 86_400_000).toISOString(), now.toISOString(), now)).toBe(false);
    });
});

describe('the months of the series', () => {
    it('are the 12 calendar months that end with the current one, oldest first, and start at the first moment of the oldest', () => {
        const now = new Date(2026, 11, 7, 15, 30);
        const { keys, start } = seriesMonths(now);
        expect(keys).toHaveLength(METRICS_SERIES_MONTHS);
        expect(keys[0]).toBe('2026-01');
        expect(keys[11]).toBe('2026-12');
        expect(start).toEqual(new Date(2026, 0, 1));
    });

    it('cross the year', () => {
        const { keys, start } = seriesMonths(new Date(2027, 1, 15));
        expect(keys[0]).toBe('2026-03');
        expect(keys[10]).toBe('2027-01');
        expect(keys[11]).toBe('2027-02');
        expect(start).toEqual(new Date(2026, 2, 1));
        expect(monthKey(new Date(2026, 8, 30))).toBe('2026-09');
    });
});

describe('the rounding by currency', () => {
    it('rounds once per currency and plan, and the total of a currency is the sum of what its plans show', () => {
        const parts = new Map([['USD', new Map([['pro', 100.4], ['business', 200.4], ['team', 0.4]])], ['CRC', new Map([['pro', 450000.5]])]]);
        const { total, byPlan } = roundedByCurrency(parts);
        expect(total).toEqual({ CRC: 450001, USD: 300 });
        expect(byPlan.get('pro')).toEqual({ USD: 100, CRC: 450001 });
        expect(byPlan.get('business')).toEqual({ USD: 200 });
        expect(byPlan.get('team')).toEqual({ USD: 0 });
    });

    it('never adds the amounts of two currencies', () => {
        const { total } = roundedByCurrency(new Map([['USD', new Map([['pro', 1000]])], ['EUR', new Map([['pro', 1000]])]]));
        expect(total).toEqual({ EUR: 1000, USD: 1000 });
        expect(roundedByCurrency(new Map()).total).toEqual({});
    });
});

describe('the reasons of a cancel', () => {
    it('churned_by_reason shows the reasons of the owner, the ones of the platform, and the ones that expired or have none', () => {
        // plan_replaced is not a key: a subscription replaced by another plan is not churn
        expect([...CHURN_REASON_KEYS]).toEqual([...CANCEL_REASONS, ...SYSTEM_CANCEL_REASONS.filter(reason => reason !== 'plan_replaced'), 'unknown', 'expired_unpaid', 'expired']);
        expect(CHURN_REASON_KEYS as readonly string[]).not.toContain('plan_replaced');
        expect(new Set(CHURN_REASON_KEYS).size).toBe(CHURN_REASON_KEYS.length);
        // What the owner sends and what the platform writes never share a name
        for (const reason of SYSTEM_CANCEL_REASONS) expect(CANCEL_REASONS as readonly string[]).not.toContain(reason);
    });
});
