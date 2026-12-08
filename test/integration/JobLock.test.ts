import { DataSource, Like } from 'typeorm';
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
import { acquireJobLock, jobLockName, withJobLock } from '@TenshiJS/jobs/JobLock';
import { registerJob, resetJobsForTests, runJob, setJobLockSourceForTests } from '@TenshiJS/jobs/JobScheduler';
import { describeWithDb, newRunId } from '../support/testEnv';
import { deleteBillingRecordsOf } from '../support/billing';

/*
    2.1m: the lock of a job between machines. Two machines are two connections (two DataSources) to the same database: a run that finds
    the lock of its job taken is skipped, the lock is released also when the job fails, and the job of the subscriptions run by two
    machines at the same time charges a due renewal once.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const user = (name: string) => `${run}-${name}`;
let keySequence = 0;
const newKey = () => `${run}-key-${++keySequence}`;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describeWithDb('the lock of a job between machines (GET_LOCK)', () => {
    let machineA: DataSource;
    let machineB: DataSource;
    let subscriptions: SubscriptionService;
    let maintenance: PaymentMaintenance;
    let payments: PaymentService;
    const queued: number[] = [];
    const renewed: string[] = [];

    beforeAll(async () => {
        machineA = await Database.getInstance(applicationEntities(config));
        machineB = new DataSource(Database.buildOptions(config, applicationEntities(config)) as any);
        await machineB.initialize();
        subscriptions = new SubscriptionService(new SubscriptionRepository(), (provider) => provider === 'fake',
            async (subscription) => { queued.push(subscription.id); });
        payments = new PaymentService(undefined, undefined, subscriptions);
        maintenance = new PaymentMaintenance(payments);
        eventBus.on('subscription.renewed', (event: any) => { if (String(event.userId).startsWith(run)) renewed.push(String(event.userId)); }, { name: 'test:joblock:renewed' });
    });

    afterAll(async () => {
        await resetJobsForTests();
        const ids = (await machineA.getRepository(Payment).find({ where: { user_id: Like(`${run}-%`) }, select: ['id'] })).map(p => p.id);
        if (ids.length > 0) await machineA.query('DELETE FROM refunds WHERE payment_id IN (?)', [ids]);
        await machineA.getRepository(Payment).delete({ user_id: Like(`${run}-%`) });
        await deleteBillingRecordsOf(machineA, `${run}-%`);
        await machineA.getRepository(Subscription).delete({ user_id: Like(`${run}-%`) });
        await machineA.getRepository(Job).delete({ idempotency_key: Like(`%${run}%`) });
        eventBus.clear();
        PaymentProviderFactory.reset();
        await machineB.destroy();
        await Database.closeConnection();
    });

    it('the name of the lock holds the job and the database, and stays within the 64 characters of the server', () => {
        expect(jobLockName('tenshi:subscriptions', 'app')).toBe('tenshi_job_tenshi:subscriptions:app');
        const long = jobLockName('a'.repeat(80), 'app');
        expect(long.length).toBeLessThanOrEqual(64);
        expect(long).toBe(jobLockName('a'.repeat(80), 'app'));
        expect(long).not.toBe(jobLockName('a'.repeat(80), 'other'));
    });

    it('a second connection cannot take the lock while the first holds it, and it can once it is released', async () => {
        const name = `${run}-held`;
        const first = await acquireJobLock(machineA, name);
        expect(first).not.toBe('busy');
        expect(first).not.toBe('none');
        expect(await acquireJobLock(machineB, name)).toBe('busy');
        await (first as { release(): Promise<void> }).release();
        const second = await acquireJobLock(machineB, name);
        expect(second).not.toBe('busy');
        await (second as { release(): Promise<void> }).release();
    });

    it('the scheduler skips the run when another machine has the lock, runs it when free, and releases the lock when the job fails', async () => {
        const name = `${run}-sched`;
        let ran = 0;
        registerJob({ name, cron: '0 0 1 1 *', handler: () => { ran++; } });
        registerJob({ name: `${name}-broken`, cron: '0 0 1 1 *', handler: () => { throw new Error('boom'); } });
        setJobLockSourceForTests(() => machineA);

        const other = await acquireJobLock(machineB, name);
        expect(other).not.toBe('busy');
        expect(await runJob(name)).toBe('skipped');
        expect(ran).toBe(0);
        await (other as { release(): Promise<void> }).release();

        expect(await runJob(name)).toBe('done');
        expect(ran).toBe(1);

        // A job that fails gives the lock back: the other machine takes it at once
        expect(await runJob(`${name}-broken`)).toBe('failed');
        const free = await acquireJobLock(machineB, `${name}-broken`);
        expect(free).not.toBe('busy');
        await (free as { release(): Promise<void> }).release();
        setJobLockSourceForTests(null);
    });

    it('two machines run the subscriptions job at the same time over a due renewal: one charge, one new period, one renewed event', async () => {
        const ds = machineA;
        const start = await payments.startPayment({
            userId: user('renew'), customer: { id: user('renew'), email: `${user('renew')}@example.com` }, amount: 700, currency: 'USD', description: 'pro',
            provider: 'fake', flow: 'direct', purpose: 'subscription', planCode: 'pro', paymentMethodToken: FAKE_TOKENS.SUCCESS, idempotencyKey: newKey(),
        });
        expect(start).toBeDefined();
        const sub = await ds.getRepository(Subscription).findOneByOrFail({ user_id: user('renew') });
        // The period ended 5 minutes ago and began 30 days before (so the period of the renewal never shares its second with the first one)
        const began = new Date(Date.now() - 30 * 86_400_000);
        await ds.query('UPDATE subscriptions SET current_period_start = ?, current_period_end = ?, payment_method_ref = ? WHERE id = ?', [began, new Date(Date.now() - 5 * 60_000), FAKE_TOKENS.SUCCESS, sub.id]);
        await ds.query('UPDATE subscription_periods SET period_start = ? WHERE subscription_id = ?', [began, sub.id]);
        const periodsBefore = Number((await ds.query('SELECT COUNT(*) AS n FROM subscription_periods WHERE subscription_id = ?', [sub.id]))[0].n);
        const chargesBefore = await ds.getRepository(Payment).count({ where: { user_id: user('renew'), purpose: 'renewal' } });
        queued.length = 0;

        // What the job of a machine does: the maintenance, the events and the charges the queue would run (slow enough to overlap)
        const machineRun = (dataSource: DataSource) => withJobLock(dataSource, 'tenshi:subscriptions', async () => {
            const { events } = await subscriptions.runMaintenance();
            await events.publish();
            await sleep(400);
            for (const id of queued.filter(queuedId => queuedId === sub.id)) await maintenance.chargeRenewal(id);
        });
        const results = await Promise.all([machineRun(machineA), machineRun(machineB)]);

        expect(results.filter(result => result.ran)).toHaveLength(1);
        expect(queued.filter(id => id === sub.id)).toHaveLength(1);
        expect(await ds.getRepository(Payment).count({ where: { user_id: user('renew'), purpose: 'renewal' } })).toBe(chargesBefore + 1);
        expect(Number((await ds.query('SELECT COUNT(*) AS n FROM subscription_periods WHERE subscription_id = ?', [sub.id]))[0].n)).toBe(periodsBefore + 1);
        expect(renewed.filter(who => who === user('renew'))).toHaveLength(1);

        // The idempotency by date still holds: the job running again (alone) renews nothing more
        const again = await machineRun(machineB);
        expect(again.ran).toBe(true);
        expect(await ds.getRepository(Payment).count({ where: { user_id: user('renew'), purpose: 'renewal' } })).toBe(chargesBefore + 1);
        expect(renewed.filter(who => who === user('renew'))).toHaveLength(1);
    });
});
