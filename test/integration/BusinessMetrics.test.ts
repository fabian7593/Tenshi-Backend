import { Like } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { Plan } from '@TenshiJS/entity/Plan';
import { PlanPrice } from '@TenshiJS/entity/PlanPrice';
import { Subscription } from '@TenshiJS/entity/Subscription';
import { Coupon, CouponRedemption } from '@TenshiJS/entity/Coupon';
import { BillingTrial } from '@TenshiJS/entity/BillingRecords';
import { getPlanCatalog } from '@TenshiJS/billing/PlanCatalog';
import { BusinessMetricsService, MetricsRange, MrrPastDue } from '@TenshiJS/billing/BusinessMetrics';
import { applicationEntities } from '@TenshiJS/app/Entities';
import { describeWithDb, newRunId } from '../support/testEnv';
import { deleteBillingRecordsOf } from '../support/billing';

/*
    Phase 2.1o against MariaDB: the business metrics (GET /subscriptions/metrics) with seeded data. The ranges are in February 2019 so no
    other suite touches them; the amounts are in two currencies of their own (Z1A, Z1B) and the plans are the ones of this run, so
    the numbers of "now" are exact too (the counts are compared with what was there before). It only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const user = (name: string) => `${run}-${name}`;
const CUR_A = 'Z1A';
const CUR_B = 'Z1B';
const PAST = new Date(2018, 5, 1);
/** The range of the seeds: February 2019 (the clock of the server, like the dates the seeds write) */
const FEBRUARY: MetricsRange = { from: new Date(2019, 1, 1), to: new Date(2019, 2, 1) };
const feb = (day: number) => new Date(2019, 1, day, 12, 0, 0);
const day = (days: number) => new Date(Date.now() + days * 86_400_000);

describeWithDb('Business metrics: MRR, counts, trials, churn by reason and revenue', () => {
    const service = new BusinessMetricsService();
    const prices: Record<string, number> = {};
    const planCodes = { a: `ma-${run}`, b: `mb-${run}`, c: `mc-${run}` };
    const planIds: number[] = [];
    const couponIds: number[] = [];
    let ticks = 0;
    // The cache of the module (when it is on) keeps an answer per range: each call asks for a range one millisecond longer, which changes nothing
    const metrics = (range: MetricsRange = FEBRUARY, pastDue: MrrPastDue = 'include') =>
        service.compute({ from: range.from, to: new Date(range.to.getTime() + (++ticks)) }, pastDue);
    const ds = () => Database.getInstance();
    let before: Awaited<ReturnType<typeof metrics>>;
    let firstSeriesMonth = '';

    const sub = async (name: string, columns: Record<string, unknown>): Promise<Subscription> => {
        const repo = (await ds()).getRepository(Subscription);
        const status = String(columns.status ?? 'active');
        const current = ['trialing', 'active', 'past_due'].includes(status);
        return repo.save(Object.assign(new Subscription(), {
            user_id: user(name), plan_code: planCodes.a, price_id: prices.monthly, status, current_owner: current ? user(name) : null, tenant_id: null,
            current_period_start: PAST, current_period_end: day(20), created_date: PAST, ...columns,
        }));
    };
    const periods = async (subscription: Subscription, starts: Date[]) => {
        for (const start of starts) {
            await (await ds()).query('INSERT INTO subscription_periods (subscription_id, owner_id, plan_code, price_id, period_start, period_end) VALUES (?, ?, ?, ?, ?, ?)',
                [subscription.id, subscription.user_id, subscription.plan_code, subscription.price_id, start, new Date(start.getTime() + 30 * 86_400_000)]);
        }
    };
    const trial = async (subscription: Subscription, startedAt: Date) => {
        await (await ds()).getRepository(BillingTrial).save(Object.assign(new BillingTrial(), {
            owner_id: subscription.user_id, user_id: subscription.user_id, plan_code: subscription.plan_code, price_id: subscription.price_id, subscription_id: subscription.id,
            ends_at: new Date(startedAt.getTime() + 14 * 86_400_000), created_date: startedAt,
        }));
    };
    const payment = async (name: string, amount: number, currency: string, status: string, succeededAt: Date | null): Promise<number> => {
        const result: any = await (await ds()).query(
            'INSERT INTO payments (reference, user_id, amount, currency, status, flow, provider, idempotency_key, purpose, created_date, succeeded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [`PAY-${run}-${name}`, user(name), amount, currency, status, 'direct', 'fake', `${run}-key-${name}`, 'renewal', succeededAt ?? new Date(), succeededAt]);
        return Number(result.insertId);
    };
    const refund = async (paymentId: number, amount: number, currency: string, status: string, createdAt: Date) => {
        await (await ds()).query('INSERT INTO refunds (payment_id, amount, currency, status, created_date) VALUES (?, ?, ?, ?, ?)', [paymentId, amount, currency, status, createdAt]);
    };
    const coupon = async (name: string, columns: Record<string, unknown>, owner: string) => {
        const manager = await ds();
        const saved = await manager.getRepository(Coupon).save(Object.assign(new Coupon(), { code: `${run}-${name}`.toUpperCase().slice(0, 50), name, discount_type: 'percent', ...columns }));
        couponIds.push(saved.id);
        await manager.getRepository(CouponRedemption).save(Object.assign(new CouponRedemption(), {
            coupon_id: saved.id, owner_id: owner, user_id: owner, uses_left: null, status: 'active', idempotency_key: `${run}:${name}`,
        }));
    };

    beforeAll(async () => {
        const manager = await Database.getInstance(applicationEntities(config));
        const plan = async (code: string) => {
            const saved = await manager.getRepository(Plan).save(Object.assign(new Plan(), { code, name: `Plan ${code}`, is_public: true }));
            planIds.push(saved.id);
            return saved.id;
        };
        const price = async (name: string, planId: number, columns: Record<string, unknown>) => {
            prices[name] = (await manager.getRepository(PlanPrice).save(Object.assign(new PlanPrice(), { plan_id: planId, currency: CUR_A, interval: 'month', interval_count: 1, type: 'recurring', ...columns }))).id;
        };
        const a = await plan(planCodes.a);
        const b = await plan(planCodes.b);
        const c = await plan(planCodes.c);
        await price('monthly', a, { amount: 1000 });
        await price('cheaper', a, { amount: 500 });
        await price('yearly', a, { amount: 12000, interval: 'year' });
        await price('lifetime', a, { type: 'lifetime', amount: 5000, interval: null });
        await price('prepaid', a, { type: 'prepaid', amount: 3000, period_count: 3 });
        await price('colones', b, { amount: 90000, currency: CUR_B });
        await price('free', c, { amount: 0 });
        getPlanCatalog().invalidate();
        firstSeriesMonth = (await metrics()).series[0].month;
        before = await metrics();
    });

    afterAll(async () => {
        const manager = await Database.getInstance();
        await deleteBillingRecordsOf(manager, `${run}-%`);
        await manager.query('DELETE FROM refunds WHERE payment_id IN (SELECT id FROM payments WHERE user_id LIKE ?)', [`${run}-%`]);
        await manager.query('DELETE FROM payments WHERE user_id LIKE ?', [`${run}-%`]);
        await manager.getRepository(Subscription).delete({ user_id: Like(`${run}-%`) });
        if (couponIds.length > 0) await manager.query('DELETE FROM coupons WHERE id IN (?)', [couponIds]);
        if (planIds.length > 0) {
            await manager.query('DELETE FROM plan_prices WHERE plan_id IN (?)', [planIds]);
            await manager.query('DELETE FROM plans WHERE id IN (?)', [planIds]);
        }
        getPlanCatalog().invalidate();
        await Database.closeConnection();
    });

    it('the seeds: the current subscriptions of every state, and the ones that ended, with their reasons', async () => {
        // Now: every one is created inside February 2019 so they are new subscriptions of the range
        const created = feb(15);
        await sub('s1', { created_date: created });
        await sub('s2', { price_id: prices.yearly, created_date: created });
        await sub('s3', { plan_code: planCodes.b, price_id: prices.colones, created_date: created });
        await sub('s4', { status: 'past_due', past_due_since: day(-1), created_date: created });
        await sub('s5', { status: 'past_due', past_due_since: day(-(config.PLANS.GRACE_DAYS + 30)), created_date: created });
        await sub('s6', { status: 'trialing', created_date: created });
        await sub('s7', { price_id: prices.lifetime, created_date: created });
        await sub('s8', { price_id: prices.prepaid, created_date: created });
        // A downgrade that waits and a credit: the mrr is the price it is on, never minus the credit
        await sub('s9', { scheduled_price_id: prices.cheaper, credit_balance: 800, created_date: created });
        await sub('s10', { created_date: created });
        await sub('s11', { created_date: created });
        await sub('s12', { paused_at: day(-2), created_date: created });
        await sub('s13', { cancel_at_period_end: true, canceled_at: created, cancel_reason: 'too_expensive', created_date: created });
        await coupon('forever25', { percent_off: 25, duration: 'forever' }, user('s10'));
        await coupon('once50', { percent_off: 50, duration: 'once' }, user('s11'));

        // Trials: t1 converted before the range, t2 inside it, t3 never paid and ended, t4 is in its trial, t5 paid with a charge of 0 (a period and no payment)
        const c = { plan_code: planCodes.c, price_id: prices.free };
        const t1 = await sub('t1', { ...c, created_date: new Date(2019, 0, 10) });
        await trial(t1, new Date(2019, 0, 10)); await periods(t1, [new Date(2019, 0, 10), new Date(2019, 0, 24)]);
        const t2 = await sub('t2', { ...c, created_date: feb(5) });
        await trial(t2, feb(5)); await periods(t2, [feb(5), feb(20)]);
        const t3 = await sub('t3', { ...c, status: 'canceled', ended_at: feb(22), canceled_at: feb(10), cancel_reason: 'switching', created_date: feb(8) });
        await trial(t3, feb(8)); await periods(t3, [feb(8)]);
        const t4 = await sub('t4', { ...c, status: 'trialing', created_date: feb(12) });
        await trial(t4, feb(12)); await periods(t4, [feb(12)]);
        const t5 = await sub('t5', { ...c, created_date: new Date(2019, 0, 20) });
        await trial(t5, new Date(2019, 0, 20)); await periods(t5, [new Date(2019, 0, 20), feb(25)]);

        // Ended before the range with no trial (paying), inside it, and after it
        const ended = (columns: Record<string, unknown>) => ({ ended_at: feb(10), canceled_at: feb(10), ...columns });
        await sub('e1', ended({ status: 'canceled', cancel_reason: 'too_expensive' }));
        await sub('e2', ended({ status: 'canceled', cancel_reason: 'too_expensive', cancel_comment: 'too much' }));
        await sub('e3', ended({ status: 'canceled', cancel_reason: 'not_using' }));
        await sub('e4', ended({ status: 'canceled' }));
        await sub('e5', ended({ status: 'canceled', cancel_reason: 'organization_closed' }));
        await sub('e6', ended({ status: 'expired', past_due_since: feb(1), canceled_at: null }));
        await sub('e7', ended({ status: 'expired', canceled_at: null }));
        await sub('e8', ended({ status: 'canceled', cancel_reason: 'admin' }));
        await sub('e9', { status: 'canceled', ended_at: new Date(2019, 2, 5), cancel_reason: 'other' });
        // Ended before the range: not churn of the range, not a paying subscription at its start
        await sub('e10', { status: 'canceled', ended_at: new Date(2019, 0, 5), cancel_reason: 'other' });
        // A purchase of another plan: r1 ended as plan_replaced and r2 replaces it (r2 is paused so the counts of now and the mrr do not move):
        // neither is a customer lost nor a new customer
        const r1 = await sub('r1', ended({ status: 'canceled', cancel_reason: 'plan_replaced' }));
        await sub('r2', { paused_at: day(-2), created_date: feb(10), replaces_subscription_id: r1.id });
        // 8 current ones of the seeds above are in plan a; check the seeds exist
        expect(await (await ds()).getRepository(Subscription).count({ where: { user_id: Like(`${run}-%`) } })).toBe(13 + 5 + 10 + 2);
    });

    it('the counts of now: active, trialing, past_due, cancel_scheduled and paused (a paused one is only paused)', async () => {
        const after = await metrics();
        const delta = (key: keyof typeof after.counts) => after.counts[key] - before.counts[key];
        // active: s1 s2 s3 s7 s8 s9 s10 s11 s13 + t1 t2 t5; trialing: s6 + t4; past_due: s4 s5; the one with cancel_at_period_end: s13; paused: s12
        expect(delta('active')).toBe(12);
        expect(delta('trialing')).toBe(2);
        expect(delta('past_due')).toBe(2);
        expect(delta('cancel_scheduled')).toBe(1);
        expect(delta('paused')).toBe(2);
    });

    it('mrr per currency: the price it is on minus the recurring discount, a year over 12, never minus the credit; no trials, no paused, no lifetime nor prepaid', async () => {
        const after = await metrics();
        // Z1A: s1 1000, s2 12000/12 = 1000, s4 1000 (past_due inside the grace), s9 1000 (not the scheduled 500, not minus the 800 of credit),
        //      s10 750 (coupon forever 25 %), s11 1000 (a coupon "once" is not recurring), s13 1000 (it ends at the period end, it still pays)
        expect(after.mrr[CUR_A]).toBe(6750);
        // Z1B: s3 in another currency, never added to the other one
        expect(after.mrr[CUR_B]).toBe(90000);
        expect(after.arr).toEqual(expect.objectContaining({ [CUR_A]: 6750 * 12, [CUR_B]: 90000 * 12 }));
        // s5 is past_due beyond its grace days, s12 paused, s6 a trial, s7 lifetime, s8 prepaid: none is in the mrr
        const mine = after.plans.filter(plan => Object.values(planCodes).includes(plan.plan_code));
        const byCode = Object.fromEntries(mine.map(plan => [plan.plan_code, plan]));
        // a: s1 s2 s4 s5 s7 s8 s9 s10 s11 s13 = 10 subscribers (active and past_due, not paused); b: s3; c: t1 t2 t5
        expect(byCode[planCodes.a]).toEqual({ plan_code: planCodes.a, plan_name: `Plan ${planCodes.a}`, subscribers: 10, paid_seats: 0, mrr: { [CUR_A]: 6750 } });
        expect(byCode[planCodes.b]).toEqual({ plan_code: planCodes.b, plan_name: `Plan ${planCodes.b}`, subscribers: 1, paid_seats: 0, mrr: { [CUR_B]: 90000 } });
        expect(byCode[planCodes.c]).toEqual({ plan_code: planCodes.c, plan_name: `Plan ${planCodes.c}`, subscribers: 3, paid_seats: 0, mrr: { [CUR_A]: 0 } });
        // The total of a currency is the sum of what its plans show
        expect(mine.reduce((sum, plan) => sum + (plan.mrr[CUR_A] ?? 0), 0)).toBe(after.mrr[CUR_A]);
    });

    it('mrr_past_due exclude leaves out the past_due ones that are still in their grace days', async () => {
        const excluded = await metrics(FEBRUARY, 'exclude');
        expect(excluded.mrr_past_due).toBe('exclude');
        expect(excluded.mrr[CUR_A]).toBe(5750);
        expect(excluded.mrr[CUR_B]).toBe(90000);
    });

    it('the range: new subscriptions, trials started and converted (a period that starts is the proof, a charge of 0 included), and the conversion rate', async () => {
        const after = await metrics();
        // new_subscriptions: the 13 of "now" only. The trials t2 t3 t4 (started in the range) are trials_started, not new; r2 replaces r1, so it is not new
        expect(after.new_subscriptions - before.new_subscriptions).toBe(13);
        expect(after.trials_started - before.trials_started).toBe(3);
        expect(after.trials_converted - before.trials_converted).toBe(2);
        // The rate is a ratio of the whole range: it is made of the numbers above only when the range has nothing else
        expect(after.conversion_rate).toBe(Math.round((after.trials_converted / after.trials_started) * 10_000) / 10_000);
    });

    it('churn: what ended in the range by reason; the trial that never paid is not churn; the ones outside the range are not counted', async () => {
        const after = await metrics();
        const delta = (key: keyof typeof after.churned_by_reason) => after.churned_by_reason[key] - before.churned_by_reason[key];
        // r1 ended as plan_replaced (the owner bought another plan): it is not churn and it is not a key of the answer
        expect(Object.keys(after.churned_by_reason)).not.toContain('plan_replaced');
        expect(delta('too_expensive')).toBe(2);
        expect(delta('not_using')).toBe(1);
        expect(delta('unknown')).toBe(1);
        expect(delta('organization_closed')).toBe(1);
        expect(delta('expired_unpaid')).toBe(1);
        expect(delta('expired')).toBe(1);
        expect(delta('admin')).toBe(1);
        // t3 (a trial that ended without paying, reason switching) and e9 (ended in March) and e10 (in January) are not here
        expect(delta('switching')).toBe(0);
        expect(delta('other')).toBe(0);
        expect(after.churned - before.churned).toBe(8);
        // churned adds up from its reasons
        expect(Object.values(after.churned_by_reason).reduce((sum, value) => sum + value, 0)).toBe(after.churned);
        // At the start: e1 to e8 and e9 (still running on February 1st); not the trials that were still in trial then (t2, t3, t4, t5), not e10 (ended in January);
        // t1 converted on January 24th, so it was paying
        expect(after.active_at_start - before.active_at_start).toBe(8 + 1 + 1 + 1);
        expect(after.churn_rate).toBe(Math.round((after.churned / after.active_at_start) * 10_000) / 10_000);
    });

    it('an empty range has rates of null (not 0 %), zero counts and no revenue of ours', async () => {
        const empty = await metrics({ from: new Date(2001, 0, 1), to: new Date(2001, 0, 20) });
        expect(empty).toEqual(expect.objectContaining({ new_subscriptions: 0, trials_started: 0, trials_converted: 0, churned: 0, active_at_start: 0, conversion_rate: null, churn_rate: null }));
        expect(Object.values(empty.churned_by_reason).every(value => value === 0)).toBe(true);
        expect(empty.revenue).toEqual({});
    });

    it('revenue: what was charged with success minus what was refunded in the range, per currency, with a partial refund', async () => {
        const p1 = await payment('p1', 5000, CUR_A, 'succeeded', feb(10));
        const p2 = await payment('p2', 3000, CUR_A, 'partially_refunded', feb(12));
        await payment('p3', 2000, CUR_A, 'failed', null);
        await payment('p4', 1000, CUR_A, 'succeeded', new Date(2019, 2, 2));
        await payment('p5', 90000, CUR_B, 'succeeded', feb(20));
        await refund(p2, 1000, CUR_A, 'succeeded', feb(15));
        await refund(p1, 500, CUR_A, 'pending', feb(16));
        await refund(p1, 700, CUR_A, 'succeeded', new Date(2019, 2, 3));
        const after = await metrics();
        // Z1A: 5000 + 3000 - 1000; the failed one, the one of March, the pending refund and the refund of March are not here
        expect(after.revenue[CUR_A]).toBe(7000);
        expect(after.revenue[CUR_B]).toBe(90000);
        // The next month sees what is its own
        const march = await metrics({ from: new Date(2019, 2, 1), to: new Date(2019, 2, 31) });
        expect(march.revenue[CUR_A]).toBe(1000 - 700);
        expect(march.revenue[CUR_B]).toBeUndefined();
    });

    it('the series of 12 months: new, churned and revenue of each month; the mrr of a past month is not given', async () => {
        const monthAgo = new Date(); monthAgo.setDate(10); monthAgo.setHours(12, 0, 0, 0); monthAgo.setMonth(monthAgo.getMonth() - 2);
        const key = `${monthAgo.getFullYear()}-${String(monthAgo.getMonth() + 1).padStart(2, '0')}`;
        const seriesBefore = (await metrics()).series;
        await sub('m1', { created_date: monthAgo });
        await sub('m2', { status: 'canceled', ended_at: monthAgo, canceled_at: monthAgo, cancel_reason: 'other', created_date: PAST });
        // A purchase that replaces a subscription in the same month: neither churn nor new
        const m4 = await sub('m4', { status: 'canceled', ended_at: monthAgo, canceled_at: monthAgo, cancel_reason: 'plan_replaced', created_date: PAST });
        await sub('m5', { created_date: monthAgo, replaces_subscription_id: m4.id });
        const paid = await payment('m3', 4000, CUR_A, 'succeeded', monthAgo);
        await refund(paid, 1500, CUR_A, 'succeeded', monthAgo);
        const series = (await metrics()).series;
        expect(series).toHaveLength(12);
        expect(series[0].month).toBe(firstSeriesMonth);
        expect(series.map(row => row.month)).toEqual([...series.map(row => row.month)].sort());
        const was = seriesBefore.find(row => row.month === key)!;
        const now = series.find(row => row.month === key)!;
        expect(now.new - was.new).toBe(1);
        expect(now.churned - was.churned).toBe(1);
        expect(now.revenue[CUR_A]).toBe(2500);
        expect(Object.keys(series[0])).toEqual(['month', 'new', 'churned', 'revenue']);
    });

    it('2.1r, a price per seat: the mrr is amount x seats (minus the coupon over that total), and paid_seats adds the seats that are paid', async () => {
        const manager = await ds();
        const CUR_SEATS = 'Z1C';
        const team = `md-${run}`;
        const planId = (await manager.getRepository(Plan).save(Object.assign(new Plan(), { code: team, name: 'Team', is_public: true }))).id;
        planIds.push(planId);
        const price = async (columns: Record<string, unknown>) => (await manager.getRepository(PlanPrice).save(Object.assign(new PlanPrice(),
            { plan_id: planId, currency: CUR_SEATS, interval: 'month', interval_count: 1, type: 'recurring', per_seat: true, ...columns }))).id;
        const month = await price({ amount: 700 });
        const year = await price({ amount: 7200, interval: 'year' });
        getPlanCatalog().invalidate();
        const before = await metrics();
        const on = (columns: Record<string, unknown>) => ({ plan_code: team, price_id: month, ...columns });
        await sub('q1', on({ quantity: 5 }));
        await sub('q2', on({ quantity: 5 }));
        // Fewer seats that wait for the end of the period: the seats it pays now count
        await sub('q3', on({ quantity: 3, scheduled_price_id: month, scheduled_quantity: 2 }));
        await sub('q4', on({ price_id: year, quantity: 2 }));
        await coupon('seats10', { percent_off: 10, duration: 'forever' }, user('q3'));
        // None of these pays: paused, in its trial, and a gift with seats
        await sub('q5', on({ quantity: 40, paused_at: day(-2) }));
        await sub('q6', on({ quantity: 40, status: 'trialing' }));
        await sub('q7', on({ quantity: 40, complimentary: true }));

        const after = await metrics();
        const mine = after.plans.find(plan => plan.plan_code === team);
        // 2 x 35.00 + (21.00 - 2.10) + 2 x 72.00 / 12
        expect(mine).toEqual({ plan_code: team, plan_name: 'Team', subscribers: 4, paid_seats: 15, mrr: { [CUR_SEATS]: 7000 + 1890 + 1200 } });
        expect(after.mrr[CUR_SEATS]).toBe(10090);
        expect(after.paid_seats - before.paid_seats).toBe(15);
    });

    it('the answer says what it is: the range, the tenancy and what a count counts', async () => {
        const answer = await metrics();
        expect(answer.range.from).toBe(FEBRUARY.from.toISOString());
        expect(answer.tenancy).toBe('single');
        expect(answer.counted_by).toBe('user');
        expect(Object.keys(answer.churned_by_reason)).toEqual(expect.arrayContaining(['too_expensive', 'missing_features', 'not_using', 'switching', 'other', 'unknown', 'expired_unpaid']));
    });
});
