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
import { PlanLimit } from '@TenshiJS/entity/PlanLimit';
import { FAKE_TOKENS } from '@TenshiJS/payments/providers/FakeProvider';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { deleteBillingRecordsOf } from '../support/billing';
import { responseProblems } from '../support/schemaCheck';

/*
    B6 part 2: real answers of billing against the typed schemas of openapi.json (single mode): the public plans, the subscription
    of the user with its dates, the usage, subscribe, change, its quote, cancel and resume, the admin routes of plans, prices and
    subscriptions. Same idea as ContractResponsesOrganizations.e2e.test.ts.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const PEOPLE = ['payer', 'other'];

describeWithDb('e2e B6: the answers of billing keep the typed contract', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const planIds: number[] = [];
    let keySequence = 0;
    const newKey = () => `${run}-key-${++keySequence}`;
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const fits = (body: unknown, path: string, method: string) => expect(responseProblems(body, path, method)).toEqual([]);
    const admin = (method: 'post' | 'put' | 'delete' | 'get', path: string, body: object = {}) => (api() as any)[method](path).set(as('admin')).send(body);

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
            tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
        tokens.admin = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD })).body.data.access_token;
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        await deleteBillingRecordsOf(ds, userIds);
        await ds.query('DELETE FROM refunds WHERE payment_id IN (SELECT id FROM payments WHERE user_id IN (?))', [userIds]);
        await ds.getRepository(Payment).delete({ user_id: In(userIds) });
        await ds.getRepository(Subscription).delete({ user_id: In(userIds) });
        if (planIds.length > 0) {
            await ds.getRepository(PlanLimit).delete({ plan_id: In(planIds) });
            await ds.query('DELETE FROM plan_features WHERE plan_id IN (?)', [planIds]);
            await ds.query('DELETE FROM plan_credits WHERE plan_id IN (?)', [planIds]);
            await ds.getRepository(PlanPrice).delete({ plan_id: In(planIds) });
            await ds.getRepository(Plan).delete({ id: In(planIds) });
        }
        await ds.query('DELETE FROM jobs WHERE created_date >= ? AND type IN (?)', [startedAt, ['payments.process_event', 'billing.charge_renewal', 'webhook.deliver']]);
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    let basicCode = '';
    let bigPrice = 0;
    let basicId = 0;

    it('the admin routes of plans and prices fit the contract', async () => {
        basicCode = `cbasic-${run}`;
        const basic = await admin('post', '/plan/add', { code: basicCode, name: 'Basic', limits: { matches_per_week: 10 }, features: ['exports'], credits: { ai: 300 } });
        expect(basic.status).toBe(200);
        fits(basic.body, '/plan/add', 'post');
        basicId = basic.body.data.id;
        planIds.push(basicId);
        const big = await admin('post', '/plan/add', { code: `cbig-${run}`, name: 'Big' });
        planIds.push(big.body.data.id);

        const small = await admin('post', '/plan_price/add', { plan_id: basicId, amount: 1000, currency: 'USD', interval: 'month' });
        expect(small.status).toBe(200);
        fits(small.body, '/plan_price/add', 'post');
        bigPrice = (await admin('post', '/plan_price/add', { plan_id: big.body.data.id, amount: 3000, currency: 'USD', interval: 'month' })).body.data.id;

        const list = await admin('get', '/plan/get_all?q=' + run);
        expect(list.status).toBe(200);
        expect(list.body.data[0]).toEqual(expect.objectContaining({ active_subscribers: expect.any(Number), trial_subscribers: expect.any(Number) }));
        fits(list.body, '/plan/get_all', 'get');
        const one = await admin('get', `/plan/get?id=${basicId}`);
        fits(one.body, '/plan/get', 'get');
        const edited = await admin('put', `/plan/edit?id=${basicId}`, { name: 'Basic plan' });
        expect(edited.status).toBe(200);
        fits(edited.body, '/plan/edit', 'put');

        const temp = await admin('post', '/plan/add', { code: `ctemp-${run}`, name: 'Temp' });
        planIds.push(temp.body.data.id);
        const tempPrice = await admin('post', '/plan_price/add', { plan_id: temp.body.data.id, amount: 500, currency: 'USD', interval: 'month' });
        const priceEdit = await admin('put', `/plan_price/edit?id=${tempPrice.body.data.id}`, { amount: 600, currency: 'USD', interval: 'month' });
        expect(priceEdit.status).toBe(200);
        fits(priceEdit.body, '/plan_price/edit', 'put');
        const archivedPrice = await admin('post', `/plan_price/archive?id=${tempPrice.body.data.id}`);
        fits(archivedPrice.body, '/plan_price/archive', 'post');
        const deletedPrice = await admin('delete', `/plan_price/delete?id=${tempPrice.body.data.id}`);
        expect(deletedPrice.status).toBe(200);
        fits(deletedPrice.body, '/plan_price/delete', 'delete');
        const archived = await admin('post', `/plan/archive?id=${temp.body.data.id}`);
        fits(archived.body, '/plan/archive', 'post');
        const deleted = await admin('delete', `/plan/delete?id=${temp.body.data.id}`);
        expect(deleted.status).toBe(200);
        fits(deleted.body, '/plan/delete', 'delete');
    });

    it('plans, the subscription with its dates, the usage, subscribe, quote, change, cancel and resume fit the contract', async () => {
        const plans = await api().get('/plans').set('x-api-key', apiKey);
        expect(plans.status).toBe(200);
        expect(plans.body.data.plans.find((plan: any) => plan.code === basicCode)).toBeDefined();
        fits(plans.body, '/plans', 'get');

        const before = await api().get('/me/subscription').set(as('payer'));
        expect(before.body.data.subscription).toBeNull();
        fits(before.body, '/me/subscription', 'get');

        const bought = await api().post('/me/subscription').set(as('payer')).set('Idempotency-Key', newKey())
            .send({ plan_code: basicCode, provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect(bought.status).toBe(200);
        fits(bought.body, '/me/subscription', 'post');

        const mine = await api().get('/me/subscription').set(as('payer'));
        expect(mine.body.data.subscription).toEqual(expect.objectContaining({ status: 'active', trial_ends_at: null, next_retry_at: null, grace_ends_at: null, renewal_attempts: 0 }));
        fits(mine.body, '/me/subscription', 'get');
        const usage = await api().get('/me/usage').set(as('payer'));
        expect(usage.status).toBe(200);
        expect(usage.body.data.metrics.length).toBeGreaterThan(0);
        fits(usage.body, '/me/usage', 'get');

        const ds = await Database.getInstance();
        await ds.query('UPDATE subscriptions SET current_period_start = ?, current_period_end = ? WHERE user_id = ? AND current_owner IS NOT NULL',
            [new Date(Date.now() - 10 * 86_400_000), new Date(Date.now() + 20 * 86_400_000), ids.payer]);
        const quote = await api().get('/me/subscription/change/quote').query({ price_id: bigPrice }).set(as('payer'));
        expect(quote.status).toBe(200);
        fits(quote.body, '/me/subscription/change/quote', 'get');
        const changed = await api().post('/me/subscription/change').set(as('payer')).set('Idempotency-Key', newKey())
            .send({ price_id: bigPrice, provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect(changed.status).toBe(200);
        expect(changed.body.data.change.charge).toBe(quote.body.data.charge_now);
        fits(changed.body, '/me/subscription/change', 'post');

        const canceled = await api().post('/me/subscription/cancel').set(as('payer'));
        expect(canceled.status).toBe(200);
        fits(canceled.body, '/me/subscription/cancel', 'post');
        const resumed = await api().post('/me/subscription/resume').set(as('payer'));
        expect(resumed.status).toBe(200);
        expect(resumed.body.data.resumed).toBe(true);
        fits(resumed.body, '/me/subscription/resume', 'post');
    });

    it('the admin routes of the subscriptions fit the contract', async () => {
        const list = await admin('get', `/subscriptions?user_id=${ids.payer}`);
        expect(list.status).toBe(200);
        expect(list.body.data.length).toBeGreaterThan(0);
        fits(list.body, '/subscriptions', 'get');
        const assigned = await admin('post', '/subscriptions', { user_id: ids.other, plan_code: basicCode });
        expect(assigned.status).toBe(200);
        fits(assigned.body, '/subscriptions', 'post');
        const updated = await admin('put', `/subscriptions/${assigned.body.data.id}`, { cancel_at_period_end: true });
        expect(updated.status).toBe(200);
        fits(updated.body, '/subscriptions/{id}', 'put');
    });
});
