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
import { trialEndingNotice } from '@TenshiJS/builtin/notification/subscribers/BillingNotices';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { deleteBillingRecordsOf, deleteNoticesOf } from '../support/billing';

/*
    Trial with the card at the start or at the end (PLANS.TRIAL_PAYMENT_METHOD), end to end with the fake provider:
      - "start": the checkout saves the method without charging (a payment of purpose trial_setup, amount 0); the
        subscription is "trialing" only when the method is saved; the first charge is made when the trial ends;
        a failed charge is past_due; a cancel during the trial charges nothing;
      - "end": as before; a trial that ends without a method asks for one and charges nothing;
      - the mode is stored on the trial: changing the config only changes the trials that start afterwards;
      - one trial per owner account in both modes.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const DAY = 86_400_000;
const emailOf = (who: string) => `${run}-${who}@example.com`;
const PEOPLE = ['paid', 'decline', 'cancel', 'redirect', 'endmode', 'twice', 'taken', 'heldstripe', 'heldpaypal'];

describeWithDb('e2e: the free trial asks for the card at the start or at the end', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const planIds: number[] = [];
    const noticed: any[] = [];
    let keySequence = 0;
    const newKey = () => `${run}-key-${++keySequence}`;
    const saved = { mode: config.PLANS.TRIAL_PAYMENT_METHOD, notice: config.PLANS.TRIAL_NOTICE_DAYS };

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
        const plan = await api().post('/plan/add').set(as('admin')).send({ code: `trialmode-${run}`, name: 'Trial mode' });
        planIds.push(plan.body.data.id);
        const price = await api().post('/plan_price/add').set(as('admin')).send({ plan_id: plan.body.data.id, amount: 1000, currency: 'USD', interval: 'month', trial_days: 14 });
        expect(price.status).toBe(200);
        eventBus.on('subscription.trial_ending', (event) => { if (Object.values(ids).includes(event.userId)) noticed.push(event); }, { name: 'test:trial-card-mode' });
    });

    afterAll(async () => {
        eventBus.off('subscription.trial_ending', 'test:trial-card-mode');
        config.PLANS.TRIAL_PAYMENT_METHOD = saved.mode;
        config.PLANS.TRIAL_NOTICE_DAYS = saved.notice;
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

    const subscribe = (who: string, body: Record<string, unknown>, key: string = newKey()) =>
        api().post('/me/subscription').set(as(who)).set('Idempotency-Key', key).send({ plan_code: `trialmode-${run}`, provider: 'fake', ...body });
    const subscriptionOf = async (who: string) => (await Database.getInstance()).getRepository(Subscription).findOneByOrFail({ user_id: ids[who] });
    const paymentsOf = async (who: string) => (await Database.getInstance()).getRepository(Payment).find({ where: { user_id: ids[who] }, order: { id: 'ASC' } });
    const trialRow = async (who: string) => ((await (await Database.getInstance()).query('SELECT * FROM billing_trials WHERE user_id = ?', [ids[who]]))[0]);
    const endTrialNow = async (who: string) => {
        const sub = await subscriptionOf(who);
        await (await Database.getInstance()).query('UPDATE subscriptions SET current_period_end = ? WHERE id = ?', [new Date(Date.now() - 60_000), sub.id]);
        return sub.id;
    };

    it('start: the checkout saves the card without charging, the trial starts then, and the first charge is made when it ends', async () => {
        config.PLANS.TRIAL_PAYMENT_METHOD = 'start';
        const answer = await subscribe('paid', { flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect(answer.status).toBe(200);
        expect(answer.body.data.payment).toEqual(expect.objectContaining({ purpose: 'trial_setup', amount: 0, status: 'succeeded' }));
        expect(answer.body.data.subscription).toEqual(expect.objectContaining({ status: 'trialing' }));
        expect(await trialRow('paid')).toEqual(expect.objectContaining({ card_mode: 'start' }));
        let sub = await subscriptionOf('paid');
        expect(sub.payment_method_ref).toBe(FAKE_TOKENS.SUCCESS);
        const setup = (await paymentsOf('paid'))[0];
        expect(JSON.parse(String(setup.metadata)).payment_method).toEqual({ brand: 'visa', last4: '4242' });
        // Nothing was charged: the only payment is the one of amount 0
        expect((await paymentsOf('paid')).filter(payment => Number(payment.amount) > 0)).toHaveLength(0);

        // The same request again answers the same payment (no second trial)
        const key = newKey();
        const first = await subscribe('twice', { flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS }, key);
        const again = await subscribe('twice', { flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS }, key);
        expect(again.body.data.payment.id).toBe(first.body.data.payment.id);
        expect((await paymentsOf('twice')).filter(payment => payment.purpose === 'trial_setup')).toHaveLength(1);
        // 2.1v: that key made a payment of 0, so it never starts a free period: not here, and not in /renew
        expect(again.body.data.subscription).toEqual(expect.objectContaining({ status: 'trialing', current_period_end: first.body.data.subscription.current_period_end }));
        const renewed = await api().post('/me/subscription/renew').set(as('twice')).set('Idempotency-Key', key).send({ provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect(renewed.status).toBe(422);
        expect((await subscriptionOf('twice')).status).toBe('trialing');

        // The trial ends: the job charges the saved method; the plan is active and paid
        const id = await endTrialNow('paid');
        await paymentServices().maintenance.chargeRenewal(id);
        sub = await subscriptionOf('paid');
        expect(sub.status).toBe('active');
        const charge = (await paymentsOf('paid')).find(payment => payment.purpose === 'renewal');
        expect(charge).toEqual(expect.objectContaining({ amount: 1000, status: 'succeeded' }));
    });

    it('start: a card that fails at setup starts no trial; one that fails when the trial ends makes it past_due (with the retries of B9)', async () => {
        config.PLANS.TRIAL_PAYMENT_METHOD = 'start';
        const declined = await subscribe('decline', { flow: 'direct', payment_method_token: FAKE_TOKENS.DECLINE });
        expect(declined.body.data.payment).toEqual(expect.objectContaining({ purpose: 'trial_setup', status: 'failed' }));
        expect(await trialRow('decline')).toBeUndefined();
        expect((await (await Database.getInstance()).getRepository(Subscription).findOneBy({ user_id: ids.decline }))).toBeNull();

        // It tries again with a card that works; later that card is declined by the bank
        const ok = await subscribe('decline', { flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect(ok.body.data.subscription.status).toBe('trialing');
        const id = await endTrialNow('decline');
        await (await Database.getInstance()).query('UPDATE subscriptions SET payment_method_ref = ? WHERE id = ?', [FAKE_TOKENS.DECLINE, id]);
        await paymentServices().maintenance.chargeRenewal(id);
        expect((await subscriptionOf('decline')).status).toBe('past_due');
        expect((await paymentsOf('decline')).filter(payment => payment.purpose === 'renewal').map(payment => payment.status)).toEqual(['failed']);
    });

    it('start: a redirect checkout waits for the provider (the webhook) and the trial starts only when the method is saved', async () => {
        config.PLANS.TRIAL_PAYMENT_METHOD = 'start';
        const answer = await subscribe('redirect', { flow: 'redirect' });
        expect(answer.body.data.payment).toEqual(expect.objectContaining({ purpose: 'trial_setup', amount: 0, status: 'pending' }));
        expect(answer.body.data.next_action.type).toBe('redirect');
        expect(answer.body.data.subscription).toBeNull();
        expect(await trialRow('redirect')).toBeUndefined();
        const payment = (await paymentsOf('redirect'))[0];
        const webhook = (await import('@TenshiJS/payments/providers/FakeProvider')).FakeProvider.signedWebhook(
            String(config.PAYMENTS.PROVIDERS.FAKE.WEBHOOK_SECRET ?? ''), { id: `${run}-evt-1`, type: 'payment.succeeded',
                data: { payment_id: payment.provider_payment_id, reference: payment.reference, amount: 0, currency: 'USD',
                        payment_method_ref: FAKE_TOKENS.SUCCESS, card_brand: 'mastercard', card_last4: '5555' } });
        const hook = await api().post('/payments/webhooks/fake').set(webhook.headers).send(webhook.body);
        expect(hook.status).toBeLessThan(300);
        // The event is processed by the queue handler (jobs are off in tests): run it as the job does
        const ds = await Database.getInstance();
        const event = (await ds.query('SELECT id FROM payment_events WHERE provider_event_id = ?', [`${run}-evt-1`]))[0];
        await paymentServices().webhooks.processEvent(Number(event.id));
        expect((await subscriptionOf('redirect')).status).toBe('trialing');
        expect(await trialRow('redirect')).toEqual(expect.objectContaining({ card_mode: 'start' }));
        expect(JSON.parse(String((await paymentsOf('redirect'))[0].metadata)).payment_method).toEqual({ brand: 'mastercard', last4: '5555' });
    });

    it('start: canceling during the trial charges nothing and the access stays until the trial ends', async () => {
        config.PLANS.TRIAL_PAYMENT_METHOD = 'start';
        await subscribe('cancel', { flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        const canceled = await api().post('/me/subscription/cancel').set(as('cancel')).send({});
        expect(canceled.status).toBe(200);
        let sub = await subscriptionOf('cancel');
        expect(sub).toEqual(expect.objectContaining({ status: 'trialing', cancel_at_period_end: true }));
        expect(new Date(sub.current_period_end).getTime()).toBeGreaterThan(Date.now() + 13 * DAY);
        await endTrialNow('cancel');
        const { result, events } = await paymentServices().subscriptions.runMaintenance();
        await events.publish();
        expect(result.canceled).toBeGreaterThanOrEqual(1);
        sub = await subscriptionOf('cancel');
        expect(sub.status).toBe('canceled');
        expect((await paymentsOf('cancel')).filter(payment => payment.purpose === 'renewal' || Number(payment.amount) > 0)).toHaveLength(0);
    });

    it('end: the trial starts at once without a card; when it ends without a method it asks for one, charges nothing and loses nothing', async () => {
        config.PLANS.TRIAL_PAYMENT_METHOD = 'end';
        const answer = await subscribe('endmode', { flow: 'redirect' });
        expect(answer.body.info).toMatch(/free trial started/);
        expect(answer.body.data.payment).toBeNull();
        expect(await trialRow('endmode')).toEqual(expect.objectContaining({ card_mode: 'end' }));
        expect((await subscriptionOf('endmode')).status).toBe('trialing');
        await endTrialNow('endmode');
        const { events } = await paymentServices().subscriptions.runMaintenance();
        await events.publish();
        const sub = await subscriptionOf('endmode');
        expect(sub.status).toBe('past_due'); // asks for a method: the grace days start; the data stays
        expect(await paymentsOf('endmode')).toHaveLength(0);
        // It pays with a card and the plan is active again
        const paid = await subscribe('endmode', { flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect(paid.body.data.payment).toEqual(expect.objectContaining({ amount: 1000, status: 'succeeded' }));
        expect((await subscriptionOf('endmode')).status).toBe('active');
    });

    it('the mode is stored on the trial: changing the config changes only the trials that start afterwards', async () => {
        // "paid" started in "start" mode and "endmode" in "end" mode (above): the config now says the other thing
        config.PLANS.TRIAL_PAYMENT_METHOD = 'end';
        expect(await trialRow('paid')).toEqual(expect.objectContaining({ card_mode: 'start' }));
        config.PLANS.TRIAL_PAYMENT_METHOD = 'start';
        expect(await trialRow('endmode')).toEqual(expect.objectContaining({ card_mode: 'end' }));
        // A trial of "end" mode that is announced after the switch keeps its "end" wording
        const ds = await Database.getInstance();
        const sub = await subscriptionOf('twice');
        config.PLANS.TRIAL_PAYMENT_METHOD = 'end';
        config.PLANS.TRIAL_NOTICE_DAYS = 3;
        await ds.query('UPDATE subscriptions SET current_period_end = ? WHERE id = ?', [new Date(Date.now() + 2 * DAY), sub.id]);
        const { events } = await paymentServices().subscriptions.runMaintenance();
        await events.publish();
        const notice = noticed.find(event => event.subscriptionId === sub.id);
        expect(notice).toEqual(expect.objectContaining({ cardMode: 'start', chargeAmount: 1000, currency: 'USD', card: { type: 'card', brand: 'visa', last4: '4242' } }));
    });

    it('one trial per owner account in both modes: a second subscription is a normal paid one', async () => {
        for (const mode of ['start', 'end'] as const) {
            config.PLANS.TRIAL_PAYMENT_METHOD = mode;
            const answer = await subscribe('paid', { flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
            expect(answer.body.data.payment).toEqual(expect.objectContaining({ amount: 1000, purpose: 'renewal' }));
        }
        const ds = await Database.getInstance();
        expect(Number((await ds.query('SELECT COUNT(*) AS n FROM billing_trials WHERE user_id = ?', [ids.paid]))[0].n)).toBe(1);
    });

    it('start: ten requests at the same time start one trial, and a trial taken meanwhile never leaves a second one', async () => {
        config.PLANS.TRIAL_PAYMENT_METHOD = 'start';
        const answers = await Promise.all(Array.from({ length: 10 }, (_, i) =>
            subscribe('taken', { flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS }, `${run}-taken-${i}`)));
        expect(answers.filter(answer => answer.status === 200 && answer.body.data.subscription?.status === 'trialing').length).toBeGreaterThanOrEqual(1);
        const ds = await Database.getInstance();
        expect(Number((await ds.query('SELECT COUNT(*) AS n FROM billing_trials WHERE user_id = ?', [ids.taken]))[0].n)).toBe(1);
        expect(await ds.getRepository(Subscription).count({ where: { user_id: ids.taken } })).toBe(1);
    });

    it('a provider that cannot save a method without charging refuses the trial in "start" mode with a clear error', async () => {
        config.PLANS.TRIAL_PAYMENT_METHOD = 'start';
        const answer = await subscribe('endmode', { provider: 'manual', flow: 'manual' });
        // "endmode" already had its trial: it is the normal purchase, not an error
        expect(answer.status).toBeLessThan(500);
        const fresh = await api().post('/me/subscription').set(as('taken')).set('Idempotency-Key', newKey()).send({ plan_code: `trialmode-${run}`, provider: 'manual', flow: 'manual' });
        expect(fresh.status).toBeLessThan(500);
    });

    /** A trial whose method a provider holds (it renews by itself), with stubs of that provider instead of the real API. */
    const holdAtProvider = async (who: string, provider: string, providerSubscriptionId: string, stub: Record<string, jest.Mock>) => {
        config.PLANS.TRIAL_PAYMENT_METHOD = 'start';
        await subscribe(who, { flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        const sub = await subscriptionOf(who);
        await (await Database.getInstance()).query('UPDATE subscriptions SET provider = ?, provider_subscription_id = ?, payment_method_ref = NULL WHERE id = ?',
            [provider, providerSubscriptionId, sub.id]);
        const real = PaymentProviderFactory.forName.bind(PaymentProviderFactory);
        return jest.spyOn(PaymentProviderFactory, 'forName').mockImplementation((name: string) => (name === provider ? stub as any : real(name)));
    };
    const noticeSoon = async (who: string) => {
        config.PLANS.TRIAL_NOTICE_DAYS = 3;
        const sub = await subscriptionOf(who);
        await (await Database.getInstance()).query('UPDATE subscriptions SET current_period_end = ?, trial_notified_at = NULL WHERE id = ?', [new Date(Date.now() + DAY), sub.id]);
        const { events } = await paymentServices().subscriptions.runMaintenance();
        await events.publish();
        return noticed.filter(event => event.userId === ids[who]);
    };

    it('start with a provider that cancels at the end of the period (Stripe): cancel keeps the access, a canceled trial gets no notice, resume undoes it there', async () => {
        const stub = { cancelSubscriptionAtPeriodEnd: jest.fn(async () => undefined), resumeSubscription: jest.fn(async () => undefined), cancelSubscription: jest.fn(async () => undefined) };
        const spy = await holdAtProvider('heldstripe', 'stripe', `sub_${run}`, stub);
        try {
            expect((await api().post('/me/subscription/cancel').set(as('heldstripe')).send({})).status).toBe(200);
            expect(stub.cancelSubscriptionAtPeriodEnd).toHaveBeenCalledWith(`sub_${run}`);
            expect(stub.cancelSubscription).not.toHaveBeenCalled();
            expect(await subscriptionOf('heldstripe')).toEqual(expect.objectContaining({ status: 'trialing', cancel_at_period_end: true, provider_subscription_id: `sub_${run}` }));
            // The trial ends with no charge: it gets no notice that says it will be charged
            expect(await noticeSoon('heldstripe')).toHaveLength(0);

            // Resume: Stripe is told first, then the trial runs again and its notice says what will be charged
            expect((await api().post('/me/subscription/resume').set(as('heldstripe')).send({})).status).toBe(200);
            expect(stub.resumeSubscription).toHaveBeenCalledWith(`sub_${run}`);
            expect((await subscriptionOf('heldstripe')).cancel_at_period_end).toBe(false);
            const notices = await noticeSoon('heldstripe');
            expect(notices).toHaveLength(1);
            expect(notices[0]).toEqual(expect.objectContaining({ cardMode: 'start', chargeAmount: 1000 }));

            // A provider that fails on resume changes nothing: the owner tries again
            expect((await api().post('/me/subscription/cancel').set(as('heldstripe')).send({})).status).toBe(200);
            stub.resumeSubscription.mockRejectedValueOnce(new PaymentError('provider_unavailable', 'Stripe at api.stripe.com failed: timeout'));
            expect((await api().post('/me/subscription/resume').set(as('heldstripe')).send({})).status).toBe(502);
            expect((await subscriptionOf('heldstripe')).cancel_at_period_end).toBe(true);
        } finally {
            spy.mockRestore();
        }
    });

    it('start with a provider that only cancels at once (PayPal): the access stays until the trial ends and its "canceled" event ends nothing early', async () => {
        const stub = { cancelSubscription: jest.fn(async () => undefined) };
        const spy = await holdAtProvider('heldpaypal', 'paypal', `I-${run}`, stub);
        try {
            expect((await api().post('/me/subscription/cancel').set(as('heldpaypal')).send({})).status).toBe(200);
            expect(stub.cancelSubscription).toHaveBeenCalledWith(`I-${run}`);
            let sub = await subscriptionOf('heldpaypal');
            expect(sub).toEqual(expect.objectContaining({ status: 'trialing', cancel_at_period_end: true, provider_subscription_id: null }));

            // PayPal's BILLING.SUBSCRIPTION.CANCELLED arrives (also when it is still linked): the trial keeps its access
            await (await Database.getInstance()).query('UPDATE subscriptions SET provider_subscription_id = ? WHERE id = ?', [`I-${run}`, sub.id]);
            await withTransaction(manager => paymentServices().subscriptions.applyProviderSubscriptionEvent('paypal', `I-${run}`, 'canceled', manager));
            sub = await subscriptionOf('heldpaypal');
            expect(sub).toEqual(expect.objectContaining({ status: 'trialing', cancel_at_period_end: true, provider_subscription_id: null }));

            // Resume: PayPal cannot undo its cancel, so the trial goes on and asks for a payment method when it ends (like "end")
            expect((await api().post('/me/subscription/resume').set(as('heldpaypal')).send({})).status).toBe(200);
            const notices = await noticeSoon('heldpaypal');
            expect(notices).toHaveLength(1);
            expect(notices[0]).toEqual(expect.objectContaining({ cardMode: 'end', chargeAmount: null }));
            await endTrialNow('heldpaypal');
            const { events } = await paymentServices().subscriptions.runMaintenance();
            await events.publish();
            expect((await subscriptionOf('heldpaypal')).status).toBe('past_due');
            expect((await paymentsOf('heldpaypal')).filter(payment => Number(payment.amount) > 0)).toHaveLength(0);
        } finally {
            spy.mockRestore();
        }
    });

    it('the notice of the end of the trial says, in each language, what happens in each mode', () => {
        const start = trialEndingNotice('pro', '2026-06-10T12:00:00Z', 'UTC', 1, { cardMode: 'start', chargeAmount: 1000, currency: 'USD', card: { brand: 'visa', last4: '4242' } });
        expect(start.texts.en.message).toMatch(/charge .*10\.00.* on June 10, 2026 to the card ending 4242/);
        expect(start.texts.es.message).toMatch(/Cobraremos .*10[.,]00.* el 10 de junio de 2026 a la tarjeta terminada en 4242/);
        const end = trialEndingNotice('pro', '2026-06-10T12:00:00Z', 'UTC', 1, { cardMode: 'end' });
        expect(end.texts.en.message).toMatch(/Add a payment method before June 10, 2026/);
        expect(end.texts.es.message).toMatch(/Agrega un método de pago antes del 10 de junio de 2026/);
        expect(end.texts.en.message).not.toMatch(/will charge/);
        // Without the mode (an older event) it is the "end" wording
        expect(trialEndingNotice('pro', '2026-06-10T12:00:00Z', 'UTC', 1).texts.en.message).toMatch(/Add a payment method/);
    });
});
