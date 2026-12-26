import fs from 'fs';
import path from 'path';
import request from 'supertest';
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
import { runWithTenant } from '@TenshiJS/tenancy/TenantContext';
import { coveringAgenciesOf, coveringAgencyOf } from '@TenshiJS/tenancy/AgencyAccess';
import { organizationNumbers } from '@TenshiJS/builtin/organization/utils/OrganizationCounts';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Plan } from '@TenshiJS/entity/Plan';
import { PlanPrice } from '@TenshiJS/entity/PlanPrice';
import { PlanFeature } from '@TenshiJS/entity/PlanFeature';
import { PlanLimit } from '@TenshiJS/entity/PlanLimit';
import { Subscription } from '@TenshiJS/entity/Subscription';
import { getPlanCatalog } from '@TenshiJS/billing/PlanCatalog';
import { SubscriptionService } from '@TenshiJS/billing/SubscriptionService';
import { resetTusServerForTests } from '@TenshiJS/uploads/TusServer';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { resetCapabilitiesCacheForTests } from '@TenshiJS/builtin/auth/services/CapabilitiesService';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { useDirectAdd } from '../support/directAdd';
import { snapshotAdminRole } from '../support/rbac';
import { deleteBillingRecordsOf, deleteNoticesOf } from '../support/billing';
import { responseProblems } from '../support/schemaCheck';

/*
    end to end, in multi-tenant mode: the agency shape (2.1l.2, TENANCY.SUB_ACCOUNTS). An agency is a company with client workspaces; its team
    enters them through rules (agency role -> role in the workspace, all or assigned) that are resolved on entry, never copied. One test per
    isolation case of the brief: an unassigned person does not enter, leaving the agency ends the access at once, the people of a client see
    nothing of the agency, a client admin cannot touch an agency person, another agency sees nothing, the overview counts only its children, a
    workspace has no children, anti-escalation by rule, the transfer both ways, parent against each, and the switch off changes nothing.
    It only removes the rows and the files it created.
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
const PLAN_AG = `agency-${run}`;
const STORAGE_DIR = `.tmp-test/agency-${run}`;
const TUS = { 'Tus-Resumable': '1.0.0' };
const PART = 'application/offset+octet-stream';
const metadataOf = (values: Record<string, string>) => Object.entries(values).map(([key, value]) => `${key} ${Buffer.from(value).toString('base64')}`).join(',');

/** The first bytes of a PNG with the size [width] x [height] (all the logo rules read); [mark] makes two logos different. */
function png(width: number, height: number, mark: number): Buffer {
    const bytes = Buffer.alloc(200, mark);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
    bytes.writeUInt32BE(13, 8);
    bytes.write('IHDR', 12, 'latin1');
    bytes.writeUInt32BE(width, 16);
    bytes.writeUInt32BE(height, 20);
    return bytes;
}

describeWithDb('e2e: the agency shape (client workspaces, team access by rules, transfer, billing and brand)', () => {
    let app: Express;
    const api = () => request(app);
    /** The token of each person inside the company they started in (an agency person's workspace tokens live in [w]) */
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const planIds: number[] = [];
    const original = {
        path: config.FILE_STORAGE.LOCAL.PATH, provider: config.FILE_STORAGE.PROVIDER, branding: config.TENANCY.ORG_BRANDING,
        sub: config.TENANCY.SUB_ACCOUNTS, billing: config.TENANCY.SUB_ACCOUNT_BILLING, ownerAccess: config.TENANCY.AGENCY_OWNER_ACCESS,
    };
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const claimsOf = (token: string) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
    const fits = (body: unknown, route: string, method: string) => expect(responseProblems(body, route, method)).toEqual([]);
    const shape = (on: boolean, billing: 'parent' | 'each' = 'each') => {
        config.TENANCY.SUB_ACCOUNTS = on;
        config.TENANCY.SUB_ACCOUNT_BILLING = billing;
        resetCapabilitiesCacheForTests();
    };
    const brandMode = (value: 'off' | 'basic' | 'white_label') => { config.TENANCY.ORG_BRANDING = value; resetCapabilitiesCacheForTests(); };
    let restoreAdminRole: () => Promise<void> = async () => undefined;
    const db = async () => Database.getInstance();
    const sql = async (query: string, params: unknown[] = []) => (await db()).query(query, params);
    const slugOf = async (organizationId: string): Promise<string> => (await sql('SELECT slug FROM organizations WHERE id = ?', [organizationId]))[0].slug;
    const publicBySlug = async (organizationId: string) => api().get(`/organization/branding/public?slug=${encodeURIComponent(await slugOf(organizationId))}`).set('x-api-key', apiKey);
    const putRule = (who: string, body: object) => api().put('/organization/agency_rules').set(as(who)).send(body);

    /** The person enters the workspace [organizationId]; the new token is kept in w[key] (the token of their own company stays). */
    async function enter(who: string, organizationId: string) {
        const res = await api().post('/me/organization').set(as(who)).send({ organization_id: organizationId });
        if (res.status === 200) tokens[who] = res.body.data.access_token;
        return res;
    }
    /** Enters [organizationId] (their own company or a workspace) and expects it to work: a person has one open session, the switch replaces it */
    async function go(who: string, organizationId: string) {
        const res = await enter(who, organizationId);
        expect({ who, status: res.status, body: res.body.data }).toEqual(expect.objectContaining({ status: 200 }));
        return res;
    }
    /** A new login (the session of the person ended); [organizationId] is entered when it is given */
    async function relogin(who: string, organizationId?: string) {
        tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        if (organizationId !== undefined) await go(who, organizationId);
    }
    async function switchTo(who: string, organizationId: string) {
        const res = await api().post('/me/organization').set(as(who)).send({ organization_id: organizationId });
        expect(res.status).toBe(200);
        tokens[who] = res.body.data.access_token;
    }
    async function uploadWhole(headers: Record<string, string>, content: Buffer, filename: string): Promise<string> {
        const created = await api().post('/uploads/files').set(headers).set(TUS).set('Upload-Length', String(content.length)).set('Upload-Metadata', metadataOf({ filename }));
        expect(created.status).toBe(201);
        const uploadId = String(created.headers.location).split('/').pop()!;
        expect((await api().patch(`/uploads/files/${uploadId}`).set(headers).set(TUS).set('Content-Type', PART).set('Upload-Offset', '0').send(content)).status).toBe(204);
        return uploadId;
    }
    /** A direct membership made by the test itself (what a client company would have), removed with the company */
    async function directMember(organizationId: string, userId: string, roleCode: string): Promise<number> {
        const result = await sql(
            "INSERT INTO organization_members (organization_id, user_id, role_code, status, added_by) VALUES (?, ?, ?, 'active', ?)", [organizationId, userId, roleCode, userId]);
        return Number(result.insertId);
    }
    /** [inviter] (inside the workspace) invites the account of [invited] by email and [invited] accepts: a direct membership with the default role */
    async function inviteAndAccept(inviter: string, invited: string) {
        const invitation = await api().post('/organization_invitation/add').set(as(inviter)).send({ email: emailOf(invited), send_email: false });
        expect({ status: invitation.status, body: invitation.body.data }).toEqual(expect.objectContaining({ status: 200 }));
        const accepted = await api().post('/organization_invitation/accept').set(as(invited)).send({ token: invitation.body.data.token });
        expect({ status: accepted.status, body: accepted.body.data }).toEqual(expect.objectContaining({ status: 200 }));
    }
    async function createClient(who: string, name: string) {
        const res = await api().post('/organization/clients').set(as(who)).send({ name });
        if (res.status === 200) orgs[name] = res.body.data.id;
        return res;
    }
    /** Replaces the plan of the company [organization] (a subscription made by the test) */
    const givePlan = async (organizationId: string, ownerId: string, planCode: string) => {
        await runWithTenant(organizationId, () => new SubscriptionService().assign(ownerId, planCode, null));
    };

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        config.FILE_STORAGE.PROVIDER = 'local';
        config.FILE_STORAGE.LOCAL.PATH = STORAGE_DIR;
        // These cases write every rule by hand: the default rule of the owners (2.1p, AgencyPlanFit.e2e) stays off here
        config.TENANCY.AGENCY_OWNER_ACCESS = 'none';
        restoreAdminRole = await snapshotAdminRole();
        app = await createApp({ entities: [], routes: [] });
        const ds = await db();
        // This database was made in single mode: the admin becomes the administrator of a company (put back in afterAll)
        await ds.transaction(manager => applyAdminRole(manager, 'multi', permissionCatalog(moduleRegistry.permissions())));
        await getPermissionService().invalidate();
        for (const who of ['agOwner', 'agAdmin', 'agMember', 'agMember2', 'bOwner', 'cOwner', 'cOwner2', 'cAdmin', 'cPerson', 'stranger', 'agTemp']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: CLIENT, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
        tokens.root = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD })).body.data.access_token;

        const plan = await ds.getRepository(Plan).save(Object.assign(new Plan(), { code: PLAN_AG, name: `Agency ${run}`, is_public: true, sort_order: 9 }));
        planIds.push(plan.id);
        await ds.getRepository(PlanPrice).save(Object.assign(new PlanPrice(), { plan_id: plan.id, type: 'recurring', amount: 9900, currency: 'USD', interval: 'month', interval_count: 1 }));
        for (const feature of ['branding', 'white_label']) await ds.getRepository(PlanFeature).save(Object.assign(new PlanFeature(), { plan_id: plan.id, feature }));
        await ds.getRepository(PlanLimit).save(Object.assign(new PlanLimit(), { plan_id: plan.id, metric: 'client_workspaces', limit_value: 4 }));
        await ds.getRepository(PlanLimit).save(Object.assign(new PlanLimit(), { plan_id: plan.id, metric: 'members', limit_value: 7 }));
        getPlanCatalog().invalidate();

        for (const [org, owner] of [['A', 'agOwner'], ['B', 'bOwner']]) {
            const created = await api().post('/organization/add').set(as(owner)).send({ name: `Agencia ${org} ${run}` });
            expect(created.status).toBe(200);
            orgs[org] = created.body.data.id;
            await switchTo(owner, orgs[org]);
        }
        const addAdmin = await api().post('/organization_member/add').set(as('agOwner')).send({ user_id: ids.agAdmin, role_code: ADMIN });
        expect({ status: addAdmin.status, body: addAdmin.body }).toEqual(expect.objectContaining({ status: 200 }));
        for (const who of ['agMember', 'agMember2']) expect((await api().post('/organization_member/add').set(as('agOwner')).send({ user_id: ids[who], role_code: MEMBER })).status).toBe(200);
        for (const who of ['agAdmin', 'agMember', 'agMember2']) await switchTo(who, orgs.A);
    });

    afterAll(async () => {
        shape(original.sub, original.billing);
        brandMode(original.branding);
        config.TENANCY.AGENCY_OWNER_ACCESS = original.ownerAccess;
        const ds = await db();
        const userIds = Object.values(ids);
        const organizations = Object.values(orgs);
        await ds.query('DELETE FROM uploads WHERE user_id IN (?)', [userIds]);
        await deleteBillingRecordsOf(ds, userIds);
        await ds.getRepository(Subscription).delete({ user_id: Like(`${run}%`) });
        if (organizations.length > 0) {
            await ds.query('DELETE FROM subscriptions WHERE tenant_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organization_client_assignments WHERE agency_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organization_agency_rules WHERE agency_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organization_retired_slugs WHERE organization_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organization_invitations WHERE organization_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organization_members WHERE organization_id IN (?)', [organizations]);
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
        config.FILE_STORAGE.LOCAL.PATH = original.path;
        config.FILE_STORAGE.PROVIDER = original.provider;
        resetTusServerForTests();
        fs.rmSync(path.resolve(__dirname, '../..', STORAGE_DIR), { recursive: true, force: true });
        resetRateLimitForTests();
        getPermissionService().invalidate();
        await Database.closeConnection();
        setTenancyModeForTests(null);
        jest.restoreAllMocks();
    });

    it('with the switch off nothing exists: every route answers 404 sub_accounts_off, the capabilities say so and the members stay as they were', async () => {
        shape(false);
        const calls = [
            api().get('/organization/clients').set(as('agOwner')),
            api().post('/organization/clients').set(as('agOwner')).send({ name: 'X' }),
            api().get('/organization/clients/overview').set(as('agOwner')),
            api().get('/organization/agency_rules').set(as('agOwner')),
            putRule('agOwner', { agency_role: MEMBER, client_role: MEMBER }),
            api().get('/me/client_workspaces').set(as('agOwner')),
            api().get('/organization/agency_access').set(as('agOwner')),
            // Before the permission: a person without it learns the same
            api().get('/organization/clients').set(as('agMember')),
        ];
        for (const call of calls) {
            const res = await call;
            expect(res.status).toBe(404);
            expect(res.body.data.reason).toBe('sub_accounts_off');
        }
        const capabilities = (await api().get('/app/capabilities').set('x-api-key', apiKey)).body.data.saas;
        expect(capabilities.sub_accounts).toBe(false);
        const context = await api().get('/me/context').set(as('agOwner'));
        expect(context.body.data.organization.kind).toBe('standard');
        expect(context.body.data.agency_access).toBeNull();
        const members = await api().get('/organization_member/get_all').set(as('agOwner'));
        expect(members.body.data.map((row: any) => row.user_id).sort()).toEqual([ids.agOwner, ids.agAdmin, ids.agMember, ids.agMember2].sort());
    });

    it('with the switch on an agency creates a workspace that starts with no members; the answer follows the typed contract', async () => {
        shape(true, 'each');
        const capabilitiesRes = await api().get('/app/capabilities').set('x-api-key', apiKey);
        expect(capabilitiesRes.body.data.saas).toEqual(expect.objectContaining({ sub_accounts: true, sub_account_billing: 'each' }));
        fits(capabilitiesRes.body, '/app/capabilities', 'get');

        expect((await api().post('/organization/clients').set(as('agMember')).send({ name: 'Nope' })).status).toBe(403);
        expect((await api().post('/organization/clients').set(as('agOwner')).send({ name: '  ' })).status).toBe(400);
        // The plan limit applies with "each" billing too: the default plan has no client_workspaces, so nothing is allowed until the plan says so
        const noPlan = await api().post('/organization/clients').set(as('agOwner')).send({ name: `Never ${run}` });
        expect(noPlan.status).toBe(402);
        expect(noPlan.body.data).toEqual(expect.objectContaining({ reason: 'client_workspaces_limit', metric: 'client_workspaces', limit: 0, used: 0 }));
        await givePlan(orgs.A, ids.agOwner, PLAN_AG);
        const created = await createClient('agOwner', `Acme Bakery ${run}`);
        expect(created.status).toBe(200);
        expect(created.body.data).toEqual(expect.objectContaining({ name: `Acme Bakery ${run}`, status: 'active', transferred: false, collaborator_role: null }));
        fits(created.body, '/organization/clients', 'post');
        orgs.W1 = orgs[`Acme Bakery ${run}`];
        const [row] = await sql('SELECT parent_id, billing_mode, created_by FROM organizations WHERE id = ?', [orgs.W1]);
        expect(row).toEqual({ parent_id: orgs.A, billing_mode: 'each', created_by: null });
        expect(Number((await sql('SELECT COUNT(*) AS n FROM organization_members WHERE organization_id = ?', [orgs.W1]))[0].n)).toBe(0);

        const list = await api().get('/organization/clients').set(as('agOwner'));
        expect(list.status).toBe(200);
        expect(list.body.data.map((item: any) => item.id)).toEqual([orgs.W1]);
        fits(list.body, '/organization/clients', 'get');
        // GET /me/usage shows the workspaces the agency holds now: the same count the limit checks
        const usage = (await api().get('/me/usage').set(as('agOwner'))).body.data;
        expect(usage.metrics).toContainEqual(expect.objectContaining({ metric: 'client_workspaces', used: 1 }));
    });

    it('anti-escalation by rule: nobody writes a rule for their own level or higher, nor gives the owner role, nor a role of their level or above', async () => {
        // Nothing enters the workspace yet: there is no rule
        expect((await enter('agOwner', orgs.W1)).status).toBe(403);

        expect((await putRule('agMember', { agency_role: MEMBER, client_role: MEMBER })).status).toBe(403);
        // An admin cannot write the rule of its own role, nor give a role of its own level
        const own = await putRule('agAdmin', { agency_role: ADMIN, client_role: MEMBER });
        expect(own.status).toBe(403);
        expect(own.body.data.reason).toBe('forbidden_level');
        const same = await putRule('agAdmin', { agency_role: MEMBER, client_role: ADMIN });
        expect(same.status).toBe(403);
        expect(same.body.data.reason).toBe('forbidden_level');
        // Nobody gives the owner role through a rule, not even the owner
        for (const who of ['agAdmin', 'agOwner']) {
            const owner = await putRule(who, { agency_role: MEMBER, client_role: OWNER });
            expect(owner.status).toBe(403);
            expect(owner.body.data.reason).toBe('forbidden_level');
        }
        const unknown = await putRule('agOwner', { agency_role: MEMBER, client_role: `nope-${run}` });
        expect(unknown.status).toBe(400);
        expect((await putRule('agOwner', { agency_role: MEMBER, client_role: MEMBER, scope: 'everyone' })).status).toBe(400);
        expect(Number((await sql('SELECT COUNT(*) AS n FROM organization_agency_rules WHERE agency_id = ?', [orgs.A]))[0].n)).toBe(0);

        // What is allowed: the owner writes the rule of the owner role and of the admins; an admin writes the rule of the members
        const ownerRule = await putRule('agOwner', { agency_role: OWNER, client_role: ADMIN, scope: 'all' });
        expect(ownerRule.status).toBe(200);
        fits(ownerRule.body, '/organization/agency_rules', 'put');
        expect((await putRule('agOwner', { agency_role: ADMIN, client_role: ADMIN, scope: 'all' })).status).toBe(200);
        const memberRule = await putRule('agAdmin', { agency_role: MEMBER, client_role: MEMBER, scope: 'assigned' });
        expect(memberRule.status).toBe(200);
        expect(memberRule.body.data.map((rule: any) => rule.agency_role).sort()).toEqual([ADMIN, MEMBER, OWNER].sort());
        const rules = await api().get('/organization/agency_rules').set(as('agAdmin'));
        expect(rules.status).toBe(200);
        fits(rules.body, '/organization/agency_rules', 'get');
        // Nothing was copied: the workspace still has no members
        expect(Number((await sql('SELECT COUNT(*) AS n FROM organization_members WHERE organization_id = ?', [orgs.W1]))[0].n)).toBe(0);
    });

    it('entering a workspace is a switch of the active company, audited, and the person sees it as a client; a workspace has no children', async () => {
        const entered = await enter('agOwner', orgs.W1);
        expect(entered.status).toBe(200);
        expect(entered.body.data.organization_id).toBe(orgs.W1);
        expect(entered.body.data.organization_role).toBe(ADMIN);
        const context = await api().get('/me/context').set(as('agOwner'));
        expect(context.body.data.organization).toEqual(expect.objectContaining({ id: orgs.W1, role: ADMIN, kind: 'client' }));
        expect(context.body.data.agency_access).toEqual({ agency_id: orgs.A, agency_name: `Agencia A ${run}`, agency_role: OWNER });
        fits(context.body, '/me/context', 'get');
        // Still no membership row: the role was worked out
        expect(Number((await sql('SELECT COUNT(*) AS n FROM organization_members WHERE organization_id = ?', [orgs.W1]))[0].n)).toBe(0);
        const mine = await api().get('/me/organizations').set(as('agOwner'));
        expect(mine.body.data.map((item: any) => item.organization_id)).toEqual([orgs.A]);
        expect(mine.body.data[0].role_name).toEqual(expect.any(String));

        await new Promise(resolve => setTimeout(resolve, 300));
        const [audit] = await sql("SELECT actor_id, changes, is_security FROM audit_logs WHERE action = 'organization.client_entered' AND entity_id = ?", [orgs.W1]);
        expect(audit.actor_id).toBe(ids.agOwner);
        expect(JSON.parse(audit.changes)).toEqual(expect.objectContaining({ agency_id: orgs.A, agency_role: OWNER, role_code: ADMIN }));
        expect(Number(audit.is_security)).toBe(1);

        // A workspace cannot have children: the routes of the agency do not exist inside it
        for (const call of [
            api().post('/organization/clients').set(as('agOwner')).send({ name: 'Child' }),
            api().get('/organization/clients').set(as('agOwner')),
            api().get('/organization/clients/overview').set(as('agOwner')),
            api().get('/organization/agency_rules').set(as('agOwner')),
        ]) {
            const res = await call;
            expect(res.status).toBe(404);
            expect(res.body.data.reason).toBe('not_found');
        }
        expect(Number((await sql('SELECT COUNT(*) AS n FROM organizations WHERE parent_id = ?', [orgs.W1]))[0].n)).toBe(0);
        // And an agency is never a client: from the agency, another agency is not a child of it
        await go('agOwner', orgs.A);
        const agencyAsClient = await api().post(`/organization/clients/${orgs.B}/assignments`).set(as('agOwner')).send({ user_id: ids.agMember });
        expect(agencyAsClient.status).toBe(404);
        expect(Number((await sql('SELECT COUNT(*) AS n FROM organization_client_assignments WHERE client_id = ?', [orgs.B]))[0].n)).toBe(0);
    });

    it('an agency person that is not assigned cannot enter an assigned workspace; once assigned they do, and unassigning ends their token at once', async () => {
        expect((await api().get('/me/client_workspaces').set(as('agMember'))).body.data).toEqual([]);
        const refused = await enter('agMember', orgs.W1);
        expect(refused.status).toBe(403);
        expect(refused.body.data.reason).toBe('not_member');

        // The rules of assignment: not yourself, not a person of a higher level, only a member of the agency
        const assign = (who: string, userId: string) => api().post(`/organization/clients/${orgs.W1}/assignments`).set(as(who)).send({ user_id: userId });
        expect((await assign('agAdmin', ids.agAdmin)).status).toBe(403);
        expect((await assign('agAdmin', ids.agOwner)).status).toBe(403);
        expect((await assign('agAdmin', ids.stranger)).status).toBe(404);
        expect((await assign('agMember', ids.agMember2)).status).toBe(403);

        const assigned = await assign('agAdmin', ids.agMember);
        expect(assigned.status).toBe(200);
        expect(assigned.body.data.map((row: any) => row.user_id)).toEqual([ids.agMember]);
        fits(assigned.body, '/organization/clients/{id}/assignments', 'post');
        const workspaces = await api().get('/me/client_workspaces').set(as('agMember'));
        expect(workspaces.body.data).toEqual([expect.objectContaining({ id: orgs.W1, agency_id: orgs.A, agency_role: MEMBER, client_role: MEMBER })]);
        fits(workspaces.body, '/me/client_workspaces', 'get');

        const ok = await enter('agMember', orgs.W1);
        expect(ok.status).toBe(200);
        expect(ok.body.data.organization_role).toBe(MEMBER);
        expect((await api().get('/me/context').set(as('agMember'))).status).toBe(200);

        const removed = await api().delete(`/organization/clients/${orgs.W1}/assignments?user_id=${ids.agMember}`).set(as('agAdmin'));
        expect(removed.status).toBe(200);
        expect(removed.body.data).toEqual([]);
        // The token that came through the assignment stops at once, and entering again is refused
        expect((await api().get('/me/context').set(as('agMember'))).status).toBe(401);
        await relogin('agMember');
        expect((await enter('agMember', orgs.W1)).status).toBe(403);
        await go('agMember', orgs.A);
    });

    it('removing a person from the agency removes their access to the workspaces at once', async () => {
        expect((await api().post(`/organization/clients/${orgs.W1}/assignments`).set(as('agAdmin')).send({ user_id: ids.agMember2 })).status).toBe(200);
        expect((await enter('agMember2', orgs.W1)).status).toBe(200);
        expect((await api().get('/me/context').set(as('agMember2'))).status).toBe(200);

        const [membership] = await sql('SELECT id FROM organization_members WHERE organization_id = ? AND user_id = ?', [orgs.A, ids.agMember2]);
        expect((await api().delete(`/organization_member/delete?id=${membership.id}`).set(as('agOwner'))).status).toBe(200);
        expect((await api().get('/me/context').set(as('agMember2'))).status).toBe(401);
        // The assignment may still be there: without the membership of the agency it gives nothing
        await relogin('agMember2');
        const again = await enter('agMember2', orgs.W1);
        expect(again.status).toBe(403);
        expect(Number((await sql('SELECT COUNT(*) AS n FROM organization_members WHERE organization_id = ? AND user_id = ?', [orgs.W1, ids.agMember2]))[0].n)).toBe(0);
    });

    it('the people of a client see nothing of the agency on any route, and a client admin cannot remove or change an agency person', async () => {
        await directMember(orgs.W1, ids.cAdmin, ADMIN);
        const personRow = await directMember(orgs.W1, ids.cPerson, MEMBER);
        // A person of the agency invited someone, and added one of the client's people, from inside the workspace: who made those rows is
        // the agency's business, not the client's (the id and the name show as null to everybody inside the workspace)
        await go('agAdmin', orgs.W1);
        const byAgency = await api().post('/organization_invitation/add').set(as('agAdmin')).send({ email: `${run}-nobody@example.com`, send_email: false });
        expect(byAgency.status).toBe(200);
        await go('agAdmin', orgs.A);
        await sql('UPDATE organization_members SET added_by = ? WHERE id = ?', [ids.agAdmin, personRow]);
        // A person of the agency that also has a direct row in the workspace (it joined it before joining the agency)
        const hiddenRow = await directMember(orgs.W1, ids.agMember, MEMBER);
        await go('cAdmin', orgs.W1);
        const client = as('cAdmin');
        const agencyFacts = [orgs.A, `Agencia A ${run}`, 'Ejemplo agAdmin', 'Ejemplo agOwner', ids.agOwner, ids.agAdmin, ids.agMember, emailOf('agOwner'), emailOf('agAdmin'), emailOf('agMember')];
        const noAgencyIn = (body: unknown) => {
            const text = JSON.stringify(body);
            for (const fact of agencyFacts) expect(text).not.toContain(fact);
        };

        const context = await api().get('/me/context').set(client);
        expect(context.body.data.organization.kind).toBe('standard');
        expect(context.body.data.agency_access).toBeNull();
        noAgencyIn(context.body);

        const members = await api().get('/organization_member/get_all').set(client);
        expect(members.status).toBe(200);
        expect(members.body.data.map((row: any) => row.user_id).sort()).toEqual([ids.cAdmin, ids.cPerson].sort());
        noAgencyIn(members.body);
        expect((await api().get(`/organization_member/get?id=${hiddenRow}`).set(client)).status).toBe(404);
        // The invitations and the companies of the person
        const invitations = await api().get('/organization_invitation/get_all').set(client);
        expect(invitations.status).toBe(200);
        noAgencyIn(invitations.body);
        const listed = invitations.body.data.find((item: any) => item.email === `${run}-nobody@example.com`);
        expect(listed).toEqual(expect.objectContaining({ invited_by: null, invited_by_name: null }));
        expect((await api().get(`/organization_invitation/get?id=${listed.id}`).set(client)).body.data).toEqual(expect.objectContaining({ invited_by: null, invited_by_name: null }));
        expect(members.body.data.find((row: any) => row.user_id === ids.cPerson).added_by).toBeNull();
        noAgencyIn((await api().get('/me/organizations').set(client)).body);
        expect((await api().get('/me/client_workspaces').set(client)).body.data).toEqual([]);

        // None of the routes of the agency exist for them, and the audit is not theirs
        for (const call of [
            api().get('/organization/clients').set(client),
            api().get('/organization/clients/overview').set(client),
            api().get('/organization/agency_rules').set(client),
            api().get(`/organization/clients/${orgs.W1}/assignments`).set(client),
        ]) {
            const res = await call;
            expect(res.status).toBe(404);
            noAgencyIn(res.body);
        }
        // The page of the agency access is the owner's: an admin of the client is refused before anything is said
        const accessAsAdmin = await api().get('/organization/agency_access').set(client);
        expect(accessAsAdmin.status).toBe(403);
        noAgencyIn(accessAsAdmin.body);
        expect((await api().get('/audit').set(client)).status).toBe(403);

        // The client admin cannot change, suspend or remove the agency person, whose row it cannot even see
        expect((await api().put(`/organization_member/edit?id=${hiddenRow}`).set(client).send({ status: 'suspended' })).status).toBe(404);
        expect((await api().delete(`/organization_member/delete?id=${hiddenRow}`).set(client)).status).toBe(404);
        expect((await sql('SELECT status, role_code FROM organization_members WHERE id = ?', [hiddenRow]))[0]).toEqual({ status: 'active', role_code: MEMBER });
        // It cannot add the person either, and the answer does not say why
        expect((await api().post('/organization_member/add').set(client).send({ email: emailOf('agAdmin') })).status).toBe(404);
        // An invitation to an agency person is made like any other, but it cannot be accepted: they enter through the agency
        const invited = await api().post('/organization_invitation/add').set(client).send({ email: emailOf('agAdmin'), send_email: false });
        expect(invited.status).toBe(200);
        const accepted = await api().post('/organization_invitation/accept').set(as('agAdmin')).send({ token: invited.body.data.token });
        expect(accepted.status).toBe(409);
        expect(accepted.body.data.reason).toBe('agency_member');
        // The agency person still enters with the role the rule gives them: nothing the client did changed them
        const stillIn = await enter('agAdmin', orgs.W1);
        expect(stillIn.status).toBe(200);
        expect(stillIn.body.data.organization_role).toBe(ADMIN);
        await go('agAdmin', orgs.A);

        await sql('DELETE FROM organization_members WHERE id = ?', [hiddenRow]);
    });

    it('another agency cannot see or enter foreign workspaces, and the overview only counts its own children', async () => {
        await givePlan(orgs.B, ids.bOwner, PLAN_AG);
        const created = await createClient('bOwner', `Beta Foods ${run}`);
        expect(created.status).toBe(200);
        orgs.WB = orgs[`Beta Foods ${run}`];
        expect((await putRule('bOwner', { agency_role: OWNER, client_role: ADMIN, scope: 'all' })).status).toBe(200);
        expect((await enter('bOwner', orgs.WB)).status).toBe(200);

        // B does not enter what belongs to A, with all its rules on
        const foreign = await enter('bOwner', orgs.W1);
        expect(foreign.status).toBe(403);
        expect(foreign.body.data.reason).toBe('not_member');
        await go('bOwner', orgs.B);
        // ... nor list, assign or hand it over
        expect((await api().post(`/organization/clients/${orgs.W1}/assignments`).set(as('bOwner')).send({ user_id: ids.bOwner })).status).toBe(404);
        expect((await api().get(`/organization/clients/${orgs.W1}/assignments`).set(as('bOwner'))).status).toBe(404);
        const handOver = await api().post(`/organization/clients/${orgs.W1}/transfer`).set(as('bOwner')).send({ user_id: ids.cOwner, confirm: `Acme Bakery ${run}` });
        expect(handOver.status).toBe(404);
        expect((await api().get('/me/client_workspaces').set(as('bOwner'))).body.data.map((row: any) => row.id)).toEqual([orgs.WB]);
        expect((await api().get('/organization/clients').set(as('bOwner'))).body.data.map((row: any) => row.id)).toEqual([orgs.WB]);
        // A sees none of B
        expect((await api().get('/organization/clients').set(as('agOwner'))).body.data.map((row: any) => row.id)).toEqual([orgs.W1]);
        expect((await api().get('/organization/agency_rules').set(as('bOwner'))).body.data).toHaveLength(1);

        // The overview counts only the children of the agency that asks (two members were put in W1 by the test)
        const overviewA = await api().get('/organization/clients/overview').set(as('agOwner'));
        expect(overviewA.status).toBe(200);
        expect(overviewA.body.data.items.map((item: any) => item.id)).toEqual([orgs.W1]);
        expect(overviewA.body.data.totals).toEqual(expect.objectContaining({ clients: 1, members: 2 }));
        // Each plan of the totals says its name next to its code (the screens show the name)
        for (const item of overviewA.body.data.totals.by_plan) {
            expect(Object.keys(item).sort()).toEqual(['count', 'plan_code', 'plan_name']);
            if (item.plan_code !== null) expect(typeof item.plan_name).toBe('string');
        }
        fits(overviewA.body, '/organization/clients/overview', 'get');
        const overviewB = await api().get('/organization/clients/overview').set(as('bOwner'));
        expect(overviewB.body.data.items.map((item: any) => item.id)).toEqual([orgs.WB]);
        expect(overviewB.body.data.totals.clients).toBe(1);
        expect(overviewB.body.data.totals.members).toBe(0);
        // Read only: it has no other method, and a person without the permission does not read it
        expect((await api().post('/organization/clients/overview').set(as('agOwner')).send({})).status).toBe(404);
        expect((await api().get('/organization/clients/overview').set(as('agMember'))).status).toBe(403);
        const paged = await api().get('/organization/clients/overview?page=2&size=1').set(as('agOwner'));
        expect(paged.body.data.items).toEqual([]);
        expect(paged.body.data.totals.clients).toBe(1);
    });

    it('parent billing: the plan of the agency covers its workspaces up to client_workspaces, each one has its own limits, and the switch only applies to what comes next', async () => {
        shape(true, 'parent');
        expect((await createClient('agOwner', `Carpintería Sur ${run}`)).status).toBe(200);
        orgs.W2 = orgs[`Carpintería Sur ${run}`];
        expect((await createClient('agOwner', `Dental Norte ${run}`)).status).toBe(200);
        orgs.W3 = orgs[`Dental Norte ${run}`];
        expect((await sql('SELECT billing_mode FROM organizations WHERE id IN (?) AND billing_mode = ?', [[orgs.W2, orgs.W3], 'parent'])).length).toBe(2);
        expect(Number((await sql('SELECT COUNT(*) AS n FROM organizations WHERE parent_id = ? AND transferred_at IS NULL', [orgs.A]))[0].n)).toBe(3);

        // Coverage: inside the workspace the agency pays for, GET /me/subscription says so and shows nothing of the payment
        await go('agOwner', orgs.W2);
        const covered = await api().get('/me/subscription').set(as('agOwner'));
        expect(covered.status).toBe(200);
        // The plan of the agency was given by the platform (givePlan): complimentary since 2.1p.2, and the workspace says so
        expect(covered.body.data).toEqual({ plan: expect.objectContaining({ code: PLAN_AG }), subscription: null, trial_available: false, owner_credit: [], complimentary: true, covered_by_agency: true,
                                              agency_name: `Agencia A ${run}`, seats: { per_seat: false, quantity: null, limit: 7, used: 0, available: 7 } });
        fits(covered.body, '/me/subscription', 'get');
        const buy = await api().post('/me/subscription').set(as('agOwner')).send({ plan_code: PLAN_AG });
        expect(buy.status).toBe(409);
        expect(buy.body.data.reason).toBe('covered_by_agency');
        // The workspace made with "each" pays for itself
        await go('agOwner', orgs.W1);
        const own = await api().get('/me/subscription').set(as('agOwner'));
        expect(own.body.data.covered_by_agency).toBeUndefined();
        expect(own.body.data.plan?.code).not.toBe(PLAN_AG);

        // Changing the switch only applies to what comes next
        shape(true, 'each');
        await go('agOwner', orgs.W2);
        expect((await api().get('/me/subscription').set(as('agOwner'))).body.data.covered_by_agency).toBe(true);
        await go('agOwner', orgs.A);
        const afterSwitch = await createClient('agOwner', `Ferretería Este ${run}`);
        expect(afterSwitch.status).toBe(200);
        orgs.W4 = orgs[`Ferretería Este ${run}`];
        expect((await sql('SELECT billing_mode FROM organizations WHERE id = ?', [orgs.W4]))[0].billing_mode).toBe('each');
        // The plan limit applies with "each" billing too (one more tenant is one more tenant, whoever pays): the four are the plan
        const full = await api().post('/organization/clients').set(as('agOwner')).send({ name: `Extra ${run}` });
        expect(full.status).toBe(402);
        expect(full.body.data).toEqual(expect.objectContaining({ reason: 'client_workspaces_limit', limit: 4, used: 4, plan: PLAN_AG, upgrade_available: false }));
        shape(true, 'parent');
        await go('agOwner', orgs.W4);
        const eachOwn = await api().get('/me/subscription').set(as('agOwner'));
        expect(eachOwn.body.data.covered_by_agency).toBeUndefined();
        // A workspace its agency still owns has no free trial of its own, paying for itself or not (the agency may give a coupon)
        expect(eachOwn.body.data.trial_available).toBe(false);

        // Each workspace has its own limits: the overview shows them per workspace, with the plan of the agency only where it pays
        await go('agOwner', orgs.A);
        const overview = await api().get('/organization/clients/overview').set(as('agOwner'));
        const byId = new Map<string, any>(overview.body.data.items.map((item: any) => [item.id, item]));
        expect(byId.get(orgs.W2)).toEqual(expect.objectContaining({ covered_by_agency: true, plan: { code: PLAN_AG, name: `Agency ${run}` }, subscription_status: null, members: { used: 0, limit: 7 } }));
        expect(byId.get(orgs.W4).covered_by_agency).toBe(false);
        expect(byId.get(orgs.W4).plan.code).not.toBe(PLAN_AG);
        expect(overview.body.data.totals.clients).toBe(4);
        expect(overview.body.data.totals.by_plan.find((item: any) => item.plan_code === PLAN_AG).count).toBe(2);

        // 2.1w: the numbers of the platform list say the same: the plan and the seats of who pays, and no subscription of its own
        const numbers = await organizationNumbers([orgs.A, orgs.W2, orgs.W4]);
        expect(numbers.get(orgs.W2)).toEqual(expect.objectContaining({ covered_by_agency: true, plan_code: PLAN_AG, plan_name: `Agency ${run}`, subscription_status: null,
            seats: numbers.get(orgs.A)!.seats }));
        expect(numbers.get(orgs.W4)).toEqual(expect.objectContaining({ covered_by_agency: false, plan_code: byId.get(orgs.W4).plan.code, subscription_status: null }));
        expect(numbers.get(orgs.A)).toEqual(expect.objectContaining({ covered_by_agency: false, plan_code: PLAN_AG, subscription_status: 'active' }));

        // A closed agency covers nothing: its workspaces pay for themselves from that moment (the state is read, never copied)
        expect(await coveringAgencyOf(orgs.W2)).toBe(orgs.A);
        const [{ status: agencyStatus }] = await sql('SELECT status FROM organizations WHERE id = ?', [orgs.A]);
        await sql("UPDATE organizations SET status = 'closed' WHERE id = ?", [orgs.A]);
        try {
            expect(await coveringAgencyOf(orgs.W2)).toBeNull();
            expect(await coveringAgenciesOf([orgs.W2, orgs.W4])).toEqual(new Map());
            expect((await organizationNumbers([orgs.W2])).get(orgs.W2)).toEqual(expect.objectContaining({ covered_by_agency: false, subscription_status: null }));
        } finally {
            await sql('UPDATE organizations SET status = ? WHERE id = ?', [agencyStatus, orgs.A]);
        }
        expect(await coveringAgencyOf(orgs.W2)).toBe(orgs.A);
    });

    async function publicBySlugData(organizationId: string) {
        const res = await publicBySlug(organizationId);
        expect(res.status).toBe(200);
        return res.body.data;
    }

    it('white label: the brand of the agency covers its workspaces, read at the moment and never copied; the own logo of a workspace wins; the logo file keeps serving', async () => {
        brandMode('white_label');
        await go('agOwner', orgs.A);
        const headers = as('agOwner');
        expect((await api().put('/organization/branding').set(headers).send({ display_name: 'Agencia Brand', accent_color: '#0369a1', hide_powered_by: true })).status).toBe(200);
        const first = await uploadWhole(headers, png(128, 128, 2), 'agency-1.png');
        const set = await api().post('/organization/branding/logo').set(headers).send({ upload_id: first });
        expect(set.status).toBe(200);
        const firstUrl: string = set.body.data.logo.url;

        expect(await publicBySlugData(orgs.W2)).toEqual({ display_name: 'Agencia Brand', logo_url: firstUrl, accent_color: '#0369a1', hide_powered_by: true });
        // The workspace never gets the logo key of the agency
        const own = await sql('SELECT logo_storage_key, display_name FROM organizations WHERE id IN (?)', [[orgs.W1, orgs.W2, orgs.W3]]);
        expect(own.every((row: any) => row.logo_storage_key === null && row.display_name === null)).toBe(true);
        const file = await api().get(firstUrl);
        expect(file.status).toBe(200);
        expect(file.headers['content-type']).toBe('image/png');

        // A new logo of the agency: the old file goes (404) and the workspaces point to the new one without anyone writing to them
        const second = await uploadWhole(headers, png(128, 128, 3), 'agency-2.png');
        const replaced = await api().post('/organization/branding/logo').set(headers).send({ upload_id: second });
        const secondUrl: string = replaced.body.data.logo.url;
        expect(secondUrl).not.toBe(firstUrl);
        expect((await api().get(firstUrl)).status).toBe(404);
        expect((await api().get(secondUrl)).status).toBe(200);
        expect((await publicBySlugData(orgs.W2)).logo_url).toBe(secondUrl);
        expect((await sql('SELECT logo_storage_key FROM organizations WHERE id = ?', [orgs.W2]))[0].logo_storage_key).toBeNull();
        // A person of the client sees the brand of the agency in their context
        await directMember(orgs.W2, ids.stranger, OWNER);
        await go('stranger', orgs.W2);
        const context = await api().get('/me/context').set(as('stranger'));
        expect(context.body.data.branding).toEqual({ display_name: 'Agencia Brand', logo_url: secondUrl, accent_color: '#0369a1', hide_powered_by: true });

        // The invitation names the company the person will enter, and the agency as the place: the sender keeps the name of the brand
        const sent: any[] = [];
        const mail = jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async (options: any) => { sent.push(options); return true; });
        const invited = await api().post('/organization_invitation/add').set(as('stranger')).send({ email: `${run}-guest@example.com`, send_email: true });
        expect(invited.status).toBe(200);
        expect(sent[0].fromName).toBe('Agencia Brand');
        expect(sent[0].subject).toContain(`Carpintería Sur ${run}`);
        expect(sent[0].subject).not.toContain('Agencia Brand');
        expect(sent[0].message).toContain(`Carpintería Sur ${run}`);
        expect(sent[0].message).toContain('Agencia Brand');
        mail.mockImplementation(async () => true);
        await sql('DELETE FROM organization_invitations WHERE organization_id = ? AND email = ?', [orgs.W2, `${run}-guest@example.com`]);

        // The workspace has a logo of its own: it wins, and the agency logo still serves
        const clientLogo = await uploadWhole(as('stranger'), png(96, 96, 4), 'client.png');
        const ownSet = await api().post('/organization/branding/logo').set(as('stranger')).send({ upload_id: clientLogo });
        expect(ownSet.status).toBe(200);
        const ownUrl: string = ownSet.body.data.logo.url;
        expect(await publicBySlugData(orgs.W2)).toEqual({ display_name: 'Agencia Brand', logo_url: ownUrl, accent_color: '#0369a1', hide_powered_by: true });
        expect((await api().get(secondUrl)).status).toBe(200);
        expect((await api().delete('/organization/branding/logo').set(as('stranger'))).status).toBe(200);
        expect((await publicBySlugData(orgs.W2)).logo_url).toBe(secondUrl);
        await sql('DELETE FROM organization_members WHERE organization_id = ? AND user_id = ?', [orgs.W2, ids.stranger]);
        brandMode('off');
        await go('agOwner', orgs.A);
    });

    it('transfer, the agency stays: a person of the client owns the workspace, the agency has no access until the client decides, and then it gets the lower role', async () => {
        shape(true, 'parent');
        brandMode('white_label');
        const name = `Carpintería Sur ${run}`;
        const url = `/organization/clients/${orgs.W2}/transfer`;
        expect((await api().post(url).set(as('agAdmin')).send({ user_id: ids.cOwner, confirm: name })).status).toBe(403);
        expect((await api().post(url).set(as('agOwner')).send({ user_id: ids.cOwner, confirm: 'carpintería sur' })).status).toBe(400);
        expect((await api().post(url).set(as('agOwner')).send({ user_id: ids.agMember, confirm: name })).status).toBe(400);
        // The new owner is a member of the workspace already: an account that is not, and an id that does not exist, get the same refusal
        const notMember = await api().post(url).set(as('agOwner')).send({ user_id: ids.cOwner, confirm: name });
        expect(notMember.status).toBe(400);
        expect(notMember.body.data.errors).toEqual([{ field: 'user_id', code: 'invalid', params: { reason: 'not_a_member' } }]);
        const unknownId = await api().post(url).set(as('agOwner')).send({ user_id: '00000000-0000-4000-8000-000000000000', confirm: name });
        expect({ status: unknownId.status, errors: unknownId.body.data.errors }).toEqual({ status: 400, errors: notMember.body.data.errors });
        expect((await sql('SELECT transferred_at FROM organizations WHERE id = ?', [orgs.W2]))[0].transferred_at).toBeNull();

        // A person of the agency is inside the workspace when it is handed over; from inside, it invites the person of the client, who accepts
        expect((await enter('agAdmin', orgs.W2)).status).toBe(200);
        await inviteAndAccept('agAdmin', 'cOwner');
        // The workspace has the card of the person of the agency who works in it (not of its owner): it goes with the agency
        const card = await api().post('/me/payment_methods').set(as('agAdmin')).set('Idempotency-Key', `${run}-card`).send({ provider: 'fake' });
        expect((await api().post(`/me/payment_methods/${card.body.data.id}/confirm`).set(as('agAdmin')).send({ return: { token: 'fake_tok_success' } })).status).toBe(200);
        const done = await api().post(url).set(as('agOwner')).send({ user_id: ids.cOwner, confirm: name });
        expect(done.status).toBe(200);
        expect(await sql('SELECT user_id, role, removed_at FROM payment_methods WHERE owner_id = ?', [orgs.W2])).toEqual([{ user_id: ids.agAdmin, role: null, removed_at: expect.anything() }]);
        expect(done.body.data.transferred).toBe(true);
        fits(done.body, '/organization/clients/{id}/transfer', 'post');
        expect((await sql('SELECT role_code, status FROM organization_members WHERE organization_id = ? AND user_id = ?', [orgs.W2, ids.cOwner]))[0]).toEqual({ role_code: OWNER, status: 'active' });
        expect((await api().post(url).set(as('agOwner')).send({ user_id: ids.cOwner, confirm: name })).status).toBe(409);
        // The agency lost the access at once: the token inside stops and nobody enters
        expect((await api().get('/me/context').set(as('agAdmin'))).status).toBe(401);
        await relogin('agAdmin');
        expect((await enter('agAdmin', orgs.W2)).status).toBe(403);
        expect((await enter('agOwner', orgs.W2)).status).toBe(403);
        expect((await api().get('/me/client_workspaces').set(as('agOwner'))).body.data.map((item: any) => item.id)).not.toContain(orgs.W2);
        await go('agAdmin', orgs.A);
        // It still lists the workspace (it created it) as handed over
        const list = await api().get('/organization/clients').set(as('agOwner'));
        expect(list.body.data.find((item: any) => item.id === orgs.W2)).toEqual(expect.objectContaining({ transferred: true, collaborator_role: null }));

        // From now on it pays for itself, does not count against the plan limit and does not inherit the brand
        await go('cOwner', orgs.W2);
        const subscription = await api().get('/me/subscription').set(as('cOwner'));
        expect(subscription.body.data.covered_by_agency).toBeUndefined();
        expect(subscription.body.data.plan?.code).not.toBe(PLAN_AG);
        expect((await api().get('/me/context').set(as('cOwner'))).body.data.branding).toBeNull();
        expect((await createClient('agOwner', `Gimnasio Oeste ${run}`)).status).toBe(200);
        orgs.W5 = orgs[`Gimnasio Oeste ${run}`];

        // The client decides: what the agency may do is its to give or to take
        const access = await api().get('/organization/agency_access').set(as('cOwner'));
        expect(access.status).toBe(200);
        expect(access.body.data).toEqual(expect.objectContaining({ agency_name: `Agencia A ${run}`, state: 'pending', collaborator_role: null }));
        fits(access.body, '/organization/agency_access', 'get');
        expect((await api().put('/organization/agency_access').set(as('cOwner')).send({ role_code: OWNER })).status).toBe(403);
        const stays = await api().put('/organization/agency_access').set(as('cOwner')).send({ role_code: MEMBER });
        expect(stays.status).toBe(200);
        expect(stays.body.data).toEqual(expect.objectContaining({ state: 'collaborator', collaborator_role: MEMBER }));
        fits(stays.body, '/organization/agency_access', 'put');
        // The rule of the agency gives admin; the client left member: the lower one applies
        const back = await enter('agOwner', orgs.W2);
        expect(back.status).toBe(200);
        expect(back.body.data.organization_role).toBe(MEMBER);
        // The agency cannot decide for the client
        expect((await api().put('/organization/agency_access').set(as('agOwner')).send({ role_code: ADMIN })).status).toBe(403);
        expect((await api().get('/organization/agency_access').set(as('agOwner'))).status).toBe(403);
        // The agency person is not a member of the workspace and does not show in its lists
        const members = await api().get('/organization_member/get_all').set(as('cOwner'));
        expect(members.body.data.map((row: any) => row.user_id)).toEqual([ids.cOwner]);
        brandMode('off');
        await go('agOwner', orgs.A);
    });

    it('transfer, the agency leaves: the workspace is independent for good and nothing of it is deleted', async () => {
        shape(true, 'parent');
        const url = `/organization/clients/${orgs.W1}/transfer`;
        expect((await enter('agAdmin', orgs.W1)).status).toBe(200);
        await inviteAndAccept('agAdmin', 'cOwner2');
        // The new owner is named by email (the capital letters of the address do not matter)
        const done = await api().post(url).set(as('agOwner')).send({ email: emailOf('cOwner2').toUpperCase(), confirm: `Acme Bakery ${run}` });
        expect(done.status).toBe(200);
        expect((await api().get('/me/context').set(as('agAdmin'))).status).toBe(401);
        await relogin('agAdmin', orgs.A);
        await go('cOwner2', orgs.W1);
        // Its own people are still there
        const members = await api().get('/organization_member/get_all').set(as('cOwner2'));
        expect(members.body.data.map((row: any) => row.user_id).sort()).toEqual([ids.cAdmin, ids.cPerson, ids.cOwner2].sort());

        const left = await api().delete('/organization/agency_access').set(as('cOwner2'));
        expect(left.status).toBe(200);
        expect(left.body.data).toEqual({ left: true });
        fits(left.body, '/organization/agency_access', 'delete');
        expect((await sql('SELECT parent_id, transferred_at, collaborator_role FROM organizations WHERE id = ?', [orgs.W1]))[0]).toEqual({ parent_id: null, transferred_at: null, collaborator_role: null });
        expect((await sql('SELECT status FROM organizations WHERE id = ?', [orgs.W1]))[0].status).toBe('active');
        // The agency cannot enter or list it, and the workspace has nothing left of the agency
        expect((await enter('agOwner', orgs.W1)).status).toBe(403);
        expect((await api().get('/organization/clients').set(as('agOwner'))).body.data.map((item: any) => item.id)).not.toContain(orgs.W1);
        expect((await api().get('/organization/agency_access').set(as('cOwner2'))).status).toBe(404);
        expect((await api().get('/me/context').set(as('cOwner2'))).body.data.agency_access).toBeNull();
    });

    it('after a transfer every direct row is a decision of the client, and the agency people keep their own roles in their own company', async () => {
        // While the agency owns a workspace the roles of the workspace never reach its people (adding one is 404: the test of the people of a client).
        // After the transfer cOwner owns W2: adding an agency person as a member is their decision, the row is visible and it is the role they get
        const direct = await api().post('/organization_member/add').set(as('cOwner')).send({ user_id: ids.agAdmin, role_code: MEMBER });
        expect({ status: direct.status, role: direct.body.data?.role_code }).toEqual({ status: 200, role: MEMBER });
        expect((await api().get('/organization_member/get_all').set(as('cOwner'))).body.data.map((row: any) => row.user_id)).toContain(ids.agAdmin);
        const entered = await enter('agAdmin', orgs.W2);
        expect({ status: entered.status, role: entered.body.data.organization_role }).toEqual({ status: 200, role: MEMBER });
        await go('agAdmin', orgs.A);
        // The client can take it back
        expect((await api().delete(`/organization_member/delete?id=${direct.body.data.id}`).set(as('cOwner'))).status).toBe(200);
        expect(Number((await sql("SELECT COUNT(*) AS n FROM organization_members WHERE organization_id = ? AND user_id IN (?) AND status <> 'removed'", [orgs.W2, [ids.agOwner, ids.agAdmin, ids.agMember]]))[0].n)).toBe(0);
        // And the agency person keeps their role in their own company
        const own = await api().get('/organization_member/get_all').set(as('agOwner'));
        expect(own.body.data.map((row: any) => row.user_id)).toEqual(expect.arrayContaining([ids.agOwner, ids.agAdmin, ids.agMember]));
    });

    it('a person of the agency with a hidden direct row enters only through the rules, before and after the transfer, and the transfer removes that row', async () => {
        shape(true, 'parent');
        await directMember(orgs.W5, ids.agMember, ADMIN);
        const hiddenAdmin = await directMember(orgs.W5, ids.agAdmin, ADMIN);
        // The rule lets the members of the agency into the workspaces they are assigned to: the hidden direct admin row gives nothing
        const refused = await enter('agMember', orgs.W5);
        expect(refused.status).toBe(403);
        await go('agOwner', orgs.W5);
        await inviteAndAccept('agOwner', 'cOwner2');
        await go('agOwner', orgs.A);
        const name = `Gimnasio Oeste ${run}`;
        expect((await api().post(`/organization/clients/${orgs.W5}/transfer`).set(as('agOwner')).send({ user_id: ids.cOwner2, confirm: name })).status).toBe(200);
        expect((await sql('SELECT status FROM organization_members WHERE organization_id = ? AND user_id IN (?)', [orgs.W5, [ids.agMember, ids.agAdmin]])).map((row: any) => row.status)).toEqual(['removed', 'removed']);
        expect(hiddenAdmin).toBeGreaterThan(0);
        // The client keeps the agency as members: the admin of the agency enters as a member, never with the admin row it had
        await go('cOwner2', orgs.W5);
        expect((await api().put('/organization/agency_access').set(as('cOwner2')).send({ role_code: MEMBER })).status).toBe(200);
        const back = await enter('agAdmin', orgs.W5);
        expect(back.status).toBe(200);
        expect(back.body.data.organization_role).toBe(MEMBER);
        // The client's people do not see them in the list either way
        expect((await api().get('/organization_member/get_all').set(as('cOwner2'))).body.data.map((row: any) => row.user_id)).toEqual([ids.cOwner2]);
        await go('agAdmin', orgs.A);
    });

    it('after the transfer the owner of the client may join the agency and be suspended there: their own row stays theirs, and they can still send the agency away', async () => {
        shape(true, 'parent');
        // cOwner2 owns W5 (the agency stays as a collaborator). The agency invites them to the agency and, once they accept, suspends them there
        await go('agOwner', orgs.A);
        const invited = await api().post('/organization_invitation/add').set(as('agOwner')).send({ email: emailOf('cOwner2'), role_code: MEMBER, send_email: false });
        expect(invited.status).toBe(200);
        expect((await api().post('/organization_invitation/accept').set(as('cOwner2')).send({ token: invited.body.data.token })).status).toBe(200);
        const [row] = await sql('SELECT id FROM organization_members WHERE organization_id = ? AND user_id = ?', [orgs.A, ids.cOwner2]);
        expect((await api().put(`/organization_member/edit?id=${row.id}`).set(as('agOwner')).send({ status: 'suspended' })).status).toBe(200);
        // Their row in the workspace is the client's decision: it is not hidden, and they enter as the owner they are
        await relogin('cOwner2');
        const entered = await go('cOwner2', orgs.W5);
        expect(entered.body.data.organization_role).toBe(OWNER);
        expect((await sql('SELECT role_code, status FROM organization_members WHERE organization_id = ? AND user_id = ?', [orgs.W5, ids.cOwner2]))[0]).toEqual({ role_code: OWNER, status: 'active' });
        // Their people still see them in the list of members
        expect((await api().post('/organization_member/add').set(as('cOwner2')).send({ user_id: ids.cPerson, role_code: ADMIN })).status).toBe(200);
        await relogin('cPerson', orgs.W5);
        const members = await api().get('/organization_member/get_all').set(as('cPerson'));
        expect(members.body.data.map((item: any) => item.user_id).sort()).toEqual([ids.cOwner2, ids.cPerson].sort());
        // ... and they can send the agency away
        await go('cOwner2', orgs.W5);
        const left = await api().delete('/organization/agency_access').set(as('cOwner2'));
        expect(left.status).toBe(200);
        expect((await sql('SELECT parent_id FROM organizations WHERE id = ?', [orgs.W5]))[0].parent_id).toBeNull();
    });

    it('a login never enters a client workspace through a hidden row: the person of the agency starts in their own company', async () => {
        shape(true, 'parent');
        // agMember has a direct admin row in W4 (hidden from its people) and it is the company they used last
        const hidden = await directMember(orgs.W4, ids.agMember, ADMIN);
        await sql('UPDATE organization_members SET last_used_at = ? WHERE id = ?', [new Date(Date.now() + 60000), hidden]);
        try {
            await relogin('agMember');
            expect(claimsOf(tokens.agMember)).toEqual(expect.objectContaining({ org: orgs.A, org_role: MEMBER }));
            expect((await sql('SELECT via_agency_id FROM user_sessions WHERE id = ?', [claimsOf(tokens.agMember).sid]))[0].via_agency_id).toBeNull();
        } finally {
            await sql('DELETE FROM organization_members WHERE id = ?', [hidden]);
        }
    });

    it('a session that began directly is marked as coming through the agency when the person joins it, so removing the access ends it', async () => {
        shape(true, 'parent');
        await directMember(orgs.W3, ids.stranger, MEMBER);
        const entered = await go('stranger', orgs.W3);
        const sessionId = claimsOf(entered.body.data.access_token).sid;
        const viaOf = async () => (await sql('SELECT via_agency_id FROM user_sessions WHERE id = ?', [sessionId]))[0].via_agency_id;
        expect(await viaOf()).toBeNull();
        // The agency adds them and assigns them to the workspace: the direct row is theirs no more, they enter through the rule
        await go('agOwner', orgs.A);
        expect((await api().post('/organization_member/add').set(as('agOwner')).send({ user_id: ids.stranger, role_code: MEMBER })).status).toBe(200);
        expect((await api().post(`/organization/clients/${orgs.W3}/assignments`).set(as('agOwner')).send({ user_id: ids.stranger })).status).toBe(200);
        try {
            const refreshed = await api().post('/auth/refresh_token').set('x-api-key', apiKey).send({ refresh_token: entered.body.data.refresh_token });
            expect(refreshed.status).toBe(200);
            expect(claimsOf(refreshed.body.data.access_token)).toEqual(expect.objectContaining({ org: orgs.W3, org_role: MEMBER }));
            expect(await viaOf()).toBe(orgs.A);
            expect((await api().get('/me/context').set({ authorization: `Bearer ${refreshed.body.data.access_token}`, 'x-api-key': apiKey })).status).toBe(200);
            // The assignment goes away: the session that now comes through the agency ends
            expect((await api().delete(`/organization/clients/${orgs.W3}/assignments?user_id=${ids.stranger}`).set(as('agOwner'))).status).toBe(200);
            expect((await api().get('/me/context').set({ authorization: `Bearer ${refreshed.body.data.access_token}`, 'x-api-key': apiKey })).status).toBe(401);
        } finally {
            await sql('DELETE FROM organization_members WHERE user_id = ? AND organization_id IN (?)', [ids.stranger, [orgs.A, orgs.W3]]);
        }
    });

    it('the new owner of a transfer is an active member of the workspace, with the same refusal for a stranger and for an unknown email, and under the limit of companies', async () => {
        shape(true, 'parent');
        const url = `/organization/clients/${orgs.W4}/transfer`;
        const send = (body: object) => api().post(url).set(as('agOwner')).send({ confirm: `Ferretería Este ${run}`, ...body });
        const refusal = (field: string, reason: string) => [{ field, code: 'invalid', params: { reason } }];
        // The agency enters W4 and invites two people of the client, who accept
        await go('agOwner', orgs.W4);
        await inviteAndAccept('agOwner', 'cOwner');
        await inviteAndAccept('agOwner', 'cAdmin');
        await go('agOwner', orgs.A);

        // The list the screen offers has exactly the people the transfer takes: members of the client, nobody of the agency
        const people = `/organization/clients/${orgs.W4}/possible_owners`;
        const offered = await api().get(people).set(as('agOwner'));
        expect(offered.status).toBe(200);
        expect(offered.body.data.map((person: any) => person.user_id).sort()).toEqual([ids.cOwner, ids.cAdmin].sort());
        fits(offered.body, '/organization/clients/{id}/possible_owners', 'get');
        // Only who may hand it over sees it, and never the people of the client of another agency
        expect((await api().get(people).set(as('agAdmin'))).status).toBe(403);
        expect((await api().get(people).set(as('bOwner'))).status).toBe(404);

        // An account that is not a member and an email without an account get the very same answer
        const stranger = await send({ email: emailOf('cPerson') });
        const unknown = await send({ email: `${run}-nobody-at-all@example.com` });
        expect({ status: stranger.status, errors: stranger.body.data.errors }).toEqual({ status: 400, errors: refusal('email', 'not_a_member') });
        expect({ status: unknown.status, errors: unknown.body.data.errors }).toEqual({ status: 400, errors: refusal('email', 'not_a_member') });
        expect(unknown.body.data).toEqual(stranger.body.data);
        const byId = await send({ user_id: ids.cPerson });
        expect({ status: byId.status, errors: byId.body.data.errors }).toEqual({ status: 400, errors: refusal('user_id', 'not_a_member') });
        // A person of the agency is refused with its own reason
        const team = await send({ email: emailOf('agMember') });
        expect({ status: team.status, errors: team.body.data.errors }).toEqual({ status: 400, errors: refusal('email', 'agency_member') });
        // Neither user_id nor email
        expect((await send({})).status).toBe(400);
        expect((await sql('SELECT transferred_at FROM organizations WHERE id = ?', [orgs.W4]))[0].transferred_at).toBeNull();

        // cOwner owns W2 already: with the limit at one they cannot own another, and nothing of the workspace changes
        const before = config.TENANCY.MAX_OWNED_ORGANIZATIONS;
        config.TENANCY.MAX_OWNED_ORGANIZATIONS = 1;
        try {
            const full = await send({ email: emailOf('cOwner') });
            expect(full.status).toBe(409);
            expect(full.body.data).toEqual({ reason: 'organization_limit' });
            expect((await sql('SELECT transferred_at FROM organizations WHERE id = ?', [orgs.W4]))[0].transferred_at).toBeNull();
            expect((await sql('SELECT role_code FROM organization_members WHERE organization_id = ? AND user_id = ?', [orgs.W4, ids.cOwner]))[0].role_code).not.toBe(OWNER);
            // cAdmin owns none: the same limit lets them in. Their own membership becomes the owner's (no row is made)
            const done = await send({ email: emailOf('cAdmin') });
            expect({ status: done.status, transferred: done.body.data?.transferred }).toEqual({ status: 200, transferred: true });
            fits(done.body, '/organization/clients/{id}/transfer', 'post');
        } finally {
            config.TENANCY.MAX_OWNED_ORGANIZATIONS = before;
        }
        const rows = await sql('SELECT role_code, status FROM organization_members WHERE organization_id = ? AND user_id = ?', [orgs.W4, ids.cAdmin]);
        expect(rows).toEqual([{ role_code: OWNER, status: 'active' }]);
    });

    it('an access that ended is not kept by a token: the refresh resolves it again, and the sessions of the agency end also with the switch off', async () => {
        shape(true, 'parent');
        await go('agOwner', orgs.A);
        expect((await api().post('/organization_member/add').set(as('agOwner')).send({ user_id: ids.agTemp, role_code: ADMIN })).status).toBe(200);
        await relogin('agTemp', orgs.A);
        const entered = await enter('agTemp', orgs.W3);
        expect(entered.status).toBe(200);
        const roleOf = (token: string) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).org_role;
        expect(roleOf(entered.body.data.access_token)).toBe(ADMIN);
        const refresh = (token: string) => api().post('/auth/refresh_token').set('x-api-key', apiKey).send({ refresh_token: token });

        // The rule of the agency changes without anybody ending the session: the refreshed token has the role of now
        await sql("UPDATE organization_agency_rules SET client_role_code = ? WHERE agency_id = ? AND agency_role_code = ?", [MEMBER, orgs.A, ADMIN]);
        const changed = await refresh(entered.body.data.refresh_token);
        expect(changed.status).toBe(200);
        expect(roleOf(changed.body.data.access_token)).toBe(MEMBER);
        // The rule goes away: no new token
        await sql("UPDATE organization_agency_rules SET is_deleted = 1 WHERE agency_id = ? AND agency_role_code = ?", [orgs.A, ADMIN]);
        const gone = await refresh(changed.body.data.refresh_token ?? entered.body.data.refresh_token);
        expect(gone.status).toBe(401);
        await sql("UPDATE organization_agency_rules SET is_deleted = 0, client_role_code = ? WHERE agency_id = ? AND agency_role_code = ?", [ADMIN, orgs.A, ADMIN]);

        // Removing the person from the agency with the switch OFF still ends the sessions that came through it
        await relogin('agTemp', orgs.A);
        expect((await enter('agTemp', orgs.W3)).status).toBe(200);
        expect((await api().get('/me/context').set(as('agTemp'))).status).toBe(200);
        shape(false);
        const [membership] = await sql('SELECT id FROM organization_members WHERE organization_id = ? AND user_id = ?', [orgs.A, ids.agTemp]);
        expect((await api().delete(`/organization_member/delete?id=${membership.id}`).set(as('agOwner'))).status).toBe(200);
        expect((await api().get('/me/context').set(as('agTemp'))).status).toBe(401);
        shape(true, 'parent');
    });

    it('without the billing module the number of client workspaces is capped by TENANCY.MAX_CLIENT_WORKSPACES', async () => {
        shape(true, 'parent');
        await go('agOwner', orgs.A);
        const original = moduleRegistry.isActive.bind(moduleRegistry);
        const spy = jest.spyOn(moduleRegistry, 'isActive').mockImplementation((name: string) => name === 'billing' ? false : original(name));
        const before = config.TENANCY.MAX_CLIENT_WORKSPACES;
        config.TENANCY.MAX_CLIENT_WORKSPACES = 1;
        try {
            const refused = await api().post('/organization/clients').set(as('agOwner')).send({ name: `Capped ${run}` });
            expect(refused.status).toBe(402);
            expect(refused.body.data).toEqual(expect.objectContaining({ reason: 'client_workspaces_limit', limit: 1, plan: null }));
        } finally {
            config.TENANCY.MAX_CLIENT_WORKSPACES = before;
            spy.mockRestore();
        }
    });

    it('removing a rule takes the access of the people it covered away at once', async () => {
        shape(true, 'parent');
        expect((await enter('agAdmin', orgs.W3)).status).toBe(200);
        expect((await api().get('/me/context').set(as('agAdmin'))).status).toBe(200);
        const removed = await api().delete(`/organization/agency_rules?agency_role=${ADMIN}`).set(as('agOwner'));
        expect(removed.status).toBe(200);
        expect(removed.body.data.map((rule: any) => rule.agency_role).sort()).toEqual([MEMBER, OWNER].sort());
        expect((await api().get('/me/context').set(as('agAdmin'))).status).toBe(401);
        await relogin('agAdmin');
        expect((await enter('agAdmin', orgs.W3)).status).toBe(403);
        expect((await api().delete(`/organization/agency_rules?agency_role=${ADMIN}`).set(as('agOwner'))).status).toBe(404);
    });

    it('a person who leaves the agency loses the clients they were assigned to: coming back does not open them again', async () => {
        shape(true, 'parent');
        const assignments = `/organization/clients/${orgs.W3}/assignments`;
        const assigned = await api().post(assignments).set(as('agOwner')).send({ user_id: ids.agMember });
        expect(assigned.body.data.map((person: any) => person.user_id)).toContain(ids.agMember);
        await relogin('agMember');
        expect((await enter('agMember', orgs.W3)).status).toBe(200);

        const [row] = await sql('SELECT id FROM organization_members WHERE organization_id = ? AND user_id = ?', [orgs.A, ids.agMember]);
        expect((await api().delete(`/organization_member/delete?id=${row.id}`).set(as('agOwner'))).status).toBe(200);
        expect((await api().get(assignments).set(as('agOwner'))).body.data.map((person: any) => person.user_id)).not.toContain(ids.agMember);

        await relogin('agMember');
        await inviteAndAccept('agOwner', 'agMember');
        expect((await enter('agMember', orgs.W3)).status).toBe(403);
    });

    it('a role of the agency that is deleted takes its rule with it', async () => {
        shape(true, 'parent');
        const before = config.TENANCY.ORG_CUSTOM_ROLES;
        config.TENANCY.ORG_CUSTOM_ROLES = true;
        const code = `${run}-desk`;
        try {
            const make = () => api().post('/organization_role/add').set(as('agOwner')).send({ code, name: 'Desk', level: 20 });
            const rules = async () => (await api().get('/organization/agency_rules').set(as('agOwner'))).body.data.map((rule: any) => rule.agency_role);
            expect((await make()).status).toBe(200);
            expect((await putRule('agOwner', { agency_role: code, client_role: MEMBER, scope: 'all' })).status).toBe(200);
            expect(await rules()).toContain(code);
            expect((await api().delete(`/organization_role/delete?code=${code}`).set(as('agOwner'))).status).toBe(200);
            expect(await rules()).not.toContain(code);
            // A new role with the same code starts without access to the clients
            expect((await make()).status).toBe(200);
            expect(await rules()).not.toContain(code);
        } finally {
            config.TENANCY.ORG_CUSTOM_ROLES = before;
            await sql('DELETE FROM roles WHERE organization_id = ? AND code = ?', [orgs.A, code]);
        }
    });
});
