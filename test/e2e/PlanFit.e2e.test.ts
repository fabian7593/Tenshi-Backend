import request from 'supertest';
import { randomUUID } from 'crypto';
import { Express } from 'express';
import { Like, MoreThanOrEqual } from 'typeorm';

import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { getPermissionService } from '@TenshiJS/rbac/PermissionService';
import { permissionCatalog } from '@TenshiJS/rbac/PermissionCatalog';
import { applyAdminRole } from '@TenshiJS/rbac/AdminRole';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { setTenancyModeForTests } from '@TenshiJS/tenancy/Tenancy';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Plan } from '@TenshiJS/entity/Plan';
import { PlanPrice } from '@TenshiJS/entity/PlanPrice';
import { PlanLimit } from '@TenshiJS/entity/PlanLimit';
import { getPlanCatalog } from '@TenshiJS/billing/PlanCatalog';
import { defaultPlanCode } from '@TenshiJS/billing/Plans';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { resetCapabilitiesCacheForTests } from '@TenshiJS/builtin/auth/services/CapabilitiesService';
import { reconcilePlanFit } from '@TenshiJS/builtin/organization/services/PlanFitEnforcement';
import { billingRecipients } from '@TenshiJS/builtin/notification/subscribers/BillingNotices';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { useDirectAdd } from '../support/directAdd';
import { snapshotAdminRole } from '../support/rbac';
import { deleteBillingRecordsOf, deleteNoticesOf } from '../support/billing';
import { responseProblems } from '../support/schemaCheck';

/*
    end to end, in multi-tenant mode with billing: 2.1p (ADR 0031), when what a company has does not fit its plan.
      - a voluntary move to a plan that does not fit answers 409 plan_over_limit, and GET /me/subscription/fit and the quote say the same;
      - a cancel to the default plan with 3 members and 1 invitation cancels the invitation and suspends the last who joined (never an owner);
        a bigger plan brings them back by itself; a suspension made by a person never comes back by itself;
      - an agency with 3 client workspaces moved to a plan with 1: the 2 newest are paused (nobody enters, 409 workspace_paused), a bigger plan
        brings them back; pause one and resume another (the swap); a paused workspace can be handed over (it stops being paused);
      - the kind of each company as the agency sees it and as the people of the client see it;
      - the default rule of the owners of an agency, with TENANCY.AGENCY_OWNER_ACCESS "all" and "none";
      - the platform console: the owner, the kind, the filter by kind, the search by the email of the owner, and the members of any company.
    It only removes the rows it created (and puts back the members limit of the default plan if it changed it).
*/

const config = ConfigManager.getInstance().getConfig();
config.TENANCY.MODE = 'multi';
useDirectAdd();

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const OWNER = config.TENANCY.OWNER_ROLE;
const ADMIN = config.ROLES.ADMIN_ROLE;
const MEMBER = config.TENANCY.MEMBER_ROLE;
const CLIENT = config.ROLES.CLIENT_ROLE;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
/** big and one allow client workspaces (an agency); team and small do not (a company) */
const PLANS = { big: `fit-big-${run}`, one: `fit-one-${run}`, team: `fit-team-${run}`, small: `fit-small-${run}` };

describeWithDb('e2e: plan fit (409 on a voluntary downgrade, pause on cancel, paused client workspaces, kinds, default rule, console)', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const refresh: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const planIds: number[] = [];
    const prices: Record<string, number> = {};
    const original = { sub: config.TENANCY.SUB_ACCOUNTS, billing: config.TENANCY.SUB_ACCOUNT_BILLING, ownerAccess: config.TENANCY.AGENCY_OWNER_ACCESS };
    let restoreAdminRole: () => Promise<void> = async () => undefined;
    let restoreDefaultLimit: () => Promise<void> = async () => undefined;
    let keySequence = 0;
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const fits = (body: unknown, route: string, method: string) => expect(responseProblems(body, route, method)).toEqual([]);
    const db = async () => Database.getInstance();
    const sql = async (query: string, params: unknown[] = []) => (await db()).query(query, params);

    const login = async (who: string) => {
        tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
    };
    const enter = async (who: string, organizationId: string) => {
        const res = await api().post('/me/organization').set(as(who)).send({ organization_id: organizationId });
        if (res.status === 200) {
            tokens[who] = res.body.data.access_token;
            refresh[who] = res.body.data.refresh_token;
        }
        return res;
    };
    const go = async (who: string, organizationId: string) => {
        const res = await enter(who, organizationId);
        expect({ who, status: res.status, body: res.body.data }).toEqual(expect.objectContaining({ status: 200 }));
    };
    /** The platform gives [planCode] to the company (POST /subscriptions: the events run the plan fit after the commit) */
    const platformPlan = async (organizationId: string, planCode: string) => {
        const res = await api().post('/subscriptions').set(as('root')).send({ organization_id: organizationId, plan_code: planCode });
        expect({ status: res.status, body: res.body.data }).toEqual(expect.objectContaining({ status: 200 }));
    };
    const currentSubscriptionOf = async (organizationId: string): Promise<number> =>
        Number((await sql("SELECT id FROM subscriptions WHERE tenant_id = ? AND status IN ('active', 'trialing', 'past_due') ORDER BY id DESC LIMIT 1", [organizationId]))[0].id);
    const memberRow = async (organizationId: string, who: string) =>
        (await sql('SELECT id, status, suspended_reason FROM organization_members WHERE organization_id = ? AND user_id = ? AND is_deleted = 0', [organizationId, ids[who]]))[0];
    const pausedOf = async (organizationId: string) =>
        (await sql('SELECT paused_at, paused_reason, transferred_at FROM organizations WHERE id = ?', [organizationId]))[0];
    /** The notices of [who] (written in the background: waits until [code] is there, at most ~3 s) */
    const noticesOf = async (who: string, code: string): Promise<string[]> => {
        for (let attempt = 0; attempt < 30; attempt++) {
            const rows: Array<{ notification: string }> = await sql('SELECT notification FROM user_notifications WHERE user_receive = ?', [ids[who]]);
            if (rows.some(row => row.notification === code) || attempt === 29) return rows.map(row => row.notification);
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        return [];
    };
    /** The members limit of the default plan becomes [limit] (sample Free: 2); the undo puts back only what changed */
    const defaultPlanMembers = async (limit: number): Promise<() => Promise<void>> => {
        const code = await defaultPlanCode();
        expect(code).not.toBeNull();
        const [plan] = await sql('SELECT id FROM plans WHERE code = ?', [code]);
        const [row] = await sql("SELECT id, limit_value FROM plan_limits WHERE plan_id = ? AND metric = 'members'", [plan.id]);
        let undo: () => Promise<unknown> = async () => undefined;
        if (!row) {
            const inserted = await sql("INSERT INTO plan_limits (plan_id, metric, limit_value) VALUES (?, 'members', ?)", [plan.id, limit]);
            undo = () => sql('DELETE FROM plan_limits WHERE id = ?', [inserted.insertId]);
        } else if (Number(row.limit_value) !== limit) {
            await sql('UPDATE plan_limits SET limit_value = ? WHERE id = ?', [limit, row.id]);
            undo = () => sql('UPDATE plan_limits SET limit_value = ? WHERE id = ?', [row.limit_value, row.id]);
        }
        getPlanCatalog().invalidate();
        return async () => { await undo(); getPlanCatalog().invalidate(); };
    };
    const directMember = async (organizationId: string, who: string, roleCode: string) => {
        await sql("INSERT INTO organization_members (organization_id, user_id, role_code, status, added_by) VALUES (?, ?, ?, 'active', ?)", [organizationId, ids[who], roleCode, ids[who]]);
    };
    const createClient = async (who: string, key: string) => {
        const res = await api().post('/organization/clients').set(as(who)).send({ name: `Fit ${key} ${run}` });
        expect({ status: res.status, body: res.body.data }).toEqual(expect.objectContaining({ status: 200 }));
        orgs[key] = res.body.data.id;
    };
    const rulesOf = async (agencyId: string) =>
        sql('SELECT agency_role_code AS agency_role, client_role_code AS client_role, scope FROM organization_agency_rules WHERE agency_id = ? AND is_deleted = 0', [agencyId]);

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        config.TENANCY.SUB_ACCOUNTS = true;
        config.TENANCY.SUB_ACCOUNT_BILLING = 'parent';
        config.TENANCY.AGENCY_OWNER_ACCESS = 'all';
        resetCapabilitiesCacheForTests();
        restoreAdminRole = await snapshotAdminRole();
        app = await createApp({ entities: [], routes: [] });
        const ds = await db();
        // This database was made in single mode: the admin becomes the administrator of a company (put back in afterAll)
        await ds.transaction(manager => applyAdminRole(manager, 'multi', permissionCatalog(moduleRegistry.permissions())));
        await getPermissionService().invalidate();
        for (const who of ['owner1', 'm1', 'm2', 'agOwner', 'bOwner', 'cPerson', 'cPerson2']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Fit ${who}`, password: await hashPassword(PASSWORD),
                role_code: CLIENT, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            await login(who);
        }
        tokens.root = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD })).body.data.access_token;

        const limits: Record<string, { amount: number; metrics: Record<string, number> }> = {
            [PLANS.big]: { amount: 2900, metrics: { members: 10, client_workspaces: 3 } }, [PLANS.one]: { amount: 1900, metrics: { members: 10, client_workspaces: 1 } },
            [PLANS.team]: { amount: 1500, metrics: { members: 10 } }, [PLANS.small]: { amount: 700, metrics: { members: 2 } },
        };
        for (const [code, { amount, metrics }] of Object.entries(limits)) {
            const plan = await ds.getRepository(Plan).save(Object.assign(new Plan(), { code, name: `Fit ${code}`, is_public: true, sort_order: 9 }));
            planIds.push(plan.id);
            const price = await ds.getRepository(PlanPrice).save(Object.assign(new PlanPrice(), {
                plan_id: plan.id, type: 'recurring', amount, currency: 'USD', interval: 'month', interval_count: 1,
            }));
            prices[code] = price.id;
            for (const [metric, value] of Object.entries(metrics)) {
                await ds.getRepository(PlanLimit).save(Object.assign(new PlanLimit(), { plan_id: plan.id, metric, limit_value: value }));
            }
        }
        getPlanCatalog().invalidate();

        // A company on the team plan with 3 members and 1 pending invitation (4 seats)
        const company = await api().post('/organization/add').set(as('owner1')).send({ name: `Fit Company ${run}` });
        expect(company.status).toBe(200);
        orgs.C1 = company.body.data.id;
        await go('owner1', orgs.C1);
        await platformPlan(orgs.C1, PLANS.team);
        // 2.1p.2: a plan the platform gives is complimentary, and a complimentary plan has nothing to change (409 complimentary).
        // The owner of C1 moves its plan by itself in the first test, so here it is a paid plan (as if it had been bought).
        await sql('UPDATE subscriptions SET complimentary = 0 WHERE id = ?', [await currentSubscriptionOf(orgs.C1)]);
        for (const who of ['m1', 'm2']) {
            const added = await api().post('/organization_member/add').set(as('owner1')).send({ user_id: ids[who], role_code: MEMBER });
            expect({ status: added.status, body: added.body.data }).toEqual(expect.objectContaining({ status: 200 }));
            // The second one joins later (the last who joined is the first to be paused)
            await sql('UPDATE organization_members SET created_date = ? WHERE organization_id = ? AND user_id = ?',
                [new Date(Date.now() - (who === 'm1' ? 60_000 : 30_000)), orgs.C1, ids[who]]);
        }
        await sql('UPDATE organization_members SET created_date = ? WHERE organization_id = ? AND user_id = ?', [new Date(Date.now() - 120_000), orgs.C1, ids.owner1]);
        const invitation = await api().post('/organization_invitation/add').set(as('owner1')).send({ email: `${run}-invitee@example.com`, send_email: false });
        expect(invitation.status).toBe(200);
        for (const who of ['m1', 'm2']) await go(who, orgs.C1);

        // An agency on the big plan (3 client workspaces)
        for (const [key, who] of [['AG', 'agOwner'], ['AG2', 'bOwner']]) {
            const created = await api().post('/organization/add').set(as(who)).send({ name: `Fit Agency ${key} ${run}` });
            expect(created.status).toBe(200);
            orgs[key] = created.body.data.id;
            await go(who, orgs[key]);
            await platformPlan(orgs[key], PLANS.big);
        }
    });

    afterAll(async () => {
        config.TENANCY.SUB_ACCOUNTS = original.sub;
        config.TENANCY.SUB_ACCOUNT_BILLING = original.billing;
        config.TENANCY.AGENCY_OWNER_ACCESS = original.ownerAccess;
        resetCapabilitiesCacheForTests();
        await restoreDefaultLimit();
        const ds = await db();
        const userIds = Object.values(ids);
        const organizations = Object.values(orgs);
        await deleteBillingRecordsOf(ds, userIds);
        if (organizations.length > 0) {
            const subscriptions = (await ds.query('SELECT id FROM subscriptions WHERE tenant_id IN (?)', [organizations])).map((row: any) => row.id);
            if (subscriptions.length > 0) {
                await ds.query('DELETE FROM subscription_periods WHERE subscription_id IN (?)', [subscriptions]);
                await ds.query('DELETE FROM subscription_changes WHERE subscription_id IN (?)', [subscriptions]);
            }
            await ds.query('DELETE FROM subscriptions WHERE tenant_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organization_client_assignments WHERE agency_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organization_agency_rules WHERE agency_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organization_retired_slugs WHERE organization_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organization_invitations WHERE organization_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organization_members WHERE organization_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organizations WHERE id IN (?) AND parent_id IS NOT NULL', [organizations]);
            await ds.query('DELETE FROM organizations WHERE id IN (?)', [organizations]);
        }
        if (planIds.length > 0) {
            await ds.query('DELETE FROM plan_limits WHERE plan_id IN (?)', [planIds]);
            await ds.query('DELETE FROM plan_features WHERE plan_id IN (?)', [planIds]);
            await ds.query('DELETE FROM plan_prices WHERE plan_id IN (?)', [planIds]);
            await ds.query('DELETE FROM plans WHERE id IN (?)', [planIds]);
        }
        getPlanCatalog().invalidate();
        await restoreAdminRole();
        const [ownerRole] = await ds.query('SELECT id FROM roles WHERE code = ? AND created_date >= ? AND organization_id IS NULL', [OWNER, startedAt]);
        if (ownerRole) {
            await ds.query('DELETE FROM role_permissions WHERE role_id = ?', [ownerRole.id]);
            await ds.query('DELETE FROM roles WHERE id = ?', [ownerRole.id]);
        }
        await deleteNoticesOf(ds, run, startedAt, config.SUPER_ADMIN.USER_EMAIL);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.query('DELETE FROM tenshi_revoked_tokens WHERE revoked_at >= ?', [startedAt]);
        await ds.query('DELETE FROM auth_tickets WHERE created_date >= ?', [startedAt]);
        resetRateLimitForTests();
        getPermissionService().invalidate();
        await Database.closeConnection();
        setTenancyModeForTests(null);
        jest.restoreAllMocks();
    });

    it('a move to a plan that does not fit answers 409 plan_over_limit; the fit and the quote say the same', async () => {
        const fit = await api().get(`/me/subscription/fit?plan_code=${PLANS.small}`).set(as('owner1'));
        expect(fit.status).toBe(200);
        fits(fit.body, '/me/subscription/fit', 'get');
        const over = [{ metric: 'members', limit: 2, used: 4, members: 3, invitations: 1 }];
        expect(fit.body.data).toEqual({ plan_code: PLANS.small, fits: false, over });
        expect((await api().get(`/me/subscription/fit?plan_code=${PLANS.team}`).set(as('owner1'))).body.data).toEqual({ plan_code: PLANS.team, fits: true, over: [] });
        expect((await api().get('/me/subscription/fit?plan_code=').set(as('owner1'))).status).toBe(400);
        expect((await api().get(`/me/subscription/fit?plan_code=${PLANS.small}`).set(as('m1'))).status).toBe(403);

        const quote = await api().get(`/me/subscription/change/quote?price_id=${prices[PLANS.small]}`).set(as('owner1'));
        expect(quote.status).toBe(200);
        expect(quote.body.data.over).toEqual(over);
        expect((await api().get(`/me/subscription/change/quote?price_id=${prices[PLANS.one]}`).set(as('owner1'))).body.data.over).toEqual([]);

        const change = await api().post('/me/subscription/change').set(as('owner1')).set('Idempotency-Key', `${run}-key-${++keySequence}`).send({ price_id: prices[PLANS.small] });
        expect(change.status).toBe(409);
        expect(change.body.data).toEqual(expect.objectContaining({ reason: 'plan_over_limit', over }));
        // Nothing changed: the plan stays and nothing was scheduled
        expect((await sql('SELECT plan_code, scheduled_price_id FROM subscriptions WHERE id = ?', [await currentSubscriptionOf(orgs.C1)]))[0])
            .toEqual({ plan_code: PLANS.team, scheduled_price_id: null });
    });

    it('a cancel to the default plan with 3 members and 1 invitation: the invitation goes, the last who joined is paused, the owner never', async () => {
        restoreDefaultLimit = await defaultPlanMembers(2);
        const canceled = await api().put(`/subscriptions/${await currentSubscriptionOf(orgs.C1)}`).set(as('root')).send({ status: 'canceled' });
        expect({ status: canceled.status, body: canceled.body.data }).toEqual(expect.objectContaining({ status: 200 }));

        expect(Number((await sql("SELECT COUNT(*) AS n FROM organization_invitations WHERE organization_id = ? AND status = 'pending'", [orgs.C1]))[0].n)).toBe(0);
        expect(await memberRow(orgs.C1, 'owner1')).toEqual(expect.objectContaining({ status: 'active' }));
        expect(await memberRow(orgs.C1, 'm1')).toEqual(expect.objectContaining({ status: 'active' }));
        expect(await memberRow(orgs.C1, 'm2')).toEqual(expect.objectContaining({ status: 'suspended', suspended_reason: 'plan_limit' }));
        // Their session in the company ended; the members list says why
        expect((await api().get('/me/context').set(as('m2'))).status).toBe(401);
        const members = await api().get('/organization_member/get_all').set(as('owner1'));
        expect(members.body.data.find((row: any) => row.user_id === ids.m2)).toEqual(expect.objectContaining({ status: 'suspended', suspended_reason: 'plan_limit' }));
        fits(members.body, '/organization_member/get_all', 'get');
        // The people who pay and the paused member are told, in the app
        expect(await noticesOf('owner1', 'PLAN_FIT_PAUSED')).toContain('PLAN_FIT_PAUSED');
        expect(await noticesOf('m2', 'PLAN_FIT_MEMBER_PAUSED')).toContain('PLAN_FIT_MEMBER_PAUSED');
        // ...with the button of their notice in the bell: the plans for the first, their companies for the second (2.1q)
        const bellOf = async (who: string, code: string) =>
            (await api().get('/usernotification/mine').set(as(who))).body.data.find((row: any) => row.notification_code === code);
        expect(await bellOf('owner1', 'PLAN_FIT_PAUSED')).toEqual(expect.objectContaining({ action_url: `/open?company=${orgs.C1}&to=/billing/plans`, action_text: expect.any(String) }));
        await login('m2');
        expect(await bellOf('m2', 'PLAN_FIT_MEMBER_PAUSED')).toEqual(expect.objectContaining({ action_url: '/account/companies', action_text: expect.any(String) }));
        // The billing notices (trial, renewal, failed charge) go to the same people: the owner role of the configuration
        // (TENANCY.OWNER_ROLE, "org_owner" by default) and the admins; never a plain member, and never only the payer
        const recipients = await billingRecipients(ids.m1, orgs.C1);
        expect(recipients).toContain(ids.owner1);
        expect(recipients).not.toContain(ids.m1);
        // Idempotent: one more run changes nothing
        expect(await reconcilePlanFit(orgs.C1)).toEqual({ invitationsCanceled: 0, suspended: [], workspacesPaused: 0, membersRestored: 0, workspacesRestored: 0 });

        // A suspension made by a person never comes back by itself; the one of the plan does, when the plan grows
        await login('owner1');
        await go('owner1', orgs.C1);
        const m1 = await memberRow(orgs.C1, 'm1');
        expect((await api().put(`/organization_member/edit?id=${m1.id}`).set(as('owner1')).send({ status: 'suspended' })).status).toBe(200);
        expect(await memberRow(orgs.C1, 'm1')).toEqual(expect.objectContaining({ status: 'suspended', suspended_reason: null }));
        await platformPlan(orgs.C1, PLANS.team);
        expect(await memberRow(orgs.C1, 'm2')).toEqual(expect.objectContaining({ status: 'active', suspended_reason: null }));
        expect(await memberRow(orgs.C1, 'm1')).toEqual(expect.objectContaining({ status: 'suspended', suspended_reason: null }));
        // The canceled invitation stays canceled
        expect(Number((await sql("SELECT COUNT(*) AS n FROM organization_invitations WHERE organization_id = ? AND status = 'pending'", [orgs.C1]))[0].n)).toBe(0);
    });

    it('the default rule of the agency owners: "all" gives the owner role the admin role in every workspace once; an agency with rules is untouched', async () => {
        await createClient('agOwner', 'W1');
        const rules = await rulesOf(orgs.AG);
        expect(rules).toEqual([{ agency_role: OWNER, client_role: ADMIN, scope: 'all' }]);
        // The audit says the system wrote it (the audit is written after the commit: give it a moment)
        let audit = '';
        for (let attempt = 0; attempt < 30 && !audit.includes('system_default'); attempt++) {
            const rows = await sql("SELECT changes FROM audit_logs WHERE action = 'organization.agency_rule_changed' AND entity_id = ? ORDER BY id DESC LIMIT 1", [orgs.AG]);
            audit = String(rows[0]?.changes ?? '');
            if (!audit.includes('system_default')) await new Promise(resolve => setTimeout(resolve, 100));
        }
        expect(audit).toContain('system_default');
        await createClient('agOwner', 'W2');
        await createClient('agOwner', 'W3');
        // The agency already had a rule: the next workspaces add none
        expect(await rulesOf(orgs.AG)).toHaveLength(1);
        // The owner enters a workspace at once, as the admin role
        await go('agOwner', orgs.W1);
        const context = await api().get('/me/context').set(as('agOwner'));
        expect(context.body.data.organization).toEqual(expect.objectContaining({ id: orgs.W1, role: ADMIN, kind: 'client' }));
        await go('agOwner', orgs.AG);

        // "none": no rule; nobody of the agency enters until someone writes one
        config.TENANCY.AGENCY_OWNER_ACCESS = 'none';
        try {
            await createClient('bOwner', 'X1');
        } finally {
            config.TENANCY.AGENCY_OWNER_ACCESS = 'all';
        }
        expect(await rulesOf(orgs.AG2)).toEqual([]);
        expect((await enter('bOwner', orgs.X1)).status).toBe(403);
    });

    it('the kind of each company: agency and client for the agency, standard for the people of the client', async () => {
        await directMember(orgs.W1, 'cPerson', OWNER);
        await login('cPerson');
        const mine = await api().get('/me/organizations').set(as('cPerson'));
        expect(mine.status).toBe(200);
        fits(mine.body, '/me/organizations', 'get');
        expect(mine.body.data.find((row: any) => row.organization_id === orgs.W1)).toEqual(expect.objectContaining({ kind: 'standard', agency: null, paused: false }));
        await go('cPerson', orgs.W1);
        expect((await api().get('/me/context').set(as('cPerson'))).body.data.organization.kind).toBe('standard');

        const agency = await api().get('/me/organizations').set(as('agOwner'));
        expect(agency.body.data.find((row: any) => row.organization_id === orgs.AG)).toEqual(expect.objectContaining({ kind: 'agency', agency: null, paused: false }));
        // The workspaces the agency can enter (the web calls it when any company of the person is an agency)
        const enterable = await api().get('/me/client_workspaces').set(as('agOwner'));
        expect(enterable.body.data.map((row: any) => row.id).sort()).toEqual([orgs.W1, orgs.W2, orgs.W3].sort());
        expect(enterable.body.data.every((row: any) => row.paused === false)).toBe(true);
        // A company without workspaces and whose plan allows none is standard
        expect((await api().get('/me/organizations').set(as('owner1'))).body.data.find((row: any) => row.organization_id === orgs.C1).kind).toBe('standard');
    });

    it('an agency with 3 workspaces moved to a plan with 1: the 2 newest are paused; nobody enters them; a bigger plan brings them back', async () => {
        await sql('UPDATE organizations SET created_date = ? WHERE id = ?', [new Date(Date.now() - 90_000), orgs.W1]);
        await sql('UPDATE organizations SET created_date = ? WHERE id = ?', [new Date(Date.now() - 60_000), orgs.W2]);
        await sql('UPDATE organizations SET created_date = ? WHERE id = ?', [new Date(Date.now() - 30_000), orgs.W3]);
        await go('agOwner', orgs.W3);
        await platformPlan(orgs.AG, PLANS.one);
        expect((await pausedOf(orgs.W1)).paused_at).toBeNull();
        expect(await pausedOf(orgs.W2)).toEqual(expect.objectContaining({ paused_reason: 'plan_limit' }));
        expect(await pausedOf(orgs.W3)).toEqual(expect.objectContaining({ paused_reason: 'plan_limit' }));
        // The session inside a paused workspace ended, and nobody enters one: not the agency, not the people of the client
        expect((await api().get('/me/context').set(as('agOwner'))).status).toBe(401);
        const ended = await api().post('/auth/refresh_token').set('x-api-key', apiKey).send({ refresh_token: refresh.agOwner });
        expect(ended.status).toBe(401);
        expect(ended.body.data.reason).toBe('workspace_paused');
        await login('agOwner');
        await go('agOwner', orgs.AG);
        const refused = await enter('agOwner', orgs.W2);
        expect(refused.status).toBe(409);
        expect(refused.body.data.reason).toBe('workspace_paused');
        const list = await api().get('/organization/clients').set(as('agOwner'));
        fits(list.body, '/organization/clients', 'get');
        expect(list.body.data.find((row: any) => row.id === orgs.W3)).toEqual(expect.objectContaining({ paused: true, paused_reason: 'plan_limit' }));
        // Each workspace counts once: a paused one is not an active one (2.1q)
        const overview = await api().get('/organization/clients/overview').set(as('agOwner'));
        fits(overview.body, '/organization/clients/overview', 'get');
        expect(overview.body.data.totals.by_status).toEqual({ active: 1, paused: 2, suspended: 0, closed: 0 });
        expect(overview.body.data.totals.paused).toBe(2);
        // A paused workspace does not count: the plan with 1 is full with W1
        expect((await api().get(`/me/subscription/fit?plan_code=${PLANS.one}`).set(as('agOwner'))).body.data.fits).toBe(true);

        await platformPlan(orgs.AG, PLANS.big);
        for (const key of ['W2', 'W3']) expect(await pausedOf(orgs[key])).toEqual(expect.objectContaining({ paused_at: null, paused_reason: null }));
        await platformPlan(orgs.AG, PLANS.one);
        for (const key of ['W2', 'W3']) expect((await pausedOf(orgs[key])).paused_reason).toBe('plan_limit');
    });

    it('the swap: pause one and resume another; a third answers 402; a person of the client cannot enter the paused one', async () => {
        const paused = await api().post(`/organization/clients/${orgs.W1}/pause`).set(as('agOwner'));
        expect({ status: paused.status, body: paused.body.data }).toEqual(expect.objectContaining({ status: 200 }));
        fits(paused.body, '/organization/clients/{id}/pause', 'post');
        expect(paused.body.data).toEqual(expect.objectContaining({ id: orgs.W1, paused: true, paused_reason: 'manual' }));
        expect((await api().post(`/organization/clients/${orgs.W1}/pause`).set(as('agOwner'))).status).toBe(409);
        const resumed = await api().post(`/organization/clients/${orgs.W2}/resume`).set(as('agOwner'));
        expect({ status: resumed.status, body: resumed.body.data }).toEqual(expect.objectContaining({ status: 200 }));
        expect(resumed.body.data).toEqual(expect.objectContaining({ id: orgs.W2, paused: false, paused_reason: null }));
        const full = await api().post(`/organization/clients/${orgs.W3}/resume`).set(as('agOwner'));
        expect(full.status).toBe(402);
        expect(full.body.data.reason).toBe('client_workspaces_limit');
        expect((await api().post(`/organization/clients/${orgs.W2}/resume`).set(as('agOwner'))).status).toBe(409);

        // The person of the client: their session inside the paused workspace ended, and they cannot enter it
        expect((await api().get('/me/context').set(as('cPerson'))).status).toBe(401);
        await login('cPerson');
        const refused = await enter('cPerson', orgs.W1);
        expect(refused.status).toBe(409);
        expect(refused.body.data.reason).toBe('workspace_paused');
        expect((await api().get('/me/organizations').set(as('cPerson'))).body.data.find((row: any) => row.organization_id === orgs.W1))
            .toEqual(expect.objectContaining({ kind: 'standard', paused: true }));
    });

    it('a paused workspace can be handed over (it stops being paused); a manual pause never comes back by itself', async () => {
        await directMember(orgs.W3, 'cPerson2', MEMBER);
        const transferred = await api().post(`/organization/clients/${orgs.W3}/transfer`).set(as('agOwner')).send({ user_id: ids.cPerson2, confirm: `Fit W3 ${run}` });
        expect({ status: transferred.status, body: transferred.body.data }).toEqual(expect.objectContaining({ status: 200 }));
        const row = await pausedOf(orgs.W3);
        expect(row.paused_at).toBeNull();
        expect(row.transferred_at).not.toBeNull();
        await login('cPerson2');
        await go('cPerson2', orgs.W3);
        // The plan grows: W1 was paused by a person, it stays paused
        await platformPlan(orgs.AG, PLANS.big);
        expect((await pausedOf(orgs.W1)).paused_reason).toBe('manual');
    });

    it('the platform console: the owner, the kind and the search by email; the members of any company; only the platform', async () => {
        const byEmail = await api().get('/organization/get_all').query({ q: emailOf('owner1') }).set(as('root'));
        expect(byEmail.status).toBe(200);
        fits(byEmail.body, '/organization/get_all', 'get');
        expect(byEmail.body.data.map((row: any) => row.id)).toEqual([orgs.C1]);
        expect(byEmail.body.data[0]).toEqual(expect.objectContaining({
            owner: { id: ids.owner1, name: 'Ana Fit owner1', email: emailOf('owner1') }, owners_count: 1, kind: 'standard', agency: null, paused: false,
        }));
        const idsOf = (res: any) => res.body.data.map((row: any) => row.id).sort();
        const agencies = await api().get('/organization/get_all').query({ q: run, kind: 'agency' }).set(as('root'));
        expect(idsOf(agencies)).toEqual([orgs.AG, orgs.AG2].sort());
        const clients = await api().get('/organization/get_all').query({ q: run, kind: 'client', size: 50 }).set(as('root'));
        expect(idsOf(clients)).toEqual([orgs.W1, orgs.W2, orgs.X1].sort());
        expect(clients.body.data.find((row: any) => row.id === orgs.W1)).toEqual(expect.objectContaining({
            kind: 'client', agency: { id: orgs.AG, name: `Fit Agency AG ${run}` }, paused: true, owner: { id: ids.cPerson, name: 'Ana Fit cPerson', email: emailOf('cPerson') },
        }));
        expect(clients.body.data.find((row: any) => row.id === orgs.W2)).toEqual(expect.objectContaining({ owner: null, owners_count: 0 }));
        // The handed-over workspace is a company of its own
        expect(idsOf(await api().get('/organization/get_all').query({ q: run, kind: 'standard' }).set(as('root')))).toEqual([orgs.C1, orgs.W3].sort());
        const unknownKind = await api().get('/organization/get_all').query({ q: run, kind: 'nope' }).set(as('root'));
        expect(unknownKind.status).toBe(200);
        expect(String(unknownKind.headers.warning)).toContain('invalid kind ignored');
        // C1, AG, AG2, W1, W2, W3 and X1
        expect(unknownKind.body.pagination.total).toBe(7);
        const detail = await api().get(`/organization/get?id=${orgs.W2}`).set(as('root'));
        expect(detail.body.data).toEqual(expect.objectContaining({ kind: 'client', agency: { id: orgs.AG, name: `Fit Agency AG ${run}` } }));

        const members = await api().get(`/organization/console/${orgs.C1}/members`).set(as('root'));
        expect(members.status).toBe(200);
        fits(members.body, '/organization/console/{id}/members', 'get');
        expect(members.body.data.map((row: any) => row.user_id)).toEqual([ids.owner1, ids.m1, ids.m2]);
        expect(members.body.data[0]).toEqual(expect.objectContaining({ email: emailOf('owner1'), role_code: OWNER, status: 'active', suspended_reason: null }));
        expect(members.body.data[1]).toEqual(expect.objectContaining({ status: 'suspended', suspended_reason: null }));
        const one = await api().get(`/organization/console/${orgs.C1}/members`).query({ q: emailOf('m2') }).set(as('root'));
        expect(one.body.data.map((row: any) => row.user_id)).toEqual([ids.m2]);
        expect((await api().get(`/organization/console/${orgs.C1}/members`).query({ status: 'suspended' }).set(as('root'))).body.data.map((row: any) => row.user_id)).toEqual([ids.m1]);
        expect((await api().get(`/organization/console/${randomUUID()}/members`).set(as('root'))).status).toBe(404);

        // Isolation: the owner of a company (even of an agency) reads neither the list nor the members of any company
        for (const who of ['owner1', 'agOwner']) {
            expect((await api().get('/organization/get_all').set(as(who))).status).toBe(403);
            expect((await api().get(`/organization/console/${orgs.C1}/members`).set(as(who))).status).toBe(403);
        }
        // The owner of a company still reads its own company (the kind it sees)
        expect((await api().get(`/organization/get?id=${orgs.AG}`).set(as('agOwner'))).body.data).toEqual(expect.objectContaining({ kind: 'agency', owners_count: 1 }));
        expect((await api().get(`/organization/get?id=${orgs.C1}`).set(as('agOwner'))).status).toBe(404);
    });
});
