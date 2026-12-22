import request from 'supertest';
import jsonwebtoken from 'jsonwebtoken';
import { Express } from 'express';
import { Like, MoreThanOrEqual } from 'typeorm';

import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { getPermissionService } from '@TenshiJS/rbac/PermissionService';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { UnitDynamicCentral } from '@TenshiJS/entity/UnitDynamicCentral';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { requiredConsents } from '../support/consents';

/*
    end to end: the roles and permissions in the database (escalation attempts answer
    403, the last super admin 409), the sessions of the users (one closed alone stops its token at
    once), the login report and the audit that cannot be turned off.
*/

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const config = ConfigManager.getInstance().getConfig();
const apiKey = config.SERVER.SECRET_API_KEY;
const SUPER = config.SERVER.SUPER_ADMIN_ROLE as string;
const ADMIN = config.ROLES.ADMIN_ROLE;
const PASSWORD = 'Valid#Pass1';
const MANAGER = `${run}-manager`;
const JUNIOR = `${run}-junior`;
const emailOf = (who: string) => `${run}-${who}@example.com`;
const MISSING_UUID = '00000000-0000-4000-8000-000000000000';

describeWithDb('e2e: roles and permissions in the database, sessions and the mandatory audit', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const refresh: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const withToken = (token: string) => ({ authorization: `Bearer ${token}`, 'x-api-key': apiKey });

    async function login(email: string, password: string = PASSWORD) {
        const res = await api().post('/auth/login').set('x-api-key', apiKey).send({ email, password });
        expect(res.status).toBe(200);
        return { access: res.body.data.access_token as string, refresh: res.body.data.refresh_token as string };
    }
    async function loginAs(who: string) {
        const pair = await login(emailOf(who));
        tokens[who] = pair.access;
        refresh[who] = pair.refresh;
    }
    /** A token is refused when it was signed in the same second its account was shut */
    const waitForNextSecond = () => new Promise(resolve => setTimeout(resolve, 1100));
    const sidOf = (token: string) => (jsonwebtoken.decode(token) as any).sid as string;

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        app = await createApp();
        const ds = await Database.getInstance();
        for (const [who, role] of [['customer', 'CUSTOMER'], ['admin', ADMIN], ['target', 'CUSTOMER'], ['manager', 'CUSTOMER']]) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: role, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
        }
        const root = await login(config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD);
        tokens.root = root.access;
        ids.root = String((jsonwebtoken.decode(root.access) as any).id);
        for (const who of ['customer', 'admin', 'target', 'manager']) await loginAs(who);
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        await ds.query('DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE code LIKE ?)', [`${run}-%`]);
        await ds.query('DELETE FROM roles WHERE code LIKE ?', [`${run}-%`]);
        await ds.getRepository(UnitDynamicCentral).delete({ code: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        // The tokens the run revoked (tenshi_revoked_tokens has no created_date: its column is revoked_at)
        await ds.query('DELETE FROM tenshi_revoked_tokens WHERE revoked_at >= ?', [startedAt]);
        await ds.query('DELETE FROM auth_tickets WHERE created_date >= ?', [startedAt]);
        getPermissionService().invalidate();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    //*************************************** */
    //   Roles and permissions
    //*************************************** */
    it('GET /me/permissions: the role, its permissions and its "ui.*" keys', async () => {
        const mine = await api().get('/me/permissions').set(as('customer'));
        expect(mine.status).toBe(200);
        expect(mine.body.data.role).toEqual(expect.objectContaining({ code: 'CUSTOMER', level: 10, system_key: 'client' }));
        expect(mine.body.data.permissions.map((p: any) => p.key)).toContain('document.get_all');
        expect(mine.body.data.ui).toContain('ui.organizations');

        const root = await api().get('/me/permissions').set(as('root'));
        expect(root.body.data.role).toEqual(expect.objectContaining({ level: 100, system_key: 'super_admin' }));
        expect(root.body.data.permissions.map((p: any) => p.key)).toEqual(expect.arrayContaining(['role.manage', 'session.revoke']));
        expect((await api().get('/me/permissions').set('x-api-key', apiKey)).status).not.toBe(200);
    });

    it('the list of roles respects the levels: the platform admin sees the roles below its level, the super admin sees all; the detail of a role at its level or above is 404', async () => {
        const level = async (who: string) => (await api().get('/me/permissions').set(as(who))).body.data.role.level as number;
        const adminLevel = await level('admin');
        const everything = (await api().get('/roles').set(as('root'))).body.data as any[];
        expect(everything.map(role => role.code)).toEqual(expect.arrayContaining([SUPER, ADMIN, 'CUSTOMER']));

        const seen = (await api().get('/roles').set(as('admin'))).body.data as any[];
        expect(seen.map(role => role.code)).toEqual(everything.filter(role => role.level < adminLevel).map(role => role.code));
        expect(seen.every(role => role.level < adminLevel)).toBe(true);
        expect(seen.map(role => role.code)).toContain('CUSTOMER');
        expect(seen.map(role => role.code)).not.toContain(SUPER);
        expect(seen.map(role => role.code)).not.toContain(ADMIN);
        expect((await api().get('/roles').set(as('admin'))).body.pagination.total).toBe(seen.length);

        // The detail: the same 404 as a role that does not exist, for the role of its own level and for the ones above
        expect((await api().get(`/roles/${SUPER}`).set(as('admin'))).status).toBe(404);
        expect((await api().get(`/roles/${ADMIN}`).set(as('admin'))).status).toBe(404);
        expect((await api().get('/roles/NOPE').set(as('admin'))).body.info).toBe((await api().get(`/roles/${SUPER}`).set(as('admin'))).body.info);
        expect((await api().get('/roles/CUSTOMER').set(as('admin'))).status).toBe(200);
        // The super admin reads every one, its own and the others of its level
        for (const code of [SUPER, ADMIN, 'CUSTOMER']) expect((await api().get(`/roles/${code}`).set(as('root'))).status).toBe(200);
        // The route of 1.x follows the same rule
        const legacy = (await api().get('/role/get_all').set(as('admin'))).body.data.map((role: any) => role.code);
        expect(legacy).toEqual(seen.map(role => role.code));
        expect((await api().get('/role/get_all').set(as('root'))).body.data.map((role: any) => role.code)).toEqual(expect.arrayContaining([SUPER, ADMIN]));
    });

    it('the roles and the catalog: the admin reads them, a client gets 403, an unknown role 404', async () => {
        const roles = await api().get('/roles').set(as('admin'));
        expect(roles.status).toBe(200);
        // Nobody sees the roles of their level or higher: the admin does not see the super admin nor its own role
        expect(roles.body.data.map((role: any) => role.code)).toEqual(expect.arrayContaining(['CUSTOMER']));
        expect(roles.body.data.map((role: any) => role.code)).not.toEqual(expect.arrayContaining([SUPER]));
        const customer = await api().get('/roles/CUSTOMER').set(as('admin'));
        expect(customer.body.data).toEqual(expect.objectContaining({ code: 'CUSTOMER', is_default: true, permissions: expect.any(Array) }));
        expect((await api().get('/roles/NOPE').set(as('admin'))).status).toBe(404);
        const catalog = await api().get('/permissions').set(as('admin'));
        expect(catalog.body.data.map((p: any) => p.key)).toEqual(expect.arrayContaining(['role.manage', 'payment.update', 'ui.audit']));
        expect((await api().get('/roles').set(as('customer'))).status).toBe(403);
        expect((await api().get('/permissions').set(as('customer'))).status).toBe(403);
        // The route of 1.x reads the same roles
        expect((await api().get('/role/get_all').set(as('admin'))).body.data.map((role: any) => role.code)).toContain('CUSTOMER');
    });

    it('the super admin creates a role, sets its permissions and gives it to a user (whose old tokens stop)', async () => {
        expect((await api().post('/roles').set(as('customer')).send({ code: MANAGER, name: 'Manager', level: 50 })).status).toBe(403);
        expect((await api().post('/roles').set(as('root')).send({ code: 'bad code', name: 'x', level: 50 })).status).toBe(400);
        const created = await api().post('/roles').set(as('root')).send({ code: MANAGER, name: 'Manager', level: 50, description: 'Manages documents' });
        expect(created.status).toBe(200);
        expect(created.body.data).toEqual(expect.objectContaining({ code: MANAGER, level: 50, system_key: null, permissions: [] }));
        expect((await api().post('/roles').set(as('root')).send({ code: MANAGER, name: 'Again', level: 40 })).status).toBe(409);

        expect((await api().put(`/roles/${MANAGER}/permissions`).set(as('root')).send({ permissions: ['nope.nothing'] })).status).toBe(400);
        expect((await api().put(`/roles/${MANAGER}/permissions`).set(as('root')).send({ permissions: [{ key: 'ui.organizations', scope: 'own' }] })).status).toBe(400);
        const granted = await api().put(`/roles/${MANAGER}/permissions`).set(as('root'))
            .send({ permissions: ['role.manage', 'role.get_all', 'document.get_all', { key: 'document.update', scope: 'own' }] });
        expect(granted.status).toBe(200);
        expect(granted.body.data.permissions).toEqual(expect.arrayContaining([{ key: 'document.update', scope: 'own' }, { key: 'role.manage', scope: 'all' }]));

        const oldToken = tokens.manager;
        const assigned = await api().put(`/users/${ids.manager}/role`).set(as('root')).send({ role_code: MANAGER });
        expect(assigned.status).toBe(200);
        expect(assigned.body.data.role).toBe(MANAGER);
        expect((await api().get('/me/permissions').set(withToken(oldToken))).status).toBe(401);
        await loginAs('manager');
        expect((await api().get('/me/permissions').set(as('manager'))).body.data.role).toEqual(expect.objectContaining({ code: MANAGER, level: 50 }));
        expect((await api().put(`/users/not-a-uuid/role`).set(as('root')).send({ role_code: MANAGER })).status).toBe(400);
        expect((await api().put(`/users/${MISSING_UUID}/role`).set(as('root')).send({ role_code: MANAGER })).status).toBe(404);
        expect((await api().put(`/users/${ids.target}/role`).set(as('root')).send({ role_code: 'NOPE' })).status).toBe(400);
    });

    it('escalation attempts answer 403: levels, permissions not held, own role, the super admin role', async () => {
        // A manager (level 50, with role.manage) only manages roles below 50, and only gives what it has
        expect((await api().post('/roles').set(as('manager')).send({ code: `${run}-peer`, name: 'Peer', level: 50 })).status).toBe(403);
        expect((await api().post('/roles').set(as('manager')).send({ code: `${run}-boss`, name: 'Boss', level: 60 })).status).toBe(403);
        expect((await api().post('/roles').set(as('manager')).send({ code: JUNIOR, name: 'Junior', level: 20 })).status).toBe(200);
        expect((await api().put(`/roles/${JUNIOR}/permissions`).set(as('manager')).send({ permissions: ['payment.update'] })).status).toBe(403);
        expect((await api().put(`/roles/${JUNIOR}/permissions`).set(as('manager')).send({ permissions: [{ key: 'document.update', scope: 'all' }] })).status).toBe(403);
        expect((await api().put(`/roles/${JUNIOR}/permissions`).set(as('manager')).send({ permissions: ['document.get_all', { key: 'document.update', scope: 'own' }] })).status).toBe(200);
        expect((await api().put(`/roles/${MANAGER}`).set(as('manager')).send({ name: 'Raised', level: 90 })).status).toBe(403);
        expect((await api().delete(`/roles/${ADMIN}`).set(as('manager'))).status).toBe(403);
        expect((await api().put(`/roles/${JUNIOR}`).set(as('manager')).send({ level: 70 })).status).toBe(403);
        expect((await api().put(`/roles/${JUNIOR}`).set(as('manager')).send({ name: 'Junior staff', level: 25 })).body.data)
            .toEqual(expect.objectContaining({ name: 'Junior staff', level: 25 }));

        // The admin (level 80) has no role.manage at first, and gives roles only below 80
        expect((await api().post('/roles').set(as('admin')).send({ code: `${run}-x`, name: 'X', level: 10 })).status).toBe(403);
        expect((await api().put(`/users/${ids.root}/role`).set(as('admin')).send({ role_code: 'CUSTOMER' })).status).toBe(403);
        expect((await api().put(`/users/${ids.admin}/role`).set(as('admin')).send({ role_code: SUPER })).status).toBe(403);
        expect((await api().put(`/users/${ids.target}/role`).set(as('admin')).send({ role_code: SUPER })).status).toBe(403);
        expect((await api().put(`/users/${ids.target}/role`).set(as('admin')).send({ role_code: ADMIN })).status).toBe(403);
        expect((await api().put(`/users/${ids.target}/role`).set(as('admin')).send({ role_code: JUNIOR })).status).toBe(200);
        expect((await api().put(`/users/${ids.target}/role`).set(as('customer')).send({ role_code: JUNIOR })).status).toBe(403);
        // The same through the user routes
        expect((await api().put('/user/edit').query({ id: ids.root }).set(as('admin')).send({ bio: 'x' })).status).toBe(403);
        expect((await api().put('/user/edit').query({ id: ids.target }).set(as('admin')).send({ role_code: SUPER })).status).toBe(403);
        expect((await api().put('/user/edit').query({ id: ids.target }).set(as('admin')).send({ role_code: 'NOPE' })).status).toBe(400);
        expect((await api().delete('/user/delete').query({ id: ids.root }).set(as('admin'))).status).toBe(403);
        expect((await api().post('/user/add').set(as('admin')).send({ first_name: 'A', last_name: 'E', email: emailOf('newsuper'), password: PASSWORD, role_code: SUPER })).status).toBe(403);
        expect((await api().post('/user/add').set(as('admin')).send({ first_name: 'A', last_name: 'E', email: emailOf('newadmin'), password: PASSWORD, role_code: ADMIN })).status).toBe(403);
        // An admin edits its own profile, never its own role
        expect((await api().put('/user/edit').query({ id: ids.admin }).set(as('admin')).send({ bio: 'Mine', role_code: SUPER })).status).toBe(200);
        const me = await (await Database.getInstance()).getRepository(User).findOne({ where: { id: ids.admin } });
        expect(me?.role_code).toBe(ADMIN);
        expect(me?.bio).toBe('Mine');
    });

    it('the role of new accounts is given by whoever creates users or gives roles, without holding its permissions; only below the own level', async () => {
        const ds = await Database.getInstance();
        const customer = await getPermissionService().roleOf('CUSTOMER');
        expect(customer).toEqual(expect.objectContaining({ isDefault: true }));
        // A role of the platform that creates people and gives roles, and lacks the permissions of the ordinary accounts
        const OPS = `${run}-ops`;
        const LOW = `${run}-low`;
        for (const [code, level] of [[OPS, 50], [LOW, customer!.level]] as const) {
            expect((await api().post('/roles').set(as('root')).send({ code, name: code, level })).status).toBe(200);
            expect((await api().put(`/roles/${code}/permissions`).set(as('root')).send({ permissions: ['user.create', 'role.assign', 'user.get_all'] })).status).toBe(200);
        }
        expect([...customer!.permissions.keys()].some(key => !['user.create', 'role.assign', 'user.get_all'].includes(key))).toBe(true);
        for (const [who, role] of [['ops', OPS], ['low', LOW]]) {
            await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Pablo', last_name: who, password: await hashPassword(PASSWORD),
                role_code: role, account_status: 'active', is_active_from_email: true,
            }));
            await loginAs(who);
        }
        // The list says it may be given, and it is: creating an account and changing the role of one
        const listed = await api().get('/roles').set(as('ops'));
        expect(listed.body.data.find((role: any) => role.code === 'CUSTOMER')).toEqual(expect.objectContaining({ can_assign: true }));
        const added = await api().post('/user/add').set(as('ops')).send({ first_name: 'Nueva', last_name: 'Cuenta', email: emailOf('by-ops'), role_code: 'CUSTOMER' });
        expect(added.status).toBe(200);
        expect((await api().put(`/users/${ids.target}/role`).set(as('ops')).send({ role_code: 'CUSTOMER' })).status).toBe(200);
        // Everything else of the rule stays: a role with a permission it lacks is never given, nor one at its own level
        expect((await api().put(`/users/${ids.target}/role`).set(as('ops')).send({ role_code: JUNIOR })).status).toBe(403);
        expect((await api().post('/user/add').set(as('low')).send({ first_name: 'Otra', last_name: 'Cuenta', email: emailOf('by-low'), role_code: 'CUSTOMER' })).status).toBe(403);
        expect((await api().get('/roles').set(as('low'))).body.data.some((role: any) => role.code === 'CUSTOMER' && role.can_assign)).toBe(false);
    });

    it('the system roles: the super admin role keeps its level, a system role is never deleted, a role with users neither', async () => {
        expect((await api().put(`/roles/${SUPER}`).set(as('root')).send({ level: 50 })).status).toBe(403);
        expect((await api().put(`/roles/${SUPER}/permissions`).set(as('root')).send({ permissions: [] })).status).toBe(403);
        expect((await api().put(`/roles/${SUPER}`).set(as('root')).send({ name: 'Super administrator' })).status).toBe(200);
        expect((await api().delete('/roles/CUSTOMER').set(as('root'))).status).toBe(403);
        expect((await api().delete(`/roles/${MANAGER}`).set(as('root'))).status).toBe(409);
        expect((await api().put(`/roles/${MANAGER}`).set(as('root')).send({})).status).toBe(400);

        // The default role of the registration can move to another role and back
        try {
            expect((await api().put(`/roles/${JUNIOR}`).set(as('root')).send({ is_default: true, is_public: true })).status).toBe(200);
            const registered = await api().post('/auth/register').set('x-api-key', apiKey)
                .send({ first_name: 'Ana', last_name: 'Ejemplo', email: emailOf('defaulted'), password: PASSWORD, consents: requiredConsents() });
            expect(registered.status).toBe(200);
            const user = await (await Database.getInstance()).getRepository(User).findOne({ where: { email: emailOf('defaulted') } });
            expect(user?.role_code).toBe(JUNIOR);
        } finally {
            expect((await api().put('/roles/CUSTOMER').set(as('root')).send({ is_default: true })).status).toBe(200);
        }
        expect((await api().get('/roles/CUSTOMER').set(as('root'))).body.data.is_default).toBe(true);

        // A role without users is deleted (its code stays taken)
        await api().put(`/users/${ids.target}/role`).set(as('root')).send({ role_code: 'CUSTOMER' });
        await (await Database.getInstance()).getRepository(User).update({ email: emailOf('defaulted') }, { role_code: 'CUSTOMER' });
        expect((await api().delete(`/roles/${JUNIOR}`).set(as('root'))).status).toBe(200);
        expect((await api().get(`/roles/${JUNIOR}`).set(as('root'))).status).toBe(404);
        expect((await api().post('/roles').set(as('root')).send({ code: JUNIOR, name: 'Again', level: 20 })).status).toBe(409);
    });

    it('the last active super admin cannot be deleted, deactivated or erase its account; another one can', async () => {
        const ds = await Database.getInstance();
        const [{ n }] = await ds.query("SELECT COUNT(*) AS n FROM users WHERE role_code = ? AND account_status = 'active' AND is_deleted = 0", [SUPER]);
        // The test database has one super admin (the one of SUPER_ADMIN)
        expect(Number(n)).toBe(1);
        expect((await api().delete('/user/delete').query({ id: ids.root }).set(as('root'))).status).toBe(409);
        expect((await api().delete('/privacy/account').set(as('root')).send({ password: config.SUPER_ADMIN.PASSWORD })).status).toBe(409);
        expect((await ds.getRepository(User).findOne({ where: { id: ids.root } }))?.account_status).toBe('active');

        // A second super admin can be suspended and deleted (the first one stays)
        const added = await api().post('/user/add').set(as('root'))
            .send({ first_name: 'Ana', last_name: 'Ejemplo', email: emailOf('super2'), password: PASSWORD, role_code: SUPER });
        expect(added.status).toBe(200);
        await ds.getRepository(User).update({ email: emailOf('super2') }, { account_status: 'active', is_active_from_email: true });
        const second = String(added.body.data.id);
        expect((await api().put('/user/edit').query({ id: second }).set(as('root')).send({ account_status: 'suspended' })).status).toBe(200);
        expect((await api().delete('/user/delete').query({ id: second }).set(as('root'))).status).toBe(200);
        expect((await api().delete('/user/delete').query({ id: ids.root }).set(as('root'))).status).toBe(409);
    });

    //*************************************** */
    //   Sessions
    //*************************************** */
    it('an account an administrator suspends, or whose password somebody else changes, is out at once; an edit never leaves a name empty', async () => {
        const inside = async () => (await api().get('/me/permissions').set(as('target'))).status;
        await loginAs('target');
        expect(await inside()).toBe(200);
        const edit = (body: object) => api().put('/user/edit').query({ id: ids.target }).set(as('root')).send(body);
        expect((await edit({ account_status: 'suspended' })).status).toBe(200);
        expect(await inside()).toBe(401);
        expect((await api().post('/auth/refresh_token').set('x-api-key', apiKey).send({ refresh_token: refresh.target })).status).not.toBe(200);
        expect((await edit({ account_status: 'active' })).status).toBe(200);
        await waitForNextSecond();
        await loginAs('target');
        // An edit that touches neither the status, the role nor the password closes nothing
        expect((await edit({ first_name: 'Berta' })).status).toBe(200);
        expect(await inside()).toBe(200);
        expect((await edit({ password: PASSWORD })).status).toBe(200);
        expect(await inside()).toBe(401);
        for (const body of [{ first_name: '' }, { last_name: '   ' }, { email: '' }]) expect((await edit(body)).status).toBe(400);
        await waitForNextSecond();
        await loginAs('target');
    });

    it('the accounts say the name of their role in the language of the request, and whether the caller may change them', async () => {
        const seen = async (who: string, id: string) => {
            const res = await api().get('/user/get').query({ id }).set(as(who)).set('Accept-Language', 'es');
            return { name: res.body.data.role_name, can: res.body.data.can_manage };
        };
        expect((await seen('root', ids.customer)).can).toBe(true);
        expect((await seen('root', ids.root)).can).toBe(false);
        expect(await seen('admin', ids.root)).toEqual({ name: expect.stringMatching(/\D{4,}/), can: false });
        const list = await api().get('/user/get_all').query({ q: emailOf('customer') }).set(as('admin'));
        expect(list.body.data[0]).toEqual(expect.objectContaining({ role: 'CUSTOMER', role_name: expect.any(String), can_manage: true }));
    });

    it('an administrator creates an account without a password: nobody knows one, and the link of the email (not a short one) sets it', async () => {
        const email = emailOf('invited');
        const added = await api().post('/user/add').set(as('root')).send({ first_name: 'Ana', last_name: 'Ejemplo', email, role_code: 'CUSTOMER', account_status: 'active', is_active_from_email: true });
        expect(added.status).toBe(200);
        const users = (await Database.getInstance()).getRepository(User);
        const stored = await users.findOneByOrFail({ email });
        expect(Boolean(stored.has_password)).toBe(false);
        const link = jsonwebtoken.decode(stored.forgot_password_token as string) as any;
        expect(link.exp - link.iat).toBeGreaterThan(3600);
        expect((await api().post(`/reset_password/${stored.forgot_password_token}`).set('x-api-key', apiKey).send({ password: PASSWORD })).status).toBe(200);
        const after = await users.findOneByOrFail({ email });
        expect(Boolean(after.has_password)).toBe(true);
        expect(after.verified_at).not.toBeNull();
        await login(email);
        expect((await api().post('/user/add').set(as('root')).send({ first_name: ' ', last_name: 'Ejemplo', email: emailOf('blank'), role_code: 'CUSTOMER' })).status).toBe(400);
    });

    it('the sessions of a user: listed, one closed alone (its token and refresh stop at once), refresh and logout', async () => {
        const other = await login(emailOf('customer'));
        const mine = await api().get('/me/sessions').set(as('customer'));
        expect(mine.status).toBe(200);
        const current = mine.body.data.find((session: any) => session.current);
        expect(current).toEqual(expect.objectContaining({ id: sidOf(tokens.customer), method: 'password', active: true, ip_address: expect.any(String) }));
        expect(mine.body.data.map((session: any) => session.id)).toContain(sidOf(other.access));

        expect((await api().delete(`/me/sessions/${sidOf(other.access)}`).set(as('customer'))).status).toBe(200);
        const closed = await api().get('/me/sessions').set(withToken(other.access));
        expect(closed.status).toBe(401);
        // Its sign-in page says why: it was closed from another device
        expect(closed.body.data).toEqual({ reason: 'session_closed' });
        expect((await api().post('/auth/refresh_token').set('x-api-key', apiKey).send({ refresh_token: other.refresh })).status).toBe(401);
        expect((await api().get('/me/sessions').set(as('customer'))).status).toBe(200);
        expect((await api().delete('/me/sessions/not-a-uuid').set(as('customer'))).status).toBe(400);
        expect((await api().delete(`/me/sessions/${MISSING_UUID}`).set(as('customer'))).status).toBe(404);
        // A session of another user is not found
        expect((await api().delete(`/me/sessions/${sidOf(tokens.admin)}`).set(as('customer'))).status).toBe(404);

        const refreshed = await api().post('/auth/refresh_token').set('x-api-key', apiKey).send({ refresh_token: refresh.customer });
        expect(refreshed.status).toBe(200);
        expect(sidOf(refreshed.body.data.access_token)).toBe(sidOf(tokens.customer));

        expect((await api().post('/auth/logout').set(as('customer'))).status).toBe(200);
        await loginAs('customer');
        const after = await api().get('/me/sessions').set(as('customer'));
        expect(after.body.data.find((session: any) => session.id === current.id)).toEqual(expect.objectContaining({ active: false, end_reason: 'logout' }));
    });

    it('an administrator lists and closes the sessions of the users below its level; the report of the logins by day', async () => {
        const list = await api().get(`/users/${ids.target}/sessions`).set(as('admin'));
        expect(list.status).toBe(200);
        expect(list.body.data.length).toBeGreaterThanOrEqual(1);
        expect((await api().get(`/users/${ids.target}/sessions`).set(as('customer'))).status).toBe(403);
        expect((await api().get('/users/not-a-uuid/sessions').set(as('admin'))).status).toBe(400);
        expect((await api().get(`/users/${MISSING_UUID}/sessions`).set(as('admin'))).status).toBe(404);

        await loginAs('target');
        const one = await api().delete(`/users/${ids.target}/sessions/${sidOf(tokens.target)}`).set(as('admin'));
        expect(one.status).toBe(200);
        const refused = await api().get('/me/permissions').set(as('target'));
        expect(refused.status).toBe(401);
        expect(refused.body.data).toEqual({ reason: 'session_closed_by_admin' });
        expect((await api().delete(`/users/${ids.target}/sessions/not-a-uuid`).set(as('admin'))).status).toBe(400);
        expect((await api().delete(`/users/${ids.target}/sessions/${MISSING_UUID}`).set(as('admin'))).status).toBe(404);

        const first = await login(emailOf('target'));
        const second = await login(emailOf('target'));
        const all = await api().delete(`/users/${ids.target}/sessions`).set(as('admin'));
        expect(all.status).toBe(200);
        expect(all.body.data.sessions).toBeGreaterThanOrEqual(2);
        expect((await api().get('/me/permissions').set(withToken(first.access))).status).toBe(401);
        expect((await api().get('/me/permissions').set(withToken(second.access))).status).toBe(401);
        // Never the sessions of a user of the own level or higher
        expect((await api().delete(`/users/${ids.root}/sessions`).set(as('admin'))).status).toBe(403);

        const today = new Date();
        const from = new Date(today.getTime() - 24 * 3600 * 1000).toISOString();
        const to = new Date(today.getTime() + 24 * 3600 * 1000).toISOString();
        const report = await api().get('/reports/logins').query({ from, to, user_id: ids.target }).set(as('admin'));
        expect(report.status).toBe(200);
        expect(report.body.data[0]).toEqual(expect.objectContaining({ user_id: ids.target, logins: expect.any(Number), approx_session_seconds: expect.any(Number) }));
        expect(report.body.data.reduce((sum: number, row: any) => sum + row.logins, 0)).toBeGreaterThanOrEqual(3);
        expect((await api().get('/reports/logins').query({ from: 'yesterday', to }).set(as('admin'))).status).toBe(400);
        expect((await api().get('/reports/logins').query({ from, to }).set(as('customer'))).status).toBe(403);

        // logout_all ends every session of the account
        await loginAs('target');
        expect((await api().post('/auth/logout_all').set(as('target'))).status).toBe(200);
        const ds = await Database.getInstance();
        const open = await ds.query('SELECT COUNT(*) AS n FROM user_sessions WHERE user_id = ? AND ended_at IS NULL', [ids.target]);
        expect(Number(open[0].n)).toBe(0);
    });

    //*************************************** */
    //   Audit
    //*************************************** */
    it('the security events are audited even with AUDIT.ENABLED=false; GET /audit filters by user, security and dates', async () => {
        const ds = await Database.getInstance();
        const before = new Date(Date.now() - 1000);
        config.AUDIT.ENABLED = false;
        try {
            await loginAs('customer');
            const udc = await api().post('/udc/add').set(as('root')).send({ code: `${run}-u1`, name: 'unit', value1: 'v' });
            expect(udc.status).toBe(200);
            const rows = await ds.getRepository(AuditLog).find({ where: { created_date: MoreThanOrEqual(before) } });
            expect(rows.some(row => row.action === 'user.logged_in' && row.entity_id === ids.customer && Number(row.is_security) === 1)).toBe(true);
            expect(rows.some(row => row.action === 'entity.created' && row.entity_id === String(udc.body.data.id))).toBe(false);
        } finally {
            config.AUDIT.ENABLED = true;
        }

        const actions = (await ds.getRepository(AuditLog).find({ where: { created_date: MoreThanOrEqual(startedAt) } })).map(row => row.action);
        expect(actions).toEqual(expect.arrayContaining(['role.created', 'role.permissions_changed', 'role.updated', 'role.deleted',
            'user.role_changed', 'session.revoked', 'user.logged_out']));

        const security = await api().get('/audit').query({ user_id: ids.customer, security: 'true', from: startedAt.toISOString() }).set(as('admin'));
        expect(security.status).toBe(200);
        expect(security.body.data.length).toBeGreaterThanOrEqual(1);
        expect(security.body.data.every((row: any) => row.is_security === true && row.actor_id === ids.customer)).toBe(true);
        expect((await api().get('/audit').query({ security: 'maybe' }).set(as('admin'))).status).toBe(400);

        // By person and by topic, with the names already read: nobody has to know an id or the name of an event
        const today = new Date().toISOString().slice(0, 10);
        const of = await api().get('/audit').query({ person: `${run}-customer`, topic: 'access', to: today, size: '5' }).set(as('admin'));
        expect(of.status).toBe(200);
        expect(of.body.data.length).toBeGreaterThanOrEqual(1);
        expect(of.body.data.every((row: any) => /^(user\.|session\.)/.test(row.action))).toBe(true);
        expect(of.body.data.some((row: any) => row.actor?.id === ids.customer && row.actor.email.includes(`${run}-customer`))).toBe(true);
        expect((await api().get('/audit').query({ topic: 'nope' }).set(as('admin'))).status).toBe(400);
        // An id that is not a UUID is nobody's: 404, never a failure of the database
        expect((await api().get('/User/get').query({ id: '999999999' }).set(as('admin'))).status).toBe(404);
        expect((await api().put('/User/edit').query({ id: '999999999' }).set(as('admin')).send({ first_name: 'Nobody' })).status).toBe(404);
        expect((await api().delete('/User/delete').query({ id: '999999999' }).set(as('admin'))).status).toBe(404);
        expect((await api().get('/audit').query({ person: `${run}-nobody-has-this` }).set(as('admin'))).body.data).toEqual([]);
        expect((await api().get('/audit').set(as('customer'))).status).toBe(403);
    });
});
