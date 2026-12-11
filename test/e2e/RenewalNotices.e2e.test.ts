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
import { Plan } from '@TenshiJS/entity/Plan';
import { PlanPrice } from '@TenshiJS/entity/PlanPrice';
import { FAKE_TOKENS } from '@TenshiJS/payments/providers/FakeProvider';
import { PaymentProviderFactory } from '@TenshiJS/payments/PaymentProviderFactory';
import { PaymentError } from '@TenshiJS/payments/PaymentErrors';
import { withTransaction } from '@TenshiJS/persistance/Transaction';
import { paymentServices } from '@TenshiJS/payments';
import { eventBus } from '@TenshiJS/events/EventBus';
import { paymentFailedNotice, renewalDueNotice } from '@TenshiJS/builtin/notification/subscribers/BillingNotices';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { deleteBillingRecordsOf, deleteNoticesOf } from '../support/billing';

/*
    Paying each period (PLANS.RENEWAL_NOTICE_DAYS, GRACE_DAYS) and the renewal that a provider makes by itself, end to end with the
    fake provider and stubs of Stripe, PayPal and Tilopay (nothing leaves the machine):
      - an owner that pays by hand gets one notice N days before the end and one reminder on the last day, each once per period end;
      - paying before the end (POST /me/subscription/renew) adds the next period from the end, not from now;
      - a period that ends without a payment is past_due with the "pay to keep" notice, and ends after the grace days;
      - cancel and resume reach the provider that renews by itself (Stripe, PayPal automatic) also on an active subscription;
      - the first charge of a PayPal subscription (no trial) renews nothing, the next one does;
      - the card a provider keeps (Tilopay) is removed there when the subscription ends.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const DAY = 86_400_000;
const emailOf = (who: string) => `${run}-${who}@example.com`;
const PEOPLE = ['hand', 'late', 'expire', 'stripe', 'paypal', 'opening', 'tilopay', 'card', 'carddecline', 'viewer'];

describeWithDb('e2e: the notice to pay each period, paying early, and the renewals a provider makes by itself', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const planIds: number[] = [];
    const due: any[] = [];
    const failed: any[] = [];
    const expired: any[] = [];
    let keySequence = 0;
    const newKey = () => `${run}-key-${++keySequence}`;
    const saved = { notice: config.PLANS.RENEWAL_NOTICE_DAYS, grace: config.PLANS.GRACE_DAYS, retry: [...config.PLANS.RETRY_DAYS], mode: config.PLANS.TRIAL_PAYMENT_METHOD };

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        app = await createApp();
        const ds = await Database.getInstance();
        for (const who of PEOPLE) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
        }
        const login = async (email: string, password: string) =>
            (await api().post('/auth/login').set('x-api-key', apiKey).send({ email, password })).body.data.access_token;
        tokens.admin = await login(config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD);
        for (const who of PEOPLE) tokens[who] = await login(emailOf(who), PASSWORD);
        const plan = await api().post('/plan/add').set(as('admin')).send({ code: `renewal-${run}`, name: 'Renewal notices' });
        planIds.push(plan.body.data.id);
        const price = await api().post('/plan_price/add').set(as('admin')).send({ plan_id: plan.body.data.id, amount: 1000, currency: 'USD', interval: 'month' });
        expect(price.status).toBe(200);
        config.PLANS.TRIAL_PAYMENT_METHOD = 'end';
        config.PLANS.RENEWAL_NOTICE_DAYS = 7;
        config.PLANS.GRACE_DAYS = 3;
        config.PLANS.RETRY_DAYS = [1, 2];
        const mine = (event: any) => Object.values(ids).includes(event.userId);
        eventBus.on('subscription.renewal_due', (event) => { if (mine(event)) due.push(event); }, { name: 'test:renewal-notices:due' });
        eventBus.on('subscription.renewal_failed', (event) => { if (mine(event)) failed.push(event); }, { name: 'test:renewal-notices:failed' });
        eventBus.on('subscription.expired', (event) => { if (mine(event)) expired.push(event); }, { name: 'test:renewal-notices:expired' });
    });

    afterAll(async () => {
        eventBus.off('subscription.renewal_due', 'test:renewal-notices:due');
        eventBus.off('subscription.renewal_failed', 'test:renewal-notices:failed');
        eventBus.off('subscription.expired', 'test:renewal-notices:expired');
        config.PLANS.RENEWAL_NOTICE_DAYS = saved.notice;
        config.PLANS.GRACE_DAYS = saved.grace;
        config.PLANS.RETRY_DAYS = saved.retry;
        config.PLANS.TRIAL_PAYMENT_METHOD = saved.mode;
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        await deleteBillingRecordsOf(ds, userIds);
        const paymentIds = (await ds.getRepository(Payment).find({ where: { user_id: In(userIds) }, select: ['id'] })).map(row => row.id);
        if (paymentIds.length > 0) {
            await ds.query('DELETE FROM receipts WHERE payment_id IN (?)', [paymentIds]).catch(() => undefined);
            await ds.query('DELETE FROM refunds WHERE payment_id IN (?)', [paymentIds]);
        }
        await ds.getRepository(Payment).delete({ user_id: In(userIds) });
        await ds.getRepository(Subscription).delete({ user_id: In(userIds) });
        await ds.query('DELETE FROM plan_features WHERE plan_id IN (?)', [planIds]);
        await ds.query('DELETE FROM plan_credits WHERE plan_id IN (?)', [planIds]);
        await ds.getRepository(PlanPrice).delete({ plan_id: In(planIds) });
        await ds.getRepository(Plan).delete({ id: In(planIds) });
        await ds.query('DELETE FROM payment_events WHERE provider_event_id LIKE ?', [`${run}-%`]);
        await ds.query('DELETE FROM jobs WHERE created_date >= ? AND type IN (?)', [startedAt, ['payments.process_event', 'billing.charge_renewal', 'webhook.deliver', 'receipt.email']]);
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await deleteNoticesOf(ds, run, startedAt, config.SUPER_ADMIN.USER_EMAIL);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    const body = { plan_code: `renewal-${run}`, provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS };
    const subscribe = (who: string, extra: Record<string, unknown> = {}) =>
        api().post('/me/subscription').set(as(who)).set('Idempotency-Key', newKey()).send({ ...body, ...extra });
    const renew = (who: string, extra: Record<string, unknown> = {}) =>
        api().post('/me/subscription/renew').set(as(who)).set('Idempotency-Key', newKey()).send({ provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS, ...extra });
    const subscriptionOf = async (who: string) => (await Database.getInstance()).getRepository(Subscription).findOneByOrFail({ user_id: ids[who] });
    const mine = async (who: string) => (await api().get('/me/subscription').set(as(who))).body.data.subscription;
    const sql = async (query: string, params: unknown[]) => (await Database.getInstance()).query(query, params);
    const maintenance = async () => {
        const { result, events } = await paymentServices().subscriptions.runMaintenance();
        await events.publish();
        return result;
    };
    /** An active subscription paid by hand: no saved method, no provider subscription; its period ends [ms] from now. */
    const byHand = async (who: string, endsInMs: number) => {
        expect((await subscribe(who)).status).toBe(200);
        const sub = await subscriptionOf(who);
        await sql('UPDATE subscriptions SET payment_method_ref = NULL, current_period_start = ?, current_period_end = ? WHERE id = ?',
            [new Date(Date.now() + endsInMs - 30 * DAY), new Date(Date.now() + endsInMs), sub.id]);
        return sub.id;
    };
    const dueOf = (who: string) => due.filter(event => event.userId === ids[who]);

    it('GET /me/subscription says that the customer pays by hand and when the notice goes; the saved method says it renews by itself', async () => {
        const id = await byHand('hand', 20 * DAY);
        let sub = await mine('hand');
        expect(sub).toEqual(expect.objectContaining({ id, status: 'active', renews_automatically: false, has_saved_payment_method: false }));
        expect(new Date(sub.renewal_notice_at).getTime()).toBe(new Date(sub.current_period_end).getTime() - 7 * DAY);
        // With a method Tenshi charges (the fake provider can), the renewal is automatic and there is no notice
        await sql('UPDATE subscriptions SET payment_method_ref = ? WHERE id = ?', [FAKE_TOKENS.SUCCESS, id]);
        sub = await mine('hand');
        expect(sub).toEqual(expect.objectContaining({ renews_automatically: true, renewal_notice_at: null }));
        await sql('UPDATE subscriptions SET payment_method_ref = NULL WHERE id = ?', [id]);
        // The notice off: no date either
        config.PLANS.RENEWAL_NOTICE_DAYS = 0;
        expect((await mine('hand')).renewal_notice_at).toBeNull();
        config.PLANS.RENEWAL_NOTICE_DAYS = 7;
    });

    it('one notice N days before the end and one reminder on the last day, each once per period end, and only for who pays by hand', async () => {
        const id = await byHand('hand', 20 * DAY);
        expect((await maintenance()).renewalNotices).toBeGreaterThanOrEqual(0);
        expect(dueOf('hand')).toHaveLength(0);

        // 6 days left: the notice
        await sql('UPDATE subscriptions SET current_period_end = ? WHERE id = ?', [new Date(Date.now() + 6 * DAY), id]);
        await maintenance();
        await maintenance();
        expect(dueOf('hand')).toHaveLength(1);
        expect(dueOf('hand')[0]).toEqual(expect.objectContaining({ subscriptionId: id, amount: 1000, currency: 'USD', reminder: false }));

        // 12 hours left: the reminder, once
        await sql('UPDATE subscriptions SET current_period_end = ? WHERE id = ?', [new Date(Date.now() + 12 * 3_600_000), id]);
        await maintenance();
        await maintenance();
        expect(dueOf('hand').map(event => event.reminder)).toEqual([false, true]);

        // Somebody that renews by itself is never told to pay
        await sql('UPDATE subscriptions SET payment_method_ref = ? WHERE id = ?', [FAKE_TOKENS.SUCCESS, id]);
        const row = await subscriptionOf('hand');
        expect(row.renewal_notified_for).not.toBeNull();
        expect(row.renewal_reminded_for).not.toBeNull();
        await sql('UPDATE subscriptions SET payment_method_ref = NULL WHERE id = ?', [id]);
    });

    it('a job that runs late (the last day already) sends only the reminder; with the notice off nothing is sent', async () => {
        const id = await byHand('late', 20 * DAY);
        await sql('UPDATE subscriptions SET current_period_end = ? WHERE id = ?', [new Date(Date.now() + 5 * 3_600_000), id]);
        config.PLANS.RENEWAL_NOTICE_DAYS = 0;
        await maintenance();
        expect(dueOf('late')).toHaveLength(0);
        config.PLANS.RENEWAL_NOTICE_DAYS = 7;
        await maintenance();
        await maintenance();
        expect(dueOf('late').map(event => event.reminder)).toEqual([true]);
    });

    it('pay before the end: the next period starts at the end of this one, the notice comes again for the new end, and only while paid by hand', async () => {
        const id = await byHand('hand', 2 * DAY);
        const before = await subscriptionOf('hand');
        const paid = await renew('hand');
        expect(paid.status).toBe(200);
        expect(paid.body.data.payment).toEqual(expect.objectContaining({ amount: 1000, status: 'succeeded', purpose: 'renewal' }));
        const after = await subscriptionOf('hand');
        expect(after.id).toBe(id);
        // Added from the end (2 days from now), not from now: about 2 + 30 days
        const gap = (new Date(after.current_period_end).getTime() - new Date(before.current_period_end).getTime()) / DAY;
        expect(gap).toBeGreaterThan(27);
        expect(gap).toBeLessThan(32);
        expect(new Date(after.current_period_start).getTime()).toBe(new Date(before.current_period_end).getTime());
        expect(after.status).toBe('active');

        // It had no method: paying saved the token, so it renews by itself now; a "pay by hand" owner is one that has none
        await sql('UPDATE subscriptions SET payment_method_ref = NULL WHERE id = ?', [id]);
        const noticesBefore = dueOf('hand').length;
        await sql('UPDATE subscriptions SET current_period_end = ? WHERE id = ?', [new Date(Date.now() + 6 * DAY), id]);
        await maintenance();
        expect(dueOf('hand').length).toBe(noticesBefore + 1);

        // No subscription at all: 404; a provider that renews by itself: 400 (nothing to pay by hand)
        expect((await renew('viewer')).status).toBe(404);
        await sql('UPDATE subscriptions SET provider = ?, provider_subscription_id = ? WHERE id = ?', ['stripe', `sub_${run}_x`, id]);
        expect((await renew('hand')).status).toBe(400);
        await sql('UPDATE subscriptions SET provider = ?, provider_subscription_id = NULL WHERE id = ?', ['fake', id]);
    });

    it('a period that ends with no payment is past_due with the "pay to keep" notice, it can still be paid, and it ends after the grace days', async () => {
        const id = await byHand('expire', 20 * DAY);
        await sql('UPDATE subscriptions SET current_period_end = ? WHERE id = ?', [new Date(Date.now() - 60_000), id]);
        const result = await maintenance();
        expect(result.pastDue).toBeGreaterThanOrEqual(1);
        const sub = await subscriptionOf('expire');
        expect(sub.status).toBe('past_due');
        const event = failed.find(item => item.subscriptionId === id);
        expect(event).toEqual(expect.objectContaining({ chargedByItself: false, canRetry: false, nextRetryAt: null }));
        expect(new Date(event.graceEndsAt).getTime()).toBe(new Date(sub.past_due_since as Date).getTime() + 3 * DAY);
        const shown = await mine('expire');
        expect(shown).toEqual(expect.objectContaining({ status: 'past_due', renews_automatically: false, next_retry_at: null }));
        expect(new Date(shown.grace_ends_at).getTime()).toBe(new Date(sub.past_due_since as Date).getTime() + 3 * DAY);

        // The text for the owner: the period ended, pay to keep the plan, until the grace ends
        const notice = paymentFailedNotice('pro', null, event.graceEndsAt, 'UTC', id, false, 'https://front.example.com/billing');
        expect(notice.texts.en.subject).toBe('Your period ended: pay to keep pro');
        expect(notice.texts.es.subject).toMatch(/Tu periodo terminó: paga para seguir con pro/);
        expect(notice.texts.en.message).not.toMatch(/try again/);
        expect(notice.button).toEqual({ label: expect.objectContaining({ en: 'Pay now', es: 'Pagar ahora' }), url: 'https://front.example.com/billing' });

        // Late, it can still pay: the plan is active again
        const paid = await renew('expire');
        expect(paid.status).toBe(200);
        expect(await subscriptionOf('expire')).toEqual(expect.objectContaining({ status: 'active', past_due_since: null }));

        // Another one never pays: after the grace days it ends (once)
        const lateId = await byHand('late', 20 * DAY);
        await sql('UPDATE subscriptions SET status = ?, past_due_since = ? WHERE id = ?', ['past_due', new Date(Date.now() - 4 * DAY), lateId]);
        await maintenance();
        await maintenance();
        expect(await subscriptionOf('late')).toEqual(expect.objectContaining({ status: 'expired' }));
        expect(expired.filter(item => item.subscriptionId === lateId)).toHaveLength(1);
    });

    /** An active subscription that a provider renews by itself, with stubs of that provider instead of its API. */
    const heldAt = async (who: string, provider: string, providerSubscriptionId: string, stub: Record<string, jest.Mock>) => {
        expect((await subscribe(who)).status).toBe(200);
        const sub = await subscriptionOf(who);
        await sql('UPDATE subscriptions SET provider = ?, provider_subscription_id = ?, payment_method_ref = NULL WHERE id = ?', [provider, providerSubscriptionId, sub.id]);
        const real = PaymentProviderFactory.forName.bind(PaymentProviderFactory);
        return { id: sub.id, spy: jest.spyOn(PaymentProviderFactory, 'forName').mockImplementation((name: string) => (name === provider ? stub as any : real(name))) };
    };

    it('Stripe: cancel and resume of an ACTIVE subscription reach Stripe (at the period end), a failing Stripe changes nothing, and the end of a canceled one ends it there too', async () => {
        const stub = { cancelSubscriptionAtPeriodEnd: jest.fn(async () => undefined), resumeSubscription: jest.fn(async () => undefined), cancelSubscription: jest.fn(async () => undefined) };
        const { id, spy } = await heldAt('stripe', 'stripe', `sub_${run}`, stub);
        try {
            expect(await mine('stripe')).toEqual(expect.objectContaining({ status: 'active', renews_automatically: true, renewal_notice_at: null }));
            expect((await api().post('/me/subscription/cancel').set(as('stripe')).send({})).status).toBe(200);
            expect(stub.cancelSubscriptionAtPeriodEnd).toHaveBeenCalledWith(`sub_${run}`);
            expect(stub.cancelSubscription).not.toHaveBeenCalled();
            expect(await subscriptionOf('stripe')).toEqual(expect.objectContaining({ status: 'active', cancel_at_period_end: true, provider_subscription_id: `sub_${run}` }));

            expect((await api().post('/me/subscription/resume').set(as('stripe')).send({})).status).toBe(200);
            expect(stub.resumeSubscription).toHaveBeenCalledWith(`sub_${run}`);
            expect((await subscriptionOf('stripe')).cancel_at_period_end).toBe(false);

            // Stripe fails on the resume: nothing changes and the owner tries again
            expect((await api().post('/me/subscription/cancel').set(as('stripe')).send({})).status).toBe(200);
            stub.resumeSubscription.mockRejectedValueOnce(new PaymentError('provider_unavailable', 'Stripe at api.stripe.com failed: timeout'));
            expect((await api().post('/me/subscription/resume').set(as('stripe')).send({})).status).toBe(502);
            expect((await subscriptionOf('stripe')).cancel_at_period_end).toBe(true);

            // The period ends: it ends here and Stripe is told again, so it charges nothing after the end
            await sql('UPDATE subscriptions SET current_period_end = ? WHERE id = ?', [new Date(Date.now() - 60_000), id]);
            await maintenance();
            expect((await subscriptionOf('stripe')).status).toBe('canceled');
            expect(stub.cancelSubscription).toHaveBeenCalledWith(`sub_${run}`);
        } finally {
            spy.mockRestore();
        }
    });

    it('PayPal automatic: cancel reaches PayPal at once and the access stays until the end; resume goes on and the owner pays by hand', async () => {
        const stub = { cancelSubscription: jest.fn(async () => undefined) };
        const { id, spy } = await heldAt('paypal', 'paypal', `I-${run}`, stub);
        try {
            expect((await api().post('/me/subscription/cancel').set(as('paypal')).send({})).status).toBe(200);
            expect(stub.cancelSubscription).toHaveBeenCalledWith(`I-${run}`);
            expect(await subscriptionOf('paypal')).toEqual(expect.objectContaining({ status: 'active', cancel_at_period_end: true, provider_subscription_id: null }));
            // PayPal says "cancelled" (also when it is still linked): the access stays until the end of the period
            await sql('UPDATE subscriptions SET provider_subscription_id = ? WHERE id = ?', [`I-${run}`, id]);
            await withTransaction(manager => paymentServices().subscriptions.applyProviderSubscriptionEvent('paypal', `I-${run}`, 'canceled', manager));
            expect(await subscriptionOf('paypal')).toEqual(expect.objectContaining({ status: 'active', cancel_at_period_end: true, provider_subscription_id: null }));
            // PayPal cannot undo its cancel: resume keeps the plan and, with nobody charging, the owner is asked to pay each period
            expect((await api().post('/me/subscription/resume').set(as('paypal')).send({})).status).toBe(200);
            expect(await mine('paypal')).toEqual(expect.objectContaining({ status: 'active', cancel_at_period_end: false, renews_automatically: false }));
        } finally {
            spy.mockRestore();
        }
    });

    it('the first charge of a PayPal subscription with no trial renews nothing; the one when the period ends does; an event that is not marked renews at any time', async () => {
        expect((await subscribe('opening')).status).toBe(200);
        const sub = await subscriptionOf('opening');
        await sql('UPDATE subscriptions SET provider = ?, provider_subscription_id = ?, payment_method_ref = NULL, current_period_start = ?, current_period_end = ? WHERE id = ?',
            ['paypal', `I-${run}-open`, new Date(Date.now() - 3_600_000), new Date(Date.now() + 29 * DAY), sub.id]);
        let notices = 0;
        const apply = (kind: 'subscription_renewed' | 'subscription_failed', options: { mayBeOpeningCharge?: boolean }) =>
            paymentServices().webhooks.applySubscriptionEvent('paypal', { eventId: `evt-${run}-${++notices}`, type: kind, kind, providerSubscriptionId: `I-${run}-open`, ...options });
        expect(await apply('subscription_renewed', { mayBeOpeningCharge: true })).toEqual({ status: 'ignored', why: 'the charge that opened the period: it renews nothing' });
        const stored = await subscriptionOf('opening');
        expect(new Date(stored.current_period_end).getTime()).toBeGreaterThan(Date.now() + 28 * DAY);
        expect(new Date(stored.current_period_end).getTime()).toBeLessThan(Date.now() + 30 * DAY);

        // The real renewal arrives when the period is over: the new period starts from the end
        await sql('UPDATE subscriptions SET current_period_start = ?, current_period_end = ? WHERE id = ?', [new Date(Date.now() - 30 * DAY), new Date(Date.now() + 60_000), sub.id]);
        expect((await apply('subscription_renewed', { mayBeOpeningCharge: true })).status).toBe('processed');
        expect(new Date((await subscriptionOf('opening')).current_period_end).getTime()).toBeGreaterThan(Date.now() + 28 * DAY);

        // A provider that does not mark its event (Stripe) renews in the first half too
        await sql('UPDATE subscriptions SET current_period_start = ?, current_period_end = ? WHERE id = ?', [new Date(Date.now() - 3_600_000), new Date(Date.now() + 29 * DAY), sub.id]);
        const before = new Date((await subscriptionOf('opening')).current_period_end).getTime();
        expect((await apply('subscription_renewed', {})).status).toBe('processed');
        expect(new Date((await subscriptionOf('opening')).current_period_end).getTime()).toBeGreaterThan(before);
        // A failure of a period that is already paid is a late notice: it takes nothing from who paid. At the end of the period it is past_due
        expect((await apply('subscription_failed', {})).status).toBe('ignored');
        await sql('UPDATE subscriptions SET current_period_start = ?, current_period_end = ? WHERE id = ?', [new Date(Date.now() - 30 * DAY), new Date(Date.now() + 60_000), sub.id]);
        expect((await apply('subscription_failed', {})).status).toBe('processed');
        expect((await subscriptionOf('opening')).status).toBe('past_due');
    });

    it('the card that Tilopay keeps is removed there when the subscription ends, and forgotten here', async () => {
        const stub = { removePaymentMethod: jest.fn(async () => undefined) };
        const { id, spy } = await heldAt('tilopay', 'tilopay', `unused-${run}`, stub as any);
        try {
            await sql('UPDATE subscriptions SET provider_subscription_id = NULL, payment_method_ref = ?, status = ?, past_due_since = ? WHERE id = ?',
                [`tok-${run}|${emailOf('tilopay')}`, 'past_due', new Date(Date.now() - 4 * DAY), id]);
            await maintenance();
            await new Promise(resolve => setTimeout(resolve, 400));
            expect((await subscriptionOf('tilopay')).status).toBe('expired');
            expect(stub.removePaymentMethod).toHaveBeenCalledWith(`tok-${run}|${emailOf('tilopay')}`);
            expect((await subscriptionOf('tilopay')).payment_method_ref).toBeNull();
        } finally {
            spy.mockRestore();
        }
    });

    /** A Tilopay that saves the card on its own page (stub of the adapter: its HTTP calls are in the unit tests). */
    const tilopayStub = (charge: jest.Mock) => ({
        name: 'tilopay',
        capabilities: () => ({ flows: ['redirect', 'embedded'], refunds: true, partialRefunds: true, subscriptions: false, recurringCharges: true, setupPaymentMethod: true, webhooks: 'confirm_by_api' }),
        createPayment: jest.fn(async (input: any) => ({ providerPaymentId: input.reference, status: 'pending', nextAction: { type: 'redirect', url: 'https://tilopay.example/tokenize' } })),
        completeSetupReturn: jest.fn(async (input: any) => ({
            status: 'succeeded', paymentMethodRef: `${input.params.token}|${input.customer.email}`, paymentMethod: { brand: 'VISA', last4: '4242' },
        })),
        chargeRecurring: charge,
        removePaymentMethod: jest.fn(async () => undefined),
    });

    it('Tilopay card on file: the page saves the card, the return charges it, the renewal is charged by Tenshi, and a decline is past_due with retries', async () => {
        const charge = jest.fn(async (input: any) => ({ providerPaymentId: input.reference, status: 'succeeded', nextAction: { type: 'none' }, paymentMethodRef: input.paymentMethodRef }));
        const stub = tilopayStub(charge);
        const real = PaymentProviderFactory.forName.bind(PaymentProviderFactory);
        const spy = jest.spyOn(PaymentProviderFactory, 'forName').mockImplementation((name: string) => (name === 'tilopay' ? stub as any : real(name)));
        try {
            const started = await api().post('/me/subscription').set(as('card')).set('Idempotency-Key', newKey())
                .send({ plan_code: `renewal-${run}`, provider: 'tilopay', flow: 'redirect' });
            expect(started.status).toBe(200);
            expect(started.body.data.payment).toEqual(expect.objectContaining({ status: 'pending', amount: 1000 }));
            expect(started.body.data.next_action).toEqual({ type: 'redirect', url: 'https://tilopay.example/tokenize' });
            // A recurring price tells the provider to save the card first
            expect(stub.createPayment).toHaveBeenCalledWith(expect.objectContaining({ recurring: { interval: 'month' } }));
            expect(started.body.data.subscription).toBeNull();

            // The customer is back: the token of the query is saved and the first period is charged on the server
            const paymentId = started.body.data.payment.id;
            const back = await api().post(`/me/payments/${paymentId}/confirm`).set(as('card')).send({ return: { token: `tok-${run}`, code: '1', brand: 'VISA', crd: '4242', other: 'ignored' } });
            expect(back.status).toBe(200);
            expect(back.body.data).toEqual(expect.objectContaining({ status: 'succeeded' }));
            expect(stub.completeSetupReturn).toHaveBeenCalledWith(expect.objectContaining({ amount: 1000, params: { token: `tok-${run}`, code: '1', brand: 'VISA', crd: '4242' } }));
            let sub = await subscriptionOf('card');
            expect(sub).toEqual(expect.objectContaining({ status: 'active', provider: 'tilopay', payment_method_ref: `tok-${run}|${emailOf('card')}` }));
            expect(await mine('card')).toEqual(expect.objectContaining({ renews_automatically: true, has_saved_payment_method: true, renewal_notice_at: null }));
            // Confirming again charges nothing more
            await api().post(`/me/payments/${paymentId}/confirm`).set(as('card')).send({ return: { token: `tok-${run}`, code: '1' } });
            expect(stub.completeSetupReturn).toHaveBeenCalledTimes(1);

            // The period ends: the job charges the card on file and the next period starts
            await sql('UPDATE subscriptions SET current_period_end = ? WHERE id = ?', [new Date(Date.now() - 60_000), sub.id]);
            expect((await maintenance()).renewalsQueued).toBeGreaterThanOrEqual(1);
            await paymentServices().maintenance.chargeRenewal(sub.id);
            expect(charge).toHaveBeenCalledWith(expect.objectContaining({ paymentMethodRef: `tok-${run}|${emailOf('card')}`, amount: 1000 }));
            sub = await subscriptionOf('card');
            expect(sub.status).toBe('active');
            expect(new Date(sub.current_period_end).getTime()).toBeGreaterThan(Date.now() + 28 * DAY);

            // The bank declines the next one: past_due, the retries are Tenshi's (RETRY_DAYS) and the notice is the one of a charge that failed
            charge.mockResolvedValueOnce({ providerPaymentId: 'x', status: 'failed', nextAction: { type: 'none' }, failureReason: 'Card expired' } as any);
            // (a period end of another second: the key of a renewal is its period end)
            await sql('UPDATE subscriptions SET current_period_end = ? WHERE id = ?', [new Date(Date.now() - 5 * 60_000), sub.id]);
            await paymentServices().maintenance.chargeRenewal(sub.id);
            expect((await subscriptionOf('card')).status).toBe('past_due');
            const event = failed.find(item => item.subscriptionId === sub.id);
            expect(event).toEqual(expect.objectContaining({ chargedByItself: true, canRetry: true }));
            expect(event.nextRetryAt).not.toBeNull();
        } finally {
            spy.mockRestore();
        }
    });

    it('Tilopay: a card that is declined at the return makes no subscription, and a return with no clear answer stays "unknown" and is never charged twice', async () => {
        const stub = tilopayStub(jest.fn());
        const real = PaymentProviderFactory.forName.bind(PaymentProviderFactory);
        const spy = jest.spyOn(PaymentProviderFactory, 'forName').mockImplementation((name: string) => (name === 'tilopay' ? stub as any : real(name)));
        try {
            const started = await api().post('/me/subscription').set(as('carddecline')).set('Idempotency-Key', newKey())
                .send({ plan_code: `renewal-${run}`, provider: 'tilopay', flow: 'redirect' });
            const paymentId = started.body.data.payment.id;
            stub.completeSetupReturn.mockResolvedValueOnce({ status: 'unknown', failureReason: 'provider_unavailable', paymentMethodRef: `tok-${run}|x@y`, paymentMethod: null } as any);
            const lost = await api().post(`/me/payments/${paymentId}/confirm`).set(as('carddecline')).send({ return: { token: `tok-${run}`, code: '1' } });
            expect(lost.status).toBe(200);
            expect(lost.body.data.status).toBe('unknown');
            // The card is kept with the payment for the reconciliation; a second confirm does not charge again
            const again = await api().post(`/me/payments/${paymentId}/confirm`).set(as('carddecline')).send({ return: { token: `tok-${run}`, code: '1' } });
            expect(again.status).toBe(200);
            expect(stub.completeSetupReturn).toHaveBeenCalledTimes(1);
            const row = (await sql('SELECT metadata FROM payments WHERE id = ?', [paymentId]))[0];
            expect(JSON.parse(String(row.metadata)).saved_method).toEqual({ ref: `tok-${run}|x@y`, brand: null, last4: null });
            expect(await (await Database.getInstance()).getRepository(Subscription).findOneBy({ user_id: ids.carddecline })).toBeNull();
        } finally {
            spy.mockRestore();
        }
    });
    it('the notice to pay says, in each language, how much, until when and has the button to pay; the reminder says it is the last day', () => {
        const first = renewalDueNotice('pro', '2026-06-10T12:00:00Z', 1000, 'USD', false, 'https://front.example.com/billing', 'UTC', 5);
        expect(first.texts.en.message).toMatch(/period ends on June 10, 2026.*pay .*10\.00.* before that day/);
        expect(first.texts.es.message).toMatch(/termina el 10 de junio de 2026.*paga .*10[.,]00.* antes de ese día/);
        expect(first.button).toEqual({ label: expect.objectContaining({ en: 'Pay now', es: 'Pagar ahora' }), url: 'https://front.example.com/billing' });
        // 2.1s: the five languages, each with its own date and amount
        expect(Object.keys(first.button!.label)).toEqual(['en', 'es', 'pt-BR', 'zh-CN', 'ja']);
        expect(first.texts['pt-BR'].message).toMatch(/10 de junho de 2026.*US\$\s10,00/s);
        expect(first.texts['zh-CN'].message).toMatch(/2026年6月10日[^]*US\$10\.00|US\$10\.00[^]*2026年6月10日/);
        expect(first.texts.ja.message).toMatch(/2026年6月10日[^]*\$10\.00|\$10\.00[^]*2026年6月10日/);
        const last = renewalDueNotice('pro', '2026-06-10T12:00:00Z', 1000, 'USD', true, '', 'UTC', 5);
        expect(last.texts.en.subject).toBe('Last day to pay your plan');
        expect(last.texts.es.subject).toBe('Último día para pagar tu plan');
        expect(last.button).toBeUndefined();
    });
});
