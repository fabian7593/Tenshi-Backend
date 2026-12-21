import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { Express } from 'express';
import { In, Like, MoreThanOrEqual } from 'typeorm';

import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { getPermissionService } from '@TenshiJS/rbac/PermissionService';
import { permissionCatalog } from '@TenshiJS/rbac/PermissionCatalog';
import { applyAdminRole } from '@TenshiJS/rbac/AdminRole';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { setTenancyModeForTests } from '@TenshiJS/tenancy/Tenancy';
import { runWithTenant } from '@TenshiJS/tenancy/TenantContext';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Job } from '@TenshiJS/entity/Job';
import { RagDocument } from '@TenshiJS/entity/RagDocument';
import { RagChunk } from '@TenshiJS/entity/RagChunk';
import { Plan } from '@TenshiJS/entity/Plan';
import { PlanPrice } from '@TenshiJS/entity/PlanPrice';
import { PlanLimit } from '@TenshiJS/entity/PlanLimit';
import { Subscription } from '@TenshiJS/entity/Subscription';
import { getPlanCatalog } from '@TenshiJS/billing/PlanCatalog';
import { SubscriptionService } from '@TenshiJS/billing/SubscriptionService';
import { RAG_INGEST_JOB } from '@TenshiJS/ai/rag/RagService';
import { resetTusServerForTests } from '@TenshiJS/uploads/TusServer';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { resetCapabilitiesCacheForTests } from '@TenshiJS/builtin/auth/services/CapabilitiesService';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { useDirectAdd } from '../support/directAdd';
import { snapshotAdminRole } from '../support/rbac';
import { deleteBillingRecordsOf, deleteNoticesOf } from '../support/billing';

/*
    end to end, in multi-tenant mode, with TENANCY.SUB_ACCOUNTS on: who reaches the rows that belong to a company (2.1m, point 4).
    One TABLE of resources (RESOURCES below): for each resource of a module that has company rows, how to make one and which calls read,
    change and delete it. Every case runs the same table, so a new module with company rows adds one entry and gets all the cases:
      - company B (with its token) never reads, changes or deletes the rows of company A, and never sees them in a list;
      - an agency person WITHOUT a rule for the workspace C reaches nothing of C;
      - WITH a rule they reach C, and only with what their role there allows;
      - after C is handed over, the agency does not reach it, not even with a session that was open (its refresh is refused);
      - a workspace of ANOTHER agency is never reachable, and its agency rows (rules, assignments, transfer) are not either.
    Every refusal is a 403 or a 404 (401 where a session was ended on purpose), and the answer holds nothing of the rows. It only removes the
    rows and the files it created.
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
const PLAN_AG = `isolation-${run}`;
const STORAGE_DIR = `.tmp-test/isolation-${run}`;
const TUS = { 'Tus-Resumable': '1.0.0' };
const PART = 'application/offset+octet-stream';
const metadataOf = (values: Record<string, string>) => Object.entries(values).map(([key, value]) => `${key} ${Buffer.from(value).toString('base64')}`).join(',');
/** Text that only the rows of this run hold: no answer to another company may carry it */
const MARKER = `isolation-marker-${run}`;

/** One call against a resource: what it does, and the HTTP call (the id is already in the path). */
interface ResourceCall {
    kind: 'read' | 'update' | 'delete';
    method: 'get' | 'head' | 'post' | 'put' | 'delete';
    path: string;
    body?: object;
    headers?: Record<string, string>;
}

/** The row a resource made: the id its routes take, and a second id when the module has another door (the upload id of tus) */
interface Row { id: string; tus?: string }

/**
 * A resource that belongs to a company. To cover a new module add one entry:
 *   create: makes one row in the company of the token of [who] and returns its id;
 *   calls: the calls of one person on that row by id (read, change, delete);
 *   list: the list route; the id must never be in the answer of another company;
 *   needs: the module that must be on (the entry is skipped when it is off);
 *   memberDenied: the kinds of call the role "member" of a workspace is refused with 403 (what its role does not allow).
 */
interface Resource {
    name: string;
    needs: string;
    create: (who: string) => Promise<Row>;
    calls: (row: Row) => ResourceCall[];
    list: string;
    memberDenied: Array<ResourceCall['kind']>;
    /** The table of the rows and the column that holds the company: the rows still exist after a hand over (a user-owned row is not readable by the new owner) */
    table: string;
    owner: string;
}

describeWithDb('e2e: isolation between companies and agency workspaces (one table of resources, the same cases for each)', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const refreshTokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const planIds: number[] = [];
    const original = {
        path: config.FILE_STORAGE.LOCAL.PATH, provider: config.FILE_STORAGE.PROVIDER,
        sub: config.TENANCY.SUB_ACCOUNTS, billing: config.TENANCY.SUB_ACCOUNT_BILLING,
    };
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const db = async () => Database.getInstance();
    const sql = async (query: string, params: unknown[] = []) => (await db()).query(query, params);
    let restoreAdminRole: () => Promise<void> = async () => undefined;
    const ragDocumentIds = new Set<number>();

    async function enter(who: string, organizationId: string) {
        const res = await api().post('/me/organization').set(as(who)).send({ organization_id: organizationId });
        if (res.status === 200) { tokens[who] = res.body.data.access_token; refreshTokens[who] = res.body.data.refresh_token; }
        return res;
    }
    async function go(who: string, organizationId: string) {
        const res = await enter(who, organizationId);
        expect({ who, status: res.status, body: res.body.data }).toEqual(expect.objectContaining({ status: 200 }));
        return res;
    }
    async function relogin(who: string, organizationId?: string) {
        tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        if (organizationId !== undefined) await go(who, organizationId);
    }
    async function uploadWhole(who: string, content: Buffer, filename: string): Promise<string> {
        const created = await api().post('/uploads/files').set(as(who)).set(TUS).set('Upload-Length', String(content.length)).set('Upload-Metadata', metadataOf({ filename }));
        expect(created.status).toBe(201);
        const uploadId = String(created.headers.location).split('/').pop()!;
        expect((await api().patch(`/uploads/files/${uploadId}`).set(as(who)).set(TUS).set('Content-Type', PART).set('Upload-Offset', '0').send(content)).status).toBe(204);
        return uploadId;
    }
    const putRule = (who: string, body: object) => api().put('/organization/agency_rules').set(as(who)).send(body);
    const givePlan = async (organizationId: string, ownerId: string) => {
        await runWithTenant(organizationId, () => new SubscriptionService().assign(ownerId, PLAN_AG, null));
    };
    const call = (who: string, c: ResourceCall) => {
        const req = (api() as any)[c.method](c.path).set(as(who)).set(c.headers ?? {});
        return c.body === undefined ? req : req.send(c.body);
    };
    /** Whether a module is on in this run: the table skips the resources of a module that is off */
    const isOn = (module: string) => config.MODULES[module] !== false && moduleRegistry.list().some(definition => definition.name === module);

    /* ---------------------------------- the table of resources: add one entry per module with company rows ---------------------------------- */
    const RESOURCES: Resource[] = [
        {
            name: 'rag document', needs: 'rag', list: '/rag/documents', memberDenied: [], table: 'rag_documents', owner: 'tenant_id',
            create: async (who) => {
                const res = await api().post('/rag/documents').set(as(who)).send({ source: `${MARKER}-${who}.md`, text: `${MARKER} the refund policy is thirty days.` });
                expect({ who, status: res.status, body: res.body.data }).toEqual(expect.objectContaining({ status: 200 }));
                ragDocumentIds.add(res.body.data.id);
                return { id: String(res.body.data.id) };
            },
            calls: ({ id }) => [
                { kind: 'read', method: 'get', path: `/rag/documents/${id}` },
                { kind: 'delete', method: 'delete', path: `/rag/documents/${id}` },
            ],
        },
        {
            name: 'upload', needs: 'uploads', list: '/uploads', memberDenied: [], table: 'uploads', owner: 'tenant_id',
            create: async (who) => {
                const tus = await uploadWhole(who, Buffer.from(`${MARKER} content`), `${MARKER}-${who}.txt`);
                const [row] = await sql('SELECT id FROM uploads WHERE upload_id = ?', [tus]);
                return { id: String(row.id), tus };
            },
            calls: ({ id, tus }) => [
                { kind: 'read', method: 'get', path: `/uploads/${id}` },
                { kind: 'update', method: 'post', path: `/uploads/${id}/pause` },
                { kind: 'update', method: 'post', path: `/uploads/${id}/cancel` },
                // The resumable door (tus) answers by the upload id of tus
                { kind: 'read', method: 'head', path: `/uploads/files/${tus}`, headers: TUS },
                { kind: 'delete', method: 'delete', path: `/uploads/files/${tus}`, headers: TUS },
            ],
        },
        {
            name: 'invitation', needs: 'organizations', list: '/organization_invitation/get_all', memberDenied: ['read', 'update', 'delete'], table: 'organization_invitations', owner: 'organization_id',
            create: async (who) => {
                const res = await api().post('/organization_invitation/add').set(as(who)).send({ email: `${MARKER}-${who}-${Math.random().toString(36).slice(2, 8)}@example.com`, send_email: false });
                expect({ who, status: res.status, body: res.body.data }).toEqual(expect.objectContaining({ status: 200 }));
                return { id: String(res.body.data.id) };
            },
            calls: ({ id }) => [
                { kind: 'read', method: 'get', path: `/organization_invitation/get?id=${id}` },
                { kind: 'update', method: 'post', path: `/organization_invitation/${id}/resend` },
                { kind: 'delete', method: 'delete', path: `/organization_invitation/delete?id=${id}` },
            ],
        },
    ];
    const active = () => RESOURCES.filter(resource => isOn(resource.needs));
    /** The rows of each company: owner -> resource name -> id */
    const rows: Record<string, Record<string, Row>> = {};

    /** Makes one row of every resource in the company [place] with the token of [who] */
    async function seed(place: string, who: string) {
        rows[place] = {};
        for (const resource of active()) rows[place][resource.name] = await resource.create(who);
    }
    /** [who] (with the token they hold now) tries every call on every row of [place]; none may work, and no answer may hold the rows */
    async function expectNothing(who: string, place: string, allowed: number[] = [403, 404]) {
        const seen: Array<{ resource: string; kind: string; path: string; status: number }> = [];
        const leaks: string[] = [];
        for (const resource of active()) {
            const row = rows[place][resource.name];
            const id = row.id;
            for (const c of resource.calls(row)) {
                const res = await call(who, c);
                seen.push({ resource: resource.name, kind: c.kind, path: c.path, status: res.status });
                if (JSON.stringify(res.body ?? {}).includes(MARKER)) leaks.push(`${c.method} ${c.path}`);
            }
            const list = await api().get(resource.list).set(as(who));
            if (list.status === 200 && rowsOfPlaceInList(list.body, id)) leaks.push(`GET ${resource.list} holds ${resource.name} ${id}`);
        }
        expect(seen.filter(item => !allowed.includes(item.status))).toEqual([]);
        expect(leaks).toEqual([]);
    }
    const rowsOfPlaceInList = (body: any, id: string) => {
        const data = Array.isArray(body?.data) ? body.data : Array.isArray(body?.data?.items) ? body.data.items : [];
        return data.some((row: any) => String(row?.id) === String(id));
    };
    /** The owner of [place] still reads every row: nothing was changed or taken, and the probes above were real routes */
    async function expectIntact(who: string, place: string) {
        for (const resource of active()) {
            const read = resource.calls(rows[place][resource.name]).find(c => c.kind === 'read')!;
            const res = await call(who, read);
            expect({ resource: resource.name, status: res.status }).toEqual({ resource: resource.name, status: 200 });
        }
    }

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        config.FILE_STORAGE.PROVIDER = 'local';
        config.FILE_STORAGE.LOCAL.PATH = STORAGE_DIR;
        restoreAdminRole = await snapshotAdminRole();
        app = await createApp({ entities: [], routes: [] });
        const ds = await db();
        // This database was made in single mode: the admin becomes the administrator of a company (put back in afterAll)
        await ds.transaction(manager => applyAdminRole(manager, 'multi', permissionCatalog(moduleRegistry.permissions())));
        await getPermissionService().invalidate();
        for (const who of ['xOwner', 'xAdmin', 'xMember', 'yOwner', 'cOwner']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: CLIENT, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
        const plan = await ds.getRepository(Plan).save(Object.assign(new Plan(), { code: PLAN_AG, name: `Isolation ${run}`, is_public: true, sort_order: 9 }));
        planIds.push(plan.id);
        await ds.getRepository(PlanPrice).save(Object.assign(new PlanPrice(), { plan_id: plan.id, type: 'recurring', amount: 9900, currency: 'USD', interval: 'month', interval_count: 1 }));
        await ds.getRepository(PlanLimit).save(Object.assign(new PlanLimit(), { plan_id: plan.id, metric: 'client_workspaces', limit_value: 4 }));
        await ds.getRepository(PlanLimit).save(Object.assign(new PlanLimit(), { plan_id: plan.id, metric: 'members', limit_value: 10 }));
        getPlanCatalog().invalidate();

        // Two agencies X and Y, each a company with its own people (the agencies are also the "companies" A and B of the first case)
        for (const [org, owner] of [['X', 'xOwner'], ['Y', 'yOwner']]) {
            const created = await api().post('/organization/add').set(as(owner)).send({ name: `Isolation ${org} ${run}` });
            expect(created.status).toBe(200);
            orgs[org] = created.body.data.id;
            await go(owner, orgs[org]);
        }
        expect((await api().post('/organization_member/add').set(as('xOwner')).send({ user_id: ids.xAdmin, role_code: ADMIN })).status).toBe(200);
        expect((await api().post('/organization_member/add').set(as('xOwner')).send({ user_id: ids.xMember, role_code: MEMBER })).status).toBe(200);
        for (const who of ['xAdmin', 'xMember']) await go(who, orgs.X);
        await givePlan(orgs.X, ids.xOwner);
        await givePlan(orgs.Y, ids.yOwner);
        config.TENANCY.SUB_ACCOUNTS = true;
        config.TENANCY.SUB_ACCOUNT_BILLING = 'parent';
        resetCapabilitiesCacheForTests();

        // Rules of each agency: the owner and the admin enter the workspaces as admin (nothing for the members yet: that is a case below)
        for (const [owner, ownerId] of [['xOwner', 'X'], ['yOwner', 'Y']]) {
            expect({ ownerId, status: (await putRule(owner, { agency_role: OWNER, client_role: ADMIN, scope: 'all' })).status }).toEqual({ ownerId, status: 200 });
        }
        expect((await putRule('xOwner', { agency_role: ADMIN, client_role: ADMIN, scope: 'all' })).status).toBe(200);

        // The rows: the company X, the workspace W of X, and the workspace V of Y (every row made by the owner of that place)
        await seed('X', 'xOwner');
        const workspaceW = await api().post('/organization/clients').set(as('xOwner')).send({ name: `Workspace W ${run}` });
        expect({ status: workspaceW.status, body: workspaceW.body.data }).toEqual(expect.objectContaining({ status: 200 }));
        orgs.W = workspaceW.body.data.id;
        const workspaceV = await api().post('/organization/clients').set(as('yOwner')).send({ name: `Workspace V ${run}` });
        expect({ status: workspaceV.status, body: workspaceV.body.data }).toEqual(expect.objectContaining({ status: 200 }));
        orgs.V = workspaceV.body.data.id;
        await go('xOwner', orgs.W);
        await seed('W', 'xOwner');
        await go('xOwner', orgs.X);
        await go('yOwner', orgs.V);
        await seed('V', 'yOwner');
        await go('yOwner', orgs.Y);
        await seed('Y', 'yOwner');
    });

    afterAll(async () => {
        config.TENANCY.SUB_ACCOUNTS = original.sub;
        config.TENANCY.SUB_ACCOUNT_BILLING = original.billing;
        resetCapabilitiesCacheForTests();
        const ds = await db();
        const userIds = Object.values(ids);
        const organizations = Object.values(orgs);
        const documents = [...ragDocumentIds];
        if (documents.length > 0) {
            for (const id of documents) await ds.getRepository(Job).delete({ idempotency_key: Like(`${RAG_INGEST_JOB}:${id}:%`) });
            await ds.getRepository(RagChunk).delete({ document_id: In(documents) });
            await ds.getRepository(RagDocument).delete({ id: In(documents) });
        }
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

    it('the table has the resources of the modules that are on, and the owner of each place reads its rows (the probes below are real routes)', async () => {
        expect(active().length).toBeGreaterThanOrEqual(1);
        for (const place of ['X', 'Y']) await expectIntact(place === 'X' ? 'xOwner' : 'yOwner', place);
        await go('xOwner', orgs.W);
        await expectIntact('xOwner', 'W');
        await go('xOwner', orgs.X);
    });

    it('company B never reads, changes or deletes the rows of company A, nor sees them in a list, and A never reaches B', async () => {
        await expectNothing('yOwner', 'X');
        await expectNothing('xOwner', 'Y');
        await expectIntact('xOwner', 'X');
        await expectIntact('yOwner', 'Y');
    });

    it('the rows of a PERSON (documents, notifications) are only theirs: no owner, admin or own role of a company reads, changes or deletes the ones of somebody else', async () => {
        // A mark of its own: the files of each company (the table of resources) already carry MARKER
        const PERSONAL = `personal-row-${run}`;
        await go('xOwner', orgs.X);
        await go('yOwner', orgs.Y);
        const note = await sql('INSERT INTO user_notifications (subject, email_message, another_message, notification_message, notification, user_receive) VALUES (?, ?, ?, ?, ?, ?)',
            [PERSONAL, PERSONAL, '', PERSONAL, 'WELCOME', ids.xOwner]);
        const document = await sql('INSERT INTO documents (code, title, file_name, extension, id_for_table, user_id) VALUES (?, ?, ?, ?, 1, ?)',
            [`doc-${run}`, PERSONAL, `doc-${run}.txt`, 'txt', ids.xOwner]);
        // The owner of company Y, and a person of the own company X: nothing of xOwner, in a list or by id
        for (const who of ['yOwner', 'xMember']) {
            for (const list of ['/usernotification/get_all?size=100', '/document/get_all?size=100', '/usernotification/mine']) {
                const res = await api().get(list).set(as(who));
                expect({ who, list, status: res.status, leaked: JSON.stringify(res.body).includes(PERSONAL) }).toEqual({ who, list, status: 200, leaked: false });
            }
            for (const [method, route] of [['get', `/usernotification/get?id=${note.insertId}`], ['put', `/usernotification/is_read?id=${note.insertId}`],
                ['delete', `/usernotification/delete?id=${note.insertId}`], ['get', `/document/get?id=${document.insertId}`], ['get', `/document/file?id=${document.insertId}`],
                ['delete', `/document/delete?id=${document.insertId}`]] as Array<['get' | 'put' | 'delete', string]>) {
                const res = await api()[method](route).set(as(who)).send({});
                expect({ who, route, refused: [403, 404].includes(res.status) }).toEqual({ who, route, refused: true });
            }
        }
        const [still] = await sql('SELECT is_read, is_deleted FROM user_notifications WHERE id = ?', [note.insertId]);
        expect([Number(still.is_read), Number(still.is_deleted)]).toEqual([0, 0]);
        // Who received it does
        expect((await api().get(`/usernotification/get?id=${note.insertId}`).set(as('xOwner'))).status).toBe(200);
        expect((await api().get('/usernotification/mine').set(as('xOwner'))).body.data.some((item: any) => item.subject === PERSONAL)).toBe(true);
        await sql('DELETE FROM documents WHERE id = ?', [document.insertId]);
    });

    it('a person of the agency WITHOUT a rule for the workspace does not enter it and reaches nothing of it', async () => {
        const refused = await enter('xMember', orgs.W);
        expect(refused.status).toBe(403);
        // With the token of their own company (the agency) the rows of the workspace do not answer
        await go('xMember', orgs.X);
        await expectNothing('xMember', 'W');
        expect((await api().get('/me/client_workspaces').set(as('xMember'))).body.data).toEqual([]);
    });

    it('WITH a rule the person enters the workspace and reaches only what the role there allows, and nothing of the agency company', async () => {
        const written = await putRule('xAdmin', { agency_role: MEMBER, client_role: MEMBER, scope: 'all' });
        expect(written.status).toBe(200);
        const entered = await enter('xMember', orgs.W);
        expect(entered.status).toBe(200);
        expect(entered.body.data.organization_role).toBe(MEMBER);

        // What the role member of a workspace is refused: the routes the table says, and the agency routes (a workspace has no clients)
        const refused: Array<{ path: string; status: number }> = [];
        for (const resource of active()) {
            for (const c of resource.calls(rows.W[resource.name]).filter(item => resource.memberDenied.includes(item.kind))) {
                refused.push({ path: c.path, status: (await call('xMember', c)).status });
            }
        }
        expect(refused.filter(item => item.status !== 403)).toEqual([]);
        for (const denied of [
            api().put('/organization/agency_rules').set(as('xMember')).send({ agency_role: MEMBER, client_role: MEMBER }),
            api().post('/organization/clients').set(as('xMember')).send({ name: `Never ${run}` }),
            api().get('/organization_member/get_all').set(as('xMember')),
        ]) {
            expect((await denied).status).toBe(403);
        }
        // The rows of the agency company are not in reach from inside the workspace
        await expectNothing('xMember', 'X');
        // The rule gave nothing else: the rows of the other agency stay out
        await expectNothing('xMember', 'V');
        await go('xMember', orgs.X);
        // The rule goes away: the person is out again at once
        expect((await api().delete(`/organization/agency_rules?agency_role=${MEMBER}`).set(as('xAdmin'))).status).toBe(200);
        expect((await enter('xMember', orgs.W)).status).toBe(403);
        await expectNothing('xMember', 'W');
    });

    it('a workspace of ANOTHER agency is never reachable, nor are its agency rows (rules, assignments, transfer)', async () => {
        await go('xOwner', orgs.X);
        const refused = await enter('xOwner', orgs.V);
        expect(refused.status).toBe(403);
        await expectNothing('xOwner', 'V');
        await go('xOwner', orgs.W);
        await expectNothing('xOwner', 'V');
        await go('xOwner', orgs.X);

        // The agency rows of the other agency: X cannot assign, hand over or list the workspace of Y
        const assignment = await api().post(`/organization/clients/${orgs.V}/assignments`).set(as('xOwner')).send({ user_id: ids.xMember });
        expect([403, 404]).toContain(assignment.status);
        const unassign = await api().delete(`/organization/clients/${orgs.V}/assignments?user_id=${ids.xMember}`).set(as('xOwner'));
        expect([403, 404]).toContain(unassign.status);
        const transfer = await api().post(`/organization/clients/${orgs.V}/transfer`).set(as('xOwner')).send({ user_id: ids.xOwner, confirm: `Workspace V ${run}` });
        expect([403, 404]).toContain(transfer.status);
        const mine = await api().get('/organization/clients').set(as('xOwner'));
        expect(mine.body.data.map((item: any) => item.id)).toEqual([orgs.W]);
        expect(JSON.stringify((await api().get('/organization/clients/overview').set(as('xOwner'))).body)).not.toContain(orgs.V);
        expect((await sql('SELECT parent_id FROM organizations WHERE id = ?', [orgs.V]))[0].parent_id).toBe(orgs.Y);

        // The other agency removing its own rule never touches the rules of this one
        const before = Number((await sql('SELECT COUNT(*) AS n FROM organization_agency_rules WHERE agency_id = ?', [orgs.X]))[0].n);
        expect(before).toBeGreaterThan(0);
        expect((await api().delete(`/organization/agency_rules?agency_role=${ADMIN}`).set(as('yOwner'))).status).toBe(404);
        expect(Number((await sql('SELECT COUNT(*) AS n FROM organization_agency_rules WHERE agency_id = ?', [orgs.X]))[0].n)).toBe(before);
        await expectIntact('yOwner', 'Y');
    });

    it('after the workspace is handed over the agency does not reach it, not even with a session that was open, and the new owner keeps every row', async () => {
        // The person of the agency is inside the workspace, with a session that stays open, and invites the person of the client
        const inside = await go('xAdmin', orgs.W);
        const openAccess = inside.body.data.access_token as string;
        const openRefresh = inside.body.data.refresh_token as string;
        const invitation = await api().post('/organization_invitation/add').set(as('xAdmin')).send({ email: emailOf('cOwner'), send_email: false });
        expect({ status: invitation.status, body: invitation.body.data }).toEqual(expect.objectContaining({ status: 200 }));
        const accepted = await api().post('/organization_invitation/accept').set(as('cOwner')).send({ token: invitation.body.data.token });
        expect({ status: accepted.status, body: accepted.body.data }).toEqual(expect.objectContaining({ status: 200 }));
        const done = await api().post(`/organization/clients/${orgs.W}/transfer`).set(as('xOwner')).send({ user_id: ids.cOwner, confirm: `Workspace W ${run}` });
        expect({ status: done.status, body: done.body.data }).toEqual(expect.objectContaining({ status: 200 }));

        // The open session: its access token stops at once and its refresh is refused (the access is resolved again, and it is gone)
        const context = await api().get('/me/context').set({ authorization: `Bearer ${openAccess}`, 'x-api-key': apiKey });
        expect(context.status).toBe(401);
        const refreshed = await api().post('/auth/refresh_token').set('x-api-key', apiKey).send({ refresh_token: openRefresh });
        expect(refreshed.status).toBe(401);
        for (const resource of active()) {
            for (const c of resource.calls(rows.W[resource.name])) {
                const res = await (api() as any)[c.method](c.path).set({ authorization: `Bearer ${openAccess}`, 'x-api-key': apiKey });
                expect({ path: c.path, ok: [401, 403, 404].includes(res.status) }).toEqual({ path: c.path, ok: true });
            }
        }

        // A new login: nobody of the agency enters, and with their own company's token the rows do not answer
        await relogin('xAdmin');
        expect((await enter('xAdmin', orgs.W)).status).toBe(403);
        expect((await enter('xOwner', orgs.W)).status).toBe(403);
        await go('xAdmin', orgs.X);
        await go('xOwner', orgs.X);
        await expectNothing('xAdmin', 'W');
        await expectNothing('xOwner', 'W');
        expect((await api().get('/me/client_workspaces').set(as('xOwner'))).body.data.map((item: any) => item.id)).not.toContain(orgs.W);

        // Nothing was deleted: every row is still in the workspace (the rows made by a person are theirs: the new owner does not read them)
        for (const resource of active()) {
            const [found] = await sql(`SELECT COUNT(*) AS n FROM ${resource.table} WHERE id = ? AND ${resource.owner} = ?`, [rows.W[resource.name].id, orgs.W]);
            expect({ resource: resource.name, n: Number(found.n) }).toEqual({ resource: resource.name, n: 1 });
        }
        await go('cOwner', orgs.W);
        // And the other company still reads nothing of them
        await expectNothing('yOwner', 'W');
    });
});
