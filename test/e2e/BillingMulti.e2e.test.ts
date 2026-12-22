import request from 'supertest';
import { randomUUID } from 'crypto';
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
import { deleteBillingRecordsOf, useSamplePlanQuota } from '../support/billing';
import { getPlanCatalog } from '@TenshiJS/billing/PlanCatalog';
import { grantForTest } from '../support/rbac';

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
    let trialPlanId = 0;
    let keySequence = 0;
    const newKey = () => `${run}-key-${++keySequence}`;
    let undoSampleQuota: (() => Promise<void>) | null = null;

    async function switchTo(who: string, organizationId: string) {
        const res = await api().post('/me/organization').set(as(who)).send({ organization_id: organizationId });
        expect(res.status).toBe(200);
        tokens[who] = res.body.data.access_token;
    }

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        app = await createApp();
        const ds = await Database.getInstance();
        undoSampleQuota = await useSamplePlanQuota(ds);
        getPlanCatalog().invalidate();
        for (const who of ['ownerA', 'ownerB', 'ownerC', 'memberA', 'adminA']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
        tokens.root = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD })).body.data.access_token;
        for (const [who, org] of [['ownerA', 'A'], ['ownerB', 'B'], ['ownerC', 'C']]) {
            const created = await api().post('/organization/add').set(as(who)).send({ name: `Org ${org} ${run}` });
            expect(created.status).toBe(200);
            orgs[org] = created.body.data.id;
            await switchTo(who, orgs[org]);
        }
        // memberA joins A with the member role (no organization.billing)
        expect((await api().post('/organization_member/add').set(as('ownerA')).send({ user_id: ids.memberA })).status).toBe(200);
        await switchTo('memberA', orgs.A);
        // adminA joins A with the admin role: it has the permission of the module SUBSCRIPTION and is NOT the platform super admin
        await switchTo('root', orgs.A);
        expect((await api().post('/organization_member/add').set(as('root')).send({ user_id: ids.adminA, role_code: config.ROLES.ADMIN_ROLE })).status).toBe(200);
        await switchTo('adminA', orgs.A);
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
        if (trialPlanId > 0) {
            await ds.query('DELETE FROM plan_prices WHERE plan_id = ?', [trialPlanId]);
            await ds.query('DELETE FROM plans WHERE id = ?', [trialPlanId]);
        }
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
        await undoSampleQuota?.();
        getPlanCatalog().invalidate();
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

        // 2.1w: the platform reads who paid, with names; the owner does not get those two fields in its own list
        const who = { organization: { id: orgs.A, name: `Org A ${run}` }, payer: { id: ids.ownerA, name: 'Ana Ejemplo ownerA', email: emailOf('ownerA') } };
        const paid = await api().get(`/payments?user_id=${ids.ownerA}`).set(as('root'));
        expect(paid.body.data.find((item: any) => item.id === bought.body.data.payment.id)).toEqual(expect.objectContaining(who));
        expect((await api().get(`/payments/${bought.body.data.payment.id}`).set(as('root'))).body.data).toEqual(expect.objectContaining(who));
        const mineA = (await api().get('/me/payments').set(as('ownerA'))).body.data[0];
        expect(mineA).not.toHaveProperty('payer');
        expect(mineA).not.toHaveProperty('organization');

        // The payments of a company are read in its space: whoever may manage its billing sees the one the owner made (as its
        // receipts), a member without organization.billing does not, nor anybody of another company
        const paymentId = bought.body.data.payment.id;
        const idsOf = async (who: string) => (await api().get('/me/payments').set(as(who))).body.data.map((item: any) => item.id);
        expect(await idsOf('adminA')).toContain(paymentId);
        expect((await api().get(`/me/payments/${paymentId}`).set(as('adminA'))).status).toBe(200);
        expect(await idsOf('memberA')).not.toContain(paymentId);
        expect((await api().get(`/me/payments/${paymentId}`).set(as('memberA'))).status).toBe(404);
        expect(await idsOf('ownerB')).not.toContain(paymentId);
        expect((await api().get(`/me/payments/${paymentId}`).set(as('ownerB'))).status).toBe(404);
        // The owner of A in another company of hers: the payment of A is not in that list, nor reached from there
        const other = await api().post('/organization/add').set(as('ownerA')).send({ name: `Org A2 ${run}` });
        expect(other.status).toBe(200);
        orgs.A2 = other.body.data.id;
        await switchTo('ownerA', orgs.A2);
        expect(await idsOf('ownerA')).not.toContain(paymentId);
        expect((await api().get(`/me/payments/${paymentId}`).set(as('ownerA'))).status).toBe(404);
        await switchTo('ownerA', orgs.A);
        expect(await idsOf('ownerA')).toContain(paymentId);

        // Every member of A shares the plan of A; B is still on the default plan
        expect((await api().get('/me/subscription').set(as('memberA'))).body.data.plan.code).toBe('pro');
        const mineB = (await api().get('/me/subscription').set(as('ownerB'))).body.data;
        expect(mineB.subscription).toBeNull();
        expect(mineB.plan.code).toBe('free');
    });

    it('the counters are of the organization: A spends its own quota, B starts from zero', async () => {
        expect((await api().post('/examples/quota/export').set(as('memberA'))).headers['x-quota-limit']).toBe('100');
        expect((await api().post('/examples/quota/export').set(as('ownerA'))).headers['x-quota-remaining']).toBe('98');
        const exportsOf = async (who: string) => (await api().get('/me/usage').set(as(who))).body.data.metrics.find((metric: any) => metric.metric === 'exports_per_month');
        expect((await api().get('/me/usage').set(as('ownerB'))).body.data.plan).toBe('free');
        expect(await exportsOf('ownerB')).toEqual(expect.objectContaining({ used: 0, limit: 5 }));
        expect((await exportsOf('ownerA')).used).toBe(2);
    });

    it('the coupons redeemed are of the organization: A redeems it once for all its members, B does not see it', async () => {
        const code = `ORG${run}`.toUpperCase();
        expect((await api().post('/me/coupons/redeem').set(as('memberA')).set('Idempotency-Key', newKey()).send({ code })).status).toBe(403);
        const first = await api().post('/me/coupons/redeem').set(as('ownerA')).set('Idempotency-Key', newKey()).send({ code });
        expect(first.status).toBe(200);
        // A has its one redemption (max_per_owner 1 is per organization): typed again before a charge uses it, it is that same one, not a second
        const again = await api().post('/me/coupons/redeem').set(as('ownerA')).set('Idempotency-Key', newKey()).send({ code });
        expect([again.status, again.body.data.id]).toEqual([200, first.body.data.id]);
        expect(Number((await (await Database.getInstance()).getRepository(Coupon).findOneByOrFail({ id: couponId })).redeemed_count)).toBe(1);
        expect((await api().get('/me/coupons').set(as('memberA'))).body.data).toEqual([expect.objectContaining({ code })]);
        expect((await api().get('/me/coupons').set(as('ownerB'))).body.data).toEqual([]);
        // B can redeem it for itself
        expect((await api().post('/me/coupons/redeem').set(as('ownerB')).set('Idempotency-Key', newKey()).send({ code })).status).toBe(200);
    });

    it('the platform super admin reaches the subscriptions of every company, with its company, its owner and its plan; the others only their active company', async () => {
        const subscriptionA = (await api().get('/me/subscription').set(as('ownerA'))).body.data.subscription.id;
        const ds = await Database.getInstance();
        const idsOf = (res: any) => res.body.data.map((item: any) => item.id);

        // The super admin needs no active company to list: it sees the subscriptions of every company, with the new fields
        const everything = await api().get(`/subscriptions?q=${run}`).set(as('root'));
        expect(everything.status).toBe(200);
        expect(everything.body.data.find((item: any) => item.id === subscriptionA)).toEqual(expect.objectContaining({
            organization_id: orgs.A, organization_name: `Org A ${run}`, plan_code: 'pro', plan_name: expect.any(String),
            owner: { id: ids.ownerA, first_name: 'Ana', last_name: 'Ejemplo ownerA', email: emailOf('ownerA') },
        }));

        // The super admin inside B reaches the subscription of A (before 2.1 it was a 404 there) and the audit says via platform
        await switchTo('root', orgs.B);
        expect(idsOf(await api().get('/subscriptions?organization_id=' + orgs.A).set(as('root')))).toContain(subscriptionA);
        const edited = await api().put(`/subscriptions/${subscriptionA}`).set(as('root')).send({ cancel_at_period_end: true });
        expect(edited.status).toBe(200);
        expect(edited.body.data).toEqual(expect.objectContaining({ id: subscriptionA, cancel_at_period_end: true, organization_id: orgs.A, organization_name: `Org A ${run}` }));
        expect((await api().put(`/subscriptions/${subscriptionA}`).set(as('root')).send({ cancel_at_period_end: false })).status).toBe(200);
        const audit = (await ds.getRepository(AuditLog).find({ where: { action: 'subscription.updated', entity_id: String(subscriptionA) } })).map(row => JSON.parse(String(row.changes)));
        expect(audit).toHaveLength(2);
        expect(audit.every(changes => changes.via === 'platform' && changes.fields.includes('cancel_at_period_end') && changes.organizationId === orgs.A)).toBe(true);
        expect((await api().put('/subscriptions/999999999').set(as('root')).send({ cancel_at_period_end: true })).status).toBe(404);

        // The subscriptions of the platform are never a power of a company: its admin (even its own company) and its members get a 403
        expect((await api().get('/subscriptions').set(as('memberA'))).status).toBe(403);
        expect((await api().get('/subscriptions').set(as('adminA'))).status).toBe(403);
        expect((await api().get('/subscriptions?organization_id=' + orgs.A).set(as('adminA'))).status).toBe(403);
        expect((await api().post('/subscriptions').set(as('adminA')).send({ organization_id: orgs.A, plan_code: 'business' })).status).toBe(403);
        expect((await api().put(`/subscriptions/${subscriptionA}`).set(as('adminA')).send({ cancel_at_period_end: true, current_period_end: '2099-01-01T00:00:00.000Z' })).status).toBe(403);
        const unchanged = await ds.getRepository(Subscription).findOneByOrFail({ id: subscriptionA });
        expect(unchanged.cancel_at_period_end).toBeFalsy();
        expect(unchanged.plan_code).toBe('pro');
        expect(unchanged.current_period_end!.getFullYear()).toBeLessThan(2099);
        expect(await ds.getRepository(Subscription).count({ where: { tenant_id: orgs.A, current_owner: orgs.A } })).toBe(1);

        // 2.1o: the business metrics are the platform's too (revenue of every company): the admin of a company and its members get a 403
        expect((await api().get('/subscriptions/metrics').set(as('adminA'))).status).toBe(403);
        expect((await api().get('/subscriptions/metrics').set(as('ownerA'))).status).toBe(403);
        expect((await api().get('/subscriptions/metrics').set(as('memberA'))).status).toBe(403);
        // The super admin acting inside a company still reads them (it is the platform), counted by company
        const metrics = await api().get('/subscriptions/metrics').set(as('root'));
        expect(metrics.status).toBe(200);
        expect(metrics.body.data).toEqual(expect.objectContaining({ tenancy: 'multi', counted_by: 'organization' }));
        expect(metrics.body.data.counts.active).toBeGreaterThanOrEqual(1);
    });

    it('a role that is NOT the super admin, with the permission of the module SUBSCRIPTION and acting outside every company, reaches the subscriptions of all of them', async () => {
        const ds = await Database.getInstance();
        const subscriptionA = (await api().get('/me/subscription').set(as('ownerA'))).body.data.subscription.id;
        // A platform role of its own (level 50, not a system role) that only holds subscription.get_all and subscription.update
        const roleCode = randomUUID();
        await ds.query("INSERT INTO roles (code, name, description, level, system_key, is_public, is_default, is_org_assignable) VALUES (?, 'Platform billing', 'Test role', 50, NULL, 0, 0, 0)", [roleCode]);
        const revoke = await grantForTest(roleCode, ['subscription.get_all', 'subscription.update']);
        try {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf('platformRole'), first_name: 'Pia', last_name: 'Platform', password: await hashPassword(PASSWORD),
                role_code: roleCode, account_status: 'active', is_active_from_email: true,
            }));
            ids.platformRole = String(user.id);
            tokens.platformRole = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf('platformRole'), password: PASSWORD })).body.data.access_token;
            expect((await api().get('/me/context').set(as('platformRole'))).body.data.organization).toBeNull();

            // Outside every company: it lists the subscriptions of all of them (the one of A with its company) and edits one
            const listed = await api().get(`/subscriptions?q=${run}`).set(as('platformRole'));
            expect(listed.status).toBe(200);
            expect(listed.body.data.find((item: any) => item.id === subscriptionA)).toEqual(expect.objectContaining({ organization_id: orgs.A, plan_code: 'pro' }));
            expect((await api().put(`/subscriptions/${subscriptionA}`).set(as('platformRole')).send({ cancel_at_period_end: false })).status).toBe(200);
            // It has no permission to give a plan (subscription.create): the module still decides
            expect((await api().post('/subscriptions').set(as('platformRole')).send({ organization_id: orgs.A, plan_code: 'business' })).status).toBe(403);
            // 2.1o: listing the subscriptions does not show the revenue: the metrics have their own permission
            expect((await api().get('/subscriptions/metrics').set(as('platformRole'))).status).toBe(403);
            const revokeMetrics = await grantForTest(roleCode, ['subscription.metrics_read']);
            try {
                const metrics = await api().get('/subscriptions/metrics').set(as('platformRole'));
                expect(metrics.status).toBe(200);
                expect(metrics.body.data.tenancy).toBe('multi');
            } finally {
                await revokeMetrics();
            }
        } finally {
            await revoke();
            await ds.query('DELETE FROM roles WHERE code = ?', [roleCode]);
        }
    });

    it('a plan given by the platform goes to the company it chose, not to the active one; without a company it is a 400; a closed one a 409', async () => {
        const ds = await Database.getInstance();
        // The super admin is inside A and gives a plan to B
        await switchTo('root', orgs.A);
        const subscriptionA = (await api().get('/me/subscription').set(as('ownerA'))).body.data.subscription.id;
        const missing = await api().post('/subscriptions').set(as('root')).send({ plan_code: 'pro' });
        expect(missing.status).toBe(400);
        expect(missing.body.data.errors).toEqual([expect.objectContaining({ field: 'organization_id' })]);
        // The old single-mode body is not enough: the plan never goes to the active company by default
        expect((await api().post('/subscriptions').set(as('root')).send({ user_id: ids.ownerA, plan_code: 'pro' })).status).toBe(400);
        expect((await api().post('/subscriptions').set(as('root')).send({ organization_id: '00000000-0000-4000-8000-000000000000', plan_code: 'pro' })).status).toBe(404);
        expect((await api().post('/subscriptions').set(as('root')).send({ organization_id: orgs.B, plan_code: 'no-such-plan' })).status).toBe(400);

        const gift = await api().post('/subscriptions').set(as('root')).send({ organization_id: orgs.B, plan_code: 'pro' });
        expect(gift.status).toBe(200);
        expect(gift.body.data).toEqual(expect.objectContaining({ organization_id: orgs.B, organization_name: `Org B ${run}`, plan_code: 'pro', user_id: ids.ownerB,
                                                                owner: expect.objectContaining({ id: ids.ownerB }) }));
        const row = await ds.getRepository(Subscription).findOneByOrFail({ id: gift.body.data.id });
        expect(row).toEqual(expect.objectContaining({ tenant_id: orgs.B, current_owner: orgs.B, user_id: ids.ownerB, status: 'active' }));
        // B has it; A, where the super admin is, is untouched (its subscription is still the current one)
        expect((await api().get('/me/subscription').set(as('ownerB'))).body.data.subscription.id).toBe(gift.body.data.id);
        expect((await api().get('/me/subscription').set(as('ownerA'))).body.data.subscription.id).toBe(subscriptionA);
        expect(await ds.getRepository(Subscription).count({ where: { tenant_id: orgs.A, current_owner: orgs.A } })).toBe(1);
        const audit = (await ds.getRepository(AuditLog).find({ where: { action: 'subscription.activated', entity_id: String(gift.body.data.id) } })).map(item => JSON.parse(String(item.changes)));
        expect(audit).toEqual([expect.objectContaining({ via: 'platform', organizationId: orgs.B })]);

        // The filters: by company, by a text of the company or of its owner (the % of a search is not a wildcard), by status
        expect((await api().get('/subscriptions?organization_id=' + orgs.B).set(as('root'))).body.data.map((item: any) => item.id)).toEqual([gift.body.data.id]);
        expect((await api().get(`/subscriptions?q=${encodeURIComponent(`Org B ${run}`)}`).set(as('root'))).body.data.map((item: any) => item.id)).toEqual([gift.body.data.id]);
        expect((await api().get(`/subscriptions?q=${encodeURIComponent(emailOf('ownerB'))}`).set(as('root'))).body.data.map((item: any) => item.id)).toEqual([gift.body.data.id]);
        expect((await api().get(`/subscriptions?q=${encodeURIComponent(`%${run}`)}`).set(as('root'))).body.data).toEqual([]);
        const paged = await api().get(`/subscriptions?q=${run}&status=active&plan_code=pro&size=1&page=1`).set(as('root'));
        expect(paged.body.data).toHaveLength(1);
        expect(paged.body.pagination).toEqual(expect.objectContaining({ size: 1, total: 2 }));
        expect((await api().get(`/subscriptions?q=${run}&status=expired`).set(as('root'))).body.data).toEqual([]);

        // The admin of a company gets a 403 on every route, for its own company and for another one
        expect((await api().post('/subscriptions').set(as('adminA')).send({ organization_id: orgs.B, plan_code: 'pro' })).status).toBe(403);
        expect((await api().post('/subscriptions').set(as('adminA')).send({ plan_code: 'pro' })).status).toBe(403);
        expect((await api().put(`/subscriptions/${gift.body.data.id}`).set(as('adminA')).send({ cancel_at_period_end: true })).status).toBe(403);
        expect((await ds.getRepository(Subscription).findOneByOrFail({ id: gift.body.data.id })).cancel_at_period_end).toBeFalsy();

        // A closed company takes no plan
        await ds.query("UPDATE organizations SET status = 'closed' WHERE id = ?", [orgs.C]);
        const closed = await api().post('/subscriptions').set(as('root')).send({ organization_id: orgs.C, plan_code: 'pro' });
        expect(closed.status).toBe(409);
        expect(closed.body.data).toEqual(expect.objectContaining({ reason: 'organization_closed' }));
        expect(await ds.getRepository(Subscription).count({ where: { tenant_id: orgs.C } })).toBe(0);
    });

    it('trial_available in multi-tenant mode: the free trial is of the company, and with PLANS.TRIAL_PER_OWNER_ACCOUNT of its owner account too', async () => {
        const ds = await Database.getInstance();
        const plans = config.PLANS;
        const previous = plans.TRIAL_PER_OWNER_ACCOUNT;
        const created = await api().post('/plan/add').set(as('root')).send({ code: `trial-${run}`.slice(0, 50), name: 'Trial plan' });
        expect(created.status).toBe(200);
        trialPlanId = created.body.data.id;
        expect((await api().post('/plan_price/add').set(as('root')).send({ plan_id: trialPlanId, amount: 500, currency: 'USD', interval: 'month', trial_days: 7 })).status).toBe(200);
        try {
            // ownerC (its first company was closed above) makes two more: D and E
            tokens.ownerC = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf('ownerC'), password: PASSWORD })).body.data.access_token;
            for (const name of ['D', 'E']) {
                const made = await api().post('/organization/add').set(as('ownerC')).send({ name: `Org ${name} ${run}` });
                expect(made.status).toBe(200);
                orgs[name] = made.body.data.id;
            }
            const available = async () => (await api().get('/me/subscription').set(as('ownerC'))).body.data.trial_available;
            await switchTo('ownerC', orgs.D);
            plans.TRIAL_PER_OWNER_ACCOUNT = true;
            expect(await available()).toBe(true);
            // Company D uses its trial: it is not available for it any more
            const started = await api().post('/me/subscription').set(as('ownerC')).set('Idempotency-Key', newKey()).send({ plan_code: `trial-${run}`.slice(0, 50) });
            expect(started.status).toBe(200);
            expect(started.body.data.subscription).toEqual(expect.objectContaining({ status: 'trialing' }));
            expect(await available()).toBe(false);
            // Once it ended nothing is current, and the trial stays used
            await ds.query('UPDATE subscriptions SET status = ?, current_owner = NULL WHERE tenant_id = ?', ['canceled', orgs.D]);
            expect(await available()).toBe(false);
            // Another company of the same account: it has its own trial, unless PLANS.TRIAL_PER_OWNER_ACCOUNT counts the account (D's trial was recorded with it on)
            await switchTo('ownerC', orgs.E);
            expect(await available()).toBe(false);
            plans.TRIAL_PER_OWNER_ACCOUNT = false;
            expect(await available()).toBe(true);
        } finally {
            plans.TRIAL_PER_OWNER_ACCOUNT = previous;
        }
    });
});
