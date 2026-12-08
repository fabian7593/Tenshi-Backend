import request from 'supertest';
import jsonwebtoken from 'jsonwebtoken';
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
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { useDirectAdd } from '../support/directAdd';
import { snapshotAdminRole } from '../support/rbac';
import { deleteNoticesOf } from '../support/billing';

/*
    end to end, multi-tenant mode with the admin as the administrator of an organization (Tenshi 2.1): the admin sees
    nothing of another organization, the routes of the platform answer 403 to it, it cannot delete the organization
    nor touch the owner, the owner gives and takes the admin role and hands the organization over, nobody escalates,
    and GET /me/context says who is who. The admin role of the database is changed for the run and put back at the end.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the app starts: this process runs as multi-tenant
config.TENANCY.MODE = 'multi';
useDirectAdd();

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const OWNER = config.TENANCY.OWNER_ROLE;
const CLIENT = config.ROLES.CLIENT_ROLE;
const ADMIN = config.ROLES.ADMIN_ROLE;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const PEOPLE = ['ownerA', 'adminA', 'memberA', 'ownerB', 'memberB', 'outsider'];

describeWithDb('e2e: the admin of an organization in multi-tenant mode', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const memberIds: Record<string, number> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const claims = (token: string) => jsonwebtoken.decode(token) as any;
    let restoreAdminRole: () => Promise<void> = async () => undefined;

    async function loginAs(who: string, email: string = emailOf(who), password: string = PASSWORD) {
        const res = await api().post('/auth/login').set('x-api-key', apiKey).send({ email, password });
        expect(res.status).toBe(200);
        tokens[who] = res.body.data.access_token;
    }
    async function switchTo(who: string, organizationId: string | null) {
        const res = await api().post('/me/organization').set(as(who)).send({ organization_id: organizationId });
        expect(res.status).toBe(200);
        tokens[who] = res.body.data.access_token;
    }
    async function memberIdOf(who: string, viewer: string) {
        const list = await api().get('/organization_member/get_all').set(as(viewer));
        expect(list.status).toBe(200);
        return list.body.data.find((member: any) => member.user_id === ids[who])?.id as number;
    }

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        restoreAdminRole = await snapshotAdminRole();
        app = await createApp();
        const ds = await Database.getInstance();
        // This database was made in single mode: the admin becomes the administrator of an organization (put back in afterAll)
        await ds.transaction(manager => applyAdminRole(manager, 'multi', permissionCatalog(moduleRegistry.permissions())));
        await getPermissionService().invalidate();
        for (const who of [...PEOPLE, 'platformAdmin']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: who === 'platformAdmin' ? ADMIN : CLIENT, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
        }
        await loginAs('root', config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD);
        for (const who of [...PEOPLE, 'platformAdmin']) await loginAs(who);
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        const organizations = (await ds.query('SELECT id FROM organizations WHERE name LIKE ?', [`${run}%`])).map((row: any) => row.id);
        if (organizations.length > 0) {
            await ds.query('DELETE FROM organization_invitations WHERE organization_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organization_members WHERE organization_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organizations WHERE id IN (?)', [organizations]);
        }
        await ds.query('DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE code LIKE ?)', [`${run}-%`]);
        await ds.query('DELETE FROM roles WHERE code LIKE ?', [`${run}-%`]);
        await restoreAdminRole();
        // The owner role is a seed of the multi-tenant mode: removed when this run created it
        const [ownerRole] = await ds.query('SELECT id FROM roles WHERE code = ? AND created_date >= ?', [OWNER, startedAt]);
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
        getPermissionService().invalidate();
        await Database.closeConnection();
        setTenancyModeForTests(null);
        jest.restoreAllMocks();
    });

    it('two owners create their organizations; each adds its people, and the owner gives the admin role', async () => {
        for (const [who, key] of [['ownerA', 'A'], ['ownerB', 'B']]) {
            const created = await api().post('/organization/add').set(as(who)).send({ name: `${run} ${key}` });
            expect(created.status).toBe(200);
            orgs[key] = created.body.data.id;
            await switchTo(who, orgs[key]);
        }
        // The owner of A gives the admin role (60 < 70: it can) and the client role
        const admin = await api().post('/organization_member/add').set(as('ownerA')).send({ user_id: ids.adminA, role_code: ADMIN });
        expect(admin.status).toBe(200);
        expect(admin.body.data.role_code).toBe(ADMIN);
        expect((await api().post('/organization_member/add').set(as('ownerA')).send({ user_id: ids.memberA, role_code: CLIENT })).status).toBe(200);
        expect((await api().post('/organization_member/add').set(as('ownerB')).send({ user_id: ids.memberB, role_code: CLIENT })).status).toBe(200);
        await switchTo('adminA', orgs.A);
        await switchTo('memberA', orgs.A);
        memberIds.ownerA = await memberIdOf('ownerA', 'ownerA');
        memberIds.adminA = await memberIdOf('adminA', 'ownerA');
        memberIds.memberA = await memberIdOf('memberA', 'ownerA');
        memberIds.memberB = await memberIdOf('memberB', 'ownerB');
        expect(claims(tokens.adminA)).toEqual(expect.objectContaining({ org: orgs.A, org_role: ADMIN, role: CLIENT }));
    });

    it('GET /me/context in multi mode: the user, the role in the organization, the organization, the permissions and the tenancy', async () => {
        const context = (await api().get('/me/context').set(as('adminA'))).body.data;
        expect(context.tenancy).toBe('multi');
        expect(context.user).toEqual({ id: ids.adminA, email: emailOf('adminA'), name: 'Ana Ejemplo adminA' });
        expect(context.role).toEqual(expect.objectContaining({ code: ADMIN, level: 60, system_key: 'admin' }));
        expect(context.organization).toEqual({ id: orgs.A, name: `${run} A`, role: ADMIN, closes_at: null, kind: 'standard' });
        const keys = context.permissions.map((permission: any) => permission.key);
        expect(keys).toEqual(expect.arrayContaining(['organization.update', 'organization.invite', 'organization.member_manage', 'role.get_all']));
        for (const key of ['user.get_all', 'audit.get_all', 'organization.get_all', 'organization.close', 'organization.transfer', 'role.manage']) expect(keys).not.toContain(key);
        expect(context.ui).toContain('ui.organizations');
        expect(context.modules).toEqual(expect.arrayContaining(['organizations', 'roles']));

        const owner = (await api().get('/me/context').set(as('ownerA'))).body.data;
        expect(owner.role).toEqual(expect.objectContaining({ code: OWNER, level: 70, system_key: 'owner' }));
        expect(owner.permissions.map((permission: any) => permission.key)).toEqual(expect.arrayContaining([...keys.filter((key: string) => !key.startsWith('document.')), 'organization.close', 'organization.transfer']));
        // Without an organization: none
        const platform = (await api().get('/me/context').set(as('outsider'))).body.data;
        expect(platform.organization).toBeNull();
        expect(platform.tenancy).toBe('multi');
        const root = (await api().get('/me/context').set(as('root'))).body.data;
        expect(root.role).toEqual(expect.objectContaining({ level: 100, system_key: 'super_admin' }));
        expect(root.permissions.map((permission: any) => permission.key)).toContain('user.get_all');
    });

    it('the catalog tells the scope of each permission', async () => {
        const catalog = (await api().get('/permissions').set(as('root'))).body.data;
        const scopeOf = (key: string) => catalog.find((permission: any) => permission.key === key)?.scope;
        expect(scopeOf('user.get_all')).toBe('platform');
        expect(scopeOf('organization.member_manage')).toBe('organization');
        expect((await api().get('/permissions').set(as('adminA'))).status).toBe(200);
    });

    it('the admin of an organization never sees another one: its members answer 404, its list only has its own', async () => {
        const list = await api().get('/organization_member/get_all').set(as('adminA'));
        expect(list.body.data.map((member: any) => member.user_id).sort()).toEqual([ids.adminA, ids.memberA, ids.ownerA].sort());
        expect((await api().get('/organization_member/get').query({ id: memberIds.memberB }).set(as('adminA'))).status).toBe(404);
        expect((await api().put('/organization_member/edit').query({ id: memberIds.memberB }).set(as('adminA')).send({ role_code: CLIENT, status: 'suspended' })).status).toBe(404);
        expect((await api().delete('/organization_member/delete').query({ id: memberIds.memberB }).set(as('adminA'))).status).toBe(404);
        // The other organization's own list never has A's people
        const other = await api().get('/organization_member/get_all').set(as('ownerB'));
        expect(other.body.data.map((member: any) => member.user_id)).not.toContain(ids.adminA);
        // An organization it does not belong to cannot be entered
        expect((await api().post('/me/organization').set(as('adminA')).send({ organization_id: orgs.B })).status).toBe(403);
    });

    it('the routes of the platform answer 403 to the admin of an organization (and to a platform admin in multi mode), 200 to the super admin', async () => {
        for (const who of ['adminA', 'platformAdmin']) {
            for (const route of ['/User/get_all', '/organization/get_all', '/reports/logins', '/audit']) {
                expect([who, route, (await api().get(route).set(as(who))).status]).toEqual([who, route, 403]);
            }
            expect((await api().post('/roles').set(as(who)).send({ code: `${run}-x`, name: 'X', level: 10 })).status).toBe(403);
            expect((await api().put(`/users/${ids.memberA}/role`).set(as(who)).send({ role_code: CLIENT })).status).toBe(403);
        }
        for (const route of ['/User/get_all', '/organization/get_all', '/audit']) {
            expect([route, (await api().get(route).set(as('root'))).status]).toEqual([route, 200]);
        }
    });

    it('the admin cannot delete the organization, transfer it, nor touch the owner', async () => {
        expect((await api().delete('/organization/delete').query({ id: orgs.A }).set(as('adminA'))).status).toBe(403);
        expect((await api().post(`/organization_member/${memberIds.memberA}/transfer_ownership`).set(as('adminA'))).status).toBe(403);
        // The owner: not demoted, not removed, not suspended
        const edit = (body: object) => api().put('/organization_member/edit').query({ id: memberIds.ownerA }).set(as('adminA')).send(body);
        expect((await edit({ role_code: CLIENT })).status).toBe(403);
        expect((await edit({ role_code: ADMIN })).status).toBe(403);
        expect((await edit({ status: 'suspended' })).status).toBe(403);
        expect((await api().delete('/organization_member/delete').query({ id: memberIds.ownerA }).set(as('adminA'))).status).toBe(403);
        // The owner is still there, with its session
        expect((await api().get('/me/context').set(as('ownerA'))).status).toBe(200);
    });

    it('anti-escalation: the admin gives neither the admin nor the owner role (not in an invitation either), nor a role with a permission it lacks', async () => {
        const give = (role: string) => api().post('/organization_member/add').set(as('adminA')).send({ user_id: ids.outsider, role_code: role });
        expect((await give(ADMIN)).status).toBe(403);
        expect((await give(OWNER)).status).toBe(403);
        expect((await give(config.SERVER.SUPER_ADMIN_ROLE as string)).status).toBe(403);
        expect((await api().post('/organization_invitation/add').set(as('adminA')).send({ email: emailOf('outsider'), role_code: ADMIN })).status).toBe(403);
        // Promoting a member to admin, or itself to owner
        expect((await api().put('/organization_member/edit').query({ id: memberIds.memberA }).set(as('adminA')).send({ role_code: ADMIN })).status).toBe(403);
        expect((await api().put('/organization_member/edit').query({ id: memberIds.adminA }).set(as('adminA')).send({ role_code: OWNER })).status).toBe(403);
        // A platform role (support staff that reads every account) marked as assignable by the super admin has a permission the admin lacks
        const support = `${run}-support`;
        expect((await api().post('/roles').set(as('root')).send({ code: support, name: 'Support', level: 20 })).status).toBe(200);
        expect((await api().put(`/roles/${support}/permissions`).set(as('root')).send({ permissions: ['user.get_all'] })).status).toBe(200);
        expect((await api().put(`/roles/${support}`).set(as('root')).send({ is_org_assignable: true })).status).toBe(200);
        const escalation = await give(support);
        expect(escalation.status).toBe(403);
        expect(escalation.body.info).toMatch(/user\.get_all/);
        // What it can do: give the client role
        expect((await give(CLIENT)).status).toBe(200);
        expect((await api().delete('/organization_member/delete').query({ id: await memberIdOf('outsider', 'adminA') }).set(as('adminA'))).status).toBe(200);
    });

    it('the admin manages the members below it: roles, state and removal', async () => {
        const edit = await api().put('/organization_member/edit').query({ id: memberIds.memberA }).set(as('adminA')).send({ status: 'suspended' });
        expect(edit.status).toBe(200);
        expect((await api().put('/organization_member/edit').query({ id: memberIds.memberA }).set(as('adminA')).send({ status: 'active' })).status).toBe(200);
        expect((await api().put('/organization').set(as('adminA')).send({ name: `${run} A` })).status).not.toBe(500);
        const renamed = await api().put('/organization/edit').set(as('adminA')).send({ id: orgs.A, name: `${run} A` });
        expect(renamed.status).toBe(200);
        // The invitation of a client: allowed
        const invited = await api().post('/organization_invitation/add').set(as('adminA')).send({ email: emailOf('outsider'), role_code: CLIENT });
        expect(invited.status).toBe(200);
        expect((await api().delete('/organization_invitation/delete').query({ id: invited.body.data.id }).set(as('adminA'))).status).toBe(200);
    });

    it('the owner gives and takes the admin role, and always remains', async () => {
        const down = await api().put('/organization_member/edit').query({ id: memberIds.adminA }).set(as('ownerA')).send({ role_code: CLIENT });
        expect(down.status).toBe(200);
        // The admin's session in the organization ended with the change
        expect((await api().get('/me/context').set(as('adminA'))).status).toBe(401);
        const up = await api().put('/organization_member/edit').query({ id: memberIds.adminA }).set(as('ownerA')).send({ role_code: ADMIN });
        expect(up.status).toBe(200);
        await loginAs('adminA');
        await switchTo('adminA', orgs.A);
        // The only owner cannot leave or be demoted by itself
        expect((await api().delete('/organization_member/delete').query({ id: memberIds.ownerA }).set(as('ownerA'))).status).toBe(409);
        expect((await api().put('/organization_member/edit').query({ id: memberIds.ownerA }).set(as('ownerA')).send({ role_code: ADMIN })).status).toBe(403);
    });

    it('the owner hands the organization over to an admin and becomes an admin; the new owner keeps one owner', async () => {
        // Not to itself, not to a suspended member, not to someone who is not a member
        expect((await api().post(`/organization_member/${memberIds.ownerA}/transfer_ownership`).set(as('ownerA'))).status).toBe(403);
        expect((await api().post('/organization_member/999999999/transfer_ownership').set(as('ownerA'))).status).toBe(404);
        expect((await api().post('/organization_member/not-a-number/transfer_ownership').set(as('ownerA'))).status).toBe(400);
        await api().put('/organization_member/edit').query({ id: memberIds.memberA }).set(as('ownerA')).send({ status: 'suspended' });
        expect((await api().post(`/organization_member/${memberIds.memberA}/transfer_ownership`).set(as('ownerA'))).status).toBe(404);
        await api().put('/organization_member/edit').query({ id: memberIds.memberA }).set(as('ownerA')).send({ status: 'active' });

        const done = await api().post(`/organization_member/${memberIds.adminA}/transfer_ownership`).set(as('ownerA'));
        expect(done.status).toBe(200);
        expect(done.body.data.role_code).toBe(OWNER);
        const ds = await Database.getInstance();
        const rows = await ds.query('SELECT user_id, role_code FROM organization_members WHERE organization_id = ? AND status = ? ORDER BY user_id', [orgs.A, 'active']);
        expect(rows.find((row: any) => row.user_id === ids.ownerA).role_code).toBe(ADMIN);
        expect(rows.find((row: any) => row.user_id === ids.adminA).role_code).toBe(OWNER);
        expect(rows.filter((row: any) => row.role_code === OWNER)).toHaveLength(1);
        // Both sessions in the organization ended: they enter again with their new role
        expect((await api().get('/me/context').set(as('ownerA'))).status).toBe(401);
        await loginAs('ownerA');
        await loginAs('adminA');
        await switchTo('ownerA', orgs.A);
        await switchTo('adminA', orgs.A);
        // The old owner is an admin now: it cannot close, transfer or touch the new owner
        expect((await api().get('/me/context').set(as('ownerA'))).body.data.role).toEqual(expect.objectContaining({ code: ADMIN, level: 60 }));
        expect((await api().delete('/organization/delete').query({ id: orgs.A }).set(as('ownerA'))).status).toBe(403);
        expect((await api().post(`/organization_member/${memberIds.ownerA}/transfer_ownership`).set(as('ownerA'))).status).toBe(403);
        expect((await api().put('/organization_member/edit').query({ id: memberIds.adminA }).set(as('ownerA')).send({ role_code: CLIENT })).status).toBe(403);
        // The new owner is the last one
        expect((await api().delete('/organization_member/delete').query({ id: memberIds.adminA }).set(as('adminA'))).status).toBe(409);
    });

    it('the owner chooses the role it keeps after a transfer; without one it is an admin only where the organization gives that role', async () => {
        const MEMBER = config.TENANCY.MEMBER_ROLE;
        const ds = await Database.getInstance();
        const transfer = (who: string, memberId: number, body: object = {}) =>
            api().post(`/organization_member/${memberId}/transfer_ownership`).set(as(who)).send(body);
        const roleIn = async (who: string) => (await ds.query(
            'SELECT role_code FROM organization_members WHERE organization_id = ? AND user_id = ? AND status = ?', [orgs.B, ids[who], 'active']))[0]?.role_code;
        memberIds.ownerB = await memberIdOf('ownerB', 'ownerB');

        // Never the owner role, a role the organization does not give, one with a permission the owner lacks, nor an unknown code
        const owner = await transfer('ownerB', memberIds.memberB, { previous_owner_role: OWNER });
        expect(owner.status).toBe(403);
        expect(owner.body.data.reason).toBe('forbidden_level');
        const platform = await transfer('ownerB', memberIds.memberB, { previous_owner_role: config.SERVER.SUPER_ADMIN_ROLE as string });
        expect(platform.status).toBe(403);
        expect(platform.body.data.reason).toBe('not_assignable');
        const lacking = await transfer('ownerB', memberIds.memberB, { previous_owner_role: `${run}-support` });
        expect(lacking.status).toBe(403);
        expect(lacking.body.data.reason).toBe('permission_not_held');
        const unknown = await transfer('ownerB', memberIds.memberB, { previous_owner_role: `${run}-nobody` });
        expect(unknown.status).toBe(400);
        expect(unknown.body.data.reason).toBe('unknown_role');
        const malformed = await transfer('ownerB', memberIds.memberB, { previous_owner_role: 42 });
        expect(malformed.status).toBe(400);
        expect(malformed.body.data.errors).toEqual([{ field: 'previous_owner_role', code: 'format' }]);
        expect(await roleIn('ownerB')).toBe(OWNER);
        expect(await roleIn('memberB')).toBe(CLIENT);

        // The owner chooses the member role: it keeps it, the member is the owner
        const chosen = await transfer('ownerB', memberIds.memberB, { previous_owner_role: MEMBER });
        expect(chosen.status).toBe(200);
        expect(await roleIn('ownerB')).toBe(MEMBER);
        expect(await roleIn('memberB')).toBe(OWNER);
        await loginAs('ownerB');
        await loginAs('memberB');
        await switchTo('memberB', orgs.B);

        // An organization that cannot give the admin role: without previous_owner_role the owner becomes a member
        await ds.query('UPDATE roles SET is_org_assignable = 0 WHERE code = ? AND organization_id IS NULL', [ADMIN]);
        await getPermissionService().invalidate();
        try {
            expect((await transfer('memberB', memberIds.ownerB)).status).toBe(200);
        } finally {
            await ds.query('UPDATE roles SET is_org_assignable = 1 WHERE code = ? AND organization_id IS NULL', [ADMIN]);
            await getPermissionService().invalidate();
        }
        expect(await roleIn('ownerB')).toBe(OWNER);
        expect(await roleIn('memberB')).toBe(MEMBER);
        const [audit] = await ds.query('SELECT changes FROM audit_logs WHERE action = ? AND entity_id = ? ORDER BY id DESC LIMIT 1',
            ['organization.ownership_transferred', orgs.B]);
        expect(JSON.parse(String(audit.changes))).toEqual(expect.objectContaining({ from_user_id: ids.memberB, to_user_id: ids.ownerB, previous_owner_role: MEMBER }));
        await loginAs('ownerB');
        await switchTo('ownerB', orgs.B);
    });

    it('the new owner of a transfer counts one more company: an account that owns the most gets 409 organization_limit and nothing changes', async () => {
        const ds = await Database.getInstance();
        // adminA owns A; ownerB adds them to B as an admin and tries to hand B over to them
        expect((await api().post('/organization_member/add').set(as('ownerB')).send({ user_id: ids.adminA, role_code: ADMIN })).status).toBe(200);
        const adminInB = await memberIdOf('adminA', 'ownerB');
        const before = config.TENANCY.MAX_OWNED_ORGANIZATIONS;
        config.TENANCY.MAX_OWNED_ORGANIZATIONS = 1;
        try {
            const refused = await api().post(`/organization_member/${adminInB}/transfer_ownership`).set(as('ownerB')).send({});
            expect(refused.status).toBe(409);
            expect(refused.body.data).toEqual({ reason: 'organization_limit' });
        } finally {
            config.TENANCY.MAX_OWNED_ORGANIZATIONS = before;
        }
        const roles = await ds.query('SELECT user_id, role_code FROM organization_members WHERE organization_id = ? AND status = ? ORDER BY user_id', [orgs.B, 'active']);
        expect(roles.find((row: any) => row.user_id === ids.ownerB).role_code).toBe(OWNER);
        expect(roles.find((row: any) => row.user_id === ids.adminA).role_code).toBe(ADMIN);
        // The owner kept its session: the refused transfer ended nothing
        expect((await api().get('/me/context').set(as('ownerB'))).status).toBe(200);
    });

    it('only the owner closes the organization; its sessions end', async () => {
        expect((await api().delete('/organization/delete').query({ id: orgs.B }).set(as('ownerB'))).status).toBe(200);
        expect((await api().get('/me/context').set(as('ownerB'))).status).toBe(401);
    });

    it('the transfer is a security event in the audit', async () => {
        const ds = await Database.getInstance();
        const rows = await ds.query('SELECT is_security FROM audit_logs WHERE action = ? AND created_date >= ?', ['organization.ownership_transferred', startedAt]);
        expect(rows.length).toBeGreaterThanOrEqual(1);
        expect(rows.every((row: any) => Number(row.is_security) === 1)).toBe(true);
    });
});
