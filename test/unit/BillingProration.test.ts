/**
 * without a database: the money of a change of plan (exact to the cent, with its edges),
 * the billing calendar (end of month, 29 February, time zones, day / week / month / year and their
 * counts), the discounts of the coupons, and the checks of the admin bodies.
 */
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { isUpgrade, settleChange, unusedCredit } from '@TenshiJS/billing/Proration';
import { addInterval, dateFromWallTime, wallTimeOf } from '@TenshiJS/billing/Periods';
import { periodEndOf, prepaidEndOf } from '@TenshiJS/billing/SubscriptionService';
import { couponApplies, couponDiscount, listOf } from '@TenshiJS/billing/CouponService';
import { billingOwnerOf, ownerOfSubscription } from '@TenshiJS/billing/BillingOwner';
import { setTenancyModeForTests } from '@TenshiJS/tenancy/Tenancy';
import { runWithTenant, withoutTenant } from '@TenshiJS/tenancy/TenantContext';
import { parsePlanBody, parsePriceBody, rowIdOf } from '@TenshiJS/builtin/billing/validations/PlanValidations';
import { parseCouponBody } from '@TenshiJS/builtin/billing/validations/CouponValidations';
import { Coupon } from '@TenshiJS/entity/Coupon';
import { Subscription } from '@TenshiJS/entity/Subscription';

const config = ConfigManager.getInstance().getConfig();
const at = (iso: string) => new Date(iso);
const price = (extra: Record<string, unknown> = {}) => ({ id: 7, planId: 2, type: 'recurring', amount: 3000, currency: 'USD', interval: 'month',
    intervalCount: 1, periodCount: null, trialDays: 0, providerPriceIds: {}, status: 'active', sortOrder: 0, ...extra }) as any;

describe('Proration of a change of plan (exact to the cent)', () => {
    const start = at('2026-11-01T00:00:00Z');
    const end = at('2026-12-01T00:00:00Z');

    it('the unused part of the period is rounded down, never more than what was paid', () => {
        // 30 days of 3000: after 10 days, 20/30 are left = 2000 exactly
        expect(unusedCredit(3000, start, end, at('2026-11-11T00:00:00Z'))).toBe(2000);
        // 1000 over 30 days after 1 day: 966.66... -> 966
        expect(unusedCredit(1000, start, end, at('2026-11-02T00:00:00Z'))).toBe(966);
        expect(unusedCredit(1000, start, end, start)).toBe(1000);
        expect(unusedCredit(1000, start, end, end)).toBe(0);
        expect(unusedCredit(1000, start, end, at('2027-01-01T00:00:00Z'))).toBe(0);
        expect(unusedCredit(1000, start, end, at('2026-10-01T00:00:00Z'))).toBe(1000);
        expect(unusedCredit(0, start, end, start)).toBe(0);
        expect(unusedCredit(1000, start, start, start)).toBe(0);
        // Amounts x milliseconds beyond the safe range of a number stay exact (BigInt)
        expect(unusedCredit(9_000_000_000_000, start, end, at('2026-11-16T00:00:00Z'))).toBe(4_500_000_000_000);
    });

    it('the charge is the new price minus the credit; a credit bigger than the price is left over', () => {
        expect(settleChange(unusedCredit(3000, start, end, at('2026-11-11T00:00:00Z')), 6000)).toEqual({ credit: 2000, charge: 4000, leftover: 0 });
        expect(settleChange(unusedCredit(1000, start, end, at('2026-11-02T00:00:00Z')), 2500)).toEqual({ credit: 966, charge: 1534, leftover: 0 });
        expect(settleChange(unusedCredit(12000, start, end, start), 3000)).toEqual({ credit: 12000, charge: 0, leftover: 9000 });
        // credit + charge = the new price whenever there is no leftover (nothing is lost nor invented)
        const result = settleChange(unusedCredit(777, start, end, at('2026-11-17T13:14:15Z')), 1999);
        expect(result.credit + result.charge).toBe(1999);
    });

    it('upgrade = more per unit of time, compared crossing the products', () => {
        const month = 30 * 86_400_000;
        const year = 365 * 86_400_000;
        expect(isUpgrade(1000, month, 2000, month)).toBe(true);
        expect(isUpgrade(2000, month, 1000, month)).toBe(false);
        expect(isUpgrade(1000, month, 1000, month)).toBe(false);
        // 100/year costs less per day than 10/month: a downgrade
        expect(isUpgrade(1000, month, 10000, year)).toBe(false);
        expect(isUpgrade(1000, month, 13000, year)).toBe(true);
    });
});

describe('The billing calendar (Periods.ts and the periods of a price)', () => {
    afterEach(() => { config.PLANS.TIMEZONE = 'UTC'; });

    it('end of month, 29 February and counts of day, week, month and year', () => {
        expect(addInterval(at('2026-01-31T10:00:00Z'), 'month').toISOString()).toBe('2026-02-28T10:00:00.000Z');
        expect(addInterval(at('2028-01-31T10:00:00Z'), 'month').toISOString()).toBe('2028-02-29T10:00:00.000Z');
        expect(addInterval(at('2028-02-29T00:00:00Z'), 'year').toISOString()).toBe('2029-02-28T00:00:00.000Z');
        expect(addInterval(at('2028-02-29T00:00:00Z'), 'year', 4).toISOString()).toBe('2032-02-29T00:00:00.000Z');
        expect(addInterval(at('2026-11-30T00:00:00Z'), 'month', 3).toISOString()).toBe('2027-02-28T00:00:00.000Z');
        expect(addInterval(at('2026-08-31T00:00:00Z'), 'month', 6).toISOString()).toBe('2027-02-28T00:00:00.000Z');
        expect(addInterval(at('2026-12-31T23:59:59Z'), 'day').toISOString()).toBe('2027-01-01T23:59:59.000Z');
        expect(addInterval(at('2026-12-28T08:00:00Z'), 'week', 2).toISOString()).toBe('2027-01-11T08:00:00.000Z');
    });

    it('in a time zone the month ends on the local calendar (and the hour is kept across a change of hour)', () => {
        // 31 January 23:00 in Costa Rica (UTC-6) is 1 February 05:00 UTC; a month later is the last day of February there
        const local = at('2026-02-01T05:00:00Z');
        expect(addInterval(local, 'month', 1, 'America/Costa_Rica').toISOString()).toBe('2026-03-01T05:00:00.000Z');
        expect(addInterval(local, 'month', 1, 'UTC').toISOString()).toBe('2026-03-01T05:00:00.000Z');
        expect(wallTimeOf(local, 'America/Costa_Rica')).toEqual(expect.objectContaining({ year: 2026, month: 0, day: 31, hour: 23 }));
        // New York changes the hour on 8 March 2026: 09:00 local stays 09:00 local
        const before = at('2026-03-07T14:00:00Z');
        expect(addInterval(before, 'day', 1, 'America/New_York').toISOString()).toBe('2026-03-08T13:00:00.000Z');
        expect(dateFromWallTime({ year: 2026, month: 0, day: 31, hour: 23, minute: 0, second: 0, ms: 0 }, 'America/Costa_Rica').toISOString())
            .toBe('2026-02-01T05:00:00.000Z');
    });

    it('a period of each kind of price: interval_count, lifetime monthly, prepaid N periods; PLANS.TIMEZONE applies', () => {
        const start = at('2026-01-31T00:00:00Z');
        expect(periodEndOf(price({ interval: 'month', intervalCount: 3 }), start).toISOString()).toBe('2026-04-30T00:00:00.000Z');
        expect(periodEndOf(price({ type: 'lifetime', interval: null }), start).toISOString()).toBe('2026-02-28T00:00:00.000Z');
        expect(periodEndOf(null, start).toISOString()).toBe('2026-02-28T00:00:00.000Z');
        expect(prepaidEndOf(price({ type: 'prepaid', periodCount: 12 }), start).toISOString()).toBe('2027-01-31T00:00:00.000Z');
        expect(prepaidEndOf(price({ type: 'prepaid', interval: 'week', intervalCount: 2, periodCount: 3 }), start).toISOString()).toBe('2026-03-14T00:00:00.000Z');
        config.PLANS.TIMEZONE = 'America/Costa_Rica';
        expect(periodEndOf(price(), at('2026-02-01T05:00:00Z')).toISOString()).toBe('2026-03-01T05:00:00.000Z');
    });
});

describe('Coupons', () => {
    const coupon = (extra: Partial<Coupon>) => Object.assign(new Coupon(), { discount_type: 'percent', percent_off: 10, amount_off: null, currency: null, ...extra });
    const plan = { code: 'pro', id: 2 } as any;

    it('a percent is rounded down to whole cents; an amount is of its currency and never more than the price', () => {
        expect(couponDiscount(coupon({ percent_off: 10 }), 999, 'USD')).toBe(99);
        expect(couponDiscount(coupon({ percent_off: 100 }), 999, 'USD')).toBe(999);
        expect(couponDiscount(coupon({ percent_off: 150 }), 999, 'USD')).toBe(999);
        expect(couponDiscount(coupon({ discount_type: 'amount', amount_off: 500, currency: 'USD' }), 700, 'USD')).toBe(500);
        expect(couponDiscount(coupon({ discount_type: 'amount', amount_off: 900, currency: 'USD' }), 700, 'USD')).toBe(700);
        expect(couponDiscount(coupon({ discount_type: 'amount', amount_off: 500, currency: 'CRC' }), 700, 'USD')).toBe(0);
    });

    it('applies to every plan and price, or only to the ones listed', () => {
        expect(couponApplies(coupon({}), plan, price())).toBe(true);
        expect(couponApplies(coupon({ applies_to_plans: '["pro"]' }), plan, price())).toBe(true);
        expect(couponApplies(coupon({ applies_to_plans: '["team"]' }), plan, price())).toBe(false);
        expect(couponApplies(coupon({ applies_to_prices: '[7]' }), plan, price())).toBe(true);
        expect(couponApplies(coupon({ applies_to_prices: '[8]' }), plan, price())).toBe(false);
        expect(listOf('{broken')).toEqual([]);
        expect(listOf('{"a":1}')).toEqual([]);
    });
});

describe('The owner of a subscription (single: the user; multi: the organization)', () => {
    afterEach(() => setTenancyModeForTests(null));

    it('single mode is the user; multi mode is the organization of the request, and fails closed without one', async () => {
        expect(billingOwnerOf('u1')).toEqual({ ownerId: 'u1', tenantId: null, userId: 'u1' });
        setTenancyModeForTests('multi');
        expect(runWithTenant('org-a', () => billingOwnerOf('u1'))).toEqual({ ownerId: 'org-a', tenantId: 'org-a', userId: 'u1' });
        expect(() => billingOwnerOf('u1')).toThrow(/organization/);
        expect(await withoutTenant('a job', async () => billingOwnerOf('u1'))).toEqual({ ownerId: 'u1', tenantId: null, userId: 'u1' });
        const subscription = Object.assign(new Subscription(), { user_id: 'u1', current_owner: null, tenant_id: 'org-b' });
        expect(ownerOfSubscription(subscription)).toEqual({ ownerId: 'org-b', tenantId: 'org-b', userId: 'u1' });
        expect(ownerOfSubscription(Object.assign(new Subscription(), { user_id: 'u2', current_owner: null, tenant_id: null })).ownerId).toBe('u2');
    });
});

describe('The bodies of the admin routes', () => {
    const fails = (work: () => unknown, message: RegExp) => expect(work).toThrow(message);

    it('plans: code, name, flags, limits, features and credits', () => {
        expect(parsePlanBody({ code: ' team ', name: ' Team ', is_public: false, sort_order: 2, limits: { seats: 5 }, features: ['a', 'a'], credits: { ai: 10 } }, true))
            .toEqual(expect.objectContaining({ code: 'team', name: 'Team', isPublic: false, sortOrder: 2, limits: { seats: 5 }, features: ['a'], credits: { ai: 10 } }));
        fails(() => parsePlanBody({ name: 'x' }, true), /code is required/);
        fails(() => parsePlanBody({ code: 'x', name: '' }, true), /name is required/);
        fails(() => parsePlanBody({ code: 'x' }, false), /never changes/);
        fails(() => parsePlanBody({ description: 5 }, false), /description/);
        fails(() => parsePlanBody({ is_public: 'yes' }, false), /is_public/);
        fails(() => parsePlanBody({ sort_order: 1.5 }, false), /sort_order/);
        fails(() => parsePlanBody({ limits: [] }, false), /limits must be an object/);
        fails(() => parsePlanBody({ limits: { 'bad key': 1 } }, false), /letters, digits/);
        fails(() => parsePlanBody({ limits: { a: -1 } }, false), /whole number/);
        fails(() => parsePlanBody({ limits: { a: null } }, false), /whole number/);
        fails(() => parsePlanBody({ features: ['ok', 'not ok'] }, false), /features/);
        const cleared = parsePlanBody({ description: null, features: null }, false);
        expect(cleared.description).toBeNull();
        expect(cleared.features).toBeUndefined();
    });

    it('prices: the kinds, whole minor units, intervals, prepaid periods and provider ids', () => {
        expect(parsePriceBody({ plan_id: 2, amount: 700, currency: 'usd', interval: 'month', interval_count: 3, trial_days: 7, provider_price_ids: { stripe: 'price_1', paypal: '' } }, true))
            .toEqual(expect.objectContaining({ planId: 2, type: 'recurring', amount: 700, currency: 'USD', interval: 'month', intervalCount: 3, trialDays: 7,
                                               providerPriceIds: { STRIPE: 'price_1' } }));
        expect(parsePriceBody({ type: 'lifetime', amount: 9900, currency: 'USD', interval: 'month' }, false)).toEqual(expect.objectContaining({ interval: null, intervalCount: 1 }));
        // One currency for the whole project (PAYMENTS.CURRENCY, USD in the test file): left out it is that one, another one is refused
        expect(parsePriceBody({ type: 'prepaid', amount: 9900, interval: 'month', period_count: 6 }, false)).toEqual(expect.objectContaining({ periodCount: 6, currency: 'USD' }));
        expect(() => parsePriceBody({ amount: 9900, currency: 'crc', interval: 'month' }, false))
            .toThrow(expect.objectContaining({ code: 'invalid', fieldErrors: [{ field: 'currency', code: 'invalid', params: { currency: 'USD' } }] }));
        fails(() => parsePriceBody({ type: 'weekly', amount: 1, currency: 'USD' }, false), /type must be/);
        fails(() => parsePriceBody({ amount: 6.99, currency: 'USD', interval: 'month' }, false), /never a decimal/);
        fails(() => parsePriceBody({ amount: 0, currency: 'USD', interval: 'month' }, false), /positive/);
        fails(() => parsePriceBody({ amount: 1, currency: 'dollars', interval: 'month' }, false), /currency must be USD/);
        fails(() => parsePriceBody({ amount: 1, currency: 'USD', interval: 'fortnight' }, false), /interval must be/);
        fails(() => parsePriceBody({ type: 'prepaid', amount: 1, currency: 'USD', interval: 'month' }, false), /period_count is required/);
        fails(() => parsePriceBody({ amount: 1, currency: 'USD', interval: 'month', provider_price_ids: ['x'] }, false), /provider_price_ids/);
        fails(() => parsePriceBody({ amount: 1, currency: 'USD', interval: 'month' }, true), /plan_id is required/);
        expect(rowIdOf({ query: { id: '12' } } as any)).toBe(12);
        fails(() => rowIdOf({ query: { id: '0' } } as any), /Send the id/);
    });

    it('coupons: percent or amount, the durations, the limits and the targets; what it takes off never changes', () => {
        expect(parseCouponBody({ code: 'welcome-10', name: 'Welcome', discount_type: 'percent', percent_off: 10, duration: 'repeating', duration_periods: 3,
                                 max_redemptions: 3, max_per_owner: 1, expires_at: '2030-01-01T00:00:00Z', applies_to_plans: ['pro'], applies_to_prices: [7] }, true))
            .toEqual(expect.objectContaining({ code: 'WELCOME-10', percent_off: 10, amount_off: null, duration: 'repeating', duration_periods: 3,
                                               max_redemptions: 3, applies_to_plans: '["pro"]', applies_to_prices: '[7]' }));
        expect(parseCouponBody({ code: 'FIVE', name: 'Five', discount_type: 'amount', amount_off: 500, currency: 'usd' }, true))
            .toEqual(expect.objectContaining({ amount_off: 500, currency: 'USD', duration: 'once', duration_periods: null }));
        expect(parseCouponBody({ name: 'New name', applies_to_plans: [], expires_at: null }, false)).toEqual({ name: 'New name', max_redemptions: undefined,
            applies_to_plans: null, expires_at: null });
        fails(() => parseCouponBody({ code: 'x', name: 'n', discount_type: 'percent', percent_off: 10 }, true), /code is required/);
        fails(() => parseCouponBody({ code: 'OK1', name: 'n', discount_type: 'gift' }, true), /discount_type/);
        fails(() => parseCouponBody({ code: 'OK1', name: 'n', discount_type: 'percent' }, true), /percent_off is required/);
        fails(() => parseCouponBody({ code: 'OK1', name: 'n', discount_type: 'amount', amount_off: 1.5 }, true), /amount_off/);
        expect(parseCouponBody({ code: 'OK1', name: 'n', discount_type: 'amount', amount_off: 5 }, true)).toEqual(expect.objectContaining({ amount_off: 5, currency: 'USD' }));
        expect(() => parseCouponBody({ code: 'OK1', name: 'n', discount_type: 'amount', amount_off: 5, currency: 'EUR' }, true))
            .toThrow(expect.objectContaining({ fieldErrors: [{ field: 'currency', code: 'invalid', params: { currency: 'USD' } }] }));
        fails(() => parseCouponBody({ code: 'OK1', name: 'n', discount_type: 'percent', percent_off: 5, duration: 'weekly' }, true), /duration must be/);
        fails(() => parseCouponBody({ code: 'OK1', name: 'n', discount_type: 'percent', percent_off: 5, duration: 'repeating' }, true), /duration_periods/);
        fails(() => parseCouponBody({ percent_off: 20 }, false), /is set when the coupon is created/);
        // A new coupon that already ended is refused; an edit may still end one now
        fails(() => parseCouponBody({ code: 'OLD1', name: 'Old', discount_type: 'percent', percent_off: 5, expires_at: '2020-01-01T00:00:00Z' }, true), /expires_at must be in the future/);
        expect(parseCouponBody({ expires_at: '2020-01-01T00:00:00Z' }, false).expires_at).toEqual(new Date('2020-01-01T00:00:00Z'));
        fails(() => parseCouponBody({ name: '' }, false), /name is required/);
        fails(() => parseCouponBody({ expires_at: 'soon' }, false), /expires_at/);
        fails(() => parseCouponBody({ applies_to_plans: ['Bad Code'] }, false), /applies_to_plans/);
        fails(() => parseCouponBody({ applies_to_prices: [0] }, false), /applies_to_prices/);
        fails(() => parseCouponBody({ max_redemptions: 0 }, false), /max_redemptions/);
    });
});
