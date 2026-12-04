import { Like } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { Subscription } from '@TenshiJS/entity/Subscription';
import { Payment } from '@TenshiJS/entity/Payment';
import { Job } from '@TenshiJS/entity/Job';
import { SubscriptionRepository } from '@TenshiJS/billing/SubscriptionRepository';
import { SubscriptionService } from '@TenshiJS/billing/SubscriptionService';
import { PaymentService } from '@TenshiJS/payments/PaymentService';
import { PaymentMaintenance } from '@TenshiJS/payments/PaymentMaintenance';
import { FAKE_TOKENS } from '@TenshiJS/payments/providers/FakeProvider';
import { PaymentProviderFactory } from '@TenshiJS/payments/PaymentProviderFactory';
import { eventBus } from '@TenshiJS/events/EventBus';
import { applicationEntities } from '@TenshiJS/app/Entities';
import { subscriptionToResponse } from '@TenshiJS/builtin/payments/dtos/PaymentDTO';
import { describeWithDb, newRunId } from '../support/testEnv';
import { deleteBillingRecordsOf } from '../support/billing';

/*
    B9 against MariaDB: a failed renewal charge is retried on the days of PLANS.RETRY_DAYS (by date, claimed once), the dates of
    /me/subscription come from stored dates, and the notice before the end of a trial is published once. The maintenance job is
    run "late" on purpose (a longer interval only delays what is due; nothing is skipped nor repeated).
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const user = (name: string) => `${run}-${name}`;
let keySequence = 0;
const newKey = () => `${run}-key-${++keySequence}`;
const DAY = 86_400_000;

describeWithDb('billing retries and trial notices (B9)', () => {
    const events: Array<{ name: string; payload: any }> = [];
    const queued: Array<{ id: number; attempts: number }> = [];
    let subscriptions: SubscriptionService;
    let payments: PaymentService;
    let maintenance: PaymentMaintenance;
    const savedPlans = { RETRY_DAYS: [...config.PLANS.RETRY_DAYS], TRIAL_NOTICE_DAYS: config.PLANS.TRIAL_NOTICE_DAYS, GRACE_DAYS: config.PLANS.GRACE_DAYS };

    beforeAll(async () => {
        await Database.getInstance(applicationEntities(config));
        config.PLANS.GRACE_DAYS = 3;
        config.PLANS.RETRY_DAYS = [1, 2];
        config.PLANS.TRIAL_NOTICE_DAYS = 3;
        subscriptions = new SubscriptionService(new SubscriptionRepository(), (provider) => provider === 'fake',
            async (subscription) => { queued.push({ id: subscription.id, attempts: Number(subscription.renewal_attempts) }); });
        payments = new PaymentService(undefined, undefined, subscriptions);
        maintenance = new PaymentMaintenance(payments);
        for (const name of ['subscription.renewal_failed', 'subscription.trial_ending', 'subscription.past_due'] as const) {
            eventBus.on(name, (event: any) => { if (String(event.userId).startsWith(run)) events.push({ name, payload: event }); }, { name: `test:b9:${name}` });
        }
    });

    afterAll(async () => {
        Object.assign(config.PLANS, savedPlans);
        const ds = await Database.getInstance();
        const ids = (await ds.getRepository(Payment).find({ where: { user_id: Like(`${run}-%`) }, select: ['id'] })).map(p => p.id);
        if (ids.length > 0) await ds.query('DELETE FROM refunds WHERE payment_id IN (?)', [ids]);
        await ds.getRepository(Payment).delete({ user_id: Like(`${run}-%`) });
        await deleteBillingRecordsOf(ds, `${run}-%`);
        await ds.getRepository(Subscription).delete({ user_id: Like(`${run}-%`) });
        await ds.getRepository(Job).delete({ idempotency_key: Like(`%${run}%`) });
        eventBus.clear();
        PaymentProviderFactory.reset();
        await Database.closeConnection();
    });

    const start = (who: string) => payments.startPayment({
        userId: user(who), customer: { id: user(who), email: `${user(who)}@example.com` }, amount: 700, currency: 'USD', description: 'pro',
        provider: 'fake', flow: 'direct', purpose: 'subscription', planCode: 'pro', paymentMethodToken: FAKE_TOKENS.SUCCESS, idempotencyKey: newKey(),
    });
    const published = async (work: () => Promise<{ events: { publish(): Promise<void> } } | any>) => { const result = await work(); await result.events?.publish(); return result; };
    const row = async (who: string) => (await (await Database.getInstance()).getRepository(Subscription).findOneByOrFail({ user_id: user(who) }));

    it('a declined renewal is retried on day 1 and day 2 (once each, even when the job runs late or twice) and a retry that works renews', async () => {
        const ds = await Database.getInstance();
        await start('late');
        const first = await row('late');
        await ds.query('UPDATE subscriptions SET current_period_end = ?, payment_method_ref = ? WHERE id = ?', [new Date(Date.now() - 5 * 60_000), FAKE_TOKENS.DECLINE, first.id]);
        await maintenance.chargeRenewal(first.id);
        let sub = await row('late');
        expect(sub).toEqual(expect.objectContaining({ status: 'past_due', renewal_attempts: 0 }));
        const failed = events.filter(event => event.name === 'subscription.renewal_failed');
        expect(failed).toHaveLength(1);
        expect(failed[0].payload).toEqual(expect.objectContaining({ attempt: 0, canRetry: true }));
        expect(new Date(failed[0].payload.nextRetryAt).getTime()).toBe(new Date(sub.past_due_since as Date).getTime() + DAY);
        expect(new Date(failed[0].payload.graceEndsAt).getTime()).toBe(new Date(sub.past_due_since as Date).getTime() + 3 * DAY);

        // The dates of /me/subscription
        expect(subscriptionToResponse(sub)).toEqual(expect.objectContaining({ trial_ends_at: null, grace_ends_at: new Date(new Date(sub.past_due_since as Date).getTime() + 3 * DAY),
                                                                        next_retry_at: new Date(new Date(sub.past_due_since as Date).getTime() + DAY), renewal_attempts: 0 }));

        // Not due yet: nothing is queued
        queued.length = 0;
        expect((await published(() => subscriptions.runMaintenance())).result.retriesQueued).toBe(0);
        expect(queued.filter(item => item.id === sub.id)).toHaveLength(0);

        // Day 1 passes (the job ran 3 hours late): retry 1 is queued exactly once, however many times the job runs
        await ds.query('UPDATE subscriptions SET past_due_since = ? WHERE id = ?', [new Date(Date.now() - DAY - 3 * 3_600_000), sub.id]);
        await published(() => subscriptions.runMaintenance());
        await published(() => subscriptions.runMaintenance());
        expect(queued.filter(item => item.id === sub.id)).toEqual([{ id: sub.id, attempts: 1 }]);
        expect((await row('late')).renewal_attempts).toBe(1);
        await maintenance.chargeRenewal(sub.id);
        await maintenance.chargeRenewal(sub.id);
        expect(await ds.getRepository(Payment).count({ where: { user_id: user('late'), purpose: 'renewal' } })).toBe(2);
        expect(events.filter(event => event.name === 'subscription.renewal_failed').map(event => event.payload.attempt)).toEqual([0, 1]);
        sub = await row('late');
        expect(subscriptionToResponse(sub).next_retry_at).toEqual(new Date(new Date(sub.past_due_since as Date).getTime() + 2 * DAY));

        // Day 2 passes: retry 2; the card works now: it renews and the late state is cleared
        await ds.query('UPDATE subscriptions SET past_due_since = ?, payment_method_ref = ? WHERE id = ?', [new Date(Date.now() - 2 * DAY - 60_000), FAKE_TOKENS.SUCCESS, sub.id]);
        await published(() => subscriptions.runMaintenance());
        expect(queued.filter(item => item.id === sub.id).map(item => item.attempts)).toEqual([1, 2]);
        await maintenance.chargeRenewal(sub.id);
        sub = await row('late');
        expect(sub).toEqual(expect.objectContaining({ status: 'active', past_due_since: null }));
        expect(subscriptionToResponse(sub)).toEqual(expect.objectContaining({ next_retry_at: null, grace_ends_at: null }));
    });

    it('no retry without a saved method, none after the retry days, and the grace days still end it', async () => {
        const ds = await Database.getInstance();
        await start('nomethod');
        const sub = await row('nomethod');
        await ds.query('UPDATE subscriptions SET status = ?, past_due_since = ?, payment_method_ref = NULL WHERE id = ?', ['past_due', new Date(Date.now() - 2 * DAY), sub.id]);
        queued.length = 0;
        await published(() => subscriptions.runMaintenance());
        expect(queued.filter(item => item.id === sub.id)).toHaveLength(0);
        expect(subscriptionToResponse(await row('nomethod')).next_retry_at).toBeNull();
        // A job that ran many days late still expires it once (by date)
        await ds.query('UPDATE subscriptions SET past_due_since = ? WHERE id = ?', [new Date(Date.now() - 9 * DAY), sub.id]);
        expect((await published(() => subscriptions.runMaintenance())).result.expired).toBeGreaterThanOrEqual(1);
        expect((await ds.getRepository(Subscription).findOneByOrFail({ id: sub.id })).status).toBe('expired');
        expect((await published(() => subscriptions.runMaintenance())).result.expired).toBe(0);
    });

    it('a free trial is announced once, PLANS.TRIAL_NOTICE_DAYS before it ends', async () => {
        const ds = await Database.getInstance();
        await start('trial');
        const sub = await row('trial');
        await ds.query('UPDATE subscriptions SET status = ?, current_period_end = ? WHERE id = ?', ['trialing', new Date(Date.now() + 10 * DAY), sub.id]);
        await published(() => subscriptions.runMaintenance());
        expect(events.filter(event => event.name === 'subscription.trial_ending' && event.payload.subscriptionId === sub.id)).toHaveLength(0);
        const endsAt = new Date(Date.now() + 2 * DAY);
        await ds.query('UPDATE subscriptions SET current_period_end = ? WHERE id = ?', [endsAt, sub.id]);
        await published(() => subscriptions.runMaintenance());
        await published(() => subscriptions.runMaintenance());
        const notices = events.filter(event => event.name === 'subscription.trial_ending' && event.payload.subscriptionId === sub.id);
        expect(notices).toHaveLength(1);
        expect(new Date(notices[0].payload.trialEndsAt).getTime()).toBe(new Date((await row('trial')).current_period_end).getTime());
        expect(subscriptionToResponse(await row('trial')).trial_ends_at).toEqual(new Date((await row('trial')).current_period_end));
        // With the notice off nothing is announced
        config.PLANS.TRIAL_NOTICE_DAYS = 0;
        await start('trial2');
        const other = await row('trial2');
        await ds.query('UPDATE subscriptions SET status = ?, current_period_end = ? WHERE id = ?', ['trialing', endsAt, other.id]);
        await published(() => subscriptions.runMaintenance());
        expect(events.filter(event => event.name === 'subscription.trial_ending' && event.payload.subscriptionId === other.id)).toHaveLength(0);
        config.PLANS.TRIAL_NOTICE_DAYS = 3;
    });
});
