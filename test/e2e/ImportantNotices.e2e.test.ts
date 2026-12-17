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
import { CreditLedgerEntry, CreditLot, CreditWallet } from '@TenshiJS/entity/CreditRecords';
import { FAKE_TOKENS } from '@TenshiJS/payments/providers/FakeProvider';
import { paymentServices } from '@TenshiJS/payments';
import { getPlanCatalog } from '@TenshiJS/billing/PlanCatalog';
import { creditService } from '@TenshiJS/credits/CreditService';
import { eventBus } from '@TenshiJS/events/EventBus';
import { systemContext } from '@TenshiJS/events/EventContext';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { deleteBillingRecordsOf, deleteNoticesOf } from '../support/billing';

/*
    3.1.27, the notices that were missing, end to end (single mode), each one to the right person and ONCE:
      - the receipt of a transfer tells the platform (the first one only);
      - a password set again with the link of the email, and an email or a password an admin changed, are told to the owner of the account;
        nobody changes their own email or password with PUT /user/edit, which does not ask for the current password;
      - a plan paid in advance says that it ends; a yearly one says that it renews by itself, with the amount and the card;
      - the credits somebody bought say that they expire;
      - a payment a person must look at, and a provider of AI that refuses the platform, are told to the platform.
    The companies are in ImportantNoticesMulti.e2e.test.ts. It only removes its rows.
*/

const config = ConfigManager.getInstance().getConfig();
config.MODULES.credits = true;
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const DAY = 86_400_000;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const emailOf = (who: string) => `${run}-${who}@example.com`;
const PEOPLE = ['sender', 'forgetful', 'edited', 'selfish', 'prepaid', 'yearly', 'monthly', 'bought'];

describeWithDb('e2e: the notices that were missing (3.1.27)', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const sent: IEmailOptions[] = [];
    const plan = { id: 0, code: `important-${run}`, name: `Studio ${run}`, month: 0, year: 0 };
    let adminId = '';
    let keySequence = 0;
    const newKey = () => `${run}-key-${++keySequence}`;
    const saved = {
        updates: config.NOTIFICATIONS.BILLING_UPDATES_ENABLED, expiry: config.PLANS.EXPIRY_NOTICE_DAYS, renewal: config.PLANS.AUTO_RENEWAL_NOTICE_DAYS,
        credits: config.CREDITS.EXPIRY_NOTICE_DAYS, storage: config.FILE_STORAGE.LOCAL.PATH, provider: config.FILE_STORAGE.PROVIDER,
    };
    const sql = async (query: string, params: unknown[]) => (await Database.getInstance()).query(query, params);
    const login = async (email: string, password: string) => api().post('/auth/login').set('x-api-key', apiKey).send({ email, password });

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async (options: IEmailOptions) => { sent.push(options); return true; });
        config.NOTIFICATIONS.BILLING_UPDATES_ENABLED = true;
        config.PLANS.EXPIRY_NOTICE_DAYS = 7;
        config.PLANS.AUTO_RENEWAL_NOTICE_DAYS = 15;
        config.CREDITS.EXPIRY_NOTICE_DAYS = 30;
        config.FILE_STORAGE.PROVIDER = 'local';
        config.FILE_STORAGE.LOCAL.PATH = `.tmp-test/important-${run}`;
        app = await createApp();
        const ds = await Database.getInstance();
        for (const who of PEOPLE) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            tokens[who] = (await login(emailOf(who), PASSWORD)).body.data.access_token;
        }
        tokens.admin = (await login(config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD)).body.data.access_token;
        adminId = String((await ds.getRepository(User).findOneByOrFail({ email: config.SUPER_ADMIN.USER_EMAIL })).id);
        const created = await api().post('/plan/add').set(as('admin')).send({ code: plan.code, name: plan.name });
        plan.id = created.body.data.id;
        for (const [interval, amount] of [['month', 1000], ['year', 9600]] as const) {
            const price = await api().post('/plan_price/add').set(as('admin')).send({ plan_id: plan.id, amount, currency: 'USD', interval });
            expect(price.status).toBe(200);
            plan[interval] = price.body.data.id;
        }
    });

    afterAll(async () => {
        config.NOTIFICATIONS.BILLING_UPDATES_ENABLED = saved.updates;
        config.PLANS.EXPIRY_NOTICE_DAYS = saved.expiry;
        config.PLANS.AUTO_RENEWAL_NOTICE_DAYS = saved.renewal;
        config.CREDITS.EXPIRY_NOTICE_DAYS = saved.credits;
        config.FILE_STORAGE.LOCAL.PATH = saved.storage;
        config.FILE_STORAGE.PROVIDER = saved.provider;
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        await deleteNoticesOf(ds, run, startedAt, config.SUPER_ADMIN.USER_EMAIL);
        await ds.query('DELETE FROM user_notifications WHERE user_receive = ? AND created_date >= ?', [adminId, startedAt]);
        await deleteBillingRecordsOf(ds, userIds);
        const paymentIds = (await ds.getRepository(Payment).find({ where: { user_id: In(userIds) }, select: ['id'] })).map(row => row.id);
        if (paymentIds.length > 0) {
            await ds.query('DELETE FROM payment_proofs WHERE payment_id IN (?)', [paymentIds]);
            await ds.query('DELETE FROM receipts WHERE payment_id IN (?)', [paymentIds]).catch(() => undefined);
            await ds.query('DELETE FROM payment_events WHERE payment_id IN (?)', [paymentIds]);
        }
        await ds.getRepository(Payment).delete({ user_id: In(userIds) });
        await ds.getRepository(Subscription).delete({ user_id: In(userIds) });
        const wallets = (await ds.getRepository(CreditWallet).find({ where: { owner_id: In(userIds) } })).map(wallet => wallet.id);
        if (wallets.length > 0) {
            await ds.getRepository(CreditLedgerEntry).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditLot).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditWallet).delete({ id: In(wallets) });
        }
        for (const table of ['plan_features', 'plan_credits', 'plan_limits']) await ds.query(`DELETE FROM ${table} WHERE plan_id = ?`, [plan.id]);
        await ds.getRepository(PlanPrice).delete({ plan_id: plan.id });
        await ds.getRepository(Plan).delete({ id: plan.id });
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

    /** The notices with [code] a person got since the test started: waits until [expected] are there, then a moment more to see no repeat. */
    const noticesOf = async (userId: string, code: string, expected: number): Promise<Array<{ subject: string; message: string; payload: any }>> => {
        const read = async () => (await sql('SELECT subject, email_message AS message, payload FROM user_notifications WHERE user_receive = ? AND notification = ? AND created_date >= ? ORDER BY id',
            [userId, code, startedAt])).map((row: any) => ({ ...row, payload: typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload ?? null }));
        for (let attempt = 0; attempt < 40 && (await read()).length < expected; attempt++) await new Promise(resolve => setTimeout(resolve, 100));
        await new Promise(resolve => setTimeout(resolve, 400));
        return read();
    };
    /** How many emails with [subject] went to [toMail] (waits a moment for the first). */
    const emails = async (toMail: string, subject: string | RegExp): Promise<number> => {
        const count = () => sent.filter(mail => mail.toMail === toMail && (typeof subject === 'string' ? mail.subject === subject : subject.test(mail.subject))).length;
        for (let attempt = 0; attempt < 30 && count() === 0; attempt++) await new Promise(resolve => setTimeout(resolve, 100));
        return count();
    };
    const maintenance = async () => {
        const { result, events } = await paymentServices().subscriptions.runMaintenance();
        await events.publish();
        return result;
    };
    const buy = async (who: string, priceId: number) => {
        const res = await api().post('/me/subscription').set(as(who)).set('Idempotency-Key', newKey())
            .send({ plan_code: plan.code, price_id: priceId, provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect({ status: res.status, info: res.status === 200 ? '' : res.body.info, state: res.body.data?.subscription?.status }).toEqual({ status: 200, info: '', state: 'active' });
        return Number((await sql('SELECT id FROM subscriptions WHERE user_id = ? AND current_owner IS NOT NULL', [ids[who]]))[0].id);
    };

    it('the receipt of a transfer tells the platform who waits, once; another file for the same payment does not', async () => {
        const asked = await api().post('/me/subscription').set(as('sender')).set('Idempotency-Key', newKey()).send({ plan_code: plan.code, price_id: plan.month, provider: 'fake', flow: 'manual' });
        expect(asked.status).toBe(200);
        const id = asked.body.data.payment.id;
        const upload = () => api().post(`/me/payments/${id}/proof`).set(as('sender')).attach('file', PNG, { filename: 'receipt.png', contentType: 'image/png' });
        expect((await upload()).status).toBe(200);
        expect((await upload()).status).toBe(200);
        const notices = (await noticesOf(adminId, 'TRANSFER_TO_REVIEW', 1)).filter(notice => notice.payload.payment_id === id);
        expect(notices).toHaveLength(1);
        expect(notices[0].message).toContain('Ana Ejemplo sender');
        expect(notices[0].message).toContain('$10.00');
    });

    it('a password set again with the link of the email is told to the owner of the account', async () => {
        expect((await api().post('/forgot_password').set('x-api-key', apiKey).send({ email: emailOf('forgetful') })).status).toBe(200);
        const link = [...sent].reverse().find(mail => mail.toMail === emailOf('forgetful'))?.message.match(/\/(?:reset-password|verify_forgot_password)\/([A-Za-z0-9._-]+)/);
        const before = sent.length;
        expect((await api().post(`/reset_password/${link?.[1]}`).set('x-api-key', apiKey).send({ password: 'Other#Pass2' })).status).toBe(200);
        const told = sent.slice(before).filter(mail => mail.toMail === emailOf('forgetful'));
        expect(told).toHaveLength(1);
        expect(told[0].subject).toMatch(/password/i);
        expect(told[0].message).not.toContain('Other#Pass2');
    });

    it('an email or a password an admin changed is told at the address the person had', async () => {
        const before = sent.length;
        const edited = await api().put('/user/edit').query({ id: ids.edited }).set(as('admin')).send({ email: emailOf('edited-new'), password: 'Other#Pass2' });
        expect(edited.status).toBe(200);
        const told = sent.slice(before).filter(mail => mail.toMail === emailOf('edited'));
        expect(told).toHaveLength(2);
        expect(told.some(mail => mail.message.includes(emailOf('edited-new')))).toBe(true);
        expect((await api().put('/user/edit').query({ id: ids.edited }).set(as('admin')).send({ first_name: 'Other' })).status).toBe(200);
        expect(sent.slice(before).filter(mail => mail.toMail === emailOf('edited'))).toHaveLength(2);
    });

    it('nobody changes their own email or password with PUT /user/edit: it would not ask for the current password', async () => {
        const ds = await Database.getInstance();
        await ds.getRepository(User).update({ id: ids.selfish as any }, { role_code: config.SERVER.SUPER_ADMIN_ROLE });
        tokens.selfish = (await login(emailOf('selfish'), PASSWORD)).body.data.access_token;
        const edited = await api().put('/user/edit').query({ id: ids.selfish }).set(as('selfish')).send({ first_name: 'Nueva', email: emailOf('stolen'), password: 'Other#Pass2' });
        expect(edited.status).toBe(200);
        expect((await ds.getRepository(User).findOneByOrFail({ id: ids.selfish as any }))).toEqual(expect.objectContaining({ first_name: 'Nueva', email: emailOf('selfish') }));
        expect((await login(emailOf('selfish'), PASSWORD)).status).toBe(200);
        await ds.getRepository(User).update({ id: ids.selfish as any }, { role_code: config.ROLES.CLIENT_ROLE });
    });

    it('a plan paid in advance says once that it ends, in the app and by email', async () => {
        const id = await buy('prepaid', plan.month);
        await sql('UPDATE subscriptions SET expires_at = ?, current_period_end = ?, payment_method_ref = NULL WHERE id = ?', [new Date(Date.now() + 5 * DAY), new Date(Date.now() + 5 * DAY), id]);
        await maintenance();
        await maintenance();
        const notices = await noticesOf(ids.prepaid, 'SUBSCRIPTION_ENDS_SOON', 1);
        expect(notices).toHaveLength(1);
        expect(notices[0].subject).toMatch(new RegExp(`^Your ${plan.name} plan ends on `));
        expect(await emails(emailOf('prepaid'), notices[0].subject)).toBe(1);
    });

    it('a yearly plan that renews by itself says when, how much and with which card, once for each period; a monthly one says nothing', async () => {
        const yearly = await buy('yearly', plan.year);
        const monthly = await buy('monthly', plan.month);
        expect((await maintenance()).renewalNotices).toBe(0);
        const end = new Date(Math.floor((Date.now() + 10 * DAY) / 1000) * 1000);
        await sql('UPDATE subscriptions SET current_period_start = ?, current_period_end = ? WHERE id = ?', [new Date(end.getTime() - 365 * DAY), end, yearly]);
        await sql('UPDATE subscriptions SET current_period_end = ? WHERE id = ?', [end, monthly]);
        await maintenance();
        await maintenance();
        const notices = await noticesOf(ids.yearly, 'SUBSCRIPTION_RENEWS_SOON', 1);
        expect(notices).toHaveLength(1);
        expect(notices[0].message).toContain('we will charge $96.00 to');
        expect(notices[0].payload).toEqual(expect.objectContaining({ subscription_id: yearly, amount: 9600, currency: 'USD', renews_at: end.toISOString() }));
        expect(await emails(emailOf('yearly'), notices[0].subject)).toBe(1);
        expect(await noticesOf(ids.monthly, 'SUBSCRIPTION_RENEWS_SOON', 0)).toEqual([]);
        // Canceled: nothing will be charged, so there is nothing to announce for the next period
        await sql('UPDATE subscriptions SET auto_renewal_notified_for = NULL, cancel_at_period_end = 1 WHERE id = ?', [yearly]);
        await maintenance();
        expect(await noticesOf(ids.yearly, 'SUBSCRIPTION_RENEWS_SOON', 1)).toHaveLength(1);
    });

    it('credits somebody bought say once that they expire; the ones of the plan, the new ones and the used ones do not', async () => {
        const ds = await Database.getInstance();
        const wallet = await ds.getRepository(CreditWallet).save(Object.assign(new CreditWallet(), { owner_type: 'user', owner_id: ids.bought, balance: 1400, reserved: 0 }));
        const lot = (source: string, remaining: number, inDays: number, ageDays: number) => ds.query(
            'INSERT INTO credit_lots (wallet_id, ledger_id, source, credits, remaining, expires_at, created_date) VALUES (?, 0, ?, ?, ?, ?, ?)',
            [wallet.id, source, 500, remaining, new Date(Date.now() + inDays * DAY), new Date(Date.now() - ageDays * DAY)]);
        await lot('purchase', 500, 20, 345);
        await lot('purchase', 200, 25, 340);
        await lot('purchase', 0, 10, 355);
        await lot('plan', 400, 12, 18);
        // A pack that lasts 25 days: it waits for the last third of its life
        await lot('purchase', 300, 25, 0);
        await creditService().runMaintenance();
        await creditService().runMaintenance();
        const notices = await noticesOf(ids.bought, 'CREDITS_EXPIRING', 1);
        expect(notices).toHaveLength(1);
        expect(notices[0].subject).toMatch(/^700 AI credits expire on /);
        expect(notices[0].payload.credits).toBe(700);
        expect(await emails(emailOf('bought'), notices[0].subject)).toBe(1);
    });

    it('a payment a person must look at, and a provider of AI that refuses the platform, are told to the platform', async () => {
        const reference = `PAY-${run}`;
        await eventBus.publish('payment.needs_attention', { paymentId: 0, reference, provider: 'stripe', organizationId: null, reason: 'refund_failed', context: systemContext() });
        await eventBus.publish('ai.provider_refused', { provider: `ai-${run}`.slice(0, 30), reason: 'balance', status: 402, context: systemContext() });
        const payments = await noticesOf(adminId, 'PAYMENT_NEEDS_ATTENTION', 1);
        expect(payments.filter(notice => notice.payload.reference === reference)).toHaveLength(1);
        const providers = await noticesOf(adminId, 'AI_PROVIDER_REFUSED', 1);
        expect(providers.filter(notice => notice.payload.provider === `ai-${run}`.slice(0, 30))).toHaveLength(1);
        for (const who of PEOPLE) {
            expect(await sql('SELECT id FROM user_notifications WHERE user_receive = ? AND notification IN (?)', [ids[who], ['PAYMENT_NEEDS_ATTENTION', 'AI_PROVIDER_REFUSED']])).toEqual([]);
        }
    });
});
