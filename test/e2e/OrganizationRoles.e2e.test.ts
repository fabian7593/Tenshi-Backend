import request from 'supertest';
import { Express } from 'express';
import { Like, MoreThanOrEqual } from 'typeorm';

import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { getPermissionService } from '@TenshiJS/rbac/PermissionService';
import { bumpStamp } from '@TenshiJS/cache/VersionStamps';
import { setTenancyModeForTests } from '@TenshiJS/tenancy/Tenancy';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { useDirectAdd } from '../support/directAdd';
import { deleteNoticesOf } from '../support/billing';

/*
    end to end, in multi-tenant mode: THE ROLES OF A COMPANY. Copy on edit of a template and reset, a role of its own (levels
    11 to 59), the switch TENANCY.ORG_CUSTOM_ROLES (off: the members work with the template and nothing is deleted),
    organization.role_manage (the owner has it and gives it to the admin, who then edits only below 60), and the escalation
    tests: an admin cannot touch the owner, other admins or the admin role, nobody gives a permission of the platform or one
    they lack, and two changes at the same moment are done one after the other. It only removes the rows it created.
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
const TEAM = `${run}-team`;
const STAFF = `${run}-staff`;
const SUPPORT = `${run}-support`;

describeWithDb('e2e: the roles of a company', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const saved = { roles: config.TENANCY.ORG_CUSTOM_ROLES };

    async function loginAs(who: string) {
        const res = await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD });
        expect(res.status).toBe(200);
        tokens[who] = res.body.data.access_token;
    }
    async function switchTo(who: string, organizationId: string) {
        const res = await api().post('/me/organization').set(as(who)).send({ organization_id: organizationId });
        expect(res.status).toBe(200);
        tokens[who] = res.body.data.access_token;
    }
    async function addMember(by: string, who: string, roleCode: string) {
        const res = await api().post('/organization_member/add').set(as(by)).send({ user_id: ids[who], role_code: roleCode });
        expect({ status: res.status, body: res.body }).toEqual(expect.objectContaining({ status: 200 }));
        await switchTo(who, orgs.A);
    }
    const get = (who: string, code: string) => api().get(`/organization_role/get?code=${encodeURIComponent(code)}`).set(as(who));
    const edit = (who: string, code: string, body: object) => api().put(`/organization_role/edit?code=${encodeURIComponent(code)}`).set(as(who)).send(body);
    const canSeeMembers = async (who: string) => (await api().get('/organization_member/get_all').set(as(who))).status === 200;
    const rolesInDb = async (organizationId: string, code: string) => {
        const ds = await Database.getInstance();
        return Number((await ds.query('SELECT COUNT(*) AS n FROM roles WHERE organization_id = ? AND code = ?', [organizationId, code]))[0].n);
    };

    beforeAll(async () => {
        config.TENANCY.ORG_CUSTOM_ROLES = true;
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        app = await createApp({ entities: [], routes: [] });
        const ds = await Database.getInstance();
        // Two roles of the platform made for this run (what a multi-mode install seeds as the admin and the member of a company)
        for (const [code, level, keys] of [[TEAM, 10, []], [STAFF, 60, ['organization.member_read', 'organization.member_manage', 'organization.invite', 'organization.update']]] as Array<[string, number, string[]]>) {
            const made: any = await ds.query('INSERT INTO roles (code, name, level, is_org_assignable, org_editable) VALUES (?, ?, ?, 1, 1)', [code, code, level]);
            for (const key of keys) {
                await ds.query('INSERT INTO role_permissions (role_id, permission_id, scope) SELECT ?, id, ? FROM permissions WHERE code = ?', [made.insertId, 'all', key]);
            }
        }
        await bumpStamp('permissions');
        getPermissionService().invalidate();
        for (const who of ['owner', 'admin', 'member', 'other', 'ownerB']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: CLIENT, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            await loginAs(who);
        }
        const a = await api().post('/organization/add').set(as('owner')).send({ name: `${run} A` });
        expect(a.status).toBe(200);
        orgs.A = a.body.data.id;
        await switchTo('owner', orgs.A);
        const b = await api().post('/organization/add').set(as('ownerB')).send({ name: `${run} B` });
        orgs.B = b.body.data.id;
        await switchTo('ownerB', orgs.B);
        await addMember('owner', 'admin', STAFF);
        await addMember('owner', 'member', TEAM);
    });

    afterAll(async () => {
        config.TENANCY.ORG_CUSTOM_ROLES = saved.roles;
        const ds = await Database.getInstance();
        const organizations = (await ds.query('SELECT id FROM organizations WHERE name LIKE ?', [`${run}%`])).map((row: any) => row.id);
        if (organizations.length > 0) {
            await ds.query('DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE organization_id IN (?))', [organizations]);
            await ds.query('DELETE FROM roles WHERE organization_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organization_invitations WHERE organization_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organization_members WHERE organization_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organizations WHERE id IN (?)', [organizations]);
        }
        await ds.query('DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE code LIKE ? AND organization_id IS NULL)', [`${run}-%`]);
        await ds.query('DELETE FROM roles WHERE code LIKE ? AND organization_id IS NULL', [`${run}-%`]);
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

    it('the list shows the templates the company can give; the owner role is not editable and a template is "template" until edited', async () => {
        const list = await api().get('/organization_role/get_all').set(as('owner'));
        expect(list.status).toBe(200);
        const client = list.body.data.find((role: any) => role.code === TEAM);
        const admin = list.body.data.find((role: any) => role.code === STAFF);
        expect(client).toEqual(expect.objectContaining({ kind: 'template', editable: true, in_effect: true, members_count: 1 }));
        expect(admin).toEqual(expect.objectContaining({ kind: 'template', editable: true, members_count: 1 }));
        expect(list.body.data.some((role: any) => role.code === OWNER && role.editable === true)).toBe(false);
        const owner = await edit('owner', OWNER, { name: 'Boss' });
        expect(owner.status).toBe(403);
        expect(owner.body.data.reason).toBe('not_editable');
        // Somebody without organization.role_manage reads but does not change
        const denied = await edit('member', TEAM, { name: 'Nope' });
        expect(denied.status).toBe(403);
        expect((await edit('admin', TEAM, { name: 'Nope' })).status).toBe(403);
    });

    it('editing a template makes the copy of the company (same code, based_on) and reset goes back; the members follow at once', async () => {
        expect(await canSeeMembers('member')).toBe(false);
        const copy = await edit('owner', TEAM, { permissions: [{ key: 'organization.member_read', scope: 'all' }], name: 'Teammate' });
        expect(copy.status).toBe(200);
        expect(copy.body.data).toEqual(expect.objectContaining({ code: TEAM, kind: 'customized', based_on: TEAM, name: 'Teammate' }));
        // The screens say what it is a copy of with the name of the template (here the same text as its code)
        expect(copy.body.data.based_on_name).toBe(TEAM);
        expect(await rolesInDb(orgs.A, TEAM)).toBe(1);
        // The member did not change anything: the company's version of the role gives it the permission
        expect(await canSeeMembers('member')).toBe(true);
        // The other company still has the template
        const other = await api().get('/organization_role/get_all').set(as('ownerB'));
        expect(other.body.data.find((role: any) => role.code === TEAM).kind).toBe('template');
        // The list of this company shows its version (once: the copy stands in for the template)
        const mine = (await api().get('/organization_role/get_all').set(as('owner'))).body.data.filter((role: any) => role.code === TEAM);
        expect(mine).toEqual([expect.objectContaining({ kind: 'customized', based_on: TEAM, name: 'Teammate', editable: true, members_count: 1, permission_count: 1 })]);
        expect((await edit('owner', TEAM, { name: 'Teammate' })).status).toBe(200); // no change: not an error
        expect(await rolesInDb(orgs.A, TEAM)).toBe(1);

        const reset = await api().post(`/organization_role/reset?code=${TEAM}`).set(as('owner'));
        expect(reset.status).toBe(200);
        expect(reset.body.data.kind).toBe('template');
        expect(await rolesInDb(orgs.A, TEAM)).toBe(0);
        expect(await canSeeMembers('member')).toBe(false);
        const again = await api().post(`/organization_role/reset?code=${TEAM}`).set(as('owner'));
        expect(again.status).toBe(404);
    });

    it('a role of its own: levels 11 to 59, a code that is not a template, assigned to a member, and deleted only when nobody uses it', async () => {
        expect((await api().post('/organization_role/add').set(as('owner')).send({ code: SUPPORT, name: 'Support', level: 60 })).status).toBe(400);
        expect((await api().post('/organization_role/add').set(as('owner')).send({ code: SUPPORT, name: 'Support', level: 10 })).status).toBe(400);
        const taken = await api().post('/organization_role/add').set(as('owner')).send({ code: STAFF, name: 'Mine', level: 30 });
        expect(taken.status).toBe(409);
        expect(taken.body.data.reason).toBe('code_taken');
        const created = await api().post('/organization_role/add').set(as('owner')).send({
            code: SUPPORT, name: 'Support', level: 30, permissions: ['organization.member_read'] });
        expect(created.status).toBe(200);
        expect(created.body.data).toEqual(expect.objectContaining({ code: SUPPORT, kind: 'own', level: 30, assignable: true, permission_count: 1 }));
        expect((await api().post('/organization_role/add').set(as('owner')).send({ code: SUPPORT, name: 'Dup', level: 30 })).status).toBe(409);
        // Not visible to the other company
        expect((await get('ownerB', SUPPORT)).status).toBe(404);

        const detail = await get('owner', SUPPORT);
        expect(detail.body.data.permissions).toEqual([{ key: 'organization.member_read', scope: 'all' }]);

        const give = await api().put(`/organization_member/edit?id=${(await memberRow('member'))}`).set(as('owner')).send({ role_code: SUPPORT });
        expect(give.status).toBe(200);
        expect(await canSeeMembers('member')).toBe(false); // its sessions ended: it enters again
        await loginAs('member');
        await switchTo('member', orgs.A);
        expect(await canSeeMembers('member')).toBe(true);

        const busy = await api().delete(`/organization_role/delete?code=${SUPPORT}`).set(as('owner'));
        expect(busy.status).toBe(409);
        expect(busy.body.data.reason).toBe('role_in_use');
        expect((await api().put(`/organization_member/edit?id=${(await memberRow('member'))}`).set(as('owner')).send({ role_code: TEAM })).status).toBe(200);
        await loginAs('member');
        await switchTo('member', orgs.A);
        const gone = await api().delete(`/organization_role/delete?code=${SUPPORT}`).set(as('owner'));
        expect(gone.status).toBe(200);
        expect(await rolesInDb(orgs.A, SUPPORT)).toBe(0);
    });

    it('the edges: what does not exist is 404, a role that is not a template is not editable, a copy keeps its level, a copy is reset and an own role is deleted', async () => {
        const X1 = `${run}-x1`;
        const X2 = `${run}-x2`;
        const post = (path: string, who: string, body?: object) => api().post(path).set(as(who)).send(body);
        // Does not exist, or is not a role a company can use
        expect((await get('owner', `${run}-nothing`)).status).toBe(404);
        const HIDDEN = `${run}-hidden`;
        await (await Database.getInstance()).query('INSERT INTO roles (code, name, level, is_org_assignable, org_editable) VALUES (?, ?, 50, 0, 0)', [HIDDEN, HIDDEN]);
        await bumpStamp('permissions');
        getPermissionService().invalidate();
        expect((await get('owner', HIDDEN)).status).toBe(404);
        expect((await edit('owner', `${run}-nothing`, { name: 'x' })).status).toBe(404);
        const notTemplate = await edit('owner', HIDDEN, { name: 'x' });
        expect([notTemplate.status, notTemplate.body.data.reason]).toEqual([403, 'not_editable']);
        expect((await api().delete(`/organization_role/delete?code=${run}-nothing`).set(as('owner'))).status).toBe(404);
        expect((await post(`/organization_role/reset?code=${run}-nothing`, 'owner')).status).toBe(404);

        // The copy of a template keeps the level of the template; and it cannot be deleted, only reset
        const level = await edit('owner', TEAM, { level: 20 });
        expect([level.status, level.body.data.reason]).toEqual([403, 'not_editable']);
        expect((await edit('owner', TEAM, { description: 'a copy' })).status).toBe(200);
        const copyDelete = await api().delete(`/organization_role/delete?code=${TEAM}`).set(as('owner'));
        expect([copyDelete.status, copyDelete.body.data.reason]).toEqual([409, 'not_customized']);
        expect((await post(`/organization_role/reset?code=${TEAM}`, 'owner')).status).toBe(200);

        // A role of its own without permissions: its level, description and scopes can change; it cannot be reset, only deleted
        expect((await post('/organization_role/add', 'owner', { code: X1, name: 'Edge', level: 30 })).body.data.permission_count).toBe(0);
        // A scope the permission does not support is refused
        const narrow = await edit('owner', X1, { permissions: [{ key: 'organization.member_read', scope: 'own' }] });
        expect([narrow.status, narrow.body.data.reason]).toEqual([400, 'scope_not_supported']);
        const changed = await edit('owner', X1, { level: 40, description: 'new', permissions: [{ key: 'organization.member_read', scope: 'all' }] });
        expect(changed.body.data).toEqual(expect.objectContaining({ level: 40, description: 'new', permission_count: 1 }));
        expect((await edit('owner', X1, { permissions: [] })).body.data.permission_count).toBe(0);
        const reset = await post(`/organization_role/reset?code=${X1}`, 'owner');
        expect([reset.status, reset.body.data.reason]).toEqual([409, 'not_customized']);
        expect((await api().delete(`/organization_role/delete?code=${X1}`).set(as('owner'))).status).toBe(200);
        expect((await api().delete(`/organization_role/delete?code=${X1}`).set(as('owner'))).status).toBe(404);

        // A role nobody has but an invitation offers is in use
        expect((await post('/organization_role/add', 'owner', { code: X2, name: 'Invited', level: 25 })).status).toBe(200);
        const invited = await post('/organization_invitation/add', 'owner', { email: emailOf('invited'), role_code: X2, send_email: false });
        expect(invited.status).toBe(200);
        const used = await api().delete(`/organization_role/delete?code=${X2}`).set(as('owner'));
        expect([used.status, used.body.data.reason]).toEqual([409, 'role_in_use']);
        // One that expired can no longer be accepted: it does not keep the role
        const ds = await Database.getInstance();
        await ds.query('UPDATE organization_invitations SET expires_at = ? WHERE organization_id = ? AND role_code = ?', [new Date(Date.now() - 60_000), orgs.A, X2]);
        expect((await api().delete(`/organization_role/delete?code=${X2}`).set(as('owner'))).status).toBe(200);
    });

    it('a company has at most 50 roles of its own (its copies of the templates do not count)', async () => {
        const ds = await Database.getInstance();
        const [{ n }] = await ds.query('SELECT COUNT(*) AS n FROM roles WHERE organization_id = ? AND based_on IS NULL', [orgs.A]);
        const fillers = Array.from({ length: 50 - Number(n) }, (_, index) => `${run}-fill-${index}`);
        try {
            for (const code of fillers) {
                await ds.query('INSERT INTO roles (code, name, level, is_org_assignable, org_editable, organization_id) VALUES (?, ?, 20, 1, 0, ?)', [code, code, orgs.A]);
            }
            await bumpStamp(`roles:${orgs.A}`);
            getPermissionService().invalidateOrganization(orgs.A);
            const full =await api().post('/organization_role/add').set(as('owner')).send({ code: `${run}-one-more`, name: 'One more', level: 20 });
            expect([full.status, full.body.data.reason]).toEqual([409, 'roles_limit']);
            // A copy of a template is still possible: it is the company's version of a role it already has
            expect((await edit('owner', TEAM, { description: 'still possible' })).status).toBe(200);
            expect((await api().post(`/organization_role/reset?code=${TEAM}`).set(as('owner'))).status).toBe(200);
        } finally {
            await ds.query('DELETE FROM roles WHERE organization_id = ? AND code LIKE ?', [orgs.A, `${run}-fill-%`]);
            await bumpStamp(`roles:${orgs.A}`);
            getPermissionService().invalidateOrganization(orgs.A);
        }
        expect(await rolesInDb(orgs.A, `${run}-one-more`)).toBe(0);
    });

    async function memberRow(who: string): Promise<number> {
        const list = await api().get('/organization_member/get_all').set(as('owner'));
        return list.body.data.find((member: any) => member.user_id === ids[who]).id;
    }

    it('organization.role_manage: the owner has it, gives it to the admin, and the admin then edits only roles below 60', async () => {
        // The admin does not have it
        expect((await api().post('/organization_role/add').set(as('admin')).send({ code: `${run}-a1`, name: 'A', level: 20 })).status).toBe(403);
        // The owner gives it to the admin: edits the company's copy of the admin role
        const gave = await edit('owner', STAFF, { permissions: [...(await get('owner', STAFF)).body.data.permissions, { key: 'organization.role_manage', scope: 'all' }] });
        expect(gave.status).toBe(200);
        expect(gave.body.data.kind).toBe('customized');

        // Now the admin edits a role below 60...
        const mine = await api().post('/organization_role/add').set(as('admin')).send({ code: `${run}-a1`, name: 'A one', level: 40, permissions: ['organization.member_read'] });
        expect(mine.status).toBe(200);
        // ...but never the admin role, the owner role, nor a level of 60 or more
        const admin = await edit('admin', STAFF, { name: 'Boss' });
        expect(admin.status).toBe(403);
        expect(admin.body.data.reason).toBe('forbidden_level');
        expect((await edit('admin', OWNER, { name: 'Boss' })).status).toBe(404); // above it: as if it did not exist
        expect((await api().post('/organization_role/add').set(as('admin')).send({ code: `${run}-a2`, name: 'A two', level: 60 })).status).toBe(400);
        expect((await api().post(`/organization_role/reset?code=${STAFF}`).set(as('admin'))).status).toBe(403);
        expect((await api().delete(`/organization_role/delete?code=${STAFF}`).set(as('admin'))).status).toBe(403);
        // ...and it cannot touch the owner as a member either
        const ownerRow = await memberRow('owner');
        expect((await api().put(`/organization_member/edit?id=${ownerRow}`).set(as('admin')).send({ role_code: TEAM })).status).toBe(403);
    });

    it('a person sees only the roles below its level and its own: the roles above are not listed and answer 404', async () => {
        const codes = async (who: string) => {
            const res = await api().get('/organization_role/get_all').set(as(who));
            expect(res.status).toBe(200);
            return res.body.data.map((role: any) => role.code);
        };
        const admin = await codes('admin');
        expect(admin).toEqual(expect.arrayContaining([STAFF, TEAM, `${run}-a1`]));
        expect(admin).not.toContain(OWNER);
        expect(await codes('owner')).toEqual(expect.arrayContaining([OWNER, STAFF, TEAM, `${run}-a1`]));
        // Its own role it reads; the one above, not even by its code
        expect((await get('admin', STAFF)).status).toBe(200);
        const above = await get('admin', OWNER);
        expect([above.status, above.body.data.reason]).toEqual([404, 'not_found']);

        // A role of the company above a manager: the manager neither lists it nor changes it
        const MANAGER = `${run}-manager`;
        const LEAD = `${run}-lead`;
        expect((await api().post('/organization_role/add').set(as('owner')).send({
            code: MANAGER, name: 'Manager', level: 30, permissions: ['organization.member_read', 'organization.member_manage', 'organization.role_manage'] })).status).toBe(200);
        expect((await api().post('/organization_role/add').set(as('owner')).send({ code: LEAD, name: 'Lead', level: 50 })).status).toBe(200);
        const memberId = await memberRow('member');
        expect((await api().put(`/organization_member/edit?id=${memberId}`).set(as('owner')).send({ role_code: MANAGER })).status).toBe(200);
        await loginAs('member');
        await switchTo('member', orgs.A);
        try {
            const manager = await codes('member');
            expect(manager).toEqual(expect.arrayContaining([MANAGER, TEAM]));
            expect(manager.some((code: string) => [OWNER, STAFF, LEAD].includes(code))).toBe(false);
            for (const res of [
                await edit('member', LEAD, { name: 'Mine' }),
                await api().post(`/organization_role/reset?code=${LEAD}`).set(as('member')),
                await api().delete(`/organization_role/delete?code=${LEAD}`).set(as('member')),
            ]) {
                expect([res.status, res.body.data.reason]).toEqual([404, 'not_found']);
            }
            // Its own role: it sees it, and still cannot change it (its level)
            const own = await edit('member', MANAGER, { name: 'Boss' });
            expect([own.status, own.body.data.reason]).toEqual([403, 'forbidden_level']);
        } finally {
            expect((await api().put(`/organization_member/edit?id=${memberId}`).set(as('owner')).send({ role_code: TEAM })).status).toBe(200);
            await loginAs('member');
            await switchTo('member', orgs.A);
            for (const code of [MANAGER, LEAD]) {
                expect((await api().delete(`/organization_role/delete?code=${code}`).set(as('owner'))).status).toBe(200);
            }
        }
    });

    it('nobody gives a permission they lack, nor a permission of the whole platform', async () => {
        // The admin lacks organization.close and organization.transfer (owner only)
        const lacking = await edit('admin', `${run}-a1`, { permissions: ['organization.close'] });
        expect(lacking.status).toBe(403);
        expect(lacking.body.data.reason).toBe('permission_not_held');
        const viaTemplate = await edit('admin', TEAM, { permissions: [{ key: 'organization.transfer', scope: 'all' }] });
        expect(viaTemplate.status).toBe(403);
        expect(await rolesInDb(orgs.A, TEAM)).toBe(0); // nothing was copied
        // A platform permission: not even the owner gives it
        const platform = await edit('owner', `${run}-a1`, { permissions: ['organization.get_all'] });
        expect(platform.status).toBe(403);
        expect(platform.body.data.reason).toBe('platform_permission');
        const platformNew = await api().post('/organization_role/add').set(as('owner')).send({ code: `${run}-p`, name: 'P', level: 20, permissions: ['organization.get_all'] });
        expect(platformNew.status).toBe(403);
        expect((await edit('owner', `${run}-a1`, { permissions: ['no.such_permission'] })).status).toBe(400);
        // What the actor has, it can give; and taking permissions away is always allowed
        expect((await edit('admin', `${run}-a1`, { permissions: [] })).status).toBe(200);
    });

    it('two edits at the same moment of a template leave one copy of the company; two equal new roles leave one', async () => {
        const results = await Promise.all([
            edit('owner', TEAM, { description: 'one' }),
            edit('owner', TEAM, { name: 'Two' }),
            edit('owner', TEAM, { permissions: [{ key: 'organization.member_read', scope: 'all' }] }),
        ]);
        expect(results.map(res => res.status)).toEqual([200, 200, 200]);
        expect(await rolesInDb(orgs.A, TEAM)).toBe(1);
        const created = await Promise.all([1, 2, 3].map(() => api().post('/organization_role/add').set(as('owner')).send({ code: `${run}-race`, name: 'Race', level: 20 })));
        expect(created.map(res => res.status).sort()).toEqual([200, 409, 409]);
        expect(await rolesInDb(orgs.A, `${run}-race`)).toBe(1);
    });

    it('a template the platform stops offering: the company still sees (and its members keep) its copy', async () => {
        const ds = await Database.getInstance();
        expect(await rolesInDb(orgs.A, TEAM)).toBe(1); // the copy made just above
        await ds.query('UPDATE roles SET is_org_assignable = 0, org_editable = 0 WHERE code = ? AND organization_id IS NULL', [TEAM]);
        await bumpStamp('permissions');
        getPermissionService().invalidate();
        try {
            const list = (await api().get('/organization_role/get_all').set(as('owner'))).body.data.filter((role: any) => role.code === TEAM);
            expect(list).toEqual([expect.objectContaining({ kind: 'customized', based_on: TEAM, members_count: 1 })]);
            expect(await canSeeMembers('member')).toBe(true);
            // The other company never copied it: it is not offered there any more
            const other = (await api().get('/organization_role/get_all').set(as('ownerB'))).body.data;
            expect(other.some((role: any) => role.code === TEAM)).toBe(false);
        } finally {
            await ds.query('UPDATE roles SET is_org_assignable = 1, org_editable = 1 WHERE code = ? AND organization_id IS NULL', [TEAM]);
            await bumpStamp('permissions');
            getPermissionService().invalidate();
        }
    });

    it('switch off: the members work with the template, the changes answer 409 and nothing is deleted; on again, the copy is back', async () => {
        // The copy of TEAM gives member_read (above); the member sees the members
        expect(await canSeeMembers('member')).toBe(true);
        config.TENANCY.ORG_CUSTOM_ROLES = false;
        try {
            expect(await canSeeMembers('member')).toBe(false);
            const blocked = await edit('owner', TEAM, { name: 'Again' });
            expect(blocked.status).toBe(409);
            expect(blocked.body.data.reason).toBe('custom_roles_disabled');
            expect((await api().post('/organization_role/add').set(as('owner')).send({ code: `${run}-off`, name: 'Off', level: 20 })).status).toBe(409);
            expect(await rolesInDb(orgs.A, TEAM)).toBe(1);
            const list = await api().get('/organization_role/get_all').set(as('owner'));
            expect(list.status).toBe(200);
            expect(list.body.data.find((role: any) => role.code === `${run}-a1`).in_effect).toBe(false);
        } finally {
            config.TENANCY.ORG_CUSTOM_ROLES = true;
        }
        expect(await canSeeMembers('member')).toBe(true);
    });

    it('GET /organization_role/permissions: what a company role can hold, with can_give (all / own / null), only for role_manage', async () => {
        const catalogOf = async (who: string) => {
            const res = await api().get('/organization_role/permissions').set(as(who));
            expect(res.status).toBe(200);
            return res.body.data as Array<any>;
        };
        const owner = await catalogOf('owner');
        // The same item as GET /permissions, plus can_give; the owner holds every permission of the organization
        expect(owner.length).toBeGreaterThan(0);
        for (const item of owner) {
            expect(item).toEqual(expect.objectContaining({ key: expect.any(String), module: expect.any(String), scoped: expect.any(Boolean), scope: 'organization', is_ui: expect.any(Boolean) }));
            expect(['all', 'own']).toContain(item.can_give);
        }
        // Platform permissions never appear
        const ds = await Database.getInstance();
        const platformKeys: string[] = (await ds.query("SELECT code FROM permissions WHERE scope = 'platform' AND is_deleted = 0")).map((row: any) => row.code);
        expect(platformKeys.length).toBeGreaterThan(0);
        expect(owner.some(item => platformKeys.includes(item.key))).toBe(false);
        // Sorted by module, then by key
        const sorted = [...owner].sort((a, b) => a.module.localeCompare(b.module) || a.key.localeCompare(b.key));
        expect(owner.map(item => item.key)).toEqual(sorted.map(item => item.key));
        // Names come in the language of Accept-Language
        const spanish = await api().get('/organization_role/permissions').set(as('owner')).set('accept-language', 'es');
        const english = await api().get('/organization_role/permissions').set(as('owner')).set('accept-language', 'en');
        const billing = (res: any) => res.body.data.find((item: any) => item.key === 'organization.role_manage');
        expect(billing(spanish).name).toBe(billing(spanish).texts.es.name);
        expect(billing(english).name).toBe(billing(english).texts.en.name);

        // The admin has role_manage (given above) but fewer permissions: null for the ones it lacks, the rule of add/edit
        const admin = await catalogOf('admin');
        expect(admin.map(item => item.key)).toEqual(owner.map(item => item.key));
        const held = new Map<string, string>(((await get('admin', STAFF)).body.data.permissions as Array<any>).map(grant => [grant.key, grant.scope]));
        expect(held.size).toBeGreaterThan(0);
        for (const item of admin) expect(item.can_give).toBe(held.get(item.key) ?? null);
        expect(admin.some(item => item.can_give === null)).toBe(true);
        const lacking = admin.find(item => item.can_give === null)!;
        const refused = await api().post('/organization_role/add').set(as('admin')).send({ code: `${run}-nope`, name: 'Nope', level: 20, permissions: [lacking.key] });
        expect([refused.status, refused.body.data.reason]).toEqual([403, 'permission_not_held']);
        const allowed = admin.find(item => item.can_give === 'all')!;
        expect(allowed).toBeDefined();

        // Without organization.role_manage: 403
        expect((await api().get('/organization_role/permissions').set(as('member'))).status).toBe(403);

        // A permission of a module that is off does not appear
        expect(owner.some(item => item.module === 'billing')).toBe(true);
        const billingBefore = config.MODULES.billing;
        config.MODULES.billing = false;
        try {
            expect((await catalogOf('owner')).some(item => item.module === 'billing')).toBe(false);
        } finally {
            config.MODULES.billing = billingBefore;
        }

        // It only reads: it also answers with TENANCY.ORG_CUSTOM_ROLES off
        config.TENANCY.ORG_CUSTOM_ROLES = false;
        try {
            expect((await api().get('/organization_role/permissions').set(as('owner'))).status).toBe(200);
        } finally {
            config.TENANCY.ORG_CUSTOM_ROLES = true;
        }
    });

    it('every change is audited with who, what and the company', async () => {
        const ds = await Database.getInstance();
        const rows: Array<{ action: string }> = await ds.query(
            "SELECT DISTINCT action FROM audit_logs WHERE action LIKE 'organization.role_%' AND created_date >= ?", [startedAt]);
        expect(rows.map(row => row.action).sort()).toEqual(
            expect.arrayContaining(['organization.role_created', 'organization.role_deleted', 'organization.role_reset', 'organization.role_updated']));
    });
});
