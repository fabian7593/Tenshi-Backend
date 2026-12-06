import request from 'supertest';
import jsonwebtoken from 'jsonwebtoken';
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
import { Subscription } from '@TenshiJS/entity/Subscription';
import { getPlanCatalog } from '@TenshiJS/billing/PlanCatalog';
import { SubscriptionRepository } from '@TenshiJS/billing/SubscriptionRepository';
import { SubscriptionService } from '@TenshiJS/billing/SubscriptionService';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { useDirectAdd } from '../support/directAdd';
import { deleteBillingRecordsOf, deleteNoticesOf } from '../support/billing';

/*
    end to end, in multi-tenant mode: ONE ACCOUNT, MANY COMPANIES. Creating a company is an account action (checked with
    the platform role, never with the role in the company the person is in), the switch and the limit of companies per
    account (also with several requests at the same moment), GET /me/context, leaving a company on your own, and one free
    trial per owner account. It only removes the rows it created.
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
const PLAN = `trial-${run}`;

describeWithDb('e2e: one account, many companies', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const claims = (token: string) => jsonwebtoken.decode(token) as any;
    const saved = { enabled: config.TENANCY.USERS_CAN_CREATE_ORGANIZATIONS, max: config.TENANCY.MAX_OWNED_ORGANIZATIONS, perAccount: config.PLANS.TRIAL_PER_OWNER_ACCOUNT };

    async function loginAs(who: string) {
        const res = await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD });
        expect(res.status).toBe(200);
        tokens[who] = res.body.data.access_token;
    }
    async function switchTo(who: string, organizationId: string | null) {
        const res = await api().post('/me/organization').set(as(who)).send({ organization_id: organizationId });
        expect(res.status).toBe(200);
        tokens[who] = res.body.data.access_token;
    }
    const create = (who: string, name: string) => api().post('/organization/add').set(as(who)).send({ name: `${run} ${name}` });

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        app = await createApp({ entities: [], routes: [] });
        const ds = await Database.getInstance();
        for (const who of ['ana', 'ben', 'cris', 'dora']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: CLIENT, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            await loginAs(who);
        }
        const plan = await ds.getRepository(Plan).save(Object.assign(new Plan(), { code: PLAN, name: 'Trial plan', is_public: true, sort_order: 9 }));
        await ds.getRepository(PlanPrice).save(Object.assign(new PlanPrice(), { plan_id: plan.id, type: 'recurring', amount: 1500, currency: 'USD',
                                                                                 interval: 'month', interval_count: 1, trial_days: 7 }));
        getPlanCatalog().invalidate();
    });

    afterAll(async () => {
        config.TENANCY.USERS_CAN_CREATE_ORGANIZATIONS = saved.enabled;
        config.TENANCY.MAX_OWNED_ORGANIZATIONS = saved.max;
        config.PLANS.TRIAL_PER_OWNER_ACCOUNT = saved.perAccount;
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
        const plan = await ds.getRepository(Plan).findOneBy({ code: PLAN });
        if (plan) {
            await ds.getRepository(PlanPrice).delete({ plan_id: plan.id });
            await ds.getRepository(Plan).delete({ id: plan.id });
        }
        getPlanCatalog().invalidate();
        const [ownerRole] = await ds.query('SELECT id FROM roles WHERE code = ? AND created_date >= ?', [OWNER, startedAt]);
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

    it('GET /me/context without a company: organization is null and can_create_organization is true', async () => {
        const context = await api().get('/me/context').set(as('ana'));
        expect(context.status).toBe(200);
        expect(context.body.data.organization).toBeNull();
        expect(context.body.data.can_create_organization).toBe(true);
    });

    it('an owner of a company can create another one: the permission is the one of the PLATFORM role, not the role in the company', async () => {
        const first = await create('ana', 'A1');
        expect(first.status).toBe(200);
        await switchTo('ana', first.body.data.id);
        // Inside the company the role is org_owner, which has no organization.create: it still works
        expect(claims(tokens.ana).org_role).toBe(OWNER);
        const second = await create('ana', 'A2');
        expect(second.status).toBe(200);
        const mine = await api().get('/me/organizations').set(as('ana'));
        expect(mine.body.data).toHaveLength(2);
        const context = await api().get('/me/context').set(as('ana'));
        expect(context.body.data.organization.id).toBe(first.body.data.id);
        expect(context.body.data.can_create_organization).toBe(true);
    });

    it('TENANCY.USERS_CAN_CREATE_ORGANIZATIONS off: nobody creates (403 creation_not_allowed) and the context says so', async () => {
        config.TENANCY.USERS_CAN_CREATE_ORGANIZATIONS = false;
        try {
            const refused = await create('ben', 'B-off');
            expect(refused.status).toBe(403);
            expect(refused.body.data).toEqual({ reason: 'creation_not_allowed' });
            expect((await api().get('/me/context').set(as('ben'))).body.data)
                .toEqual(expect.objectContaining({ can_create_organization: false, create_organization_denied: 'creation_not_allowed' }));
        } finally {
            config.TENANCY.USERS_CAN_CREATE_ORGANIZATIONS = true;
        }
        expect((await create('ben', 'B-on')).status).toBe(200);
    });

    it('a platform role without organization.create never creates a company, and the context says so', async () => {
        const ds = await Database.getInstance();
        const GUEST = `${run}-guest`;
        await ds.query('INSERT INTO roles (code, name, level) VALUES (?, ?, 5)', [GUEST, 'Guest']);
        getPermissionService().invalidate();
        try {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf('eva'), first_name: 'Eva', last_name: 'Ejemplo', password: await hashPassword(PASSWORD),
                role_code: GUEST, account_status: 'active', is_active_from_email: true,
            }));
            ids.eva = String(user.id);
            await loginAs('eva');
            expect((await api().get('/me/context').set(as('eva'))).body.data.can_create_organization).toBe(false);
            expect((await create('eva', 'E1')).status).toBe(403);
            const owned = await ds.query('SELECT COUNT(*) AS n FROM organization_members WHERE user_id = ?', [ids.eva]);
            expect(Number(owned[0].n)).toBe(0);
        } finally {
            await ds.getRepository(User).delete({ email: emailOf('eva') });
            await ds.query('DELETE FROM roles WHERE code = ? AND organization_id IS NULL', [GUEST]);
            getPermissionService().invalidate();
        }
    });

    it('TENANCY.MAX_OWNED_ORGANIZATIONS is a hard limit, also with requests at the same moment', async () => {
        config.TENANCY.MAX_OWNED_ORGANIZATIONS = 2;
        try {
            // cris owns none: six requests at once leave exactly two companies
            const answers = await Promise.all(Array.from({ length: 6 }, (_, index) => create('cris', `C${index}`)));
            expect(answers.filter(answer => answer.status === 200)).toHaveLength(2);
            for (const refused of answers.filter(answer => answer.status !== 200)) {
                expect(refused.status).toBe(409);
                expect(refused.body.data).toEqual({ reason: 'organization_limit' });
            }
            const owned = await (await Database.getInstance()).query(
                'SELECT COUNT(*) AS n FROM organization_members WHERE user_id = ? AND role_code = ? AND status = ?', [ids.cris, OWNER, 'active']);
            expect(Number(owned[0].n)).toBe(2);
            // The context says why with the same code POST /organization/add answers: the web shows it beside a disabled button
            expect((await api().get('/me/context').set(as('cris'))).body.data)
                .toEqual(expect.objectContaining({ can_create_organization: false, create_organization_denied: 'organization_limit' }));
        } finally {
            config.TENANCY.MAX_OWNED_ORGANIZATIONS = saved.max;
        }
    });

    it('a member leaves a company on their own; the last owner cannot', async () => {
        const company = await create('dora', 'D1');
        expect(company.status).toBe(200);
        await switchTo('dora', company.body.data.id);
        // The only owner: refused
        const refused = await api().post('/me/organization/leave').set(as('dora')).send({});
        expect(refused.status).toBe(409);
        expect(refused.body.data).toEqual({ reason: 'last_owner' });

        // ben joins as a plain member and leaves
        const added = await api().post('/organization_member/add').set(as('dora')).send({ user_id: ids.ben });
        expect(added.status).toBe(200);
        await switchTo('ben', company.body.data.id);
        const left = await api().post('/me/organization/leave').set(as('ben')).send({});
        expect(left.status).toBe(200);
        expect(left.body.data).toEqual({ organization_id: company.body.data.id, left: true });
        await loginAs('ben');
        const mine = await api().get('/me/organizations').set(as('ben'));
        expect(mine.body.data.map((item: any) => item.organization_id)).not.toContain(company.body.data.id);
        // Leaving again: not a member any more
        const again = await api().post('/me/organization/leave').set(as('ben')).send({ organization_id: company.body.data.id });
        expect(again.status).toBe(403);
        expect((await api().post('/me/organization/leave').set(as('ben')).send({ organization_id: 'nope' })).status).toBe(400);
    });

    it('GET /app/capabilities tells the shape of the SaaS and its live switches (a change shows up within seconds)', async () => {
        const { resetCapabilitiesCacheForTests } = require('@TenshiJS/builtin/auth/services/CapabilitiesService');
        const tenancy = config.TENANCY;
        const before = { ...tenancy };
        try {
            tenancy.SIGNUP_CREATES_ORGANIZATION = true;
            tenancy.ORG_CUSTOM_ROLES = true;
            tenancy.SEATS = false;
            resetCapabilitiesCacheForTests();
            const on = (await api().get('/app/capabilities').set('x-api-key', apiKey)).body.data;
            expect(on.tenancy).toBe('multi');
            expect(on.saas).toEqual(expect.objectContaining({ shape: 'team', signup_creates_organization: true, org_custom_roles: true, seats: false, sub_accounts: false, org_branding: 'off' }));
            tenancy.SUB_ACCOUNTS = true;
            resetCapabilitiesCacheForTests();
            expect((await api().get('/app/capabilities').set('x-api-key', apiKey)).body.data.saas.shape).toBe('agency');
        } finally {
            Object.assign(tenancy, before);
            resetCapabilitiesCacheForTests();
        }
    });

    it('one free trial per owner ACCOUNT: two companies of the same person asking at the same moment get one', async () => {
        const subscriptions = new SubscriptionService(new SubscriptionRepository(), (provider) => provider === 'fake', async () => undefined);
        const ds = await Database.getInstance();
        await loginAs('ana');
        const organizations: string[] = (await ds.query('SELECT organization_id FROM organization_members WHERE user_id = ? AND role_code = ?', [ids.ana, OWNER]))
            .map((row: any) => row.organization_id);
        expect(organizations.length).toBeGreaterThanOrEqual(2);
        const [one, two] = organizations;
        const results = await Promise.all([
            runWithTenant(one, () => subscriptions.startTrial(ids.ana, PLAN)),
            runWithTenant(two, () => subscriptions.startTrial(ids.ana, PLAN)),
        ]);
        expect(results.filter(result => result !== null)).toHaveLength(1);
        // Later, in the other company or in a new one: no second trial
        expect(await runWithTenant(one, () => subscriptions.startTrial(ids.ana, PLAN))).toBeNull();
        expect(await runWithTenant(two, () => subscriptions.startTrial(ids.ana, PLAN))).toBeNull();
        const marked = await ds.query('SELECT COUNT(*) AS n FROM billing_trials WHERE owner_account_id = ?', [ids.ana]);
        expect(Number(marked[0].n)).toBe(1);

        // PLANS.TRIAL_PER_OWNER_ACCOUNT off: each company has its own trial again
        config.PLANS.TRIAL_PER_OWNER_ACCOUNT = false;
        try {
            const loser = results[0] === null ? one : two;
            expect(await runWithTenant(loser, () => subscriptions.startTrial(ids.ana, PLAN))).not.toBeNull();
        } finally {
            config.PLANS.TRIAL_PER_OWNER_ACCOUNT = saved.perAccount;
        }
    });
});
