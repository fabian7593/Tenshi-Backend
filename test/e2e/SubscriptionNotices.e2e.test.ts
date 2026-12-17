import request from 'supertest';
import { Express } from 'express';
import { In, Like, MoreThanOrEqual } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { IEmailOptions } from '@TenshiJS/services/EmailServices/Interfaces/IEmailOptions';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Log } from '@TenshiJS/entity/Log';
import { Payment } from '@TenshiJS/entity/Payment';
import { Subscription } from '@TenshiJS/entity/Subscription';
import { Plan } from '@TenshiJS/entity/Plan';
import { PlanPrice } from '@TenshiJS/entity/PlanPrice';
import { FAKE_TOKENS } from '@TenshiJS/payments/providers/FakeProvider';
import { getPlanCatalog } from '@TenshiJS/billing/PlanCatalog';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { deleteBillingRecordsOf, deleteNoticesOf } from '../support/billing';

/*
    2.1p.2 (A13) end to end (single mode): the notices of the life of a plan, in the app and by email, to the person who pays, ONCE each
    (the customer emails of Stripe Billing). A purchase and a trial that becomes paid: "active" with the next payment (a trial that starts
    sends nothing); an upgrade applied and a downgrade scheduled; a cancel at the end of the period and its resume; a plan that ends now
    (one notice: "ended", never "canceled" too); a complimentary plan says nothing of payments, and buying over it sends no "ended";
    a refund says how much and of which payment; NOTIFICATIONS.BILLING_UPDATES_ENABLED false sends nothing. It only removes its rows.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const PEOPLE = ['buyer', 'trial', 'changer', 'canceler', 'ender', 'gift', 'refund', 'quiet', 'transfer', 'refused'];
const CODES = ['SUBSCRIPTION_ACTIVATED', 'SUBSCRIPTION_CHANGED', 'SUBSCRIPTION_CANCELED', 'SUBSCRIPTION_RESUMED', 'SUBSCRIPTION_ENDED', 'PAYMENT_REFUNDED',
               'TRANSFER_APPROVED', 'TRANSFER_REJECTED'];

describeWithDb('e2e: the billing notices of the life of a plan (2.1p.2)', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const plans: Record<'low' | 'high' | 'trial', { id: number; code: string; name: string; priceId: number }> = {} as any;
    const sent: IEmailOptions[] = [];
    let keySequence = 0;
    const newKey = () => `${run}-key-${++keySequence}`;
    const saved = { updates: config.NOTIFICATIONS.BILLING_UPDATES_ENABLED, mode: config.PLANS.TRIAL_PAYMENT_METHOD, downgrade: config.PLANS.DOWNGRADE_AT_PERIOD_END };

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async (options: IEmailOptions) => { sent.push(options); return true; });
        config.NOTIFICATIONS.BILLING_UPDATES_ENABLED = true;
        config.PLANS.TRIAL_PAYMENT_METHOD = 'end';
        config.PLANS.DOWNGRADE_AT_PERIOD_END = true;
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
        const definitions = { low: { amount: 1000, trial: 0, name: `Starter ${run}` }, high: { amount: 3000, trial: 0, name: `Business ${run}` }, trial: { amount: 1500, trial: 14, name: `Trial ${run}` } };
        for (const [key, value] of Object.entries(definitions) as Array<['low' | 'high' | 'trial', typeof definitions.low]>) {
            const plan = await api().post('/plan/add').set(as('admin')).send({ code: `notice-${key}-${run}`, name: value.name });
            expect(plan.status).toBe(200);
            const price = await api().post('/plan_price/add').set(as('admin')).send({ plan_id: plan.body.data.id, amount: value.amount, currency: 'USD', interval: 'month',
                ...(value.trial > 0 ? { trial_days: value.trial } : {}) });
            expect(price.status).toBe(200);
            plans[key] = { id: plan.body.data.id, code: plan.body.data.code, name: value.name, priceId: price.body.data.id };
        }
    });

    afterAll(async () => {
        config.NOTIFICATIONS.BILLING_UPDATES_ENABLED = saved.updates;
        config.PLANS.TRIAL_PAYMENT_METHOD = saved.mode;
        config.PLANS.DOWNGRADE_AT_PERIOD_END = saved.downgrade;
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        await deleteNoticesOf(ds, run, startedAt, config.SUPER_ADMIN.USER_EMAIL);
        await deleteBillingRecordsOf(ds, userIds);
        const paymentIds = (await ds.getRepository(Payment).find({ where: { user_id: In(userIds) }, select: ['id'] })).map(row => row.id);
        if (paymentIds.length > 0) {
            await ds.query('DELETE FROM receipts WHERE payment_id IN (?)', [paymentIds]).catch(() => undefined);
            await ds.query('DELETE FROM refunds WHERE payment_id IN (?)', [paymentIds]);
            await ds.query('DELETE FROM payment_events WHERE payment_id IN (?)', [paymentIds]);
        }
        await ds.getRepository(Payment).delete({ user_id: In(userIds) });
        await ds.getRepository(Subscription).delete({ user_id: In(userIds) });
        const planIds = Object.values(plans).map(plan => plan.id);
        if (planIds.length > 0) {
            await ds.query('DELETE FROM plan_features WHERE plan_id IN (?)', [planIds]);
            await ds.query('DELETE FROM plan_credits WHERE plan_id IN (?)', [planIds]);
            await ds.query('DELETE FROM plan_limits WHERE plan_id IN (?)', [planIds]);
            await ds.getRepository(PlanPrice).delete({ plan_id: In(planIds) });
            await ds.getRepository(Plan).delete({ id: In(planIds) });
        }
        getPlanCatalog().invalidate();
        await ds.query('DELETE FROM jobs WHERE created_date >= ? AND type IN (?)', [startedAt, ['payments.process_event', 'billing.charge_renewal', 'webhook.deliver', 'receipt.email']]);
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    const sql = async (query: string, params: unknown[] = []) => (await Database.getInstance()).query(query, params);
    const buy = async (who: string, plan: 'low' | 'high' | 'trial') => {
        const res = await api().post('/me/subscription').set(as(who)).set('Idempotency-Key', newKey())
            .send({ plan_code: plans[plan].code, provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect({ status: res.status, data: res.body.data?.subscription?.status }).toEqual({ status: 200, data: expect.any(String) });
        return res.body.data;
    };
    /** The notices of the life of a plan [who] got (in the background: waits until [expected] are there, then a moment more to see no repeat). */
    const noticesOf = async (who: string, expected: number): Promise<Array<{ code: string; subject: string; message: string; payload: any }>> => {
        const read = async () => (await sql('SELECT notification AS code, subject, email_message AS message, payload FROM user_notifications WHERE user_receive = ? AND notification IN (?) ORDER BY id',
            [ids[who], CODES])).map((row: any) => ({ ...row, payload: typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload ?? null }));
        for (let attempt = 0; attempt < 40; attempt++) {
            if ((await read()).length >= expected) break;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        await new Promise(resolve => setTimeout(resolve, 400));
        return read();
    };
    /** The emails [who] got with the subject of a notice. */
    const emailsWith = (who: string, subject: string) => sent.filter(mail => mail.toMail === emailOf(who) && mail.subject === subject);
    /** Each notice went once in the app and once by email (the email goes out just after the row: on a slow machine it is waited for). */
    const onceEach = async (who: string, notices: Array<{ subject: string }>) => {
        for (let attempt = 0; attempt < 40 && notices.some(notice => emailsWith(who, notice.subject).length === 0); attempt++) {
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        for (const notice of notices) expect([notice.subject, emailsWith(who, notice.subject).length]).toEqual([notice.subject, 1]);
    };

    it('a purchase: "your plan is active" with the next payment, once, in the app and by email (nothing about the amount paid)', async () => {
        await buy('buyer', 'low');
        const notices = await noticesOf('buyer', 1);
        expect(notices.map(notice => notice.code)).toEqual(['SUBSCRIPTION_ACTIVATED']);
        expect(notices[0].subject).toBe(`Your ${plans.low.name} plan is active`);
        expect(notices[0].message).toMatch(/Your next payment, \$10\.00, is on /);
        expect(notices[0].payload).toEqual(expect.objectContaining({ next_payment_at: expect.any(String) }));
        await onceEach('buyer', notices);
    });

    it('a free trial that starts sends nothing; when it becomes paid the plan is active (once)', async () => {
        const started = await api().post('/me/subscription').set(as('trial')).set('Idempotency-Key', newKey()).send({ plan_code: plans.trial.code, provider: 'fake' });
        expect(started.body.data.subscription.status).toBe('trialing');
        expect(await noticesOf('trial', 0)).toEqual([]);
        await buy('trial', 'trial');
        expect((await sql('SELECT status FROM subscriptions WHERE user_id = ? AND current_owner IS NOT NULL', [ids.trial]))[0].status).toBe('active');
        const notices = await noticesOf('trial', 1);
        expect(notices.map(notice => [notice.code, notice.subject])).toEqual([['SUBSCRIPTION_ACTIVATED', `Your ${plans.trial.name} plan is active`]]);
        await onceEach('trial', notices);
    });

    it('an upgrade applied says the new plan from today; a downgrade scheduled says the date it changes', async () => {
        await buy('changer', 'low');
        const up = await api().post('/me/subscription/change').set(as('changer')).set('Idempotency-Key', newKey())
            .send({ price_id: plans.high.priceId, provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect(up.status).toBe(200);
        expect(up.body.data.change.status).toBe('applied');
        const down = await api().post('/me/subscription/change').set(as('changer')).set('Idempotency-Key', newKey()).send({ price_id: plans.low.priceId });
        expect(down.status).toBe(200);
        expect(down.body.data.change.status).toBe('scheduled');
        const notices = await noticesOf('changer', 3);
        expect(notices.map(notice => [notice.code, notice.payload?.status ?? null])).toEqual([
            ['SUBSCRIPTION_ACTIVATED', null], ['SUBSCRIPTION_CHANGED', 'applied'], ['SUBSCRIPTION_CHANGED', 'scheduled'],
        ]);
        expect(notices[1].subject).toBe(`Your plan is now ${plans.high.name}`);
        expect(notices[1].message).toContain(`from ${plans.low.name} to ${plans.high.name}`);
        expect(notices[2].subject).toMatch(new RegExp(`^Your plan changes to ${plans.low.name} on `));
        expect(notices[2].message).toContain(`You keep the ${plans.high.name} plan until`);
        await onceEach('changer', notices);
    });

    it('a cancel at the end of the period says until when and how to undo it; the resume says the plan goes on', async () => {
        await buy('canceler', 'low');
        expect((await api().post('/me/subscription/cancel').set(as('canceler')).send({ reason: 'not_using' })).status).toBe(200);
        expect((await api().post('/me/subscription/resume').set(as('canceler'))).status).toBe(200);
        const notices = await noticesOf('canceler', 3);
        expect(notices.map(notice => notice.code)).toEqual(['SUBSCRIPTION_ACTIVATED', 'SUBSCRIPTION_CANCELED', 'SUBSCRIPTION_RESUMED']);
        expect(notices[1].subject).toMatch(new RegExp(`^You canceled ${plans.low.name}: it stays active until `));
        expect(notices[1].message).toMatch(/Resume it on your billing page before .* and nothing changes\./);
        expect(notices[1].message).toContain('Nothing more will be charged.');
        expect(notices[2].subject).toBe(`Your ${plans.low.name} plan is still active`);
        await onceEach('canceler', notices);
    });

    it('a plan that ends now sends one notice (ended, with the default plan), never a "canceled" too', async () => {
        const bought = await buy('ender', 'low');
        expect((await api().put(`/subscriptions/${bought.subscription.id}`).set(as('admin')).send({ status: 'canceled' })).status).toBe(200);
        const notices = await noticesOf('ender', 2);
        expect(notices.map(notice => notice.code)).toEqual(['SUBSCRIPTION_ACTIVATED', 'SUBSCRIPTION_ENDED']);
        expect(notices[1].subject).toBe(`Your ${plans.low.name} plan ended`);
        expect(notices[1].message).toContain('Nothing was deleted');
        await onceEach('ender', notices);
    });

    it('a complimentary plan says nothing about payments; buying over it sends "active" and no "ended" for the gift', async () => {
        const until = new Date(Date.now() + 40 * 86_400_000).toISOString();
        expect((await api().post('/subscriptions').set(as('admin')).send({ user_id: ids.gift, plan_code: plans.low.code, current_period_end: until })).status).toBe(200);
        const gift = await noticesOf('gift', 1);
        expect(gift.map(notice => notice.code)).toEqual(['SUBSCRIPTION_ACTIVATED']);
        expect(gift[0].subject).toBe(`You have the ${plans.low.name} plan`);
        expect(gift[0].payload).toEqual(expect.objectContaining({ complimentary: true, ends_at: expect.any(String) }));
        expect(gift[0].message).not.toMatch(/pay|charg/i);
        await buy('gift', 'low');
        const notices = await noticesOf('gift', 2);
        expect(notices.map(notice => [notice.code, notice.subject])).toEqual([
            ['SUBSCRIPTION_ACTIVATED', `You have the ${plans.low.name} plan`], ['SUBSCRIPTION_ACTIVATED', `Your ${plans.low.name} plan is active`],
        ]);
        await onceEach('gift', notices);
    });

    it('a refund says how much and of which payment (its receipt number, else its reference)', async () => {
        await buy('refund', 'low');
        const payment = (await sql('SELECT id, reference FROM payments WHERE user_id = ? ORDER BY id DESC LIMIT 1', [ids.refund]))[0];
        const refunded = await api().post(`/payments/${payment.id}/refund`).set(as('admin')).set('Idempotency-Key', newKey()).send({ amount: 400, reason: 'test' });
        expect(refunded.status).toBe(200);
        const notices = await noticesOf('refund', 2);
        expect(notices.map(notice => notice.code)).toEqual(['SUBSCRIPTION_ACTIVATED', 'PAYMENT_REFUNDED']);
        expect(notices[1].subject).toBe('We refunded $4.00');
        const receipt = (await sql('SELECT number FROM receipts WHERE payment_id = ?', [payment.id]).catch(() => []))[0];
        expect(notices[1].message).toContain(receipt ? `receipt ${receipt.number}` : `reference ${payment.reference}`);
        expect(notices[1].payload).toEqual(expect.objectContaining({ payment_id: payment.id, refunded_amount: 400, full: false }));
        await onceEach('refund', notices);
    });

    /** [who] asks for the plan by bank transfer; answers the id of the payment that waits. */
    const transfer = async (who: string): Promise<number> => {
        const res = await api().post('/me/subscription').set(as(who)).set('Idempotency-Key', newKey())
            .send({ plan_code: plans.low.code, provider: 'fake', flow: 'manual' });
        expect({ status: res.status, payment: res.body.data?.payment?.status }).toEqual({ status: 200, payment: 'pending' });
        return res.body.data.payment.id;
    };

    it('3.1.27: a transfer approved is told in the app (by email only when the receipt is not sent)', async () => {
        const id = await transfer('transfer');
        expect(await noticesOf('transfer', 0)).toEqual([]);
        expect((await api().post(`/payments/${id}/approve`).set(as('admin')).send({ note: 'in the bank' })).status).toBe(200);
        const notices = await noticesOf('transfer', 2);
        expect(notices.map(notice => notice.code).sort()).toEqual(['SUBSCRIPTION_ACTIVATED', 'TRANSFER_APPROVED']);
        const told = notices.find(notice => notice.code === 'TRANSFER_APPROVED')!;
        expect(told.subject).toBe('We received your transfer of $10.00');
        expect(told.payload).toEqual(expect.objectContaining({ payment_id: id, action_url: expect.stringContaining('/billing') }));
        expect(emailsWith('transfer', told.subject)).toHaveLength(config.PAYMENTS.RECEIPTS.EMAIL ? 0 : 1);
    });

    it('3.1.27: a transfer rejected is told in the app and by email, with the reason and what to do', async () => {
        const id = await transfer('refused');
        expect((await api().post(`/payments/${id}/reject`).set(as('admin')).send({ reason: 'The amount is another one.' })).status).toBe(200);
        const notices = await noticesOf('refused', 1);
        expect(notices.map(notice => notice.code)).toEqual(['TRANSFER_REJECTED']);
        expect(notices[0].subject).toBe('We could not confirm your transfer of $10.00');
        expect(notices[0].message).toContain('Reason: The amount is another one. Check the transfer with your bank');
        await onceEach('refused', notices);
    });

    it('NOTIFICATIONS.BILLING_UPDATES_ENABLED false: nothing is sent', async () => {
        config.NOTIFICATIONS.BILLING_UPDATES_ENABLED = false;
        try {
            await buy('quiet', 'low');
            expect(await noticesOf('quiet', 0)).toEqual([]);
            expect(sent.filter(mail => mail.toMail === emailOf('quiet') && /plan is active/.test(mail.subject))).toEqual([]);
        } finally {
            config.NOTIFICATIONS.BILLING_UPDATES_ENABLED = true;
        }
    });
});
