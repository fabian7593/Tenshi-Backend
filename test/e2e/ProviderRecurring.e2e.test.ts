import request from 'supertest';
import { Express } from 'express';
import { In, Like, MoreThanOrEqual } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Log } from '@TenshiJS/entity/Log';
import { Payment } from '@TenshiJS/entity/Payment';
import { Subscription } from '@TenshiJS/entity/Subscription';
import { FAKE_TOKENS } from '@TenshiJS/payments/providers/FakeProvider';
import { PaymentProviderFactory } from '@TenshiJS/payments/PaymentProviderFactory';
import { runSubscriptionMaintenance } from '@TenshiJS/payments';
import { systemContext } from '@TenshiJS/events/EventContext';
import { organizationSuspensionService } from '@TenshiJS/builtin/organization/services/OrganizationSuspensionService';
import { organizationClosingService } from '@TenshiJS/builtin/organization/services/OrganizationClosingService';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { useDirectAdd } from '../support/directAdd';
import { deleteBillingRecordsOf, deleteNoticesOf } from '../support/billing';

/*
    Phase 2.1n: a company with a subscription that the PROVIDER renews by itself (Stripe, PayPal "automatic"), with provider doubles.
      - suspending pauses it at the provider; reactivating resumes it (Stripe: the next charge is the new end of the period) or ends it
        (PayPal: it cannot move its date), and a provider that fails never stops the suspension: the job finishes it;
      - closing a company ends the subscription at the provider (at once, or the charges stop when the closing is scheduled);
      - a provider with no way to pause is ended.
    It only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
config.TENANCY.MODE = 'multi';
useDirectAdd();

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const DAY = 86_400_000;

/** A provider double: the calls it got, and what it does with them. */
function double(name: string, behavior: { resume?: 'resumed' | 'ended'; failPause?: number; noPause?: boolean } = {}) {
    const calls: Array<[string, ...unknown[]]> = [];
    let pauseFailures = behavior.failPause ?? 0;
    const provider: any = {
        name,
        capabilities: () => ({ flows: ['redirect'], refunds: true, partialRefunds: true, subscriptions: true, recurringCharges: false, setupPaymentMethod: false, webhooks: 'signed' }),
        resumeRecurring: jest.fn(async (id: string, options: { nextBillingAt: Date | null }) => {
            calls.push(['resume', id, options.nextBillingAt?.toISOString() ?? null]);
            return { outcome: behavior.resume ?? 'resumed' };
        }),
        cancelSubscription: jest.fn(async (id: string) => { calls.push(['cancel', id]); }),
        cancelSubscriptionAtPeriodEnd: jest.fn(async (id: string) => { calls.push(['cancel_at_period_end', id]); }),
    };
    if (!behavior.noPause) {
        provider.pauseRecurring = jest.fn(async (id: string) => {
            if (pauseFailures > 0) { pauseFailures--; throw new Error('the provider is down'); }
            calls.push(['pause', id]);
        });
    }
    return { provider, calls };
}

describeWithDb('e2e 2.1n: the provider that renews a subscription by itself, suspended and closed companies', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    let keySequence = 0;
    const newKey = () => `${run}-key-${++keySequence}`;
    const stripe = double('stripe');
    const paypal = double('paypal', { resume: 'ended' });
    const savedProviders = { ...config.PAYMENTS.PROVIDERS };
    const row = async (org: string) => (await (await Database.getInstance()).query('SELECT * FROM subscriptions WHERE tenant_id = ? ORDER BY id DESC LIMIT 1', [orgs[org]]))[0];

    async function auditCount(action: string, subscriptionId: number): Promise<number> {
        for (let attempt = 0; attempt < 30; attempt++) {
            const rows = await (await Database.getInstance()).query('SELECT id FROM audit_logs WHERE action = ? AND entity_id = ? AND created_date >= ?', [action, String(subscriptionId), startedAt]);
            if (rows.length > 0 || attempt >= 25) return rows.length;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        return 0;
    }

    /** The company [org] buys the plan pro (fake provider) and its subscription is then said to be renewed by [provider]. */
    async function subscribed(org: string, who: string, provider: string, providerSubscriptionId: string) {
        const bought = await api().post('/me/subscription').set(as(who)).set('Idempotency-Key', newKey())
            .send({ plan_code: 'pro', provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect(bought.status).toBe(200);
        await (await Database.getInstance()).query('UPDATE subscriptions SET provider = ?, provider_subscription_id = ?, payment_method_ref = NULL WHERE tenant_id = ?', [provider, providerSubscriptionId, orgs[org]]);
    }

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        // Provider keys that are not real: the doubles answer, nothing leaves the process
        config.PAYMENTS.PROVIDERS.STRIPE = { ENABLED: true, SECRET_KEY: 'sk_test_not_real', WEBHOOK_SECRET: 'whsec_not_real' } as any;
        config.PAYMENTS.PROVIDERS.PAYPAL = { ENABLED: true, CLIENT_ID: 'not-real', CLIENT_SECRET: 'not-real', WEBHOOK_ID: 'not-real', RENEWAL: 'automatic' } as any;
        PaymentProviderFactory.useProvider('stripe', stripe.provider);
        PaymentProviderFactory.useProvider('paypal', paypal.provider);
        app = await createApp();
        const ds = await Database.getInstance();
        for (const who of ['ownerA', 'ownerB', 'ownerC', 'ownerD', 'ownerE']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
            const org = who.slice(-1);
            const created = await api().post('/organization/add').set(as(who)).send({ name: `Org ${org} ${run}` });
            expect(created.status).toBe(200);
            orgs[org] = created.body.data.id;
            const switched = await api().post('/me/organization').set(as(who)).send({ organization_id: orgs[org] });
            expect(switched.status).toBe(200);
            tokens[who] = switched.body.data.access_token;
        }
        await subscribed('A', 'ownerA', 'stripe', `sub_${run}_A`);
        await subscribed('B', 'ownerB', 'paypal', `I-${run}-B`);
        await subscribed('C', 'ownerC', 'stripe', `sub_${run}_C`);
        await subscribed('D', 'ownerD', 'stripe', `sub_${run}_D`);
        await subscribed('E', 'ownerE', 'stripe', `sub_${run}_E`);
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        const orgIds = Object.values(orgs);
        await deleteBillingRecordsOf(ds, userIds);
        await ds.getRepository(Payment).delete({ user_id: In(userIds) });
        await ds.getRepository(Subscription).delete({ user_id: In(userIds) });
        await deleteNoticesOf(ds, run, startedAt, config.SUPER_ADMIN.USER_EMAIL);
        await ds.query('DELETE FROM organization_support_visits WHERE organization_id IN (?)', [orgIds]);
        await ds.query('DELETE FROM organization_members WHERE organization_id IN (?)', [orgIds]);
        await ds.query('DELETE FROM organizations WHERE id IN (?)', [orgIds]);
        await ds.query('DELETE FROM jobs WHERE created_date >= ? AND type IN (?)', [startedAt, ['payments.process_event', 'billing.charge_renewal', 'webhook.deliver']]);
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        config.PAYMENTS.PROVIDERS = savedProviders;
        PaymentProviderFactory.reset();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    it('suspending pauses the provider, and reactivating resumes it with the new end of the period as the next charge', async () => {
        const before = await row('A');
        const suspended = await organizationSuspensionService().suspend('root', orgs.A, 'Chargeback under review', systemContext());
        expect(suspended.billing_paused).toBe(true);
        expect(stripe.calls).toContainEqual(['pause', `sub_${run}_A`]);
        const paused = await row('A');
        expect(paused.paused_at).not.toBeNull();
        expect(paused.provider_paused_at).not.toBeNull();
        expect(await auditCount('subscription.provider_changed', before.id)).toBeGreaterThan(0);

        // Suspended for three days: the period moves forward three days, and that is the date the provider is told
        const pausedAt = new Date(Date.now() - 3 * DAY);
        await (await Database.getInstance()).query('UPDATE subscriptions SET paused_at = ? WHERE id = ?', [pausedAt, before.id]);
        const reactivated = await organizationSuspensionService().reactivate(orgs.A, systemContext());
        expect(reactivated.billing_resumed).toBe(true);
        const resumed = await row('A');
        expect(resumed.paused_at).toBeNull();
        expect(resumed.provider_paused_at).toBeNull();
        expect(resumed.provider_subscription_id).toBe(`sub_${run}_A`);
        const call = stripe.calls.find(item => item[0] === 'resume' && item[1] === `sub_${run}_A`);
        expect(call).toBeDefined();
        expect(new Date(call![2] as string).getTime()).toBe(new Date(resumed.current_period_end).getTime());
        expect(new Date(resumed.current_period_end).getTime()).toBeGreaterThan(new Date(before.current_period_end).getTime() + 2 * DAY);
    });

    it('a provider that cannot move its date (PayPal) ends its subscription on reactivation: nobody pays for days they did not have', async () => {
        await organizationSuspensionService().suspend('root', orgs.B, 'Review', systemContext());
        expect(paypal.calls).toContainEqual(['pause', `I-${run}-B`]);
        await organizationSuspensionService().reactivate(orgs.B, systemContext());
        const after = await row('B');
        expect(after.provider_subscription_id).toBeNull();
        expect(after.provider_paused_at).toBeNull();
        expect(after.status).toBe('active');
        expect(after.provider).toBe('paypal');
    });

    it('a provider that fails never stops the suspension: it is logged and the job finishes the pause', async () => {
        const flaky = double('stripe', { failPause: 1 });
        PaymentProviderFactory.useProvider('stripe', flaky.provider);
        const suspended = await organizationSuspensionService().suspend('root', orgs.C, 'Review', systemContext());
        expect(suspended.billing_paused).toBe(true);
        const stuck = await row('C');
        expect(stuck.paused_at).not.toBeNull();
        expect(stuck.provider_paused_at).toBeNull();
        expect(flaky.calls.filter(item => item[0] === 'pause')).toHaveLength(0);
        // The job tries again (idempotent: a second run has nothing left to do)
        const first = await runSubscriptionMaintenance();
        expect(first.providerSynced).toBeGreaterThanOrEqual(1);
        expect((await row('C')).provider_paused_at).not.toBeNull();
        expect(flaky.calls.filter(item => item[0] === 'pause' && item[1] === `sub_${run}_C`)).toHaveLength(1);
        await runSubscriptionMaintenance();
        expect(flaky.calls.filter(item => item[0] === 'pause' && item[1] === `sub_${run}_C`)).toHaveLength(1);
        PaymentProviderFactory.useProvider('stripe', stripe.provider);
        // The reactivation of a provider that is down does not fail either: the resume waits for the job
        const down = double('stripe');
        down.provider.resumeRecurring = jest.fn(async () => { throw new Error('the provider is down'); });
        PaymentProviderFactory.useProvider('stripe', down.provider);
        const reactivated = await organizationSuspensionService().reactivate(orgs.C, systemContext());
        expect(reactivated.billing_resumed).toBe(true);
        expect((await row('C')).provider_paused_at).not.toBeNull();
        PaymentProviderFactory.useProvider('stripe', stripe.provider);
        await runSubscriptionMaintenance();
        expect((await row('C')).provider_paused_at).toBeNull();
        expect(stripe.calls).toContainEqual(['resume', `sub_${run}_C`, expect.any(String)]);
    });

    it('closing at once ends the subscription at the provider (a past_due one closes at once); a scheduled closing stops its charges', async () => {
        const ds = await Database.getInstance();
        await ds.query("UPDATE subscriptions SET status = 'past_due', past_due_since = NOW() WHERE tenant_id = ?", [orgs.D]);
        const closed = await organizationClosingService().close({ userId: 'root', isSuperAdmin: true } as any, orgs.D, null, systemContext());
        expect(closed.status).toBe('closed');
        expect(stripe.calls).toContainEqual(['cancel', `sub_${run}_D`]);

        const scheduled = await organizationClosingService().close({ userId: 'root', isSuperAdmin: true } as any, orgs.E, null, systemContext());
        expect(scheduled.status).toBe('closing_scheduled');
        expect(stripe.calls).toContainEqual(['cancel_at_period_end', `sub_${run}_E`]);
    });

    it('a suspended company that closes at once is ended at the provider too (a paused subscription would otherwise stay there)', async () => {
        const ds = await Database.getInstance();
        await ds.query("UPDATE subscriptions SET status = 'past_due', past_due_since = NOW() WHERE tenant_id = ?", [orgs.A]);
        await organizationSuspensionService().suspend('root', orgs.A, 'Review again', systemContext());
        expect(stripe.calls.filter(item => item[0] === 'pause' && item[1] === `sub_${run}_A`).length).toBeGreaterThanOrEqual(2);
        await organizationClosingService().close({ userId: 'root', isSuperAdmin: true } as any, orgs.A, null, systemContext());
        expect(stripe.calls).toContainEqual(['cancel', `sub_${run}_A`]);
    });

    it('a provider that has no way to pause is ended when the company is suspended', async () => {
        const mute = double('stripe', { noPause: true });
        PaymentProviderFactory.useProvider('stripe', mute.provider);
        const ds = await Database.getInstance();
        // The subscription of E is scheduled to close: use a fresh row of the same owner
        await ds.query("UPDATE subscriptions SET provider_paused_at = NULL, paused_at = NULL WHERE tenant_id = ?", [orgs.E]);
        const result = await organizationSuspensionService().suspend('root', orgs.E, 'Review', systemContext());
        expect(result.billing_paused).toBe(true);
        expect(mute.calls).toContainEqual(['cancel', `sub_${run}_E`]);
        expect((await row('E')).provider_subscription_id).toBeNull();
        PaymentProviderFactory.useProvider('stripe', stripe.provider);
    });
});
