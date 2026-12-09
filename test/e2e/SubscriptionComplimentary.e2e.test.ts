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
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { deleteBillingRecordsOf, deleteNoticesOf } from '../support/billing';

/*
    end to end (single mode), phase 2.1p.2: the complimentary plans of POST /subscriptions. forever, until a date, or one period; both
    together, a date in the past or a forever that is not a boolean are 400 with data.errors. GET /me/subscription and the admin list say
    complimentary (and ends_at); renewing or changing it is a 409 complimentary; buying a plan replaces it; the metrics count it apart
    (complimentary_active). The multi-tenant agency case is in test/integration/SubscriptionComplimentary.test.ts. It only removes its rows.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const PEOPLE = ['forever', 'dated', 'once', 'buyer'];

describeWithDb('e2e: complimentary plans (2.1p.2)', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    let ticks = 0;
    const metrics = async () => api().get(`/subscriptions/metrics?to=${encodeURIComponent(new Date(Date.now() + 3_600_000 + (++ticks) * 1000).toISOString())}`).set(as('admin'));
    const give = (body: Record<string, unknown>) => api().post('/subscriptions').set(as('admin')).send(body);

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
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        await deleteNoticesOf(ds, run, startedAt, config.SUPER_ADMIN.USER_EMAIL);
        await deleteBillingRecordsOf(ds, userIds);
        await ds.getRepository(Payment).delete({ user_id: In(userIds) });
        await ds.getRepository(Subscription).delete({ user_id: In(userIds) });
        await ds.query('DELETE FROM jobs WHERE created_date >= ? AND type IN (?)', [startedAt, ['payments.process_event', 'billing.charge_renewal', 'webhook.deliver']]);
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    it('the body: forever and a date together, a date in the past and a forever that is not a boolean are 400 naming the field', async () => {
        const both = await give({ user_id: ids.forever, plan_code: 'pro', forever: true, current_period_end: '2031-01-01T00:00:00Z' });
        expect(both.status).toBe(400);
        expect(both.body.data.errors).toEqual([expect.objectContaining({ field: 'forever', code: 'invalid' })]);
        const old = await give({ user_id: ids.forever, plan_code: 'pro', current_period_end: '2020-01-01T00:00:00Z' });
        expect(old.status).toBe(400);
        expect(old.body.data.errors).toEqual([expect.objectContaining({ field: 'current_period_end', code: 'out_of_range' })]);
        const text = await give({ user_id: ids.forever, plan_code: 'pro', forever: 'yes' });
        expect(text.status).toBe(400);
        expect(text.body.data.errors).toEqual([expect.objectContaining({ field: 'forever', code: 'invalid' })]);
        expect(await (await Database.getInstance()).getRepository(Subscription).count({ where: { user_id: ids.forever } })).toBe(0);
    });

    it('forever, until a date and one period: complimentary in the answer, the list and GET /me/subscription; nothing to renew or change; counted apart', async () => {
        const before = (await metrics()).body.data;
        const forever = await give({ user_id: ids.forever, plan_code: 'pro', forever: true });
        expect(forever.status).toBe(200);
        expect(forever.body.data).toEqual(expect.objectContaining({ plan_code: 'pro', status: 'active', provider: null, complimentary: true, ends_at: null, renewal_notice_at: null }));
        const until = '2031-01-01T00:00:00.000Z';
        const dated = await give({ user_id: ids.dated, plan_code: 'pro', current_period_end: until });
        expect(dated.body.data).toEqual(expect.objectContaining({ complimentary: true, ends_at: until }));
        const once = await give({ user_id: ids.once, plan_code: 'pro' });
        expect(once.body.data.complimentary).toBe(true);
        expect(once.body.data.ends_at).toBe(once.body.data.current_period_end);

        const mine = (await api().get('/me/subscription').set(as('forever'))).body.data;
        expect(mine).toEqual(expect.objectContaining({ complimentary: true, trial_available: false }));
        expect(mine.subscription).toEqual(expect.objectContaining({ complimentary: true, ends_at: null, next_charge: null, renewal_notice_at: null }));
        expect((await api().get('/me/subscription').set(as('dated'))).body.data.subscription.ends_at).toBe(until);
        const listed = (await api().get(`/subscriptions?user_id=${ids.dated}`).set(as('admin'))).body.data;
        expect(listed).toEqual([expect.objectContaining({ complimentary: true, ends_at: until })]);

        const renew = await api().post('/me/subscription/renew').set(as('forever')).set('Idempotency-Key', `${run}-renew`).send({ provider: 'fake', flow: 'direct' });
        expect(renew.status).toBe(409);
        expect(renew.body.data).toEqual(expect.objectContaining({ reason: 'complimentary' }));
        const plans = (await api().get('/plans').set('x-api-key', apiKey)).body.data.plans as any[];
        // Another recurring price when the catalog has one, else its own price: the gift is refused before anything else is compared
        const other = plans.flatMap(plan => plan.prices.filter((price: any) => price.type === 'recurring')).find((price: any) => price.id !== mine.subscription.price?.price_id);
        const quote = await api().get(`/me/subscription/change/quote?price_id=${other?.id ?? mine.subscription.price.price_id}`).set(as('forever'));
        expect(quote.status).toBe(409);
        expect(quote.body.data).toEqual(expect.objectContaining({ reason: 'complimentary' }));

        const after = (await metrics()).body.data;
        expect(after.complimentary_active).toBe(before.complimentary_active + 3);
        expect(after.counts.active).toBe(before.counts.active);
        expect(after.mrr).toEqual(before.mrr);
    });

    it('buying a plan replaces the complimentary one: the new subscription is paid (not complimentary) and the gift ends as replaced', async () => {
        const gift = (await give({ user_id: ids.buyer, plan_code: 'pro', forever: true })).body.data;
        const bought = await api().post('/me/subscription').set(as('buyer')).set('Idempotency-Key', `${run}-buy`)
            .send({ plan_code: 'pro', provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect(bought.status).toBe(200);
        const mine = (await api().get('/me/subscription').set(as('buyer'))).body.data;
        expect(mine.complimentary).toBe(false);
        expect(mine.subscription).toEqual(expect.objectContaining({ complimentary: false, ends_at: null }));
        expect(mine.subscription.id).not.toBe(gift.id);
        const old = await (await Database.getInstance()).getRepository(Subscription).findOneByOrFail({ id: gift.id });
        expect(old).toEqual(expect.objectContaining({ status: 'canceled', cancel_reason: 'plan_replaced' }));
    });
});
