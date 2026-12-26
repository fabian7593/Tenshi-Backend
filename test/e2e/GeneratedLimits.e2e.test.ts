import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { Express } from 'express';
import { Like, MoreThanOrEqual } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { createApp } from '@TenshiJS/app/App';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Plan } from '@TenshiJS/entity/Plan';
import { PlanPrice } from '@TenshiJS/entity/PlanPrice';
import { PlanLimit } from '@TenshiJS/entity/PlanLimit';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { getPlanCatalog } from '@TenshiJS/billing/PlanCatalog';
import { SubscriptionService } from '@TenshiJS/billing/SubscriptionService';
import { getPermissionService } from '@TenshiJS/rbac/PermissionService';
import { permissionCatalog } from '@TenshiJS/rbac/PermissionCatalog';
import { applyAdminRole } from '@TenshiJS/rbac/AdminRole';
import { moveMemberPermissions } from '@TenshiJS/rbac/RbacSeeder';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { runWithTenant } from '@TenshiJS/tenancy/TenantContext';
import { setTenancyModeForTests } from '@TenshiJS/tenancy/Tenancy';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { planFeature, writeModule } from '../../automation/ModuleGenerator';
import { parseSpec } from '../../automation/Spec';
import { deleteBillingRecordsOf, deleteNoticesOf } from '../support/billing';
import { useDirectAdd } from '../support/directAdd';
import { snapshotAdminRole } from '../support/rbac';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    The tables the generator writes for a company ("planLimit" and "memberAccess" of the spec), end to end, with companies: a
    module with four tables, written to a folder of .tmp-test and registered like a real one, and nothing added to it by hand.
      1. the limit of the plan: one row at a time, many at once, a refused creation, a list where only some rows are saved, and
         the place a deleted row gives back;
      2. what a Member invited to the company does with each table: nothing, see it, edit it or everything;
      3. another company never sees the rows, and without companies the same permission is not given to anybody.
*/

const ROOT = path.resolve(__dirname, '../..');
const config = ConfigManager.getInstance().getConfig();
config.TENANCY.MODE = 'multi';
useDirectAdd();

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const OUT = path.join(ROOT, '.tmp-test', `limits-${run}`);
const TABLES = ['gen_orders', 'gen_brands', 'gen_costs', 'gen_notes'];
const PASSWORD = 'Valid#Pass1';
const PLAN = `gen-limits-${run}`;
const PER_MONTH = 'gen_orders_per_month';
const feature = parseSpec({
    module: 'genlimits', description: 'Tables of a company with limits', tenant: true,
    tables: [
        { name: 'GenOrder', fields: ['title:string!'], planLimit: PER_MONTH, memberAccess: 'edit' },
        { name: 'GenBrand', fields: ['name:string'], planLimit: 'gen_brands' },
        { name: 'GenCost', fields: ['name:string'], memberAccess: 'none' },
        { name: 'GenNote', fields: ['name:string'], memberAccess: 'full' },
    ],
});
const supportDir = path.relative(OUT, path.join(ROOT, 'test', 'support')).split(path.sep).join('/');
const files = planFeature(feature, { imports: 'relative', supportDir, migrationId: Date.now() }, 'app');
writeModule(OUT, files);
const at = (id: string) => path.join(OUT, files.find(file => file.id === id)!.file);

// Registered before anything opens the database: its entities and its migration folder (the temporary one)
// eslint-disable-next-line @typescript-eslint/no-var-requires
const generated = require(at('module'))['genlimitsModule'];
moduleRegistry.register({ ...generated, migrations: [path.dirname(at('migration'))] });

/** Removes what the generated module leaves in the database. */
async function cleanRegistry(): Promise<void> {
    if (process.env.TENSHI_TEST_DB_AVAILABLE !== '1') return;
    const ds = await Database.getInstance();
    for (const pattern of ['gen_order.%', 'gen_brand.%', 'gen_cost.%', 'gen_note.%']) {
        await ds.query('DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE code LIKE ?)', [pattern]);
        await ds.query('DELETE FROM permissions WHERE code LIKE ?', [pattern]);
    }
    await ds.query('DELETE FROM tenshi_modules WHERE name = ?', [feature.folder]);
    for (const table of TABLES) await ds.query(`DROP TABLE IF EXISTS \`${table}\``);
    await ds.query('DELETE FROM tenshi_migrations WHERE name LIKE ?', ['Genlimits%']);
    await Database.closeConnection();
}

beforeAll(cleanRegistry);
afterAll(async () => {
    await cleanRegistry();
    fs.rmSync(OUT, { recursive: true, force: true });
});

describeWithDb('e2e: the generated tables of a company, with a limit of the plan and a Member', () => {
    let app: Express;
    const api = () => request(app);
    const ids: Record<string, string> = {};
    const tokens: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const emailOf = (who: string) => `${run}-${who}@example.com`;
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': config.SERVER.SECRET_API_KEY });
    let restoreAdminRole: () => Promise<void> = async () => undefined;
    let planId = 0;

    const add = (who: string, table: string, body: object | object[]) => api().post(`/${table}/${Array.isArray(body) ? 'add_multiple' : 'add'}`).set(as(who)).send(body);
    const remove = (who: string, table: string, id: number) => api().delete(`/${table}/delete`).query({ id }).set(as(who));
    const list = async (who: string, table: string) => {
        const res = await api().get(`/${table}/get_all`).query({ page: 1, size: 100 }).set(as(who));
        return { status: res.status, rows: Array.isArray(res.body.data) ? res.body.data as any[] : [] };
    };
    /** How many the company spent of a limit, as its counter says it */
    const spent = async (metric: string, org = 'X'): Promise<number> => {
        const rows = await (await Database.getInstance()).query('SELECT COALESCE(SUM(count), 0) AS total FROM usage_counters WHERE metric = ? AND owner_id = ?', [metric, orgs[org]]);
        return Number(rows[0].total);
    };
    const enter = async (who: string, organizationId: string) => {
        const res = await api().post('/me/organization').set(as(who)).send({ organization_id: organizationId });
        expect({ who, status: res.status }).toEqual({ who, status: 200 });
        tokens[who] = res.body.data.access_token;
    };

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        restoreAdminRole = await snapshotAdminRole();
        app = await createApp({ entities: [], routes: [] });
        const ds = await Database.getInstance();
        // This database was made in single mode: what npm run tenancy:to-multi does with the roles (put back in afterAll)
        const catalog = permissionCatalog(moduleRegistry.permissions()).filter(entry => /^gen_(order|brand|cost|note)\./.test(entry.key));
        await ds.transaction(async manager => {
            await moveMemberPermissions(manager, 'multi', catalog);
            await applyAdminRole(manager, 'multi', permissionCatalog(moduleRegistry.permissions()));
        });
        getPermissionService().invalidate();
        for (const who of ['owner', 'admin', 'member', 'other']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Example ${who}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            tokens[who] = (await api().post('/auth/login').set('x-api-key', config.SERVER.SECRET_API_KEY).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
        const plan = await ds.getRepository(Plan).save(Object.assign(new Plan(), { code: PLAN, name: `Limits ${run}`, is_public: true, sort_order: 9 }));
        planId = plan.id;
        await ds.getRepository(PlanPrice).save(Object.assign(new PlanPrice(), { plan_id: plan.id, type: 'recurring', amount: 9900, currency: 'USD', interval: 'month', interval_count: 1 }));
        for (const [metric, limit_value] of [['members', 10], [PER_MONTH, 5], ['gen_brands', 2]] as Array<[string, number]>) {
            await ds.getRepository(PlanLimit).save(Object.assign(new PlanLimit(), { plan_id: plan.id, metric, limit_value }));
        }
        getPlanCatalog().invalidate();
        for (const [org, owner] of [['X', 'owner'], ['Y', 'other']]) {
            const created = await api().post('/organization/add').set(as(owner)).send({ name: `Limits ${org} ${run}` });
            expect(created.status).toBe(200);
            orgs[org] = created.body.data.id;
            await enter(owner, orgs[org]);
            await runWithTenant(orgs[org], () => new SubscriptionService().assign(ids[owner], PLAN, null));
        }
        for (const [who, role_code] of [['admin', config.ROLES.ADMIN_ROLE], ['member', config.TENANCY.MEMBER_ROLE]]) {
            const joined = await api().post('/organization_member/add').set(as('owner')).send({ user_id: ids[who], role_code });
            expect({ who, status: joined.status }).toEqual({ who, status: 200 });
            await enter(who, orgs.X);
        }
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        const organizations = Object.values(orgs);
        const people = Object.values(ids);
        await deleteBillingRecordsOf(ds, people);
        if (organizations.length > 0) {
            await ds.query('DELETE FROM usage_counters WHERE owner_id IN (?)', [organizations]);
            await ds.query('DELETE FROM subscriptions WHERE tenant_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organization_members WHERE organization_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organizations WHERE id IN (?)', [organizations]);
        }
        for (const table of ['plan_limits', 'plan_prices']) await ds.query(`DELETE FROM ${table} WHERE plan_id = ?`, [planId]);
        await ds.query('DELETE FROM plans WHERE id = ?', [planId]);
        getPlanCatalog().invalidate();
        await deleteNoticesOf(ds, run, startedAt, config.SUPER_ADMIN.USER_EMAIL);
        await restoreAdminRole();
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        resetRateLimitForTests();
        getPermissionService().invalidate();
        await Database.closeConnection();
        setTenancyModeForTests(null);
        jest.restoreAllMocks();
    });

    it('a period: each saved row counts, one by one or many at once, and a refused one does not', async () => {
        expect((await add('owner', 'genorder', { title: 'One' })).status).toBe(200);
        expect(await spent(PER_MONTH)).toBe(1);
        // Refused for what is missing, and by the database for a title that exists: neither spends
        expect((await add('owner', 'genorder', {})).status).toBe(400);
        expect((await add('owner', 'genorder', { title: 'One' })).status).toBeGreaterThanOrEqual(400);
        expect(await spent(PER_MONTH)).toBe(1);

        // Two of three are saved: only two count
        const partial = await add('owner', 'genorder', [{ title: 'Two' }, { title: 'One' }, { title: 'Three' }]);
        expect(partial.status).toBe(200);
        expect(partial.body.data.success).toHaveLength(2);
        expect(await spent(PER_MONTH)).toBe(3);

        // Three do not fit in the two that are left: the whole list is refused and nothing is saved
        const over = await add('owner', 'genorder', [{ title: 'Four' }, { title: 'Five' }, { title: 'Six' }]);
        expect([402, 429]).toContain(over.status);
        expect(over.body.data).toMatchObject({ reason: 'quota_exceeded', metric: PER_MONTH, limit: 5, requested: 3, remaining: 2 });
        expect((await list('owner', 'genorder')).rows).toHaveLength(3);

        expect((await add('owner', 'genorder', [{ title: 'Four' }, { title: 'Five' }])).status).toBe(200);
        const full = await add('owner', 'genorder', { title: 'Six' });
        expect([402, 429]).toContain(full.status);
        expect(full.body.data).toMatchObject({ reason: 'quota_exceeded', metric: PER_MONTH, limit: 5 });
        // The limit is the one of the company, whoever creates
        expect([402, 429]).toContain((await add('member', 'genorder', { title: 'Six' })).status);
        expect(await spent(PER_MONTH)).toBe(5);

        // What a month allows does not come back by deleting
        const row = (await list('owner', 'genorder')).rows[0];
        expect((await remove('owner', 'genorder', row.id)).status).toBe(200);
        expect([402, 429]).toContain((await add('owner', 'genorder', { title: 'Six' })).status);
    });

    it('how many can exist: deleting one gives its place back, once', async () => {
        const made = await add('owner', 'genbrand', [{ name: 'North' }, { name: 'South' }]);
        expect(made.body.data.success).toHaveLength(2);
        expect([402, 429]).toContain((await add('owner', 'genbrand', { name: 'East' })).status);
        const [first] = (await list('owner', 'genbrand')).rows;
        expect((await remove('owner', 'genbrand', first.id)).status).toBe(200);
        expect((await remove('owner', 'genbrand', first.id)).status).toBeGreaterThanOrEqual(400);
        expect(await spent('gen_brands')).toBe(1);
        expect((await add('owner', 'genbrand', { name: 'East' })).status).toBe(200);
        const ids = (await list('owner', 'genbrand')).rows.map(row => row.id);
        expect((await api().post('/genbrand/delete_multiple').set(as('owner')).send({ ids })).status).toBe(200);
        expect(await spent('gen_brands')).toBe(0);
    });

    it('a Member does with each table what the spec says, and the Admin of the company everything', async () => {
        const can = async (who: string, table: string) => {
            const field = table === 'genorder' ? 'title' : 'name';
            const made = (await add('owner', table, { [field]: `Seen ${who}` })).body.data;
            const status = async (call: PromiseLike<request.Response>) => (await call).status === 200;
            return {
                see: (await list(who, table)).status === 200 && await status(api().get(`/${table}/get`).query({ id: made.id }).set(as(who))),
                create: await status(add(who, table, { [field]: `New ${who}` })),
                edit: await status(api().put(`/${table}/edit`).query({ id: made.id }).set(as(who)).send({ [field]: `Edited ${who}` })),
                delete: await status(remove(who, table, made.id)),
            };
        };
        // The month of the orders is spent: more of them for this case
        await (await Database.getInstance()).query('UPDATE plan_limits SET limit_value = 100 WHERE plan_id = ?', [planId]);
        getPlanCatalog().invalidate();
        const everything = { see: true, create: true, edit: true, delete: true };
        const nothing = { see: false, create: false, edit: false, delete: false };
        expect(await can('member', 'genorder')).toEqual({ ...everything, delete: false });
        expect(await can('member', 'genbrand')).toEqual({ ...nothing, see: true });
        expect(await can('member', 'gencost')).toEqual(nothing);
        expect(await can('member', 'gennote')).toEqual(everything);
        for (const table of ['genorder', 'genbrand', 'gencost', 'gennote']) expect({ table, ...await can('admin', table) }).toEqual({ table, ...everything });
    });

    it('another company sees none of it, and has its own count', async () => {
        for (const table of ['genorder', 'genbrand', 'gencost', 'gennote']) expect(await list('other', table)).toEqual({ status: 200, rows: [] });
        const row = (await list('owner', 'genorder')).rows[0];
        expect((await api().get('/genorder/get').query({ id: row.id }).set(as('other'))).status).toBeGreaterThanOrEqual(400);
        expect(await spent(PER_MONTH, 'Y')).toBe(0);
    });

    it('back without companies, no account keeps it: the rows would be the ones of everybody', async () => {
        const ds = await Database.getInstance();
        const catalog = permissionCatalog(moduleRegistry.permissions()).filter(entry => /^gen_(order|brand|cost|note)\./.test(entry.key));
        const ofMembers = async () => (await ds.query(
            `SELECT p.code FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
              WHERE r.system_key = 'client' AND p.code LIKE 'gen\\_%' ORDER BY p.code`)).map((row: any) => row.code);
        const given = catalog.filter(entry => entry.grantMembers).map(entry => entry.key).sort();
        expect(given).toHaveLength(11);
        expect(await ofMembers()).toEqual(given);
        await ds.transaction(manager => moveMemberPermissions(manager, 'single', catalog));
        expect(await ofMembers()).toEqual([]);
    });
});
