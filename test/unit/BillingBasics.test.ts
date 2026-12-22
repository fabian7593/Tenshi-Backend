/**
 * Billing without a database: the calendar of quotas and plans (UTC, ISO weeks, month ends), the
 * checks of PLANS, the payment state machine, the quota service and middleware (with a fake
 * counter), and the production rules of payments, plans and webhooks.
 */
import { normalizeConfig } from '@TenshiJS/config/ConfigManager';
import { findProductionConfigProblems, paymentTestModeFindings, productionConfigWarnings } from '@TenshiJS/config/StartupGuard';
import { addDays, addInterval, isoWeek, metricPeriod, periodKey, periodResetsAt } from '@TenshiJS/billing/Periods';
import { defaultPlanCode, getPlan, getPrice, hasBetterPlan, isPurchasable, limitOf, listPublicPlans, purchasePrice } from '@TenshiJS/billing/Plans';
import { buildSnapshot, parseProviderPriceIds, PlanCatalog, setPlanCatalogForTests } from '@TenshiJS/billing/PlanCatalog';
import { problemsOfLegacyPlan, samplePlans } from '@TenshiJS/billing/PlanSeeder';
import { QuotaService } from '@TenshiJS/billing/QuotaService';
import { requireQuota } from '@TenshiJS/billing/QuotaMiddleware';
import { liveCounterOf, registerLiveUsage } from '@TenshiJS/billing/LiveUsage';
import { setTenancyModeForTests } from '@TenshiJS/tenancy/Tenancy';
import { runWithTenant } from '@TenshiJS/tenancy/TenantContext';
import { PendingEvents, subscriptionEvent } from '@TenshiJS/billing/BillingEvents';
import { assertTransition, canTransition, FINAL_PAYMENT_STATUSES, isPaymentStatus, PAYMENT_TRANSITIONS } from '@TenshiJS/payments/PaymentStateMachine';
import { newPaymentReference, paymentEvent, storedNextAction } from '@TenshiJS/payments/PaymentService';
import { Subscription } from '@TenshiJS/entity/Subscription';
import { Payment } from '@TenshiJS/entity/Payment';
import { eventBus } from '@TenshiJS/events/EventBus';
import { SUPPORTED_LANGUAGES } from '@TenshiJS/i18n/Languages';
import { translationsChange } from '@TenshiJS/i18n/Translations';
import { PLAN_TEXTS } from '@TenshiJS/builtin/billing/validations/PlanValidations';
import { fakeRequest, fakeResponse } from '../support/http';


describe('the calendar (UTC)', () => {
    it('reads the period from the end of the metric name', () => {
        expect(metricPeriod('reports_per_week')).toBe('week');
        expect(metricPeriod('emails_per_day')).toBe('day');
        expect(metricPeriod('exports_per_month')).toBe('month');
        expect(metricPeriod('projects')).toBe('lifetime');
    });

    it('names each period and knows when it resets', () => {
        const date = new Date('2026-11-24T15:30:00Z');
        expect(periodKey('day', date)).toBe('2026-11-24');
        expect(periodKey('week', date)).toBe('2026-W48');
        expect(periodKey('month', date)).toBe('2026-11');
        expect(periodKey('lifetime', date)).toBe('all');
        expect(periodResetsAt('day', date)!.toISOString()).toBe('2026-11-25T00:00:00.000Z');
        expect(periodResetsAt('week', date)!.toISOString()).toBe('2026-11-30T00:00:00.000Z');
        expect(periodResetsAt('week', new Date('2026-11-29T23:00:00Z'))!.toISOString()).toBe('2026-11-30T00:00:00.000Z');
        expect(periodResetsAt('month', new Date('2026-12-31T10:00:00Z'))!.toISOString()).toBe('2027-01-01T00:00:00.000Z');
        expect(periodResetsAt('lifetime', date)).toBeNull();
        expect(periodKey('day')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });

    it('ISO weeks across the new year (the Thursday decides the year)', () => {
        expect(isoWeek(new Date('2021-01-03T12:00:00Z'))).toEqual({ year: 2020, week: 53 });
        expect(isoWeek(new Date('2024-12-30T12:00:00Z'))).toEqual({ year: 2025, week: 1 });
        expect(isoWeek(new Date('2026-01-01T00:00:00Z'))).toEqual({ year: 2026, week: 1 });
    });

    it('a month after the 31st is the last day of a shorter month; a year after Feb 29 is Feb 28', () => {
        expect(addInterval(new Date('2026-01-31T10:00:00Z'), 'month').toISOString()).toBe('2026-02-28T10:00:00.000Z');
        expect(addInterval(new Date('2026-03-15T00:00:00Z'), 'month').toISOString()).toBe('2026-04-15T00:00:00.000Z');
        expect(addInterval(new Date('2028-02-29T00:00:00Z'), 'year').toISOString()).toBe('2029-02-28T00:00:00.000Z');
        expect(addInterval(new Date('2026-11-30T00:00:00Z'), 'month', 3).toISOString()).toBe('2027-02-28T00:00:00.000Z');
        expect(addDays(new Date('2026-01-01T00:00:00Z'), 3).toISOString()).toBe('2026-01-04T00:00:00.000Z');
    });
});

/** Two plans like the sample ones (Free and Pro), in memory: the unit tests never reach a database. */
function sampleSnapshot() {
    return buildSnapshot(
        [{ id: 1, code: 'free', name: 'Free', is_public: 1, is_default: 1, sort_order: 0, status: 'active' },
         { id: 2, code: 'pro', name: 'Pro', is_public: 1, is_default: 0, sort_order: 1, status: 'active' }],
        [{ id: 10, plan_id: 2, type: 'recurring', amount: 700, currency: 'USD', interval: 'month', interval_count: 1, trial_days: 0,
           provider_price_ids: '{"stripe":"price_x","PAYPAL":""}', status: 'active', sort_order: 0 }],
        [{ plan_id: 1, metric: 'exports_per_month', limit_value: 2 }, { plan_id: 2, metric: 'exports_per_month', limit_value: 50 }],
        [{ plan_id: 2, feature: 'branding' }],
        [{ plan_id: 2, credit_type: 'ai', credits: 1000 }]);
}
let snapshot = sampleSnapshot();
class MemoryCatalog extends PlanCatalog {
    async snapshot() { return snapshot; }
}
beforeEach(() => { snapshot = sampleSnapshot(); setPlanCatalogForTests(new MemoryCatalog()); });
afterAll(() => setPlanCatalogForTests(null));

describe('plans of the database (B1, through the catalog)', () => {
    it('the sample plans: free by default and pro of US$7 a month', async () => {
        expect((await getPlan('pro'))?.prices[0]).toEqual(expect.objectContaining({ amount: 700, currency: 'USD', interval: 'month', intervalCount: 1 }));
        expect((await getPlan('pro'))?.prices[0].providerPriceIds).toEqual({ STRIPE: 'price_x' });
        expect(await defaultPlanCode()).toBe('free');
        expect(await limitOf('free', 'exports_per_month')).toBe(2);
        expect(await limitOf('free', 'unknown_metric')).toBeNull();
        expect(await limitOf('nope', 'exports_per_month')).toBeNull();
        expect(isPurchasable(await getPlan('pro'))).toBe(true);
        expect(isPurchasable(await getPlan('free'))).toBe(false);
        expect(isPurchasable(null)).toBe(false);
        expect(await hasBetterPlan('free', 'exports_per_month')).toBe(true);
        expect(await hasBetterPlan('pro', 'exports_per_month')).toBe(false);
        expect(await hasBetterPlan('free', 'unknown_metric')).toBe(false);
        const listed = await listPublicPlans(null);
        expect(listed.map(plan => plan.code)).toEqual(['free', 'pro']);
        expect(listed[1]).toEqual(expect.objectContaining({ price: 700, price_display: '7.00', is_default: false, interval: 'month',
            limits: [expect.objectContaining({ metric: 'exports_per_month', limit: 50, period: 'month' })],
            credits: [expect.objectContaining({ type: 'ai', credits: 1000, rollover_max: 0, overage_max: 0 })] }));
        expect(listed[0]).toEqual(expect.objectContaining({ price: 0, currency: 'USD', interval: null, prices: [], is_default: true }));
        expect(JSON.stringify(listed)).not.toMatch(/price_x|providerPriceIds|provider_price_ids/);
        expect(await getPlan(null)).toBeNull();
        expect(await getPrice(10)).toEqual(expect.objectContaining({ planId: 2 }));
        expect(await getPrice(null)).toBeNull();
        expect(await getPrice(99)).toBeNull();
        expect(purchasePrice((await getPlan('pro'))!, 10)?.id).toBe(10);
        expect(purchasePrice((await getPlan('pro'))!, 11)).toBeNull();
    });

    it('a plan without a limit for a metric beats a limited one; archived and private plans are not sold nor listed', async () => {
        const unlimited = { ...snapshot.byCode.get('pro')!, id: 3, code: 'unlimited', limits: {} };
        snapshot.plans.push(unlimited);
        snapshot.byCode.set('unlimited', unlimited);
        expect(await hasBetterPlan('pro', 'exports_per_month')).toBe(true);
        unlimited.isPublic = false;
        expect(await hasBetterPlan('pro', 'exports_per_month')).toBe(false);
        expect((await listPublicPlans(null)).map(plan => plan.code)).not.toContain('unlimited');
        unlimited.isPublic = true;
        unlimited.status = 'archived';
        expect(isPurchasable(unlimited)).toBe(false);
        expect((await listPublicPlans(null)).map(plan => plan.code)).not.toContain('unlimited');
        // An archived price is not sold; the plan is not purchasable without an active paid price
        snapshot.byCode.get('pro')!.prices[0].status = 'archived';
        expect(isPurchasable(snapshot.byCode.get('pro')!)).toBe(false);
    });

    it('the snapshot ignores rows of unknown plans and reads broken provider ids as none', () => {
        const built = buildSnapshot([{ id: 1, code: 'a', name: 'A', is_public: 0, is_default: 0, status: 'archived' }],
            [{ id: 5, plan_id: 9, amount: 1, currency: 'USD' }, { id: 6, plan_id: 1, type: 'prepaid', amount: 100, currency: 'USD', interval: 'month', interval_count: 0, period_count: 3, provider_price_ids: '{oops' }],
            [{ plan_id: 9, metric: 'x', limit_value: 1 }], [{ plan_id: 9, feature: 'f' }], [{ plan_id: 9, credit_type: 'ai', credits: 1 }]);
        expect(built.defaultPlan).toBeNull();
        expect(built.pricesById.has(5)).toBe(false);
        expect(built.pricesById.get(6)).toEqual(expect.objectContaining({ type: 'prepaid', intervalCount: 1, periodCount: 3, providerPriceIds: {} }));
        expect(parseProviderPriceIds('["x"]')).toEqual({});
        expect(parseProviderPriceIds(null)).toEqual({});
    });

    it('an old PLANS.CATALOG: names every mistake of a plan before importing it', () => {
        expect(problemsOfLegacyPlan('Bad Code', { PRICE: 6.99, CURRENCY: 'dollars', INTERVAL: 'week', TRIAL_DAYS: -1, LIMITS: { a: 1.5 } })).toHaveLength(6);
        for (const [code, plan] of Object.entries(samplePlans({ multiTenant: true, subAccounts: true }))) expect(problemsOfLegacyPlan(code, plan)).toEqual([]);
        // One currency for the whole project (PAYMENTS.CURRENCY, USD in the test file): the same in any case, or none, is fine
        expect(problemsOfLegacyPlan('pro', { PRICE: 700, CURRENCY: 'usd' })).toEqual([]);
        expect(problemsOfLegacyPlan('pro', { PRICE: 700, CURRENCY: 'EUR' })).toEqual(['PLANS.CATALOG.pro.CURRENCY must be USD, the currency of the whole project (PAYMENTS.CURRENCY), or be left out']);
    });

    it('the sample plans: neutral metrics, seats only in multi-tenant mode and the plan agency only with the agency shape', () => {
        const single = samplePlans({ multiTenant: false, subAccounts: false });
        expect(Object.keys(single)).toEqual(['free', 'pro']);
        expect(single.free.LIMITS).toEqual({ exports_per_month: 5 });
        expect(single.pro).toEqual(expect.objectContaining({ PRICE: 700, INTERVAL: 'month', FEATURES: ['branding'], LIMITS: { exports_per_month: 100 } }));
        // Their prices take the currency of the project when they are written
        expect(single.pro).not.toHaveProperty('CURRENCY');
        const multi = samplePlans({ multiTenant: true, subAccounts: false });
        expect(Object.keys(multi)).toEqual(['free', 'pro']);
        expect(multi.free.LIMITS).toEqual({ members: 2, exports_per_month: 5 });
        expect(multi.pro.LIMITS).toEqual({ members: 10, exports_per_month: 100 });
        const agency = samplePlans({ multiTenant: true, subAccounts: true }).agency;
        expect(agency).toEqual(expect.objectContaining({ PRICE: 2900, FEATURES: ['branding', 'white_label'],
            LIMITS: { members: 10, client_workspaces: 3, exports_per_month: 500 } }));
        expect(JSON.stringify(samplePlans({ multiTenant: true, subAccounts: true }))).not.toMatch(/matches|priority_matching/);
    });

    it('the sample plans come in the five languages (the original is in English; "Pro" is the same word in all of them)', () => {
        for (const [code, plan] of Object.entries(samplePlans({ multiTenant: true, subAccounts: true }))) {
            const others = SUPPORTED_LANGUAGES.filter(language => language !== 'en');
            expect({ code, languages: Object.keys(plan.TRANSLATIONS).sort() }).toEqual({ code, languages: [...others].sort() });
            for (const language of others) expect(plan.TRANSLATIONS[language]?.description).toBeTruthy();
            expect(translationsChange(plan.TRANSLATIONS, PLAN_TEXTS).errors).toEqual([]);
        }
    });
});
describe('the payment state machine (one place for every transition)', () => {
    it('allows the documented paths and refuses everything else', () => {
        expect(canTransition('pending', 'requires_action')).toBe(true);
        expect(canTransition('requires_action', 'succeeded')).toBe(true);
        expect(canTransition('pending', 'succeeded')).toBe(true);
        expect(canTransition('succeeded', 'partially_refunded')).toBe(true);
        expect(canTransition('partially_refunded', 'partially_refunded')).toBe(true);
        expect(canTransition('partially_refunded', 'refunded')).toBe(true);
        for (const final of FINAL_PAYMENT_STATUSES) expect(PAYMENT_TRANSITIONS[final]).toEqual([]);
        expect(canTransition('succeeded', 'failed')).toBe(false);
        expect(canTransition('refunded', 'succeeded')).toBe(false);
        expect(canTransition('failed', 'succeeded')).toBe(false);
        expect(canTransition('nonsense', 'succeeded')).toBe(false);
        expect(() => assertTransition('canceled', 'succeeded')).toThrow(/cannot go from canceled to succeeded/);
        expect(() => assertTransition('pending', 'canceled')).not.toThrow();
        expect(isPaymentStatus('refunded')).toBe(true);
        expect(isPaymentStatus('toString')).toBe(false);
    });

    it('2.1v, only a provider that confirms the charge opens a closed payment, and only to succeeded', () => {
        expect(canTransition('failed', 'succeeded', true)).toBe(true);
        expect(canTransition('canceled', 'succeeded', true)).toBe(true);
        expect(() => assertTransition('canceled', 'succeeded', true)).not.toThrow();
        // What was refunded stays refunded, and a closed one never waits again
        expect(canTransition('refunded', 'succeeded', true)).toBe(false);
        expect(canTransition('failed', 'pending', true)).toBe(false);
        expect(canTransition('canceled', 'failed', true)).toBe(false);
        expect(canTransition('succeeded', 'failed', true)).toBe(false);
        expect(canTransition('pending', 'succeeded', true)).toBe(true);
    });

    it('references are PAY- and 10 characters without look-alikes; events carry ids and amounts only', () => {
        const reference = newPaymentReference();
        expect(reference).toMatch(/^PAY-[2-9A-HJ-NP-Z]{10}$/);
        expect(newPaymentReference()).not.toBe(reference);
        const payment = Object.assign(new Payment(), { id: 1, reference, user_id: 'u', amount: 700, currency: 'USD', provider: 'fake', flow: 'redirect',
                                                       purpose: 'subscription', plan_code: 'pro', status: 'pending', next_action: '{"type":"redirect","url":"https://x"}' });
        expect(paymentEvent(payment)).toEqual(expect.objectContaining({ paymentId: 1, amount: 700, planCode: 'pro', context: expect.any(Object) }));
        expect(storedNextAction(payment)).toEqual({ type: 'redirect', url: 'https://x' });
        expect(storedNextAction({ ...payment, status: 'succeeded' } as any)).toEqual({ type: 'none' });
        expect(storedNextAction({ ...payment, next_action: '{broken' } as any)).toEqual({ type: 'none' });
        expect(storedNextAction({ ...payment, next_action: null } as any)).toEqual({ type: 'none' });
    });
});

/** A counter in memory with the same rule as QuotaRepository (never over the limit). */
class MemoryCounters {
    counts = new Map<string, number>();
    async consume(userId: string, metric: string, period: string, amount: number, limit: number) {
        const key = `${userId}|${metric}|${period}`;
        const current = this.counts.get(key) ?? 0;
        if (current + amount > limit) return false;
        this.counts.set(key, current + amount);
        return true;
    }
    async release(userId: string, metric: string, period: string, amount: number) {
        const key = `${userId}|${metric}|${period}`;
        this.counts.set(key, Math.max(0, (this.counts.get(key) ?? 0) - amount));
    }
    async countOf(userId: string, metric: string, period: string) {
        return this.counts.get(`${userId}|${metric}|${period}`) ?? 0;
    }
}

describe('quotas: the service and requireQuota', () => {
    const service = (plan: string) => {
        const counters = new MemoryCounters();
        return { counters, quotas: new QuotaService(counters as any, async () => plan) };
    };

    it('consumes within the limit of the plan, refuses over it, gives back and reports the usage', async () => {
        const { quotas } = service('free');
        expect(await quotas.consumeQuota('u1', 'exports_per_month')).toEqual(expect.objectContaining({ allowed: true, limit: 2, used: 1, remaining: 1, period: 'month' }));
        expect((await quotas.consumeQuota('u1', 'exports_per_month')).remaining).toBe(0);
        const refused = await quotas.consumeQuota('u1', 'exports_per_month');
        expect(refused).toEqual(expect.objectContaining({ allowed: false, used: 2, remaining: 0, upgradeAvailable: true }));
        expect(refused.resetsAt).toBeInstanceOf(Date);
        await quotas.releaseQuota('u1', 'exports_per_month');
        expect((await quotas.consumeQuota('u1', 'exports_per_month')).allowed).toBe(true);
        expect(await quotas.consumeQuota('u1', 'not_limited')).toEqual(expect.objectContaining({ allowed: true, limit: null, remaining: null }));
        await expect(quotas.consumeQuota('u1', 'exports_per_month', 0)).rejects.toThrow(/whole number/);
        const usage = await quotas.usageOf('u1');
        expect(usage).toEqual({ plan: 'free', metrics: [expect.objectContaining({ metric: 'exports_per_month', limit: 2, used: 2, remaining: 0 })] });
        expect((await new QuotaService(new MemoryCounters() as any, async () => null).usageOf('x')).metrics).toEqual([]);
    });

    it('requireQuota answers 402 when a better plan exists, 429 when not, and sets the quota headers', async () => {
        const run = async (quotas: QuotaService, jwtData: any, metric: string = 'exports_per_month') => {
            const res: any = fakeResponse();
            res.locals.jwtData = jwtData;
            const next = jest.fn();
            await requireQuota(metric, 1, quotas)(fakeRequest(), res, next);
            return { res, next };
        };
        const free = service('free').quotas;
        const ok = await run(free, { id: 'u1' });
        expect(ok.next).toHaveBeenCalled();
        expect(ok.res.headers).toEqual(expect.objectContaining({ 'x-quota-limit': '2', 'x-quota-remaining': '1', 'x-quota-reset': expect.any(String) }));
        await run(free, { id: 'u1' });
        const upgrade = await run(free, { id: 'u1' });
        expect(upgrade.res.statusCode).toBe(402);
        expect(upgrade.res.body.info).toMatch(/upgrade your plan/);
        // The screen decides by the reason and the numbers, never by the text
        expect(upgrade.res.body.data).toEqual({ reason: 'quota_exceeded', metric: 'exports_per_month', limit: 2, resets_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) });
        const pro = service('pro');
        pro.counters.counts.set(`u2|exports_per_month|${periodKey('month')}`, 50);
        const wait = await run(pro.quotas, { id: 'u2' });
        expect(wait.res.statusCode).toBe(429);
        expect(Number(wait.res.headers['retry-after'])).toBeGreaterThan(0);
        expect(wait.res.body.data).toEqual({ reason: 'quota_exceeded', metric: 'exports_per_month', limit: 50, resets_at: wait.res.headers['x-quota-reset'] });
        expect((await run(free, null)).res.statusCode).toBe(401);
        const lifetime = service('free');
        snapshot.byCode.get('free')!.limits.projects = 0;
        const never = await run(lifetime.quotas, { id: 'u3' }, 'projects');
        expect(never.res.statusCode).toBe(402);
        expect(never.res.headers['x-quota-reset']).toBeUndefined();
        expect(never.res.body.data).toEqual({ reason: 'quota_exceeded', metric: 'projects', limit: 0, resets_at: null });
        const broken = new QuotaService({ consume: async () => { throw new Error('db down'); } } as any, async () => 'free');
        expect((await run(broken, { id: 'u4' })).res.statusCode).toBe(500);
        expect((await run(service('free').quotas, { id: 'u5' }, 'unlimited_metric')).res.headers['x-quota-limit']).toBeUndefined();
    });

    it('a stock of an organization (its seats) is counted as it is now, never from a consumption counter', async () => {
        const { counters, quotas } = service('free');
        snapshot.byCode.get('free')!.limits.live_seats_test = 5;
        counters.counts.set(`org-1|live_seats_test|${periodKey(metricPeriod('live_seats_test'))}`, 99);
        registerLiveUsage('live_seats_test', async (organizationId) => (organizationId === 'org-1' ? 3 : 0));
        try {
            setTenancyModeForTests('multi');
            const inside = await runWithTenant('org-1', () => quotas.usageOf('u1'));
            expect(inside.metrics).toContainEqual(expect.objectContaining({ metric: 'live_seats_test', limit: 5, used: 3, remaining: 2 }));
            // A metric without a counter still comes from the consumption counters
            expect(inside.metrics).toContainEqual(expect.objectContaining({ metric: 'exports_per_month', used: 0 }));
            setTenancyModeForTests('single');
            // Single mode has no organization: the counter of the user, as before
            expect((await quotas.usageOf('org-1')).metrics).toContainEqual(expect.objectContaining({ metric: 'live_seats_test', used: 99 }));
        } finally {
            setTenancyModeForTests(null);
            delete snapshot.byCode.get('free')!.limits.live_seats_test;
        }
        expect(liveCounterOf('not_a_stock')).toBeUndefined();
    });
});

describe('pending events (published after the commit)', () => {
    it('collects, merges and publishes in order', async () => {
        const seen: string[] = [];
        eventBus.on('subscription.renewed', (event) => { seen.push(`renewed:${event.subscriptionId}`); }, { name: 'test:renewed' });
        const subscription = Object.assign(new Subscription(), { id: 9, user_id: 'u', plan_code: 'pro', status: 'active', current_period_end: new Date('2026-12-01T00:00:00Z') });
        const first = new PendingEvents();
        const second = new PendingEvents();
        second.add('subscription.renewed', subscriptionEvent(subscription));
        first.addAll(second);
        expect(first.names()).toEqual(['subscription.renewed']);
        await first.publish();
        await first.publish();
        expect(seen).toEqual(['renewed:9']);
        expect(subscriptionEvent(subscription).periodEnd).toBe('2026-12-01T00:00:00.000Z');
        eventBus.off('subscription.renewed', 'test:renewed');
    });
});

describe('production rules of payments, plans and webhooks', () => {
    const production = (): any => {
        const value: any = normalizeConfig(JSON.parse(JSON.stringify(require('../../tenshi-config.json'))));
        value.PAYMENTS.PROVIDERS.FAKE.ENABLED = false;
        value.PAYMENTS.PROVIDERS.FAKE.WEBHOOK_SECRET = '';
        value.PAYMENTS.RETURN_URL = 'https://app.example.com/r';
        value.PAYMENTS.CANCEL_URL = 'https://app.example.com/c';
        value.WEBHOOKS.ENCRYPTION_KEY = 'w'.repeat(40);
        return value;
    };
    const only = (value: any) => findProductionConfigProblems(value, null).filter(problem => /PAYMENTS|PLANS|WEBHOOKS/.test(problem));

    it('refuses the fake provider, http return addresses, providers without keys and broken plans', () => {
        expect(only(production())).toEqual([]);
        const value = production();
        value.PAYMENTS.PROVIDERS.FAKE.ENABLED = true;
        value.PAYMENTS.RETURN_URL = 'http://app.example.com/r';
        value.PAYMENTS.PROVIDERS.STRIPE.ENABLED = true;
        value.PAYMENTS.PROVIDERS.STRIPE.API_URL = 'http://api.stripe.com';
        value.WEBHOOKS.ENCRYPTION_KEY = '';
        const problems = only(value);
        expect(problems).toEqual(expect.arrayContaining([
            expect.stringContaining('FAKE.ENABLED is true'),
            'PAYMENTS.RETURN_URL must be an https address',
            expect.stringContaining('PAYMENTS.PROVIDERS.STRIPE.SECRET_KEY is empty (set TENSHI_PAYMENTS_STRIPE_SECRET_KEY)'),
            'PAYMENTS.PROVIDERS.STRIPE.API_URL must be an https address',
            expect.stringContaining('WEBHOOKS.ENCRYPTION_KEY is empty'),
        ]));
        value.MODULES.payments = false;
        expect(only(value).filter(problem => problem.startsWith('PAYMENTS.') && !problem.includes('development'))).toEqual([]);
    });

    it('test keys stop the start unless PAYMENTS.ALLOW_TEST_MODE, which turns them into warnings', () => {
        const value = production();
        Object.assign(value.PAYMENTS.PROVIDERS.STRIPE, { ENABLED: true, SECRET_KEY: 'sk_' + 'test_' + 'x'.repeat(26), WEBHOOK_SECRET: 'whsec' + '_' + 'x'.repeat(26) });
        Object.assign(value.PAYMENTS.PROVIDERS.PAYPAL, { ENABLED: true, CLIENT_ID: 'id', CLIENT_SECRET: 'secret-abcdefghijklmnopqrstuvwxyz', WEBHOOK_ID: 'wh' });
        expect(paymentTestModeFindings(value)).toHaveLength(2);
        expect(only(value)).toEqual(expect.arrayContaining([expect.stringContaining('test keys'), expect.stringContaining('MODE is not "live"')]));
        value.PAYMENTS.ALLOW_TEST_MODE = true;
        expect(only(value).filter(problem => /test keys|live/.test(problem))).toEqual([]);
        expect(productionConfigWarnings(value, { NODE_ENV: 'production' } as any)).toHaveLength(2);
        expect(productionConfigWarnings(value, { NODE_ENV: 'development' } as any)).toEqual([]);
        value.WEBHOOKS.BLOCK_PRIVATE_NETWORKS = false;
        expect(productionConfigWarnings(value, { NODE_ENV: 'production' } as any)).toEqual(expect.arrayContaining([expect.stringContaining('SSRF')]));
        value.MODULES.payments = false;
        expect(paymentTestModeFindings(value)).toEqual([]);
    });
});
