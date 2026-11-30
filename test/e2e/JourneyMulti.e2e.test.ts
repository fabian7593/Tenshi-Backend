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
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { grantForTest } from '../support/rbac';
import { eraseJourney } from '../support/journey';
import { TestTenantNote } from '../support/entities/TestTenantNote';
import { TestTenantNoteRoutes, testTenantModule } from './fixtures/TestTenantNoteRoutes';

/*
    The journey of an organization in multi-tenant mode, over HTTP: two customers create their
    organizations, one invites a person by email token, that person accepts and becomes a member, the
    member works inside the organization, nobody sees the rows of the other organization (not the notes,
    not the members, not the invitations), and a removed member loses its access at once. The audit keeps
    the trail. It removes only the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the app starts: this process runs as multi-tenant
config.TENANCY.MODE = 'multi';

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const OWNER = config.TENANCY.OWNER_ROLE;
const CLIENT = config.ROLES.CLIENT_ROLE;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const NOTE_KEYS = ['test_tenant_note.get_all', 'test_tenant_note.get_by_id', 'test_tenant_note.create', 'test_tenant_note.update', 'test_tenant_note.delete'];
const PEOPLE = ['ownerA', 'ownerB', 'guest'];

describeWithDb('e2e journey (multi): organization, invitation, member and isolation', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const cleanups: Array<() => Promise<void>> = [];
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const claims = (token: string) => jsonwebtoken.decode(token) as any;

    async function login(who: string) {
        const res = await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD });
        expect(res.status).toBe(200);
        tokens[who] = res.body.data.access_token;
    }
    async function switchTo(who: string, organizationId: string | null) {
        const res = await api().post('/me/organization').set(as(who)).send({ organization_id: organizationId });
        expect(res.status).toBe(200);
        tokens[who] = res.body.data.access_token;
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
        cleanups.push(await grantForTest(OWNER, NOTE_KEYS), await grantForTest(CLIENT, NOTE_KEYS));
        for (const who of PEOPLE) await login(who);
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
        // The owner role is a seed of the multi-tenant mode: removed when this run created it
        const [ownerRole] = await ds.query('SELECT id FROM roles WHERE code = ? AND created_date >= ?', [OWNER, startedAt]);
        if (ownerRole) {
            await ds.query('DELETE FROM role_permissions WHERE role_id = ?', [ownerRole.id]);
            await ds.query('DELETE FROM roles WHERE id = ?', [ownerRole.id]);
        }
        await eraseJourney(ds, Object.values(ids), run, startedAt);
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        getPermissionService().invalidate();
        await Database.closeConnection();
        setTenancyModeForTests(null);
        jest.restoreAllMocks();
    });

    it('1. each customer creates an organization and becomes its owner; the token is for that organization', async () => {
        for (const [who, key] of [['ownerA', 'A'], ['ownerB', 'B']]) {
            const created = await api().post('/organization/add').set(as(who)).send({ name: `${run} ${key}` });
            expect(created.status).toBe(200);
            orgs[key] = created.body.data.id;
            await switchTo(who, orgs[key]);
            expect(claims(tokens[who])).toEqual(expect.objectContaining({ org: orgs[key], org_role: OWNER }));
        }
        expect((await api().get('/me/organizations').set(as('ownerA'))).body.data).toEqual([expect.objectContaining({ organization_id: orgs.A, current: true })]);
    });

    it('2. the owner invites by email: the guest accepts once and enters as a member', async () => {
        const invited = await api().post('/organization_invitation/add').set(as('ownerA')).send({ email: emailOf('guest') });
        expect(invited.status).toBe(200);
        expect(invited.body.data).toEqual(expect.objectContaining({ email: emailOf('guest'), status: 'pending', role_code: CLIENT }));
        const token = invited.body.data.token as string;
        // The list never shows the token, and another organization never sees the invitation
        expect(JSON.stringify((await api().get('/organization_invitation/get_all').set(as('ownerA'))).body.data)).not.toContain(token);
        expect((await api().get('/organization_invitation/get').query({ id: invited.body.data.id }).set(as('ownerB'))).status).toBe(404);

        expect((await api().post('/organization_invitation/accept').set(as('guest')).send({ token })).status).toBe(200);
        expect((await api().post('/organization_invitation/accept').set(as('guest')).send({ token })).status).toBe(409);
        await switchTo('guest', orgs.A);
        expect(claims(tokens.guest)).toEqual(expect.objectContaining({ org: orgs.A }));
        const members = await api().get('/organization_member/get_all').set(as('ownerA'));
        expect(members.body.data.map((member: any) => member.user_id)).toEqual(expect.arrayContaining([ids.ownerA, ids.guest]));
    });

    it('3. the member works inside the organization and nobody sees the rows of the other one', async () => {
        const mine = await api().post('/test_tenant_note/add').set(as('guest')).send({ code: `${run}-guest`, title: 'Of the guest', tenant_id: orgs.B });
        expect(mine.status).toBe(200);
        // tenant_id in the body changes nothing: the row belongs to the organization of the token
        expect(mine.body.data.tenant_id).toBe(orgs.A);
        const ofOwner = await api().post('/test_tenant_note/add').set(as('ownerA')).send({ code: `${run}-a`, title: 'Of A' });
        const ofB = await api().post('/test_tenant_note/add').set(as('ownerB')).send({ code: `${run}-b`, title: 'Of B' });
        expect(ofB.body.data.tenant_id).toBe(orgs.B);

        // A sees its two notes (the guest's and the owner's); B sees only its own
        expect((await api().get('/test_tenant_note/get_all').set(as('ownerA'))).body.data.map((note: any) => note.id).sort())
            .toEqual([mine.body.data.id, ofOwner.body.data.id].sort());
        expect((await api().get('/test_tenant_note/get_all').set(as('ownerB'))).body.data.map((note: any) => note.id)).toEqual([ofB.body.data.id]);
        expect((await api().get('/test_tenant_note/get').query({ id: ofB.body.data.id }).set(as('guest'))).status).toBe(404);
        expect((await api().delete('/test_tenant_note/delete').query({ id: mine.body.data.id }).set(as('ownerB'))).status).toBe(404);

        // The members: another organization gets 404, never 403 or the data; a plain member cannot list them
        const memberRow = (await api().get('/organization_member/get_all').set(as('ownerA'))).body.data.find((member: any) => member.user_id === ids.guest);
        expect((await api().get('/organization_member/get').query({ id: memberRow.id }).set(as('ownerB'))).status).toBe(404);
        expect((await api().get('/organization_member/get_all').set(as('guest'))).status).toBe(403);
        expect((await api().get('/organization_member/get_all').set(as('ownerB'))).body.data.map((member: any) => member.user_id)).toEqual([ids.ownerB]);
    });

    it('4. removing the member closes its access at once, and the audit keeps the whole trail', async () => {
        const memberRow = (await api().get('/organization_member/get_all').set(as('ownerA'))).body.data.find((member: any) => member.user_id === ids.guest);
        const removed = await api().delete('/organization_member/delete').query({ id: memberRow.id }).set(as('ownerA'));
        expect(removed.status).toBe(200);
        expect(removed.body.data.status).toBe('removed');
        expect((await api().get('/test_tenant_note/get_all').set(as('guest'))).status).toBe(401);
        await login('guest');
        expect(claims(tokens.guest).org).toBeUndefined();

        const rows = await (await Database.getInstance()).getRepository(AuditLog).find({ where: { created_date: MoreThanOrEqual(startedAt), action: Like('organization.%') } });
        expect(rows.map(row => row.action)).toEqual(expect.arrayContaining([
            'organization.created', 'organization.invitation_created', 'organization.invitation_accepted', 'organization.member_removed', 'organization.switched',
        ]));
    });
});
