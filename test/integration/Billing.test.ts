import { In, Like, MoreThanOrEqual } from 'typeorm';
import { PaymentEvent } from '@TenshiJS/entity/PaymentEvent';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { Subscription } from '@TenshiJS/entity/Subscription';
import { UsageCounter } from '@TenshiJS/entity/UsageCounter';
import { Payment } from '@TenshiJS/entity/Payment';
import { Refund } from '@TenshiJS/entity/Refund';
import { Job } from '@TenshiJS/entity/Job';
import { QuotaRepository } from '@TenshiJS/billing/QuotaRepository';
import { QuotaService } from '@TenshiJS/billing/QuotaService';
import { SubscriptionRepository } from '@TenshiJS/billing/SubscriptionRepository';
import { SubscriptionService } from '@TenshiJS/billing/SubscriptionService';
import { PaymentService } from '@TenshiJS/payments/PaymentService';
import { PaymentMaintenance } from '@TenshiJS/payments/PaymentMaintenance';
import { FakeProvider, FAKE_TOKENS } from '@TenshiJS/payments/providers/FakeProvider';
import { PaymentProviderFactory } from '@TenshiJS/payments/PaymentProviderFactory';
import { eventBus } from '@TenshiJS/events/EventBus';
import { Plan } from '@TenshiJS/entity/Plan';
import { PlanPrice } from '@TenshiJS/entity/PlanPrice';
import { PlanLimit } from '@TenshiJS/entity/PlanLimit';
import { getPlanCatalog } from '@TenshiJS/billing/PlanCatalog';
import { applicationEntities } from '@TenshiJS/app/Entities';
import { describeWithDb, newRunId } from '../support/testEnv';
import { deleteBillingRecordsOf, useSamplePlanQuota } from '../support/billing';

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const user = (name: string) => `${run}-${name}`;
/** A new Idempotency-Key for each payment or refund (: it is required) */
let keySequence = 0;
const newKey = () => `${run}-key-${++keySequence}`;
/** A second paid plan of this run, in the database (the plans no longer live in the configuration) */
const PLUS = `plus-${run}`;
const PRICES: Record<string, number> = { pro: 700, [PLUS]: 1500 };

describeWithDb('billing against MariaDB: atomic quotas, subscriptions moved by payments, renewals, reconciliation', () => {
    const events: string[] = [];
    let renewalsQueued: number[] = [];
    let subscriptions: SubscriptionService;
    let payments: PaymentService;
    let undoSampleQuota: (() => Promise<void>) | null = null;

    beforeAll(async () => {
        await Database.getInstance(applicationEntities(config));
        // A second paid plan, to change plans (with a free trial of 7 days)
        const ds = await Database.getInstance();
        const plan = await ds.getRepository(Plan).save(Object.assign(new Plan(), { code: PLUS, name: 'Plus', is_public: true, sort_order: 9 }));
        await ds.getRepository(PlanPrice).save(Object.assign(new PlanPrice(), { plan_id: plan.id, type: 'recurring', amount: 1500, currency: 'USD',
                                                                                 interval: 'month', interval_count: 1, trial_days: 7 }));
        await ds.getRepository(PlanLimit).save(Object.assign(new PlanLimit(), { plan_id: plan.id, metric: 'exports_per_month', limit_value: 50 }));
        undoSampleQuota = await useSamplePlanQuota(ds);
        getPlanCatalog().invalidate();
        subscriptions = new SubscriptionService(new SubscriptionRepository(), (provider) => provider === 'fake',
            async (subscription) => { renewalsQueued.push(subscription.id); });
        payments = new PaymentService(undefined, undefined, subscriptions);
        for (const name of ['payment.succeeded', 'payment.failed', 'payment.refunded', 'subscription.activated', 'subscription.renewed',
                            'subscription.past_due', 'subscription.canceled', 'subscription.expired'] as const) {
            eventBus.on(name, (event: any) => { if (String(event.userId).startsWith(run)) events.push(name); }, { name: `test:${name}` });
        }
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        const plusPlan = await ds.getRepository(Plan).findOneBy({ code: PLUS });
        if (plusPlan) {
            await ds.getRepository(PlanLimit).delete({ plan_id: plusPlan.id });
            await ds.getRepository(PlanPrice).delete({ plan_id: plusPlan.id });
            await ds.getRepository(Plan).delete({ id: plusPlan.id });
        }
        await undoSampleQuota?.();
        getPlanCatalog().invalidate();
        const ids = (await ds.getRepository(Payment).find({ where: { user_id: Like(`${run}-%`) }, select: ['id'] })).map(p => p.id);
        if (ids.length > 0) await ds.getRepository(Refund).delete({ payment_id: In(ids) });
        await ds.getRepository(Payment).delete({ user_id: Like(`${run}-%`) });
        await deleteBillingRecordsOf(ds, `${run}-%`);
        await ds.getRepository(Subscription).delete({ user_id: Like(`${run}-%`) });
        await ds.getRepository(UsageCounter).delete({ owner_id: Like(`${run}-%`) });
        await ds.getRepository(Job).delete({ idempotency_key: Like(`%${run}%`) });
        eventBus.clear();
        PaymentProviderFactory.reset();
        await Database.closeConnection();
    });

    const start = (who: string, plan: string, token: string = FAKE_TOKENS.SUCCESS, flow: string = 'direct', extra: object = {}) => payments.startPayment({
        userId: user(who), customer: { id: user(who), email: `${user(who)}@example.com` }, amount: PRICES[plan],
        currency: 'USD', description: plan, provider: 'fake', flow, purpose: 'subscription', planCode: plan, paymentMethodToken: token,
        idempotencyKey: newKey(), ...extra,
    });

    it('30 requests at the same time never go over the limit (the limit is in the condition of the UPDATE)', async () => {
        const repository = new QuotaRepository();
        const results = await Promise.all(Array.from({ length: 30 }, () => repository.consume(user('quota'), 'actions_per_day', '2026-11-24', 1, 5)));
        expect(results.filter(Boolean)).toHaveLength(5);
        expect(await repository.countOf(user('quota'), 'actions_per_day', '2026-11-24')).toBe(5);
        expect(await repository.consume(user('quota'), 'actions_per_day', '2026-11-24', 1, 6)).toBe(true);
        await repository.release(user('quota'), 'actions_per_day', '2026-11-24', 10);
        expect(await repository.countOf(user('quota'), 'actions_per_day', '2026-11-24')).toBe(0);

        const quotas = new QuotaService(repository, (userId) => subscriptions.planCodeOf(userId));
        const twice = await Promise.all(Array.from({ length: 12 }, () => quotas.consumeQuota(user('quota'), 'exports_per_month')));
        expect(twice.filter(result => result.allowed)).toHaveLength(5);
        const exports = (await quotas.usageOf(user('quota'))).metrics.find(metric => metric.metric === 'exports_per_month');
        expect(exports).toEqual(expect.objectContaining({ used: 5, remaining: 0, limit: 5 }));
    });

    it('a direct payment that succeeds activates the plan; paying it again renews from the end; another plan replaces it', async () => {
        const first = await start('pay', 'pro');
        expect(first.payment.status).toBe('succeeded');
        const active = await subscriptions.current(user('pay'));
        expect(active).toEqual(expect.objectContaining({ plan_code: 'pro', status: 'active', current_owner: user('pay'), payment_method_ref: FAKE_TOKENS.SUCCESS }));
        expect(first.payment.subscription_id).toBe(active!.id);
        expect(await subscriptions.planCodeOf(user('pay'))).toBe('pro');

        const second = await payments.startPayment({ userId: user('pay'), customer: { id: user('pay'), email: null }, amount: 700, currency: 'USD',
            description: 'pro', provider: 'fake', flow: 'direct', purpose: 'renewal', planCode: 'pro', subscriptionId: active!.id, paymentMethodToken: FAKE_TOKENS.SUCCESS,
            idempotencyKey: newKey() });
        const renewed = await subscriptions.current(user('pay'));
        expect(renewed!.id).toBe(active!.id);
        expect(new Date(renewed!.current_period_end).getTime()).toBeGreaterThan(new Date(active!.current_period_end).getTime() + 25 * 86_400_000);
        expect(second.payment.subscription_id).toBe(active!.id);

        await start('pay', PLUS);
        const replaced = await subscriptions.current(user('pay'));
        expect(replaced).toEqual(expect.objectContaining({ plan_code: PLUS, status: 'active' }));
        const old = await (await Database.getInstance()).getRepository(Subscription).findOneByOrFail({ id: active!.id });
        expect(old).toEqual(expect.objectContaining({ status: 'canceled', current_owner: null, cancel_reason: 'plan_replaced' }));
        // The new one knows which it replaces (the metrics count neither as a lost customer nor as a new one)
        expect(replaced!.replaces_subscription_id).toBe(active!.id);
        expect(active!.replaces_subscription_id).toBeNull();
        expect(events).toEqual(expect.arrayContaining(['payment.succeeded', 'subscription.activated', 'subscription.renewed', 'subscription.expired']));
    });

    it('the database allows one current subscription per user', async () => {
        const repository = new SubscriptionRepository();
        const now = new Date();
        const row = { user_id: user('unique'), plan_code: 'pro', status: 'active' as const, current_owner: user('unique'), current_period_start: now,
                      current_period_end: now, cancel_at_period_end: false, created_date: now, updated_date: now };
        await repository.saveSubscription(row);
        await expect(repository.saveSubscription(row)).rejects.toThrow();
        await repository.saveSubscription({ ...row, status: 'expired', current_owner: null });
        await repository.saveSubscription({ ...row, status: 'canceled', current_owner: null });
    });

    it('a free trial starts once per plan and user, only without a current subscription', async () => {
        const trial = await subscriptions.startTrial(user('trial'), PLUS);
        expect(trial!.subscription).toEqual(expect.objectContaining({ status: 'trialing', plan_code: PLUS }));
        await trial!.events.publish();
        expect(await subscriptions.startTrial(user('trial'), PLUS)).toBeNull();
        expect(await subscriptions.startTrial(user('trial'), 'pro')).toBeNull();
        expect(await subscriptions.startTrial(user('nobody'), 'missing')).toBeNull();
    });

    it('maintenance: canceled at the end, renewal queued with a saved method, past_due without one, expired after the grace days', async () => {
        const ds = await Database.getInstance();
        const past = new Date(Date.now() - 1000);
        await start('cancel', 'pro');
        await subscriptions.cancelAtPeriodEnd(user('cancel'));
        await expect(subscriptions.cancelAtPeriodEnd(user('cancel'))).rejects.toThrow(/already ends/);
        await expect(subscriptions.cancelAtPeriodEnd(user('nobody-here'))).rejects.toThrow(/no current subscription/);
        await start('saved', 'pro');
        await start('manual', 'pro', '', 'manual', { provider: 'manual', paymentMethodToken: null });
        const manualPayment = await ds.getRepository(Payment).findOneByOrFail({ user_id: user('manual') });
        await payments.applyStatus(manualPayment.id, { status: 'succeeded' });
        await ds.query('UPDATE subscriptions SET current_period_end = ? WHERE user_id IN (?)', [past, [user('cancel'), user('saved'), user('manual')]]);

        renewalsQueued = [];
        const { result, events: pending } = await subscriptions.runMaintenance();
        await pending.publish();
        expect(result.canceled).toBeGreaterThanOrEqual(1);
        expect(result.renewalsQueued).toBeGreaterThanOrEqual(1);
        expect(result.pastDue).toBeGreaterThanOrEqual(1);
        expect((await ds.getRepository(Subscription).findOneByOrFail({ user_id: user('cancel') })).status).toBe('canceled');
        const saved = await subscriptions.current(user('saved'));
        expect(renewalsQueued).toContain(saved!.id);
        expect((await subscriptions.current(user('manual')))!.status).toBe('past_due');

        // The grace days pass
        await ds.query('UPDATE subscriptions SET past_due_since = ? WHERE user_id = ?', [new Date(Date.now() - (config.PLANS.GRACE_DAYS + 1) * 86_400_000), user('manual')]);
        expect((await subscriptions.runMaintenance()).result.expired).toBeGreaterThanOrEqual(1);
        expect(await subscriptions.current(user('manual'))).toBeNull();
        expect(await subscriptions.planCodeOf(user('manual'))).toBe('free');
    });

    it('the renewal job charges the saved method: success renews, a decline sets past_due', async () => {
        const ds = await Database.getInstance();
        const maintenance = new PaymentMaintenance(payments);
        const before = await subscriptions.current(user('saved'));
        await maintenance.chargeRenewal(before!.id);
        const after = await subscriptions.current(user('saved'));
        expect(after!.status).toBe('active');
        expect(new Date(after!.current_period_end).getTime()).toBeGreaterThan(Date.now() + 25 * 86_400_000);
        // Not due any more: nothing happens
        await maintenance.chargeRenewal(before!.id);
        expect(await ds.getRepository(Payment).count({ where: { user_id: user('saved'), purpose: 'renewal' } })).toBe(1);

        // Another period end (the renewal of each period has its own idempotency key)
        await ds.query('UPDATE subscriptions SET current_period_end = ?, payment_method_ref = ? WHERE id = ?', [new Date(Date.now() - 5 * 60_000), FAKE_TOKENS.DECLINE, before!.id]);
        await maintenance.chargeRenewal(before!.id);
        expect((await subscriptions.current(user('saved')))!.status).toBe('past_due');
        expect(events).toContain('subscription.past_due');
        await maintenance.chargeRenewal(999999999);
    });

    it('applyStatus: an amount that differs never succeeds; a final payment refuses a late state; refunds add up', async () => {
        const started = await start('refund', 'pro', '', 'redirect', { paymentMethodToken: null });
        expect(started.payment.status).toBe('pending');
        expect(started.nextAction.type).toBe('redirect');
        const mismatch = await payments.applyStatus(started.payment.id, { status: 'succeeded', amount: 1 });
        expect(mismatch.payment).toEqual(expect.objectContaining({ status: 'failed', failure_reason: 'amount_mismatch' }));
        await expect(payments.applyStatus(started.payment.id, { status: 'succeeded' })).rejects.toThrow(/cannot go from failed to succeeded/);
        expect((await payments.applyStatus(started.payment.id, { status: 'failed' })).changed).toBe(false);
        await expect(payments.applyStatus(999999999, { status: 'failed' })).rejects.toThrow(/does not exist/);

        const paid = (await start('refund', 'pro')).payment;
        await expect(payments.refund('admin', paid.id, 800, null, undefined, newKey())).rejects.toThrow(/At most 700/);
        await expect(payments.refund('admin', paid.id, 0, null, undefined, newKey())).rejects.toThrow(/positive whole number/);
        const partial = await payments.refund('admin', paid.id, 200, 'part', undefined, newKey());
        expect(partial.payment).toEqual(expect.objectContaining({ status: 'partially_refunded', amount_refunded: 200 }));
        const failed = await payments.refund('admin', paid.id, 100, 'fake_fail', undefined, newKey());
        expect(failed.refund.status).toBe('failed');
        expect(failed.payment.status).toBe('partially_refunded');
        const rest = await payments.refund('admin', paid.id, null, null, undefined, newKey());
        expect(rest.payment).toEqual(expect.objectContaining({ status: 'refunded', amount_refunded: 700 }));
        await expect(payments.refund('admin', paid.id, null, null, undefined, newKey())).rejects.toThrow(/Only a succeeded payment/);
        expect((await payments.refundsOf(paid.id)).map(refund => refund.status)).toEqual(['succeeded', 'failed', 'succeeded']);
        expect(events).toEqual(expect.arrayContaining(['payment.failed', 'payment.refunded']));
    });

    it('the reconciliation applies what the provider says; abandoned payments are canceled', async () => {
        const ds = await Database.getInstance();
        const maintenance = new PaymentMaintenance(payments);
        const pending = (await start('reconcile', 'pro', '', 'redirect', { paymentMethodToken: null })).payment;
        const abandoned = (await start('reconcile', 'pro', '', 'embedded', { paymentMethodToken: null })).payment;
        // The customer paid, but the webhook never arrived: the provider knows
        await (PaymentProviderFactory.forName('fake') as FakeProvider).parseWebhook(FakeProvider_signed(pending.provider_payment_id!));
        await ds.query('UPDATE payments SET created_date = ? WHERE id = ?', [new Date(Date.now() - 60 * 60_000), pending.id]);
        await ds.query('UPDATE payments SET created_date = ? WHERE id = ?', [new Date(Date.now() - (config.PAYMENTS.PENDING_EXPIRE_HOURS + 1) * 3_600_000), abandoned.id]);
        const reconciled = await maintenance.reconcile();
        expect(reconciled.changed).toBeGreaterThanOrEqual(1);
        expect((await ds.getRepository(Payment).findOneByOrFail({ id: pending.id })).status).toBe('succeeded');
        expect(await maintenance.expireAbandoned()).toBeGreaterThanOrEqual(1);
        expect((await ds.getRepository(Payment).findOneByOrFail({ id: abandoned.id }))).toEqual(expect.objectContaining({ status: 'canceled', failure_reason: 'abandoned' }));
    });
});

describeWithDb('billing against MariaDB: subscriptions the provider renews by itself (its webhooks)', () => {
    let ds: import('typeorm').DataSource;

    beforeAll(async () => {
        ds = await Database.getInstance(applicationEntities(config));
    });

    afterAll(async () => {
        await ds.getRepository(PaymentEvent).delete({ provider_event_id: Like(`${run}%`) });
        await ds.getRepository(Job).delete({ type: 'payments.process_event', created_date: MoreThanOrEqual(new Date(Date.now() - 600_000)) });
        await ds.getRepository(Payment).delete({ user_id: Like(`${run}-%`) });
        await deleteBillingRecordsOf(ds, `${run}-%`);
        await ds.getRepository(Subscription).delete({ user_id: Like(`${run}-%`) });
        await Database.closeConnection();
    });

    it('renewed extends the period and records the charge; failed sets past_due; canceled ends it; unknown ones are ignored', async () => {
        const { paymentServices, runSubscriptionMaintenance, runPaymentReconciliation } = require('@TenshiJS/payments');
        const services = paymentServices();
        const now = new Date();
        const subscription = await new SubscriptionRepository().saveSubscription({
            user_id: user('managed'), plan_code: 'pro', status: 'active', current_owner: user('managed'), current_period_start: now,
            current_period_end: new Date(now.getTime() + 86_400_000), cancel_at_period_end: false, provider: 'fake',
            provider_subscription_id: `fake_sub_${run}`, created_date: now, updated_date: now,
        });
        const send = async (id: string, type: string, data: Record<string, unknown>) => {
            const { body, headers } = FakeProvider.signedWebhook(String(config.PAYMENTS.PROVIDERS.FAKE.WEBHOOK_SECRET), { id: `${run}-${id}`, type, data });
            expect(await services.webhooks.receive('fake', { rawBody: Buffer.from(body), headers })).toEqual({ received: 1, duplicates: 0 });
            const row = await ds.getRepository(PaymentEvent).findOneByOrFail({ provider_event_id: `${run}-${id}` });
            await services.webhooks.processEvent(row.id);
            // Processing twice changes nothing
            await services.webhooks.processEvent(row.id);
            return ds.getRepository(PaymentEvent).findOneByOrFail({ id: row.id });
        };

        expect((await send('renewed', 'subscription.renewed', { subscription_id: `fake_sub_${run}`, amount: 700, currency: 'usd', payment_id: 'fake_pay_r1' })).status).toBe('processed');
        const renewed = await ds.getRepository(Subscription).findOneByOrFail({ id: subscription.id });
        expect(new Date(renewed.current_period_end).getTime()).toBeGreaterThan(now.getTime() + 25 * 86_400_000);
        expect(await ds.getRepository(Payment).findOneBy({ user_id: user('managed'), purpose: 'renewal' })).toEqual(
            expect.objectContaining({ status: 'succeeded', amount: 700, currency: 'USD', subscription_id: subscription.id }));

        // 2.1v: a failure told while the period is paid is an old one: it takes nothing from who already paid
        expect((await send('late', 'subscription.failed', { subscription_id: `fake_sub_${run}` })).status).toBe('ignored');
        expect((await ds.getRepository(Subscription).findOneByOrFail({ id: subscription.id })).status).toBe('active');
        await ds.query('UPDATE subscriptions SET current_period_start = ?, current_period_end = ? WHERE id = ?', [new Date(Date.now() - 30 * 86_400_000), new Date(), subscription.id]);
        expect((await send('failed', 'subscription.failed', { subscription_id: `fake_sub_${run}` })).status).toBe('processed');
        expect((await ds.getRepository(Subscription).findOneByOrFail({ id: subscription.id })).status).toBe('past_due');
        expect((await send('canceled', 'subscription.canceled', { subscription_id: `fake_sub_${run}` })).status).toBe('processed');
        expect((await ds.getRepository(Subscription).findOneByOrFail({ id: subscription.id }))).toEqual(expect.objectContaining({ status: 'canceled', current_owner: null }));

        expect((await send('unknown-sub', 'subscription.renewed', { subscription_id: 'fake_sub_nobody' })).status).toBe('ignored');
        expect((await send('no-sub', 'subscription.failed', {})).status).toBe('ignored');
        await expect(services.webhooks.processEvent(999999999)).rejects.toThrow(/does not exist/);

        // The scheduled jobs of the app run without errors on this database
        await expect(runSubscriptionMaintenance()).resolves.toEqual(expect.objectContaining({ expired: expect.any(Number) }));
        await expect(runPaymentReconciliation()).resolves.toBeUndefined();
    });
});

/** A signed fake webhook that marks [paymentId] as paid at the fake provider. */
function FakeProvider_signed(paymentId: string) {
    const { body, headers } = FakeProvider.signedWebhook(String(config.PAYMENTS.PROVIDERS.FAKE.WEBHOOK_SECRET), { id: `evt_${paymentId}`, type: 'payment.succeeded', data: { payment_id: paymentId } });
    return { rawBody: Buffer.from(body), headers };
}
