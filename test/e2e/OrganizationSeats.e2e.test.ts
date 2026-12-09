import request from 'supertest';
import { Express } from 'express';
import { Like, MoreThanOrEqual } from 'typeorm';

import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { getPermissionService } from '@TenshiJS/rbac/PermissionService';
import { setTenancyModeForTests } from '@TenshiJS/tenancy/Tenancy';
import { runWithTenant } from '@TenshiJS/tenancy/TenantContext';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Plan } from '@TenshiJS/entity/Plan';
import { PlanPrice } from '@TenshiJS/entity/PlanPrice';
import { PlanLimit } from '@TenshiJS/entity/PlanLimit';
import { Subscription } from '@TenshiJS/entity/Subscription';
import { getPlanCatalog } from '@TenshiJS/billing/PlanCatalog';
import { SubscriptionService } from '@TenshiJS/billing/SubscriptionService';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { useDirectAdd } from '../support/directAdd';
import { deleteBillingRecordsOf, deleteNoticesOf } from '../support/billing';

/*
    end to end, in multi-tenant mode: SEATS. The plan limit "members" counts the active members plus the pending invitations
    of a company. Inviting, adding, bringing a suspended member back and accepting answer 402 (data.reason seats_limit) when
    there is no seat, two invitations at once with one free seat leave only one, and TENANCY.SEATS off lifts the cap. It
    only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
config.TENANCY.MODE = 'multi';
useDirectAdd();

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const OWNER = config.TENANCY.OWNER_ROLE;
const CLIENT = config.ROLES.CLIENT_ROLE;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const PLAN = `seats-${run}`;

describeWithDb('e2e: seats of the plan (members + pending invitations)', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    let organizationId = '';
    let planId = 0;
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const saved = { seats: config.TENANCY.SEATS };

    async function loginAs(who: string) {
        const res = await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD });
        expect(res.status).toBe(200);
        tokens[who] = res.body.data.access_token;
    }
    async function switchTo(who: string) {
        const res = await api().post('/me/organization').set(as(who)).send({ organization_id: organizationId });
        expect(res.status).toBe(200);
        tokens[who] = res.body.data.access_token;
    }
    const invite = (email: string) => api().post('/organization_invitation/add').set(as('owner')).send({ email, send_email: false });
    const seatsUsed = async () => {
        const ds = await Database.getInstance();
        const [{ m }] = await ds.query("SELECT COUNT(*) AS m FROM organization_members WHERE organization_id = ? AND status = 'active'", [organizationId]);
        const [{ i }] = await ds.query("SELECT COUNT(*) AS i FROM organization_invitations WHERE organization_id = ? AND status = 'pending'", [organizationId]);
        return Number(m) + Number(i);
    };
    const setLimit = async (limit: number) => {
        const ds = await Database.getInstance();
        await ds.query('UPDATE plan_limits SET limit_value = ? WHERE plan_id = ? AND metric = ?', [limit, planId, 'members']);
        getPlanCatalog().invalidate();
    };

    beforeAll(async () => {
        config.TENANCY.SEATS = true;
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        app = await createApp({ entities: [], routes: [] });
        const ds = await Database.getInstance();
        for (const who of ['owner', 'ana', 'ben', 'cris']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: CLIENT, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            await loginAs(who);
        }
        const plan = await ds.getRepository(Plan).save(Object.assign(new Plan(), { code: PLAN, name: 'Seats plan', is_public: true, sort_order: 9 }));
        planId = plan.id;
        await ds.getRepository(PlanPrice).save(Object.assign(new PlanPrice(), { plan_id: plan.id, type: 'recurring', amount: 1500, currency: 'USD', interval: 'month', interval_count: 1 }));
        await ds.getRepository(PlanLimit).save(Object.assign(new PlanLimit(), { plan_id: plan.id, metric: 'members', limit_value: 3 }));
        getPlanCatalog().invalidate();
        const created = await api().post('/organization/add').set(as('owner')).send({ name: `${run} Seats` });
        expect(created.status).toBe(200);
        organizationId = created.body.data.id;
        await switchTo('owner');
        await runWithTenant(organizationId, () => new SubscriptionService().assign(ids.owner, PLAN, null));
    });

    afterAll(async () => {
        config.TENANCY.SEATS = saved.seats;
        const ds = await Database.getInstance();
        const organizations = (await ds.query('SELECT id FROM organizations WHERE name LIKE ?', [`${run}%`])).map((row: any) => row.id);
        await deleteBillingRecordsOf(ds, Object.values(ids));
        await ds.getRepository(Subscription).delete({ user_id: Like(`${run}%`) });
        if (organizations.length > 0) {
            await ds.query('DELETE FROM subscriptions WHERE tenant_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organization_invitations WHERE organization_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organization_members WHERE organization_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organizations WHERE id IN (?)', [organizations]);
        }
        if (planId) {
            await ds.getRepository(PlanLimit).delete({ plan_id: planId });
            await ds.getRepository(PlanPrice).delete({ plan_id: planId });
            await ds.getRepository(Plan).delete({ id: planId });
        }
        getPlanCatalog().invalidate();
        const [ownerRole] = await ds.query('SELECT id FROM roles WHERE code = ? AND created_date >= ? AND organization_id IS NULL', [OWNER, startedAt]);
        if (ownerRole) {
            await ds.query('DELETE FROM role_permissions WHERE role_id = ?', [ownerRole.id]);
            await ds.query('DELETE FROM roles WHERE id = ?', [ownerRole.id]);
        }
        await deleteNoticesOf(ds, run, startedAt, config.SUPER_ADMIN.USER_EMAIL);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.query('DELETE FROM tenshi_revoked_tokens WHERE revoked_at >= ?', [startedAt]);
        await ds.query('DELETE FROM auth_tickets WHERE created_date >= ?', [startedAt]);
        getPermissionService().invalidate();
        await Database.closeConnection();
        setTenancyModeForTests(null);
        jest.restoreAllMocks();
    });

    it('capabilities say seats are on; an invitation holds a seat and the third answers 402 in the shape of the other limits', async () => {
        const capabilities = await api().get('/app/capabilities').set('x-api-key', apiKey);
        expect(capabilities.body.data.saas.seats).toBe(true);
        // The owner is 1 of 3
        expect((await invite(emailOf('i1'))).status).toBe(200);
        const second = await invite(emailOf('ana'));
        expect(second.status).toBe(200);
        ids.anaToken = second.body.data.token;
        const refused = await invite(emailOf('i3'));
        expect(refused.status).toBe(402);
        expect(refused.body.data).toEqual(expect.objectContaining({ reason: 'seats_limit', metric: 'members', limit: 3, used: 3, members: 1, invitations: 2, plan: PLAN }));
        expect(await seatsUsed()).toBe(3);
        // GET /me/usage shows the same count the limit checks (a stock, not a counter of what was consumed)
        const usage = (await api().get('/me/usage').set(as('owner'))).body.data;
        expect(usage.metrics).toContainEqual(expect.objectContaining({ metric: 'members', limit: 3, used: 3, remaining: 0 }));
        // Adding an existing account directly is refused too
        const added = await api().post('/organization_member/add').set(as('owner')).send({ user_id: ids.ben });
        expect(added.status).toBe(402);
        expect(added.body.data.reason).toBe('seats_limit');
    });

    it('accepting an invitation keeps its own seat (it works while full); a revoked invitation frees its seat', async () => {
        const accepted = await api().post('/organization_invitation/accept').set(as('ana')).send({ token: ids.anaToken });
        expect(accepted.status).toBe(200);
        expect(await seatsUsed()).toBe(3);
        const list = await api().get('/organization_invitation/get_all').set(as('owner'));
        const pending = list.body.data.find((row: any) => row.email === emailOf('i1') && row.status === 'pending');
        expect((await api().delete(`/organization_invitation/delete?id=${pending.id}`).set(as('owner'))).status).toBe(200);
        expect(await seatsUsed()).toBe(2);
    });

    it('two invitations at the same moment with one free seat leave only one', async () => {
        const results = await Promise.all([invite(emailOf('r1')), invite(emailOf('r2')), invite(emailOf('r3'))]);
        expect(results.map(res => res.status).sort()).toEqual([200, 402, 402]);
        expect(await seatsUsed()).toBe(3);
    });

    it('a suspended member that comes back needs a seat; adding with a free seat works', async () => {
        const list = await api().get('/organization_member/get_all').set(as('owner'));
        const ana = list.body.data.find((member: any) => member.user_id === ids.ana);
        // Suspending frees the seat; the free seat is taken by another invitation; coming back is refused
        expect((await api().put(`/organization_member/edit?id=${ana.id}`).set(as('owner')).send({ status: 'suspended' })).status).toBe(200);
        expect(await seatsUsed()).toBe(2);
        const taken = await invite(emailOf('r4'));
        expect(taken.status).toBe(200);
        const back = await api().put(`/organization_member/edit?id=${ana.id}`).set(as('owner')).send({ status: 'active' });
        expect(back.status).toBe(402);
        expect(back.body.data.reason).toBe('seats_limit');
        // A bigger plan allows it again
        await setLimit(4);
        expect((await api().put(`/organization_member/edit?id=${ana.id}`).set(as('owner')).send({ status: 'active' })).status).toBe(200);
        expect((await api().post('/organization_member/add').set(as('owner')).send({ user_id: ids.ben })).status).toBe(402);
        await setLimit(5);
        expect((await api().post('/organization_member/add').set(as('owner')).send({ user_id: ids.ben })).status).toBe(200);
    });

    it('accepting when the plan went down and the company no longer fits answers 402; the switch off lifts the cap', async () => {
        await setLimit(6);
        const sent = await invite(emailOf('cris'));
        expect(sent.status).toBe(200);
        await setLimit(2);
        const accepted = await api().post('/organization_invitation/accept').set(as('cris')).send({ token: sent.body.data.token });
        expect(accepted.status).toBe(402);
        expect(accepted.body.data.reason).toBe('seats_limit');
        config.TENANCY.SEATS = false;
        try {
            expect((await invite(emailOf('free1'))).status).toBe(200);
            expect((await api().post('/organization_invitation/accept').set(as('cris')).send({ token: sent.body.data.token })).status).toBe(200);
        } finally {
            config.TENANCY.SEATS = true;
        }
    });
});
