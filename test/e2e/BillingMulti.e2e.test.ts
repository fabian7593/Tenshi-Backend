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
import { UsageCounter } from '@TenshiJS/entity/UsageCounter';
import { Coupon } from '@TenshiJS/entity/Coupon';
import { FAKE_TOKENS } from '@TenshiJS/payments/providers/FakeProvider';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { useDirectAdd } from '../support/directAdd';
import { deleteBillingRecordsOf } from '../support/billing';

/*
    in multi-tenant mode: the subscription, its usage counters and its redeemed coupons are
    of the ORGANIZATION. The organization A never sees nor changes those of B; a member without
    organization.billing cannot pay. It only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the app starts: this process runs as multi-tenant
config.TENANCY.MODE = 'multi';
useDirectAdd();

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;

describeWithDb('e2e B1 multi-tenant: the plan, the counters and the coupons belong to the organization', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    let couponId = 0;
    let keySequence = 0;
    const newKey = () => `${run}-key-${++keySequence}`;

    async function switchTo(who: string, organizationId: string) {
        const res = await api().post('/me/organization').set(as(who)).send({ organization_id: organizationId });
        expect(res.status).toBe(200);
        tokens[who] = res.body.data.access_token;
    }

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        app = await createApp();
        const ds = await Database.getInstance();
        for (const who of ['ownerA', 'ownerB', 'memberA']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
        tokens.root = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD })).body.data.access_token;
        for (const [who, org] of [['ownerA', 'A'], ['ownerB', 'B']]) {
            const created = await api().post('/organization/add').set(as(who)).send({ name: `Org ${org} ${run}` });
            expect(created.status).toBe(200);
            orgs[org] = created.body.data.id;
            await switchTo(who, orgs[org]);
        }
        // memberA joins A with the member role (no organization.billing)
        expect((await api().post('/organization_member/add').set(as('ownerA')).send({ user_id: ids.memberA })).status).toBe(200);
        await switchTo('memberA', orgs.A);
        const coupon = await api().post('/coupon/add').set(as('root')).send({ code: `ORG${run}`.toUpperCase(), name: 'Org coupon', discount_type: 'amount',
                                                                               amount_off: 100, currency: 'USD', max_per_owner: 1 });
        expect(coupon.status).toBe(200);
        couponId = coupon.body.data.id;
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        const orgIds = Object.values(orgs);
        await deleteBillingRecordsOf(ds, userIds);
        await ds.query('DELETE FROM coupon_redemptions WHERE coupon_id = ?', [couponId]);
        await ds.getRepository(Coupon).delete({ id: couponId });
        await ds.getRepository(Payment).delete({ user_id: In(userIds) });
        await ds.getRepository(Subscription).delete({ user_id: In(userIds) });
        if (orgIds.length > 0) {
            await ds.getRepository(UsageCounter).delete({ owner_id: In(orgIds) });
            await ds.query('DELETE FROM organization_members WHERE organization_id IN (?)', [orgIds]);
            await ds.query('DELETE FROM organizations WHERE id IN (?)', [orgIds]);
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

    it('the owner of A buys the plan of A; a member without organization.billing cannot pay; B does not see it', async () => {
        const denied = await api().post('/me/subscription').set(as('memberA')).set('Idempotency-Key', newKey())
            .send({ plan_code: 'pro', provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect(denied.status).toBe(403);
        const bought = await api().post('/me/subscription').set(as('ownerA')).set('Idempotency-Key', newKey())
            .send({ plan_code: 'pro', provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect(bought.status).toBe(200);
        expect(bought.body.data.subscription).toEqual(expect.objectContaining({ plan_code: 'pro', status: 'active' }));
        const row = await (await Database.getInstance()).getRepository(Subscription).findOneByOrFail({ id: bought.body.data.subscription.id });
        expect(row).toEqual(expect.objectContaining({ tenant_id: orgs.A, current_owner: orgs.A, user_id: ids.ownerA }));
        expect((await (await Database.getInstance()).getRepository(Payment).findOneByOrFail({ id: bought.body.data.payment.id })).organization_id).toBe(orgs.A);

        // Every member of A shares the plan of A; B is still on the default plan
        expect((await api().get('/me/subscription').set(as('memberA'))).body.data.plan.code).toBe('pro');
        const mineB = (await api().get('/me/subscription').set(as('ownerB'))).body.data;
        expect(mineB.subscription).toBeNull();
        expect(mineB.plan.code).toBe('free');
    });

    it('the counters are of the organization: A spends its own quota, B starts from zero', async () => {
        expect((await api().post('/examples/quota/match').set(as('memberA'))).headers['x-quota-limit']).toBe('50');
        expect((await api().post('/examples/quota/match').set(as('ownerA'))).headers['x-quota-remaining']).toBe('48');
        const usageB = (await api().get('/me/usage').set(as('ownerB'))).body.data;
        expect(usageB).toEqual({ plan: 'free', metrics: [expect.objectContaining({ metric: 'matches_per_week', used: 0, limit: 2 })] });
        expect((await api().get('/me/usage').set(as('ownerA'))).body.data.metrics[0].used).toBe(2);
    });

    it('the coupons redeemed are of the organization: A redeems it once for all its members, B does not see it', async () => {
        const code = `ORG${run}`.toUpperCase();
        expect((await api().post('/me/coupons/redeem').set(as('memberA')).set('Idempotency-Key', newKey()).send({ code })).status).toBe(403);
        expect((await api().post('/me/coupons/redeem').set(as('ownerA')).set('Idempotency-Key', newKey()).send({ code })).status).toBe(200);
        // A has used its one redemption (max_per_owner 1 is per organization)
        expect((await api().post('/me/coupons/redeem').set(as('ownerA')).set('Idempotency-Key', newKey()).send({ code })).status).toBe(409);
        expect((await api().get('/me/coupons').set(as('memberA'))).body.data).toEqual([expect.objectContaining({ code })]);
        expect((await api().get('/me/coupons').set(as('ownerB'))).body.data).toEqual([]);
        // B can redeem it for itself
        expect((await api().post('/me/coupons/redeem').set(as('ownerB')).set('Idempotency-Key', newKey()).send({ code })).status).toBe(200);
    });

    it('B never reads nor changes the subscription of A, not even through the admin routes', async () => {
        const subscriptionA = (await api().get('/me/subscription').set(as('ownerA'))).body.data.subscription.id;
        // The platform super admin inside B: the subscription of A does not exist there
        await switchTo('root', orgs.B);
        expect((await api().put(`/subscriptions/${subscriptionA}`).set(as('root')).send({ cancel_at_period_end: true })).status).toBe(404);
        expect((await api().get('/subscriptions').set(as('root'))).body.data.map((item: any) => item.id)).not.toContain(subscriptionA);
        // Inside A it is there
        await switchTo('root', orgs.A);
        expect((await api().get('/subscriptions').set(as('root'))).body.data.map((item: any) => item.id)).toContain(subscriptionA);
        expect((await (await Database.getInstance()).getRepository(Subscription).findOneByOrFail({ id: subscriptionA })).cancel_at_period_end).toBeFalsy();
    });
});
