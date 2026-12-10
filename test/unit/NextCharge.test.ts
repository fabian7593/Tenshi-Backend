/**
 * Without a database: the next charge of a subscription (one calculation for the notice to pay, the renewal Tenshi charges and POST
 * /me/subscription/renew), and the money of a change of plan "now" when the next period was already paid.
 */
import { nextChargeOf } from '@TenshiJS/billing/NextCharge';
import { decideChange } from '@TenshiJS/billing/ChangeDecision';
import { paidAheadOf, scheduledChangePaid } from '@TenshiJS/billing/PaidAhead';
import { prorate, prorateWithPaidPeriod, unusedCredit } from '@TenshiJS/billing/Proration';
import { getPlan, getPrice, planCatalog } from '@TenshiJS/billing/Plans';

jest.mock('@TenshiJS/billing/Plans', () => ({
    ...jest.requireActual('@TenshiJS/billing/Plans'),
    planCatalog: jest.fn(), getPlan: jest.fn(), getPrice: jest.fn(),
}));

const at = (iso: string) => new Date(iso);
const DAY = 86_400_000;
const price = (id: number, planId: number, amount: number, extra: Record<string, unknown> = {}) => ({
    id, planId, type: 'recurring', amount, currency: 'USD', interval: 'month', intervalCount: 1, periodCount: null, trialDays: 0,
    providerPriceIds: {}, status: 'active', sortOrder: 0, ...extra,
}) as any;
const pro = { id: 1, code: 'pro', name: 'Pro', status: 'active', isPublic: true, prices: [] as any[] };
const basic = { id: 2, code: 'basic', name: 'Basic', status: 'active', isPublic: true, prices: [] as any[] };
const proMonth = price(10, 1, 2000);
const basicMonth = price(20, 2, 1000);
const basicYear = price(21, 2, 9000, { interval: 'year' });
const team = { id: 3, code: 'team', name: 'Team', status: 'active', isPublic: true, prices: [] as any[] };
const teamMonth = price(40, 3, 700, { perSeat: true });
pro.prices = [proMonth];
basic.prices = [basicMonth, basicYear];
team.prices = [teamMonth];
const prices = new Map<number, any>([[10, proMonth], [20, basicMonth], [21, basicYear], [40, teamMonth]]);
const plans = new Map<string, any>([['pro', pro], ['basic', basic], ['team', team]]);

beforeEach(() => {
    (planCatalog as jest.Mock).mockResolvedValue({ byId: new Map([[1, pro], [2, basic], [3, team]]), byCode: plans, pricesById: prices });
    (getPlan as jest.Mock).mockImplementation(async (code: string) => plans.get(code) ?? null);
    (getPrice as jest.Mock).mockImplementation(async (id: number | null) => (id === null || id === undefined ? null : prices.get(Number(id)) ?? null));
});

const subscription = (extra: Record<string, unknown> = {}) => ({
    id: 5, user_id: 'u1', current_owner: 'u1', tenant_id: null, plan_code: 'pro', price_id: 10, scheduled_price_id: null, credit_balance: 0,
    status: 'active', current_period_start: at('2026-11-01T00:00:00Z'), current_period_end: at('2026-12-01T00:00:00Z'), ...extra,
}) as any;
const coupons = (discount: number | null) => ({ discountFor: jest.fn(async () => (discount === null ? null : { redemptionId: 77, discount })) });

describe('nextChargeOf: what the next period costs the owner', () => {
    it('without coupon nor credit it is the price of the subscription', async () => {
        const next = await nextChargeOf(subscription(), coupons(null));
        expect(next).toEqual(expect.objectContaining({ planCode: 'pro', amount: 2000, discount: 0, credit: 0, total: 2000, currency: 'USD', redemptionId: null }));
        expect(next?.price.id).toBe(10);
    });

    it('takes the coupon and then the credit off, and keeps the redemption of the coupon', async () => {
        const next = await nextChargeOf(subscription({ credit_balance: 500 }), coupons(200));
        expect(next).toEqual(expect.objectContaining({ amount: 2000, discount: 200, credit: 500, total: 1300, redemptionId: 77 }));
    });

    it('2.1r, a subscription its provider renews is charged at the full price of the provider: no coupon nor credit is promised', async () => {
        const stub = coupons(200);
        const next = await nextChargeOf(subscription({ provider: 'stripe', provider_subscription_id: 'sub_1', credit_balance: 500 }), stub);
        expect(next).toEqual(expect.objectContaining({ amount: 2000, discount: 0, credit: 0, total: 2000, redemptionId: null }));
        expect(stub.discountFor).not.toHaveBeenCalled();
        // Canceled at the end of the period, the provider charges nothing more: what is paid by hand has its discount
        const ending = await nextChargeOf(subscription({ provider: 'stripe', provider_subscription_id: 'sub_1', cancel_at_period_end: true, credit_balance: 500 }), coupons(200));
        expect(ending).toEqual(expect.objectContaining({ discount: 200, credit: 500, total: 1300 }));
    });

    it('a downgrade that waits is the price of the next period, with its plan and the coupon of that plan', async () => {
        const stub = coupons(100);
        const next = await nextChargeOf(subscription({ scheduled_price_id: 20 }), stub);
        expect(next).toEqual(expect.objectContaining({ planCode: 'basic', amount: 1000, discount: 100, total: 900 }));
        expect(next?.price.id).toBe(20);
        expect(stub.discountFor).toHaveBeenCalledWith('u1', basic, basicMonth, null);
    });

    it('2.1r, a price per seat: the amount is amount x seats, the coupon is asked over that total, and fewer seats that wait are the ones of the next period', async () => {
        const stub = coupons(350);
        const next = await nextChargeOf(subscription({ plan_code: 'team', price_id: 40, quantity: 5 }), stub);
        expect(next).toEqual(expect.objectContaining({ planCode: 'team', quantity: 5, amount: 3500, discount: 350, total: 3150 }));
        expect(stub.discountFor).toHaveBeenCalledWith('u1', team, teamMonth, 5);

        const waiting = await nextChargeOf(subscription({ plan_code: 'team', price_id: 40, quantity: 5, scheduled_price_id: 40, scheduled_quantity: 4 }), coupons(null));
        expect(waiting).toEqual(expect.objectContaining({ quantity: 4, amount: 2800, total: 2800 }));

        // A downgrade to a plan of tiers leaves the seats behind
        const tiers = await nextChargeOf(subscription({ plan_code: 'team', price_id: 40, quantity: 5, scheduled_price_id: 20, scheduled_quantity: null }), coupons(null));
        expect(tiers).toEqual(expect.objectContaining({ planCode: 'basic', quantity: null, amount: 1000 }));
    });

    it('a downgrade to the same plan with another interval is the price of the new interval', async () => {
        const next = await nextChargeOf(subscription({ plan_code: 'basic', price_id: 20, scheduled_price_id: 21 }), coupons(null));
        expect(next).toEqual(expect.objectContaining({ planCode: 'basic', amount: 9000, total: 9000 }));
        expect(next?.price.interval).toBe('year');
    });

    it('a coupon of 100 % leaves nothing to charge, and the credit is not used for what the coupon already covers', async () => {
        const next = await nextChargeOf(subscription({ credit_balance: 700 }), coupons(2000));
        expect(next).toEqual(expect.objectContaining({ amount: 2000, discount: 2000, credit: 0, total: 0 }));
    });

    it('a credit that covers everything leaves nothing to charge, and uses only what the price needs', async () => {
        const next = await nextChargeOf(subscription({ credit_balance: 5000 }), coupons(null));
        expect(next).toEqual(expect.objectContaining({ amount: 2000, discount: 0, credit: 2000, total: 0 }));
    });

    it('a credit that is just short charges the difference; the numbers can be strings (decimal columns)', async () => {
        const next = await nextChargeOf(subscription({ credit_balance: '1999' }), coupons(null));
        expect(next).toEqual(expect.objectContaining({ credit: 1999, total: 1 }));
    });

    it('a scheduled price that is gone falls back to the price the subscription is on; no price at all is the price to sell of the plan', async () => {
        expect((await nextChargeOf(subscription({ scheduled_price_id: 999 }), coupons(null)))?.price.id).toBe(10);
        expect((await nextChargeOf(subscription({ price_id: null }), coupons(null)))?.price.id).toBe(10);
        expect(await nextChargeOf(subscription({ plan_code: 'gone', price_id: null }), coupons(null))).toBeNull();
    });
});

describe('the credit of a change of plan when the next period is already paid', () => {
    const start = at('2026-11-01T00:00:00Z');
    const end = at('2026-12-01T00:00:00Z');

    it('is what is left of the period in course plus the whole paid period', () => {
        const now = at('2026-11-11T00:00:00Z');
        // 20 of 30 days left of 2000 = 1333 (rounded down), plus the paid 2000
        expect(prorateWithPaidPeriod(2000, start, end, now, 2000, 5000)).toEqual({ credit: 1333 + 2000, charge: 5000 - 3333, leftover: 0 });
        // The same without the paid period is the usual proration
        expect(prorate(2000, start, end, now, 5000).credit).toBe(1333);
    });

    it('at the edges of the period in course: its first instant gives everything back, its last millisecond only the paid period', () => {
        expect(prorateWithPaidPeriod(2000, start, end, start, 2000, 5000).credit).toBe(4000);
        expect(prorateWithPaidPeriod(2000, start, end, new Date(end.getTime() - 1), 2000, 5000).credit).toBe(2000);
        expect(unusedCredit(2000, start, end, new Date(end.getTime() - 1))).toBe(0);
    });

    it('a credit bigger than the new price leaves the rest, a paid period at a lower price counts at its price', () => {
        const now = at('2026-11-16T00:00:00Z');
        const result = prorateWithPaidPeriod(2000, start, end, now, 1000, 1500);
        expect(result.credit).toBe(unusedCredit(2000, start, end, now) + 1000);
        expect(result.charge).toBe(0);
        expect(result.leftover).toBe(result.credit - 1500);
        expect(prorateWithPaidPeriod(2000, start, end, now, 1000, 1500).charge + result.leftover).toBe(result.credit - 1500);
    });

    it('decideChange uses it: an upgrade now with the next period paid credits both', () => {
        const now = at('2026-11-20T12:00:00Z');
        const current = subscription({ current_period_start: end, current_period_end: at('2026-12-31T00:00:00Z') });
        const target = price(30, 4, 5000);
        const paidAhead = { inCourse: { price: proMonth, quantity: null, start, end }, paid: proMonth, paidQuantity: null, scheduledPaid: false };
        const decision = decideChange(current, proMonth, target, null, now, true, paidAhead);
        const credit = unusedCredit(2000, start, end, now) + 2000;
        expect(decision).toEqual(expect.objectContaining({ kind: 'upgrade', when: 'now', credit, charge: 5000 - credit, leftover: 0 }));
        expect(decision.newPeriodStart).toEqual(now);
        // Without it the credit would be the unused part of the paid period that has not started: the owner loses what it paid
        expect(decideChange(current, proMonth, target, null, now, true).credit).toBeLessThan(credit);
    });

    it('2.1r: with seats both credits are of the total each period was paid for', () => {
        const now = at('2026-11-20T12:00:00Z');
        const current = subscription({ quantity: 4, current_period_start: end, current_period_end: at('2026-12-31T00:00:00Z') });
        const paidAhead = { inCourse: { price: teamMonth, quantity: 3, start, end }, paid: teamMonth, paidQuantity: 4, scheduledPaid: false };
        const credit = unusedCredit(2100, start, end, now) + 2800;
        // To another plan; more seats on the same price keep the dates and have no credit (ChangeDecision.test.ts)
        expect(decideChange(current, teamMonth, price(30, 4, 6300), null, now, true, paidAhead)).toEqual(expect.objectContaining({ kind: 'upgrade', credit, charge: 6300 - credit }));
    });

    it('a downgrade with the next period paid and nothing waiting still waits for the end (of the paid period)', () => {
        const now = at('2026-11-20T12:00:00Z');
        const current = subscription({ current_period_start: end, current_period_end: at('2026-12-31T00:00:00Z') });
        const paidAhead = { inCourse: { price: proMonth, quantity: null, start, end }, paid: proMonth, paidQuantity: null, scheduledPaid: false };
        const decision = decideChange(current, proMonth, basicMonth, null, now, true, paidAhead);
        expect(decision).toEqual(expect.objectContaining({ kind: 'downgrade', when: 'period_end', credit: 0, charge: 0 }));
        expect(decision.effectiveAt).toEqual(at('2026-12-31T00:00:00Z'));
    });
});

describe('paidAheadOf: whether the next period is paid, and whether it can be known exactly', () => {
    const now = at('2026-11-20T12:00:00Z');
    const inCourse = { price_id: 10, period_start: at('2026-11-01T00:00:00Z'), period_end: at('2026-12-01T00:00:00Z') };
    const repository = (period: unknown, change: unknown = null) => ({ periodInCourse: jest.fn(async () => period), scheduledChangeOf: jest.fn(async () => change) }) as any;
    const paid = (extra: Record<string, unknown> = {}) => subscription({ current_period_start: at('2026-12-01T00:00:00Z'), current_period_end: at('2026-12-31T00:00:00Z'), ...extra });

    it('is null while the window of the subscription has started, or it is a trial', async () => {
        expect(await paidAheadOf(subscription(), now, repository(inCourse))).toBeNull();
        expect(await paidAheadOf(paid({ status: 'trialing' }), now, repository(inCourse))).toBeNull();
        // Exactly at the start: it began
        expect(await paidAheadOf(paid(), at('2026-12-01T00:00:00Z'), repository(inCourse))).toBeNull();
    });

    it('answers the period in course and the paid price', async () => {
        const answer = await paidAheadOf(paid(), now, repository(inCourse));
        expect(answer?.paid.id).toBe(10);
        expect(answer?.scheduledPaid).toBe(false);
        expect(answer?.inCourse.price.id).toBe(10);
        expect(answer?.inCourse.end).toEqual(at('2026-12-01T00:00:00Z'));
    });

    it('a downgrade whose period was paid says so, and the paid price is the lower one', async () => {
        const change = { effective_at: at('2026-12-01T00:00:00Z') };
        const sub = paid({ scheduled_price_id: 20 });
        expect(scheduledChangePaid(sub, change as any)).toBe(true);
        const answer = await paidAheadOf(sub, now, repository(inCourse, change));
        expect(answer?.scheduledPaid).toBe(true);
        expect(answer?.paid.id).toBe(20);
    });

    it('a downgrade scheduled AFTER paying waits for the new end: it is not the paid period', () => {
        const change = { effective_at: at('2026-12-31T00:00:00Z') };
        expect(scheduledChangePaid(paid({ scheduled_price_id: 20 }), change as any)).toBe(false);
        expect(scheduledChangePaid(paid(), null)).toBe(false);
        expect(scheduledChangePaid(subscription({ scheduled_price_id: 20 }), { effective_at: at('2026-12-01T00:00:00Z') } as any)).toBe(false);
    });

    it('refuses with next_period_paid when the period in course is not known exactly', async () => {
        const refused = { code: 'next_period_paid' };
        await expect(paidAheadOf(paid(), now, repository(null))).rejects.toMatchObject(refused);
        // A period in course that does not end where the paid one starts (another period in between)
        await expect(paidAheadOf(paid(), now, repository({ ...inCourse, period_end: new Date(inCourse.period_end.getTime() - DAY) }))).rejects.toMatchObject(refused);
        // The price of that period is gone
        await expect(paidAheadOf(paid(), now, repository({ ...inCourse, price_id: 999 }))).rejects.toMatchObject(refused);
        // The paid price is gone
        await expect(paidAheadOf(paid({ price_id: 999 }), now, repository(inCourse))).rejects.toMatchObject(refused);
    });
});
