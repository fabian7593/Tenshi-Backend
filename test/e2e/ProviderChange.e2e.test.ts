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
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { deleteBillingRecordsOf, deleteNoticesOf } from '../support/billing';

/*
    Phase 2.1n, with provider doubles:
      - a change of plan with Tilopay is charged with the saved card (chargeRecurring), a decline changes nothing;
      - a change of plan with PayPal "automatic" ends the PayPal subscription (an upgrade after its payment, a downgrade when it is
        scheduled): PayPal would charge the old price, and its revise needs an approval the buyer may never give;
      - a change of plan with Stripe re-prices its subscription (nothing charged now): a scheduled downgrade and its undo, an upgrade
        whose next charge moves to the end of the new period; when Stripe fails, its subscription is ended instead;
      - GET /me/subscription shows the brand and the last 4 digits (or the wallet) that Stripe and PayPal answer;
      - GET /plans shows the public keys of the providers (public_config) and never a secret.
    It only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const DAY = 86_400_000;
const PEOPLE = ['tilopay', 'declined', 'paypalUp', 'paypalDown', 'stripeDown', 'stripeUp', 'stripeFail', 'stripeCard', 'paypalWallet'];

const SECRETS = { stripe: 'sk_test_SECRET_NOT_REAL', webhook: 'whsec_SECRET_NOT_REAL', paypal: 'PAYPAL_SECRET_NOT_REAL', tilopay: 'TILOPAY_SECRET_NOT_REAL' };

describeWithDb('e2e 2.1n: change of plan with Tilopay, PayPal and Stripe, card brand with Stripe and PayPal, public keys', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    let keySequence = 0;
    const newKey = () => `${run}-key-${++keySequence}`;
    const created: number[] = [];
    const savedProviders = { ...config.PAYMENTS.PROVIDERS };
    let smallPrice = 0;
    let bigPrice = 0;
    let adminToken = '';

    const sql = async (query: string, params: unknown[] = []) => (await Database.getInstance()).query(query, params);
    const subscriptionOf = async (who: string) => (await sql('SELECT * FROM subscriptions WHERE user_id = ? ORDER BY id DESC LIMIT 1', [ids[who]]))[0];

    const charge = jest.fn();
    const tilopay: any = {
        name: 'tilopay',
        capabilities: () => ({ flows: ['redirect', 'embedded'], refunds: true, partialRefunds: true, subscriptions: false, recurringCharges: true, setupPaymentMethod: true, webhooks: 'confirm_by_api' }),
        chargeRecurring: charge,
    };
    const paypalCalls: Array<[string, ...unknown[]]> = [];
    let paypalMethod: any = null;
    const paypal: any = {
        name: 'paypal',
        capabilities: () => ({ flows: ['direct', 'redirect'], refunds: true, partialRefunds: true, subscriptions: true, recurringCharges: false, setupPaymentMethod: false, webhooks: 'signed' }),
        publicConfig: () => ({ client_id: 'client-id-public' }),
        createPayment: jest.fn(async (input: any) => ({ providerPaymentId: `pp-${input.reference}`, status: 'succeeded', nextAction: { type: 'none' }, paymentMethod: paypalMethod })),
        cancelSubscription: jest.fn(async (id: string) => { paypalCalls.push(['cancel', id]); }),
        // Like the adapter: every change of plan ends the PayPal subscription
        changeRecurringPlan: jest.fn(async (input: any) => {
            paypalCalls.push(['change', input.providerSubscriptionId, input.providerPlanId, input.when]);
            return { approvalUrl: null, ended: true };
        }),
    };
    const stripeCalls: Array<[string, ...unknown[]]> = [];
    const stripeFailsFor = new Set<string>();
    const stripe: any = {
        name: 'stripe',
        capabilities: () => ({ flows: ['direct', 'embedded'], refunds: true, partialRefunds: true, subscriptions: false, recurringCharges: false, setupPaymentMethod: false, webhooks: 'signed' }),
        publicConfig: () => ({ publishable_key: 'pk_test_public_not_real' }),
        createPayment: jest.fn(async (input: any) => ({ providerPaymentId: `st-${input.reference}`, status: 'succeeded', nextAction: { type: 'none' },
                                                         paymentMethod: { brand: 'visa', last4: '4242', type: 'card' } })),
        cancelSubscription: jest.fn(async (id: string) => { stripeCalls.push(['cancel', id]); }),
        // Like the adapter with the same interval: the item is re-priced and the subscription goes on
        changeRecurringPlan: jest.fn(async (input: any) => {
            stripeCalls.push(['change', input.providerSubscriptionId, input.providerPlanId, input.when, input.interval, input.nextBillingAt]);
            if (stripeFailsFor.has(input.providerSubscriptionId)) throw new Error('Stripe is down (test)');
            return { approvalUrl: null, ended: false };
        }),
    };

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        config.PAYMENTS.PROVIDERS.STRIPE = { ENABLED: true, SECRET_KEY: SECRETS.stripe, WEBHOOK_SECRET: SECRETS.webhook, PUBLISHABLE_KEY: 'pk_test_public_not_real' } as any;
        config.PAYMENTS.PROVIDERS.PAYPAL = { ENABLED: true, CLIENT_ID: 'client-id-public', CLIENT_SECRET: SECRETS.paypal, WEBHOOK_ID: 'not-real', RENEWAL: 'automatic' } as any;
        config.PAYMENTS.PROVIDERS.TILOPAY = { ENABLED: true, API_KEY: SECRETS.tilopay, API_USER: 'not-real', API_PASSWORD: SECRETS.tilopay } as any;
        PaymentProviderFactory.useProvider('stripe', stripe);
        PaymentProviderFactory.useProvider('paypal', paypal);
        PaymentProviderFactory.useProvider('tilopay', tilopay);
        app = await createApp();
        const ds = await Database.getInstance();
        for (const who of PEOPLE) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
        adminToken = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD })).body.data.access_token;
        const admin = { authorization: `Bearer ${adminToken}`, 'x-api-key': apiKey };
        const small = await api().post('/plan/add').set(admin).send({ code: `small-${run}`, name: 'Small' });
        const big = await api().post('/plan/add').set(admin).send({ code: `big-${run}`, name: 'Big' });
        created.push(small.body.data.id, big.body.data.id);
        smallPrice = (await api().post('/plan_price/add').set(admin).send({ plan_id: small.body.data.id, amount: 1000, currency: 'USD', interval: 'month',
                                                                             provider_price_ids: { paypal: 'P-SMALL', stripe: 'price_small' } })).body.data.id;
        bigPrice = (await api().post('/plan_price/add').set(admin).send({ plan_id: big.body.data.id, amount: 3000, currency: 'USD', interval: 'month',
                                                                          provider_price_ids: { paypal: 'P-BIG', stripe: 'price_big' } })).body.data.id;
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        await deleteBillingRecordsOf(ds, userIds);
        await ds.query('DELETE FROM refunds WHERE payment_id IN (SELECT id FROM payments WHERE user_id IN (?))', [userIds]);
        await ds.getRepository(Payment).delete({ user_id: In(userIds) });
        await ds.getRepository(Subscription).delete({ user_id: In(userIds) });
        if (created.length > 0) {
            await ds.query('DELETE FROM plan_features WHERE plan_id IN (?)', [created]);
            await ds.query('DELETE FROM plan_credits WHERE plan_id IN (?)', [created]);
            await ds.getRepository(PlanPrice).delete({ plan_id: In(created) });
            await ds.getRepository(Plan).delete({ id: In(created) });
        }
        await ds.query('DELETE FROM jobs WHERE created_date >= ? AND type IN (?)', [startedAt, ['payments.process_event', 'billing.charge_renewal', 'webhook.deliver']]);
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await deleteNoticesOf(ds, run, startedAt, config.SUPER_ADMIN.USER_EMAIL);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        config.PAYMENTS.PROVIDERS = savedProviders;
        PaymentProviderFactory.reset();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    /** [who] has the small plan, paid with the fake provider, in a period of 30 days that started 10 days ago (credit 666 of 1000). */
    async function subscribedToSmall(who: string, provider: string, providerSubscriptionId: string | null, cardRef: string | null) {
        const bought = await api().post('/me/subscription').set(as(who)).set('Idempotency-Key', newKey())
            .send({ plan_code: `small-${run}`, price_id: smallPrice, provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect(bought.status).toBe(200);
        const now = Date.now();
        await sql('UPDATE subscriptions SET status = ?, provider = ?, provider_subscription_id = ?, payment_method_ref = ?, current_period_start = ?, current_period_end = ? WHERE user_id = ?',
            ['active', provider, providerSubscriptionId, cardRef, new Date(now - 10 * DAY), new Date(now + 20 * DAY), ids[who]]);
    }

    const change = (who: string, body: Record<string, unknown>) =>
        api().post('/me/subscription/change').set(as(who)).set('Idempotency-Key', newKey()).send(body);

    it('Tilopay: the difference of an upgrade is charged with the saved card, with no second step for the customer', async () => {
        await subscribedToSmall('tilopay', 'tilopay', null, `tok-${run}|${emailOf('tilopay')}`);
        charge.mockImplementation(async (input: any) => ({ providerPaymentId: input.reference, status: 'succeeded', nextAction: { type: 'none' }, paymentMethodRef: input.paymentMethodRef }));
        const changed = await change('tilopay', { price_id: bigPrice });
        expect(changed.status).toBe(200);
        expect(charge).toHaveBeenCalledTimes(1);
        expect(charge.mock.calls[0][0]).toEqual(expect.objectContaining({ amount: 3000 - 666, paymentMethodRef: `tok-${run}|${emailOf('tilopay')}` }));
        expect(changed.body.data.payment).toEqual(expect.objectContaining({ status: 'succeeded', amount: 3000 - 666 }));
        expect((await subscriptionOf('tilopay')).price_id).toBe(bigPrice);
    });

    it('Tilopay: a declined card changes nothing, and the same request again does not charge twice', async () => {
        await subscribedToSmall('declined', 'tilopay', null, `tok-${run}-2|${emailOf('declined')}`);
        charge.mockReset();
        charge.mockImplementation(async (input: any) => ({ providerPaymentId: input.reference, status: 'failed', nextAction: { type: 'none' }, failureReason: 'declined' }));
        const key = newKey();
        const send = () => api().post('/me/subscription/change').set(as('declined')).set('Idempotency-Key', key).send({ price_id: bigPrice });
        const first = await send();
        expect(first.status).toBe(200);
        expect(first.body.data.payment).toEqual(expect.objectContaining({ status: 'failed' }));
        expect((await subscriptionOf('declined')).price_id).toBe(smallPrice);
        await send();
        expect(charge).toHaveBeenCalledTimes(1);
    });

    it('PayPal automatic: an upgrade is paid as a payment and then the PayPal subscription is ended (it would charge the old price)', async () => {
        await subscribedToSmall('paypalUp', 'paypal', `I-${run}-UP`, null);
        const changed = await change('paypalUp', { price_id: bigPrice, provider: 'paypal', flow: 'direct' });
        expect(changed.status).toBe(200);
        expect(changed.body.data.payment).toEqual(expect.objectContaining({ status: 'succeeded', amount: 3000 - 666 }));
        const after = await subscriptionOf('paypalUp');
        expect(after.price_id).toBe(bigPrice);
        expect(after.provider_subscription_id).toBeNull();
        expect(paypalCalls).toContainEqual(['change', `I-${run}-UP`, 'P-BIG', 'now']);
    });

    it('PayPal automatic: a downgrade waits for the end of the period and the PayPal subscription is ended now (no approval to wait for)', async () => {
        await subscribedToSmall('paypalDown', 'paypal', `I-${run}-DOWN`, null);
        await sql('UPDATE subscriptions SET plan_code = ?, price_id = ? WHERE user_id = ?', [`big-${run}`, bigPrice, ids.paypalDown]);
        const changed = await change('paypalDown', { price_id: smallPrice });
        expect(changed.status).toBe(200);
        expect(changed.body.data.change).toEqual(expect.objectContaining({ status: 'scheduled' }));
        expect(changed.body.data.next_action).toEqual({ type: 'none' });
        expect(paypalCalls).toContainEqual(['change', `I-${run}-DOWN`, 'P-SMALL', 'next_cycle']);
        const after = await subscriptionOf('paypalDown');
        expect(after.price_id).toBe(bigPrice);
        expect(after.scheduled_price_id).toBe(smallPrice);
        expect(after.provider_subscription_id).toBeNull();
        // Its end is audited (subscription.provider_changed, action ended); the audit is written after the answer
        let audits = 0;
        for (let attempt = 0; attempt < 25 && audits === 0; attempt++) {
            audits = (await sql('SELECT id FROM audit_logs WHERE action = ? AND entity_id = ? AND created_date >= ?', ['subscription.provider_changed', String(after.id), startedAt])).length;
            if (audits === 0) await new Promise(resolve => setTimeout(resolve, 100));
        }
        expect(audits).toBeGreaterThan(0);
    });

    it('Stripe: a scheduled downgrade re-prices the Stripe subscription (nothing charged now), and undoing it re-prices it back', async () => {
        await subscribedToSmall('stripeDown', 'stripe', `sub_${run}_down`, null);
        await sql('UPDATE subscriptions SET plan_code = ?, price_id = ? WHERE user_id = ?', [`big-${run}`, bigPrice, ids.stripeDown]);
        const month = { unit: 'month', count: 1 };
        const changed = await change('stripeDown', { price_id: smallPrice });
        expect(changed.status).toBe(200);
        expect(changed.body.data.change).toEqual(expect.objectContaining({ status: 'scheduled' }));
        expect(changed.body.data.next_action).toEqual({ type: 'none' });
        expect(stripeCalls).toContainEqual(['change', `sub_${run}_down`, 'price_small', 'next_cycle', month, null]);
        expect((await subscriptionOf('stripeDown')).provider_subscription_id).toBe(`sub_${run}_down`);

        const undone = await api().post('/me/subscription/change/cancel').set(as('stripeDown')).set('Idempotency-Key', newKey()).send({});
        expect(undone.status).toBe(200);
        expect(stripeCalls).toContainEqual(['change', `sub_${run}_down`, 'price_big', 'next_cycle', month, null]);
        const after = await subscriptionOf('stripeDown');
        expect(after.scheduled_price_id).toBeNull();
        expect(after.provider_subscription_id).toBe(`sub_${run}_down`);
    });

    it('Stripe: an upgrade is paid as a payment, then the Stripe subscription is re-priced and its next charge moves to the end of the new period', async () => {
        await subscribedToSmall('stripeUp', 'stripe', `sub_${run}_up`, null);
        const changed = await change('stripeUp', { price_id: bigPrice, provider: 'stripe', flow: 'direct', payment_method_token: 'pm_not_real' });
        expect(changed.status).toBe(200);
        expect(changed.body.data.payment).toEqual(expect.objectContaining({ status: 'succeeded', amount: 3000 - 666 }));
        const after = await subscriptionOf('stripeUp');
        expect(after.price_id).toBe(bigPrice);
        expect(after.provider_subscription_id).toBe(`sub_${run}_up`);
        const call = stripeCalls.find(item => item[0] === 'change' && item[1] === `sub_${run}_up`);
        expect(call?.slice(0, 5)).toEqual(['change', `sub_${run}_up`, 'price_big', 'now', { unit: 'month', count: 1 }]);
        // The new period started with the change: Stripe charges next at its end, never at the old date (20 days from now)
        expect((call?.[5] as Date).getTime()).toBe(new Date(after.current_period_end).getTime());
        expect((call?.[5] as Date).getTime()).toBeGreaterThan(Date.now() + 25 * DAY);
    });

    it('Stripe: when Stripe fails during a change, the change still happens and the Stripe subscription is ended instead', async () => {
        await subscribedToSmall('stripeFail', 'stripe', `sub_${run}_fail`, null);
        await sql('UPDATE subscriptions SET plan_code = ?, price_id = ? WHERE user_id = ?', [`big-${run}`, bigPrice, ids.stripeFail]);
        stripeFailsFor.add(`sub_${run}_fail`);
        const changed = await change('stripeFail', { price_id: smallPrice });
        expect(changed.status).toBe(200);
        expect(changed.body.data.change).toEqual(expect.objectContaining({ status: 'scheduled' }));
        expect(stripeCalls).toContainEqual(['cancel', `sub_${run}_fail`]);
        const after = await subscriptionOf('stripeFail');
        expect(after.scheduled_price_id).toBe(smallPrice);
        expect(after.provider_subscription_id).toBeNull();
    });

    it('GET /me/subscription shows the brand and the last 4 digits of Stripe, and the wallet of PayPal (no digits)', async () => {
        const stripeBuy = await api().post('/me/subscription').set(as('stripeCard')).set('Idempotency-Key', newKey())
            .send({ plan_code: `small-${run}`, price_id: smallPrice, provider: 'stripe', flow: 'direct', payment_method_token: 'pm_not_real' });
        expect(stripeBuy.status).toBe(200);
        const card = await api().get('/me/subscription').set(as('stripeCard'));
        expect(card.body.data.subscription.payment_method).toEqual({ brand: 'visa', last4: '4242', type: 'card' });

        paypalMethod = { brand: 'paypal', last4: null, type: 'wallet' };
        const paypalBuy = await api().post('/me/subscription').set(as('paypalWallet')).set('Idempotency-Key', newKey())
            .send({ plan_code: `small-${run}`, price_id: smallPrice, provider: 'paypal', flow: 'direct' });
        expect(paypalBuy.status).toBe(200);
        const wallet = await api().get('/me/subscription').set(as('paypalWallet'));
        expect(wallet.body.data.subscription.payment_method).toEqual({ brand: 'paypal', last4: null, type: 'wallet' });
    });

    it('GET /plans shows the public keys the front end needs and never a secret', async () => {
        const plans = await api().get('/plans').set('x-api-key', apiKey);
        expect(plans.status).toBe(200);
        const byName = Object.fromEntries(plans.body.data.payment_providers.map((item: any) => [item.name, item]));
        expect(byName.stripe.public_config).toEqual({ publishable_key: 'pk_test_public_not_real' });
        expect(byName.paypal.public_config).toEqual({ client_id: 'client-id-public' });
        const text = JSON.stringify(plans.body);
        for (const secret of Object.values(SECRETS)) expect(text).not.toContain(secret);
    });
});
