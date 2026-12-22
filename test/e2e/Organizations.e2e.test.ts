import request from 'supertest';
import jsonwebtoken from 'jsonwebtoken';
import { Express } from 'express';
import { Like, MoreThanOrEqual } from 'typeorm';

import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { getPermissionService } from '@TenshiJS/rbac/PermissionService';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { setTenancyModeForTests } from '@TenshiJS/tenancy/Tenancy';
import { bumpStamp } from '@TenshiJS/cache/VersionStamps';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { useDirectAdd } from '../support/directAdd';
import { grantForTest } from '../support/rbac';
import { TestTenantNote } from '../support/entities/TestTenantNote';
import { TestTenantNoteRoutes, testTenantModule } from './fixtures/TestTenantNoteRoutes';
import { deleteNoticesOf } from '../support/billing';

/*
    end to end, in multi-tenant mode (TENANCY.MODE = "multi") on the e2e database: the
    organizations, the change of organization, the isolation of the tenant rows (a user of one
    organization never reads, lists, counts, edits or deletes the rows of another one, not even
    changing the id of the URL or sending tenant_id in the body), the members and their sessions,
    the invitations, the levels inside an organization, the last owner and the security audit.
    It only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the app starts: this process runs as multi-tenant
config.TENANCY.MODE = 'multi';
useDirectAdd();

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const SUPER = config.SERVER.SUPER_ADMIN_ROLE as string;
const OWNER = config.TENANCY.OWNER_ROLE;
const CLIENT = config.ROLES.CLIENT_ROLE;
const ADMIN = config.ROLES.ADMIN_ROLE;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const NOTE_KEYS = ['test_tenant_note.get_all', 'test_tenant_note.get_by_id', 'test_tenant_note.create', 'test_tenant_note.update', 'test_tenant_note.delete'];
const PEOPLE = ['ownerA', 'ownerB', 'member', 'outsider', 'invitee', 'invitee2', 'invitee3', 'ownerC', 'waiting', 'unproven'];

describeWithDb('e2e: multi-tenant organizations, isolation of the tenant rows, members and invitations', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const refresh: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const memberIds: Record<string, number> = {};
    const cleanups: Array<() => Promise<void>> = [];
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const withToken = (token: string) => ({ authorization: `Bearer ${token}`, 'x-api-key': apiKey });
    const claims = (token: string) => jsonwebtoken.decode(token) as any;

    async function login(email: string, password: string = PASSWORD) {
        const res = await api().post('/auth/login').set('x-api-key', apiKey).send({ email, password });
        expect(res.status).toBe(200);
        return { access: res.body.data.access_token as string, refresh: res.body.data.refresh_token as string };
    }
    async function loginAs(who: string) {
        const pair = who === 'root' ? await login(config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD) : await login(emailOf(who));
        tokens[who] = pair.access;
        refresh[who] = pair.refresh;
    }
    async function switchTo(who: string, organizationId: string | null) {
        const res = await api().post('/me/organization').set(as(who)).send({ organization_id: organizationId });
        expect(res.status).toBe(200);
        tokens[who] = res.body.data.access_token;
        refresh[who] = res.body.data.refresh_token;
        return res;
    }
    async function memberIdOf(who: string, viewer: string) {
        const list = await api().get('/organization_member/get_all').set(as(viewer));
        expect(list.status).toBe(200);
        return list.body.data.find((member: any) => member.user_id === ids[who])?.id as number;
    }

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        moduleRegistry.register(testTenantModule);
        app = await createApp({ entities: [TestTenantNote], routes: [new TestTenantNoteRoutes()] });
        const ds = await Database.getInstance();
        for (const who of PEOPLE) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: CLIENT, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
        }
        cleanups.push(await grantForTest(OWNER, NOTE_KEYS), await grantForTest(CLIENT, NOTE_KEYS), await grantForTest(ADMIN, ['role.manage']));
        const admin = await ds.getRepository(User).save(Object.assign(new User(), {
            email: emailOf('platformAdmin'), first_name: 'Ana', last_name: 'Ejemplo admin', password: await hashPassword(PASSWORD),
            role_code: ADMIN, account_status: 'active', is_active_from_email: true,
        }));
        ids.platformAdmin = String(admin.id);
        await loginAs('platformAdmin');
        await loginAs('root');
        ids.root = String(claims(tokens.root).id);
        for (const who of PEOPLE) await loginAs(who);
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        const organizations = (await ds.query('SELECT id FROM organizations WHERE name LIKE ?', [`${run}%`])).map((row: any) => row.id);
        if (organizations.length > 0) {
            await ds.query('DELETE FROM organization_invitations WHERE organization_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organization_members WHERE organization_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organizations WHERE id IN (?)', [organizations]);
        }
        await ds.query('DELETE FROM tenshi_test_tenant_notes WHERE code LIKE ?', [`${run}%`]);
        for (const cleanup of cleanups) await cleanup();
        await ds.query('DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE code LIKE ?)', [`${run}-%`]);
        await ds.query('DELETE FROM roles WHERE code LIKE ?', [`${run}-%`]);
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
        // The tokens the run revoked (tenshi_revoked_tokens has no created_date: its column is revoked_at)
        await ds.query('DELETE FROM tenshi_revoked_tokens WHERE revoked_at >= ?', [startedAt]);
        await ds.query('DELETE FROM auth_tickets WHERE created_date >= ?', [startedAt]);
        getPermissionService().invalidate();
        await Database.closeConnection();
        setTenancyModeForTests(null);
        jest.restoreAllMocks();
    });

    //*************************************** */
    //   Organizations and the change of organization
    //*************************************** */
    it('creating an organization makes the user its owner; POST /me/organization gives tokens for it and ends the old session', async () => {
        const created = await api().post('/organization/add').set(as('ownerA')).send({ name: `${run} A`, tenant_id: 'ignored' });
        expect(created.status).toBe(200);
        orgs.A = created.body.data.id;
        expect(created.body.data).toEqual(expect.objectContaining({ name: `${run} A`, status: 'active', created_by: ids.ownerA }));
        expect((await api().post('/organization/add').set(as('ownerA')).send({ name: '  ' })).status).toBe(400);

        const mine = await api().get('/me/organizations').set(as('ownerA'));
        expect(mine.body.data).toEqual([expect.objectContaining({ organization_id: orgs.A, role_code: OWNER, current: false })]);

        const before = tokens.ownerA;
        const switched = await switchTo('ownerA', orgs.A);
        expect(switched.body.data).toEqual(expect.objectContaining({ organization_id: orgs.A, organization_role: OWNER }));
        expect(claims(tokens.ownerA)).toEqual(expect.objectContaining({ org: orgs.A, org_role: OWNER, role: CLIENT }));
        // A token is for one organization: the session of the old one ended
        expect((await api().get('/me/permissions').set(withToken(before))).status).toBe(401);
        const permissions = await api().get('/me/permissions').set(as('ownerA'));
        expect(permissions.body.data.role).toEqual(expect.objectContaining({ code: OWNER, level: 70, system_key: 'owner' }));
        expect((await api().get('/me/organizations').set(as('ownerA'))).body.data[0].current).toBe(true);

        const createdB = await api().post('/organization/add').set(as('ownerB')).send({ name: `${run} B` });
        orgs.B = createdB.body.data.id;
        await switchTo('ownerB', orgs.B);
        expect((await api().post('/me/organization').set(as('ownerB')).send({ organization_id: 'nope' })).status).toBe(400);
    });

    it('the list of global roles: the owner of a company (level 70) sees the roles below it, not super_admin nor its own role; the super admin and the platform admin see what their level allows', async () => {
        const seen = await api().get('/roles').set(as('ownerA'));
        expect(seen.status).toBe(200);
        const codes = seen.body.data.map((role: any) => role.code);
        expect(codes).not.toContain(SUPER);
        expect(codes).not.toContain(OWNER);
        expect(codes).not.toContain(ADMIN);
        expect(seen.body.data.every((role: any) => role.level < 70)).toBe(true);
        expect(codes).toContain(CLIENT);
        // The detail of its own role, and of a higher one, is a 404 (as if they did not exist); a lower one answers
        expect((await api().get(`/roles/${OWNER}`).set(as('ownerA'))).status).toBe(404);
        expect((await api().get(`/roles/${SUPER}`).set(as('ownerA'))).status).toBe(404);
        expect((await api().get(`/roles/${CLIENT}`).set(as('ownerA'))).status).toBe(200);

        // The platform admin (level above the owner) sees the owner role and below, never its own level or the super admin
        const adminCodes = (await api().get('/roles').set(as('platformAdmin'))).body.data.map((role: any) => role.code);
        expect(adminCodes).toEqual(expect.arrayContaining([OWNER, CLIENT]));
        expect(adminCodes).not.toContain(SUPER);
        expect(adminCodes).not.toContain(ADMIN);
        expect((await api().get(`/roles/${OWNER}`).set(as('platformAdmin'))).status).toBe(200);
        expect((await api().get(`/roles/${ADMIN}`).set(as('platformAdmin'))).status).toBe(404);

        // The super admin sees all of them
        const rootCodes = (await api().get('/roles').set(as('root'))).body.data.map((role: any) => role.code);
        expect(rootCodes).toEqual(expect.arrayContaining([SUPER, ADMIN, OWNER, CLIENT]));
        expect((await api().get(`/roles/${SUPER}`).set(as('root'))).status).toBe(200);
    });

    it('the refresh keeps the organization of the session; the login enters the organization used last', async () => {
        const refreshed = await api().post('/auth/refresh_token').set('x-api-key', apiKey).send({ refresh_token: refresh.ownerA });
        expect(refreshed.status).toBe(200);
        expect(claims(refreshed.body.data.access_token)).toEqual(expect.objectContaining({ org: orgs.A, org_role: OWNER }));
        const again = await login(emailOf('ownerB'));
        expect(claims(again.access)).toEqual(expect.objectContaining({ org: orgs.B, org_role: OWNER }));
    });

    //*************************************** */
    //   Isolation of the tenant rows
    //*************************************** */
    it('a user of A never reads, lists, counts, edits or deletes the rows of B (not with another id, not with tenant_id in the body)', async () => {
        const noteA = await api().post('/test_tenant_note/add').set(as('ownerA')).send({ code: `${run}-a1`, title: 'A one', tenant_id: orgs.B });
        expect(noteA.status).toBe(200);
        expect(noteA.body.data.tenant_id).toBe(orgs.A);
        const noteB = await api().post('/test_tenant_note/add').set(as('ownerB')).send({ code: `${run}-b1`, title: 'B one' });
        expect(noteB.body.data.tenant_id).toBe(orgs.B);
        const idA = noteA.body.data.id;
        const idB = noteB.body.data.id;

        const listA = await api().get('/test_tenant_note/get_all').set(as('ownerA'));
        expect(listA.status).toBe(200);
        expect(listA.body.data.map((note: any) => note.id)).toEqual([idA]);
        expect(listA.body.pagination.total).toBe(1);

        expect((await api().get('/test_tenant_note/get').query({ id: idB }).set(as('ownerA'))).status).toBe(404);
        expect((await api().get('/test_tenant_note/get_by_code').query({ code: `${run}-b1` }).set(as('ownerA'))).status).toBe(404);
        expect((await api().put('/test_tenant_note/edit').query({ id: idB }).set(as('ownerA')).send({ title: 'taken' })).status).toBe(404);
        expect((await api().delete('/test_tenant_note/delete').query({ id: idB }).set(as('ownerA'))).status).toBe(404);
        const bulk = await api().post('/test_tenant_note/delete_multiple').set(as('ownerA')).send({ ids: [idB] });
        expect(bulk.body.data.success).toEqual([]);
        expect(bulk.body.data.errors).toHaveLength(1);
        const bulkEdit = await api().patch('/test_tenant_note/edit_multiple_by_ids').set(as('ownerA')).send({ ids: [idB], title: 'taken' });
        expect(bulkEdit.body.data.errors).toHaveLength(1);

        // Moving a row to another organization through the body does nothing
        const moved = await api().put('/test_tenant_note/edit').query({ id: idA }).set(as('ownerA')).send({ title: 'A edited', tenant_id: orgs.B });
        expect(moved.status).toBe(200);
        expect(moved.body.data).toEqual(expect.objectContaining({ title: 'A edited', tenant_id: orgs.A }));

        const fromB = await api().get('/test_tenant_note/get').query({ id: idB }).set(as('ownerB'));
        expect(fromB.body.data).toEqual(expect.objectContaining({ title: 'B one', tenant_id: orgs.B }));
        expect((await api().get('/test_tenant_note/get_all').set(as('ownerB'))).body.pagination.total).toBe(1);
        expect((await api().delete('/test_tenant_note/delete').query({ id: idA }).set(as('ownerA'))).status).toBe(200);
    });

    it('without a membership nobody enters an organization; without an organization the tenant rows are refused (403)', async () => {
        const refused = await api().post('/me/organization').set(as('outsider')).send({ organization_id: orgs.A });
        expect(refused.status).toBe(403);
        expect((await api().get('/me/organizations').set(as('outsider'))).body.data).toEqual([]);
        const noTenant = await api().get('/test_tenant_note/get_all').set(as('outsider'));
        expect(noTenant.status).toBe(403);
        expect(noTenant.body.info).toMatch(/organization/i);
        // The members and invitations of an organization need one too
        expect((await api().post('/organization_member/add').set(as('outsider')).send({ email: emailOf('member') })).status).toBe(403);
    });

    //*************************************** */
    //   Members
    //*************************************** */
    it('members: with TENANCY.MEMBERS_DIRECT_ADD off (the default) POST /organization_member/add answers 404 like a missing route and reveals nothing', async () => {
        const tenancy = config.TENANCY;
        tenancy.MEMBERS_DIRECT_ADD = false;
        try {
            const missingRoute = await api().post('/organization_member/not_a_route').set(as('ownerA')).send({});
            expect(missingRoute.status).toBe(404);
            const existing = await api().post('/organization_member/add').set(as('ownerA')).send({ email: emailOf('member'), role_code: CLIENT });
            const byId = await api().post('/organization_member/add').set(as('ownerA')).send({ user_id: ids.member });
            const unknown = await api().post('/organization_member/add').set(as('ownerA')).send({ email: `${run}-nobody@example.com` });
            const empty = await api().post('/organization_member/add').set(as('ownerA')).send({});
            for (const answer of [existing, byId, unknown, empty]) {
                expect([answer.status, answer.body.info]).toEqual([404, missingRoute.body.info]);
                expect(answer.body).toEqual(missingRoute.body);
            }
            // Nothing was added
            const members = await api().get('/organization_member/get_all').set(as('ownerA'));
            expect(members.body.data.some((member: any) => member.user_id === ids.member)).toBe(false);
            // The invitation is the way in, and it still works
            expect((await api().get('/organization_invitation/get_all').set(as('ownerA'))).status).toBe(200);
        } finally {
            tenancy.MEMBERS_DIRECT_ADD = true;
        }
    });

    it('members: with TENANCY.MEMBERS_DIRECT_ADD on the route works (the owner adds one by email; an unknown email answers 404 not_found)', async () => {
        const tenancy = config.TENANCY;
        expect(tenancy.MEMBERS_DIRECT_ADD).toBe(true);
        const unknown = await api().post('/organization_member/add').set(as('ownerA')).send({ email: `${run}-nobody@example.com` });
        expect(unknown.status).toBe(404);
        expect(unknown.body.data).toEqual(expect.objectContaining({ reason: 'not_found' }));
    });

    it('members: the owner adds one; a removed member loses its access at once; another organization never sees them', async () => {
        const added = await api().post('/organization_member/add').set(as('ownerA')).send({ email: emailOf('member'), role_code: CLIENT });
        expect(added.status).toBe(200);
        memberIds.member = added.body.data.id;
        expect(added.body.data).toEqual(expect.objectContaining({ organization_id: orgs.A, user_id: ids.member, role_code: CLIENT, status: 'active' }));
        expect((await api().post('/organization_member/add').set(as('ownerA')).send({ user_id: ids.member })).status).toBe(409);
        expect((await api().post('/organization_member/add').set(as('ownerA')).send({ email: `${run}-nobody@example.com` })).status).toBe(404);
        expect((await api().post('/organization_member/add').set(as('ownerA')).send({})).status).toBe(400);

        // Its login enters the organization (its only membership)
        await loginAs('member');
        expect(claims(tokens.member).org).toBe(orgs.A);
        expect((await api().get('/test_tenant_note/get_all').set(as('member'))).status).toBe(200);
        // A member without the permission does not see the members
        expect((await api().get('/organization_member/get_all').set(as('member'))).status).toBe(403);

        // Another organization: 404, never 403
        expect((await api().get('/organization_member/get').query({ id: memberIds.member }).set(as('ownerB'))).status).toBe(404);
        expect((await api().put('/organization_member/edit').query({ id: memberIds.member }).set(as('ownerB')).send({ status: 'suspended' })).status).toBe(404);
        expect((await api().delete('/organization_member/delete').query({ id: memberIds.member }).set(as('ownerB'))).status).toBe(404);
        expect((await api().get('/organization_member/get').query({ id: memberIds.member }).set(as('ownerA'))).status).toBe(200);

        const removed = await api().delete('/organization_member/delete').query({ id: memberIds.member }).set(as('ownerA'));
        expect(removed.status).toBe(200);
        expect(removed.body.data.status).toBe('removed');
        // A removed member is not there for the changes
        expect((await api().put('/organization_member/edit').query({ id: memberIds.member }).set(as('ownerA')).send({ status: 'active' })).status).toBe(404);
        // Its token for that organization stops at once
        expect((await api().get('/test_tenant_note/get_all').set(as('member'))).status).toBe(401);
        await loginAs('member');
        expect(claims(tokens.member).org).toBeUndefined();
        // Added again: its row comes back
        const back = await api().post('/organization_member/add').set(as('ownerA')).send({ user_id: ids.member });
        expect(back.body.data.id).toBe(memberIds.member);
    });

    it('a change of state or role of a member ends its sessions in the organization', async () => {
        await loginAs('member');
        expect(claims(tokens.member).org).toBe(orgs.A);
        expect((await api().put('/organization_member/edit').query({ id: memberIds.member }).set(as('ownerA')).send({})).status).toBe(400);
        const suspended = await api().put('/organization_member/edit').query({ id: memberIds.member }).set(as('ownerA')).send({ status: 'suspended' });
        expect(suspended.status).toBe(200);
        expect(suspended.body.data.status).toBe('suspended');
        expect((await api().get('/me/permissions').set(as('member'))).status).toBe(401);
        // The person signs in and can ask why they are not there: the company is told apart, only on request, and it is no way in
        await loginAs('member');
        const companyA = (await api().get('/me/organizations').set(as('member'))).body.data.filter((row: any) => row.organization_id === orgs.A);
        expect(companyA).toEqual([]);
        const held = (await api().get('/me/organizations').query({ on_hold: true }).set(as('member'))).body.data;
        expect(held.at(-1)).toMatchObject({ organization_id: orgs.A, on_hold: true, current: false, status: 'active' });
        const refused = await api().post('/me/organization').set(as('member')).send({ organization_id: orgs.A });
        expect([refused.status, refused.body.data.reason]).toEqual([403, 'not_member']);
        expect((await api().put('/organization_member/edit').query({ id: memberIds.member }).set(as('ownerA')).send({ status: 'active' })).status).toBe(200);
        // Nothing to change: the same answer, its sessions stay
        await loginAs('member');
        expect((await api().put('/organization_member/edit').query({ id: memberIds.member }).set(as('ownerA')).send({ status: 'active' })).status).toBe(200);
        expect((await api().get('/me/permissions').set(as('member'))).status).toBe(200);

        // Another role below the level of the owner: its sessions there end too
        const ds = await Database.getInstance();
        await ds.query("INSERT INTO roles (code, name, level, is_org_assignable) VALUES (?, 'Helper', 20, 1)", [`${run}-helper`]);
        await bumpStamp('permissions');
        getPermissionService().invalidate();
        const changed = await api().put('/organization_member/edit').query({ id: memberIds.member }).set(as('ownerA')).send({ role_code: `${run}-helper` });
        expect(changed.status).toBe(200);
        expect(changed.body.data.role_code).toBe(`${run}-helper`);
        expect((await api().get('/me/permissions').set(as('member'))).status).toBe(401);
        await loginAs('member');
        expect((await api().get('/me/permissions').set(as('member'))).body.data.role.code).toBe(`${run}-helper`);
    });

    it('members list: name and email of each person, search and order in the server, removed members hidden unless asked', async () => {
        const ds = await Database.getInstance();
        const list = (query: Record<string, string> = {}) => api().get('/organization_member/get_all').query(query).set(as('ownerA'));
        // Two distinct first names, so the order by name is visible (restored at the end)
        await ds.query('UPDATE users SET first_name = ? WHERE id = ?', ['Aaron', ids.member]);
        try {
            const all = await list();
            expect(all.status).toBe(200);
            const owner = all.body.data.find((row: any) => row.user_id === ids.ownerA);
            expect(owner).toEqual(expect.objectContaining({ first_name: 'Ana', last_name: 'Ejemplo ownerA', email: emailOf('ownerA') }));
            const one = await api().get('/organization_member/get').query({ id: memberIds.member }).set(as('ownerA'));
            expect(one.body.data).toEqual(expect.objectContaining({ id: memberIds.member, first_name: 'Aaron', last_name: 'Ejemplo member', email: emailOf('member') }));

            // q searches first name, last name and email, in the server (the total counts only what matches)
            const byEmail = await list({ q: emailOf('member') });
            expect(byEmail.body.data.map((row: any) => row.user_id)).toEqual([ids.member]);
            expect(byEmail.body.pagination.total).toBe(1);
            expect((await list({ q: 'Aaron' })).body.data.map((row: any) => row.user_id)).toEqual([ids.member]);
            expect((await list({ q: 'Ejemplo ownerA' })).body.data.map((row: any) => row.user_id)).toEqual([ids.ownerA]);
            expect((await list({ q: `${run}-nobody` })).body.data).toEqual([]);
            // A wildcard of the client is just text
            expect((await list({ q: '%' })).body.data).toEqual([]);

            // Order by name (first, then last) and by email
            const idsOf = (res: any) => res.body.data.map((row: any) => row.user_id);
            expect(idsOf(await list({ sort: 'name', order: 'asc' }))).toEqual([ids.member, ids.ownerA]);
            expect(idsOf(await list({ sort: 'name', order: 'desc' }))).toEqual([ids.ownerA, ids.member]);
            expect(idsOf(await list({ sort: 'email', order: 'asc' }))).toEqual([ids.member, ids.ownerA]);
            expect(idsOf(await list({ sort: 'email', order: 'desc' }))).toEqual([ids.ownerA, ids.member]);
            // Pages are cut in the server too
            const firstPage = await list({ sort: 'name', page: '1', size: '1' });
            expect(idsOf(firstPage)).toEqual([ids.member]);
            expect(firstPage.body.pagination).toEqual(expect.objectContaining({ total: 2, total_pages: 2 }));
            expect(idsOf(await list({ sort: 'name', page: '2', size: '1' }))).toEqual([ids.ownerA]);

            // A deleted account: null in the three fields (the membership stays)
            await ds.query('UPDATE users SET is_deleted = 1 WHERE id = ?', [ids.member]);
            const gone = (await list({ sort: 'name' })).body.data.find((row: any) => row.user_id === ids.member);
            expect(gone).toEqual(expect.objectContaining({ first_name: null, last_name: null, email: null }));
            await ds.query('UPDATE users SET is_deleted = 0 WHERE id = ?', [ids.member]);

            // A removed member is history: out of the list, the total and the pages unless ?status=removed
            const removed = await api().delete('/organization_member/delete').query({ id: memberIds.member }).set(as('ownerA'));
            expect(removed.status).toBe(200);
            expect(removed.body.data).toEqual(expect.objectContaining({ status: 'removed', first_name: 'Aaron', email: emailOf('member') }));
            const active = await list();
            expect(idsOf(active)).toEqual([ids.ownerA]);
            expect(active.body.pagination.total).toBe(1);
            expect((await list({ q: 'Aaron' })).body.data).toEqual([]);
            const history = await list({ status: 'removed' });
            expect(idsOf(history)).toEqual([ids.member]);
            expect(history.body.pagination.total).toBe(1);
            expect((await list({ status: 'suspended' })).body.data).toEqual([]);
            // The row of a removed member can still be read by its id
            expect((await api().get('/organization_member/get').query({ id: memberIds.member }).set(as('ownerA'))).body.data.status).toBe('removed');
            // Another organization never sees the people of this one
            expect((await api().get('/organization_member/get_all').query({ q: emailOf('member'), status: 'removed' }).set(as('ownerB'))).body.data).toEqual([]);
        } finally {
            await ds.query('UPDATE users SET first_name = ?, is_deleted = 0 WHERE id = ?', ['Ana', ids.member]);
        }
        // Back as before: the same row, with the role it had
        const back = await api().post('/organization_member/add').set(as('ownerA')).send({ user_id: ids.member, role_code: `${run}-helper` });
        expect(back.status).toBe(200);
        expect(back.body.data.id).toBe(memberIds.member);
        expect(back.body.data).toEqual(expect.objectContaining({ first_name: 'Ana', email: emailOf('member'), status: 'active' }));
        await loginAs('member');
        // Without organization.member_read nobody lists the people
        expect((await api().get('/organization_member/get_all').set(as('member'))).status).toBe(403);
    });

    it('inside an organization nobody gives a role of its level or higher, nor changes itself', async () => {
        const give = (role: string) => api().post('/organization_member/add').set(as('ownerA')).send({ email: emailOf('outsider'), role_code: role });
        expect((await give(OWNER)).status).toBe(403);
        expect((await give(ADMIN)).status).toBe(403);
        expect((await give(SUPER)).status).toBe(403);
        expect((await give(`${run}-NOPE`)).status).toBe(400);
        memberIds.ownerA = await memberIdOf('ownerA', 'ownerA');
        expect((await api().put('/organization_member/edit').query({ id: memberIds.ownerA }).set(as('ownerA')).send({ role_code: CLIENT })).status).toBe(403);
        expect((await api().put('/organization_member/edit').query({ id: memberIds.member }).set(as('ownerA')).send({ role_code: OWNER })).status).toBe(403);
    });

    it('an organization only gives the roles the super admin marked, and never one with a permission its owner lacks', async () => {
        // A role of the platform: support staff that reads every account
        const support = `${run}-support`;
        expect((await api().post('/roles').set(as('root')).send({ code: support, name: 'Support', level: 50 })).status).toBe(200);
        expect((await api().put(`/roles/${support}/permissions`).set(as('root')).send({ permissions: ['user.get_all'] })).status).toBe(200);
        const give = (who: string, role: string) => api().post('/organization_member/add').set(as(who)).send({ email: emailOf('outsider'), role_code: role });
        const invite = (who: string, role: string) => api().post('/organization_invitation/add').set(as(who)).send({ email: emailOf('outsider'), role_code: role });

        // Not marked: neither directly nor in an invitation
        const refused = await give('ownerA', support);
        expect(refused.status).toBe(403);
        expect(refused.body.info).toMatch(/is_org_assignable/);
        expect((await invite('ownerA', support)).status).toBe(403);

        // Only the super admin marks it: a platform admin cannot (the mark), but can change the rest
        const mark = (who: string) => api().put(`/roles/${support}`).set(as(who)).send({ is_org_assignable: true });
        expect((await mark('platformAdmin')).status).toBe(403);
        expect((await api().post('/roles').set(as('platformAdmin')).send({ code: `${run}-staff`, name: 'Staff', level: 10, is_org_assignable: true })).status).toBe(403);
        expect((await api().put(`/roles/${support}`).set(as('platformAdmin')).send({ name: 'Support team' })).status).toBe(200);
        const marked = await mark('root');
        expect(marked.status).toBe(200);
        expect(marked.body.data.is_org_assignable).toBe(true);
        // Marked, but it has a permission the owner does not have (giving a role is giving its permissions)
        const escalation = await give('ownerA', support);
        expect(escalation.status).toBe(403);
        expect(escalation.body.info).toMatch(/user\.get_all/);
        expect((await invite('ownerA', support)).status).toBe(403);

        // The roles admin and owner always keep what the client has
        expect((await api().put(`/roles/${OWNER}/permissions`).set(as('root')).send({ permissions: [] })).status).toBe(403);

        // The platform super admin gives any role inside an organization
        await switchTo('root', orgs.A);
        const byRoot = await give('root', support);
        expect(byRoot.status).toBe(200);
        expect((await api().delete('/organization_member/delete').query({ id: byRoot.body.data.id }).set(as('root'))).status).toBe(200);
        await switchTo('root', null);
    });

    it('an organization never stays without an active owner, also with two removals at the same time', async () => {
        // The only owner cannot leave
        expect((await api().delete('/organization_member/delete').query({ id: memberIds.ownerA }).set(as('ownerA'))).status).toBe(409);

        // Organization C: the super admin (its creator, an owner) and a second owner
        const created = await api().post('/organization/add').set(as('root')).send({ name: `${run} C` });
        orgs.C = created.body.data.id;
        await switchTo('root', orgs.C);
        const second = await api().post('/organization_member/add').set(as('root')).send({ user_id: ids.ownerC, role_code: OWNER });
        expect(second.status).toBe(200);
        const rootMember = await memberIdOf('root', 'root');
        const [one, two] = await Promise.all([
            api().delete('/organization_member/delete').query({ id: rootMember }).set(as('root')),
            api().delete('/organization_member/delete').query({ id: second.body.data.id }).set(as('root')),
        ]);
        expect([one.status, two.status].sort()).toEqual([200, 409]);
        const ds = await Database.getInstance();
        const [{ owners }] = await ds.query(
            "SELECT COUNT(*) AS owners FROM organization_members WHERE organization_id = ? AND role_code = ? AND status = 'active'", [orgs.C, OWNER]);
        expect(Number(owners)).toBe(1);
        // The platform super admin enters any organization (audited), without a membership
        await loginAs('root');
        const entered = await switchTo('root', orgs.A);
        expect(entered.body.data.organization_id).toBe(orgs.A);
        expect((await api().get('/organization_member/get_all').set(as('root'))).status).toBe(200);
        await switchTo('root', null);
        expect(claims(tokens.root).org).toBeUndefined();
    });

    //*************************************** */
    //   Invitations
    //*************************************** */
    it('invitations: once, for the invited email, before they expire, and never after a revocation', async () => {
        const invited = await api().post('/organization_invitation/add').set(as('ownerA')).send({ email: emailOf('invitee').toUpperCase() });
        expect(invited.status).toBe(200);
        const token = invited.body.data.token as string;
        expect(token.length).toBeGreaterThan(30);
        expect(invited.body.data).toEqual(expect.objectContaining({ email: emailOf('invitee'), role_code: CLIENT, status: 'pending' }));
        expect(invited.body.data.token_hash).toBeUndefined();
        const invitationId = invited.body.data.id;

        // What the link says before signing in: the company, the role and which account to use (never the whole email nor the ids of others)
        const preview = (value: unknown) => api().post('/public/invitation').set('x-api-key', apiKey).send({ token: value });
        const opened = await preview(token);
        expect(opened.status).toBe(200);
        const hint = `${emailOf('invitee').slice(0, 1)}***${emailOf('invitee').slice(emailOf('invitee').indexOf('@'))}`;
        expect(opened.body.data).toEqual({
            id: invitationId, organization_name: expect.any(String), agency_name: null, role_name: 'Member', email_hint: hint, status: 'pending', expires_at: expect.any(String),
        });
        expect(JSON.stringify(opened.body)).not.toContain(emailOf('invitee'));
        expect((await preview('x'.repeat(40))).status).toBe(404);
        expect((await preview('')).status).toBe(400);

        // Another organization does not see it; the list of A never has the token
        expect((await api().get('/organization_invitation/get').query({ id: invitationId }).set(as('ownerB'))).status).toBe(404);
        const listed = await api().get('/organization_invitation/get_all').set(as('ownerA'));
        expect(listed.body.data.map((item: any) => item.id)).toContain(invitationId);
        expect(JSON.stringify(listed.body.data)).not.toContain(token);
        // Who invited, as one text to show (null when the account no longer exists)
        expect(listed.body.data.find((item: any) => item.id === invitationId)).toEqual(expect.objectContaining({ invited_by: ids.ownerA, invited_by_name: 'Ana Ejemplo ownerA' }));
        const oneInvitation = await api().get('/organization_invitation/get').query({ id: invitationId }).set(as('ownerA'));
        expect(oneInvitation.body.data.invited_by_name).toBe('Ana Ejemplo ownerA');
        await (await Database.getInstance()).query('UPDATE users SET is_deleted = 1 WHERE id = ?', [ids.ownerA]);
        try {
            expect((await api().get('/organization_invitation/get').query({ id: invitationId }).set(as('ownerA'))).body.data).toEqual(expect.objectContaining({ invited_by: ids.ownerA, invited_by_name: null }));
        } finally {
            await (await Database.getInstance()).query('UPDATE users SET is_deleted = 0 WHERE id = ?', [ids.ownerA]);
        }
        expect((await api().post('/organization_invitation/add').set(as('ownerA')).send({ email: emailOf('invitee'), role_code: ADMIN })).status).toBe(403);
        expect((await api().post('/organization_invitation/add').set(as('ownerA')).send({ email: 'not-an-email' })).status).toBe(400);
        // One invitation at a time for each email (a second one would hold another seat); another company can still invite the same person
        const again = await api().post('/organization_invitation/add').set(as('ownerA')).send({ email: emailOf('invitee') });
        expect([again.status, again.body.data.reason]).toEqual([409, 'already_invited']);
        const twice = await Promise.all([1, 2].map(() => api().post('/organization_invitation/add').set(as('ownerA')).send({ email: emailOf('twice'), send_email: false })));
        expect(twice.map(res => res.status).sort()).toEqual([200, 409]);

        const otherEmail = await api().post('/organization_invitation/accept').set(as('outsider')).send({ token });
        expect(otherEmail.status).toBe(403);
        // Accepting never reveals an address: not the invited one, and an unknown token answers like any wrong token
        expect(JSON.stringify(otherEmail.body)).not.toContain(emailOf('invitee'));
        const unknownToken = await api().post('/organization_invitation/accept').set(as('invitee')).send({ token: `${token}x` });
        expect(Object.keys(unknownToken.body.data ?? {})).toEqual(['reason']);
        expect(JSON.stringify(unknownToken.body)).not.toContain(emailOf('invitee'));
        expect((await api().post('/organization_invitation/accept').set(as('invitee')).send({ token: `${token}x` })).status).toBe(404);
        expect((await api().post('/organization_invitation/accept').set(as('invitee')).send({ token: 'short' })).status).toBe(400);
        const accepted = await api().post('/organization_invitation/accept').set(as('invitee')).send({ token });
        expect(accepted.status).toBe(200);
        expect(accepted.body.data).toEqual({ organization_id: orgs.A, role_code: CLIENT });
        expect((await api().post('/organization_invitation/accept').set(as('invitee')).send({ token })).status).toBe(409);
        expect((await api().post('/organization_invitation/add').set(as('ownerA')).send({ email: emailOf('invitee') })).status).toBe(409);
        await switchTo('invitee', orgs.A);

        // Revoked
        const second = await api().post('/organization_invitation/add').set(as('ownerA')).send({ email: emailOf('invitee2') });
        expect((await api().delete('/organization_invitation/delete').query({ id: second.body.data.id }).set(as('ownerB'))).status).toBe(404);
        const revoked = await api().delete('/organization_invitation/delete').query({ id: second.body.data.id }).set(as('ownerA'));
        // The screens call it canceled (the database keeps revoked)
        expect(revoked.body.data.status).toBe('canceled');
        expect(revoked.body.data.can_resend).toBe(false);
        expect((await api().delete('/organization_invitation/delete').query({ id: second.body.data.id }).set(as('ownerA'))).status).toBe(409);
        expect((await api().post('/organization_invitation/accept').set(as('invitee2')).send({ token: second.body.data.token })).status).toBe(409);

        // Expired
        const third = await api().post('/organization_invitation/add').set(as('ownerA')).send({ email: emailOf('invitee2') });
        const ds = await Database.getInstance();
        await ds.query('UPDATE organization_invitations SET expires_at = ? WHERE id = ?', [new Date(Date.now() - 60_000), third.body.data.id]);
        const expired = await api().post('/organization_invitation/accept').set(as('invitee2')).send({ token: third.body.data.token });
        expect(expired.status).toBe(409);
        expect(expired.body.info).toMatch(/expired/);
        // A stable code for the screen, whatever the language of the text
        expect(expired.body.data).toEqual({ reason: 'invitation_expired' });
        const spanish = await api().post('/organization_invitation/accept').set({ ...as('invitee2'), 'accept-language': 'es-CR,es;q=0.9' }).send({ token: third.body.data.token });
        expect(spanish.body.info).toMatch(/expired/); // English only, whatever Accept-Language says
        expect(spanish.body.data).toEqual({ reason: 'invitation_expired' });
        // The link says so too, so the person does not sign in for nothing
        const states = await Promise.all([token, second.body.data.token, third.body.data.token].map(async value => (await preview(value)).body.data.status));
        expect(states).toEqual(['accepted', 'canceled', 'expired']);
    });

    it('the invitations waiting for an account: listed for its proven email only, joined without the token', async () => {
        const ds = await Database.getInstance();
        const invite = async (who: string) => {
            const res = await api().post('/organization_invitation/add').set(as('ownerA')).send({ email: emailOf(who), send_email: false });
            expect(res.status).toBe(200);
            return res.body.data.id as number;
        };
        const waitingId = await invite('waiting');
        const unprovenId = await invite('unproven');

        // An account that never proved its email sees nothing and cannot accept by id (the link with the token still works)
        const unproven = await api().get('/me/invitations').set(as('unproven'));
        expect(unproven.status).toBe(200);
        expect(unproven.body.data).toEqual([]);
        const contextOf = async (who: string) => (await api().get('/me/context').set(as(who))).body.data;
        expect((await contextOf('unproven')).pending_invitations).toBe(0);
        const notProven = await api().post(`/me/invitations/${unprovenId}/accept`).set(as('unproven'));
        expect(notProven.status).toBe(404);
        expect(notProven.body.data).toEqual({ reason: 'not_found' });

        // A proven email: its invitation with the names a person needs to decide, never a token
        await ds.query('UPDATE users SET verified_at = ? WHERE id IN (?)', [new Date(), [ids.waiting, ids.outsider]]);
        const listed = await api().get('/me/invitations').set(as('waiting'));
        expect(listed.status).toBe(200);
        expect(listed.body.data).toEqual([{
            id: waitingId, organization_id: orgs.A, organization_name: expect.any(String), role_code: CLIENT,
            role_name: expect.any(String), invited_by_name: 'Ana Ejemplo ownerA', expires_at: expect.any(String),
        }]);
        expect(JSON.stringify(listed.body)).not.toMatch(/token/);
        // The context counts them, so a web can point to them from any page
        expect((await contextOf('waiting')).pending_invitations).toBe(1);
        // Somebody else, even with a proven email, does not see it and cannot take it (404: it does not say that it exists)
        expect((await api().get('/me/invitations').set(as('outsider'))).body.data.map((item: any) => item.id)).not.toContain(waitingId);
        expect((await api().post(`/me/invitations/${waitingId}/accept`).set(as('outsider'))).status).toBe(404);
        expect((await api().post('/me/invitations/not-a-number/accept').set(as('waiting'))).status).toBe(400);
        expect((await api().post('/me/invitations/999999999/accept').set(as('waiting'))).status).toBe(404);

        // Joined without the token: a member of A, the invitation used, the list empty
        const joined = await api().post(`/me/invitations/${waitingId}/accept`).set(as('waiting'));
        expect(joined.status).toBe(200);
        expect(joined.body.data).toEqual({ organization_id: orgs.A, role_code: CLIENT });
        expect((await api().get('/me/invitations').set(as('waiting'))).body.data).toEqual([]);
        expect((await contextOf('waiting')).pending_invitations).toBe(0);
        const again = await api().post(`/me/invitations/${waitingId}/accept`).set(as('waiting'));
        expect(again.status).toBe(409);
        expect(again.body.data).toEqual({ reason: 'invitation_used' });
        await switchTo('waiting', orgs.A);

        // The list leaves out what cannot be used: an expired invitation and a canceled one
        await ds.query('UPDATE users SET verified_at = ? WHERE id = ?', [new Date(), ids.unproven]);
        expect((await api().get('/me/invitations').set(as('unproven'))).body.data.map((item: any) => item.id)).toEqual([unprovenId]);
        await ds.query('UPDATE organization_invitations SET expires_at = ? WHERE id = ?', [new Date(Date.now() - 60_000), unprovenId]);
        const fromB = await api().post('/organization_invitation/add').set(as('ownerB')).send({ email: emailOf('unproven'), send_email: false });
        expect(fromB.status).toBe(200);
        expect((await api().delete('/organization_invitation/delete').query({ id: fromB.body.data.id }).set(as('ownerB'))).status).toBe(200);
        expect((await api().get('/me/invitations').set(as('unproven'))).body.data).toEqual([]);
        const expired = await api().post(`/me/invitations/${unprovenId}/accept`).set(as('unproven'));
        expect(expired.status).toBe(409);
        expect(expired.body.data).toEqual({ reason: 'invitation_expired' });
    });

    it('invitations: send the email or only share the link; resend with a new link; the state; the limit', async () => {
        const sent = EmailService.prototype.sendEmail as unknown as jest.Mock;
        const invite = (body: Record<string, unknown>) => api().post('/organization_invitation/add').set(as('ownerA')).send(body);
        const mailsTo = (address: string) => sent.mock.calls.filter(([mail]: any[]) => mail.toMail === address).length;

        // Only the link: nothing is sent, the link works
        const linkOnly = await invite({ email: emailOf('invitee3'), send_email: false });
        expect(linkOnly.status).toBe(200);
        expect(linkOnly.body.data).toEqual(expect.objectContaining({ email_sent: false, status: 'pending', can_resend: true, resend_count: 0 }));
        expect(linkOnly.body.data.accept_url).toContain(encodeURIComponent(linkOnly.body.data.token));
        expect(mailsTo(emailOf('invitee3'))).toBe(0);
        expect((await invite({ email: emailOf('invitee3'), send_email: 'yes' })).status).toBe(400);

        // By default the email goes, with the same link
        const mailed = await invite({ email: emailOf('ghost') });
        expect(mailed.body.data.email_sent).toBe(true);
        expect(mailsTo(emailOf('ghost'))).toBe(1);
        expect(sent.mock.calls.find(([mail]: any[]) => mail.toMail === emailOf('ghost'))[0].message).toContain(encodeURIComponent(mailed.body.data.token));

        // The list shows the state: an old one is expired (calculated), and can still be sent again
        const ds = await Database.getInstance();
        await ds.query('UPDATE organization_invitations SET expires_at = ? WHERE id = ?', [new Date(Date.now() - 60_000), linkOnly.body.data.id]);
        const listed = await api().get('/organization_invitation/get_all').set(as('ownerA'));
        const row = (id: number) => listed.body.data.find((item: any) => item.id === id);
        expect(row(linkOnly.body.data.id)).toEqual(expect.objectContaining({ status: 'expired', can_resend: true }));
        expect(row(mailed.body.data.id)).toEqual(expect.objectContaining({ status: 'pending' }));
        expect(JSON.stringify(listed.body.data)).not.toContain(linkOnly.body.data.token);
        // The filter means the state the answer shows: an invitation whose date passed is "expired", not "pending"
        const idsWith = async (status: string) => (await api().get('/organization_invitation/get_all').query({ status, size: 200 }).set(as('ownerA')))
            .body.data.map((item: any) => item.id);
        expect(await idsWith('pending')).toContain(mailed.body.data.id);
        expect(await idsWith('pending')).not.toContain(linkOnly.body.data.id);
        expect(await idsWith('expired')).toContain(linkOnly.body.data.id);
        expect(await idsWith('expired')).not.toContain(mailed.body.data.id);

        // Another organization, and a member without organization.invite, cannot send it again
        const resend = (who: string, id: number, body: Record<string, unknown> = {}) => api().post(`/organization_invitation/${id}/resend`).set(as(who)).send(body);
        expect((await resend('ownerB', linkOnly.body.data.id)).status).toBe(404);
        expect((await resend('invitee', linkOnly.body.data.id)).status).toBe(403);
        expect((await api().post('/organization_invitation/abc/resend').set(as('ownerA')).send({})).status).toBe(400);
        expect((await resend('ownerA', linkOnly.body.data.id, { send_email: 1 })).status).toBe(400);

        // Resending an expired one: a new link, the old one stops working, a new period
        const again = await resend('ownerA', linkOnly.body.data.id, { send_email: false });
        expect(again.status).toBe(200);
        expect(again.body.data).toEqual(expect.objectContaining({ status: 'pending', resend_count: 1, email_sent: false }));
        expect(again.body.data.token).not.toBe(linkOnly.body.data.token);
        expect(new Date(again.body.data.expires_at).getTime()).toBeGreaterThan(Date.now());
        expect(again.body.info).toMatch(/sent again/);
        expect((await api().post('/organization_invitation/accept').set(as('invitee3')).send({ token: linkOnly.body.data.token })).status).toBe(404);
        // With the email: it goes to the invited address with the new link
        const mailedAgain = await resend('ownerA', mailed.body.data.id);
        expect(mailedAgain.body.data.email_sent).toBe(true);
        expect(mailsTo(emailOf('ghost'))).toBe(2);
        const accepted = await api().post('/organization_invitation/accept').set(as('invitee3')).send({ token: again.body.data.token });
        expect(accepted.status).toBe(200);

        // Accepted or canceled: 409, each with its own code
        const used = await resend('ownerA', linkOnly.body.data.id);
        expect([used.status, used.body.data]).toEqual([409, { reason: 'invitation_used' }]);
        expect((await api().get('/organization_invitation/get').query({ id: linkOnly.body.data.id }).set(as('ownerA'))).body.data.status).toBe('accepted');
        const canceled = await api().delete('/organization_invitation/delete').query({ id: mailed.body.data.id }).set(as('ownerA'));
        expect(canceled.body.data.status).toBe('canceled');
        const afterCancel = await resend('ownerA', mailed.body.data.id);
        expect([afterCancel.status, afterCancel.body.data]).toEqual([409, { reason: 'invitation_revoked' }]);
        expect((await resend('ownerA', 999999999)).status).toBe(404);

        // The limit of resends (TENANCY.INVITATION_MAX_RESENDS, read at every call)
        const limit = config.TENANCY.INVITATION_MAX_RESENDS;
        config.TENANCY.INVITATION_MAX_RESENDS = 1;
        try {
            const limited = await invite({ email: emailOf('ghost2'), send_email: false });
            expect((await resend('ownerA', limited.body.data.id, { send_email: false })).status).toBe(200);
            const over = await resend('ownerA', limited.body.data.id, { send_email: false });
            expect([over.status, over.body.data]).toEqual([409, { reason: 'resend_limit' }]);
            const spanishOver = await api().post(`/organization_invitation/${limited.body.data.id}/resend`)
                .set({ ...as('ownerA'), 'accept-language': 'es' }).send({});
            expect(spanishOver.body.info).toMatch(/most times allowed/);
        } finally {
            config.TENANCY.INVITATION_MAX_RESENDS = limit;
        }

        // Audited
        const audited = await ds.query("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'organization.invitation_resent' AND created_date >= ?", [startedAt]);
        expect(Number(audited[0].n)).toBeGreaterThanOrEqual(3);
    });

    //*************************************** */
    //   The platform, the report, closing, the audit
    //*************************************** */
    it('the platform lists every organization; an owner renames its own; the login report filters by organization', async () => {
        const all = await api().get('/organization/get_all').set(as('root'));
        expect(all.status).toBe(200);
        expect(all.body.data.map((item: any) => item.id)).toEqual(expect.arrayContaining([orgs.A, orgs.B, orgs.C]));
        expect((await api().get('/organization/get_all').set(as('ownerA'))).status).toBe(403);

        const renamed = await api().put('/organization/edit').set(as('ownerB')).send({ name: `${run} B renamed` });
        expect(renamed.body.data).toEqual(expect.objectContaining({ id: orgs.B, name: `${run} B renamed` }));
        expect((await api().put('/organization/edit').set(as('ownerB')).send({ name: `${run} B renamed` })).status).toBe(200);
        expect((await api().put('/organization/edit').set(as('outsider')).send({ name: `${run} X` })).status).toBe(403);

        const from = new Date(Date.now() - 86_400_000).toISOString();
        const to = new Date(Date.now() + 86_400_000).toISOString();
        const report = await api().get('/reports/logins').query({ from, to, organization_id: orgs.A }).set(as('root'));
        expect(report.status).toBe(200);
        expect(report.body.data.map((row: any) => row.user_id)).toEqual(expect.arrayContaining([ids.ownerA, ids.invitee]));
        expect(report.body.data.map((row: any) => row.user_id)).not.toContain(ids.ownerB);
    });

    it('closing an organization ends every session in it and nobody can enter it again; its data stays', async () => {
        expect((await api().delete('/organization/delete').query({ id: orgs.A }).set(as('ownerB'))).status).toBe(404);
        expect((await api().delete('/organization/delete').query({ id: 'nope' }).set(as('ownerA'))).status).toBe(400);
        const closed = await api().delete('/organization/delete').query({ id: orgs.A }).set(as('ownerA'));
        expect(closed.status).toBe(200);
        expect(closed.body.data.sessions_ended).toBeGreaterThanOrEqual(2);
        expect((await api().get('/me/permissions').set(as('ownerA'))).status).toBe(401);
        expect((await api().get('/me/permissions').set(as('invitee'))).status).toBe(401);
        await loginAs('ownerA');
        expect(claims(tokens.ownerA).org).toBeUndefined();
        expect((await api().post('/me/organization').set(as('ownerA')).send({ organization_id: orgs.A })).status).toBe(403);
        const ds = await Database.getInstance();
        const [{ notes }] = await ds.query('SELECT COUNT(*) AS notes FROM tenshi_test_tenant_notes WHERE tenant_id = ?', [orgs.A]);
        expect(Number(notes)).toBe(1);
        // Not even the platform super admin enters a closed organization
        expect((await api().post('/me/organization').set(as('root')).send({ organization_id: orgs.A })).status).toBe(409);
        expect((await api().delete('/organization/delete').query({ id: '22222222-2222-4222-8222-222222222222' }).set(as('root'))).status).toBe(404);
        // An invitation to an organization closed later is useless
        const invitation = await api().post('/organization_invitation/add').set(as('ownerB')).send({ email: emailOf('invitee2') });
        expect((await api().delete('/organization/delete').query({ id: orgs.B }).set(as('ownerB'))).status).toBe(200);
        expect((await api().post('/organization_invitation/accept').set(as('invitee2')).send({ token: invitation.body.data.token })).status).toBe(409);
    });

    it('every change went to the security audit', async () => {
        const ds = await Database.getInstance();
        const rows = await ds.query("SELECT DISTINCT action FROM audit_logs WHERE is_security = 1 AND created_date >= ? AND (action LIKE 'organization.%')", [startedAt]);
        expect(rows.map((row: any) => row.action)).toEqual(expect.arrayContaining([
            'organization.created', 'organization.updated', 'organization.closed', 'organization.switched',
            'organization.member_added', 'organization.member_changed', 'organization.member_removed',
            'organization.invitation_created', 'organization.invitation_accepted', 'organization.invitation_revoked',
        ]));
        const [platform] = await ds.query("SELECT changes FROM audit_logs WHERE action = 'organization.switched' AND actor_id = ? AND created_date >= ? " +
            "AND changes LIKE '%\"platform_admin\":true%' LIMIT 1", [ids.root, startedAt]);
        expect(platform).toBeTruthy();
    });
});
