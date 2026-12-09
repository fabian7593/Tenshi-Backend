import request from 'supertest';
import { Express } from 'express';
import { Like, MoreThanOrEqual } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Log } from '@TenshiJS/entity/Log';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { useDirectAdd } from '../support/directAdd';
import { responseProblems } from '../support/schemaCheck';

/*
    B6 part 1: real answers of the organizations, members, invitations, /me/organizations and /me/context against the typed
    schemas of openapi.json (multi-tenant mode). Same idea as ContractResponses.e2e.test.ts, which runs in single mode.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the app starts: this process runs as multi-tenant
config.TENANCY.MODE = 'multi';
useDirectAdd();

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;

describeWithDb('e2e B6: the answers of the organizations keep the typed contract', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    let orgId = '';
    let invitationId = 0;
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const fits = (body: unknown, path: string, method: string) => expect(responseProblems(body, path, method)).toEqual([]);

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        app = await createApp();
        const ds = await Database.getInstance();
        for (const who of ['owner', 'member']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
        tokens.root = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD })).body.data.access_token;
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        await ds.query('DELETE FROM user_notifications WHERE user_receive IN (?)', [Object.values(ids)]);
        await ds.query("DELETE FROM notifications WHERE code IN ('ORGANIZATION_CLOSING_SCHEDULED', 'ORGANIZATION_CLOSING_CANCELED', 'ORGANIZATION_CLOSED') AND created_date >= ?", [startedAt]);
        await ds.query('DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE organization_id = ?)', [orgId]);
        await ds.query('DELETE FROM roles WHERE organization_id = ?', [orgId]);
        await ds.query('DELETE FROM organization_invitations WHERE organization_id = ?', [orgId]);
        await ds.query('DELETE FROM organization_members WHERE organization_id = ?', [orgId]);
        await ds.query('DELETE FROM organizations WHERE id = ?', [orgId]);
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    it('organization add, /me/organizations, the switch and /me/context fit the contract', async () => {
        const created = await api().post('/organization/add').set(as('owner')).send({ name: `Org ${run}` });
        expect(created.status).toBe(200);
        orgId = created.body.data.id;
        fits(created.body, '/organization/add', 'post');

        const mine = await api().get('/me/organizations').set(as('owner'));
        expect(mine.status).toBe(200);
        expect(mine.body.data[0]).toEqual(expect.objectContaining({ organization_id: orgId, role_code: expect.any(String), current: false }));
        // The name of the role travels with its code: the switcher of companies shows the name, never the code
        expect(mine.body.data[0].role_name).toEqual(expect.any(String));
        expect(mine.body.data[0].role_name).not.toBe('');
        fits(mine.body, '/me/organizations', 'get');

        const switched = await api().post('/me/organization').set(as('owner')).send({ organization_id: orgId });
        expect(switched.status).toBe(200);
        tokens.owner = switched.body.data.access_token;

        const context = await api().get('/me/context').set(as('owner'));
        expect(context.status).toBe(200);
        expect(context.body.data.organization).toEqual(expect.objectContaining({ id: orgId }));
        fits(context.body, '/me/context', 'get');

        const renamed = await api().put('/organization/edit').set(as('owner')).send({ name: `Org ${run} b` });
        expect(renamed.status).toBe(200);
        fits(renamed.body, '/organization/edit', 'put');
    });

    it('the platform list, the members and the invitations fit the contract', async () => {
        const list = await api().get('/organization/get_all').query({ q: run }).set(as('root'));
        expect(list.status).toBe(200);
        expect(list.body.data.length).toBeGreaterThan(0);
        fits(list.body, '/organization/get_all', 'get');

        const added = await api().post('/organization_member/add').set(as('owner')).send({ user_id: ids.member });
        expect(added.status).toBe(200);
        fits(added.body, '/organization_member/add', 'post');
        const members = await api().get('/organization_member/get_all').set(as('owner'));
        expect(members.body.data.length).toBe(2);
        fits(members.body, '/organization_member/get_all', 'get');
        const one = await api().get('/organization_member/get').query({ id: added.body.data.id }).set(as('owner'));
        fits(one.body, '/organization_member/get', 'get');

        const invited = await api().post('/organization_invitation/add').set(as('owner')).send({ email: emailOf('guest'), send_email: false });
        expect(invited.status).toBe(200);
        invitationId = invited.body.data.id;
        fits(invited.body, '/organization_invitation/add', 'post');
        const resent = await api().post(`/organization_invitation/${invitationId}/resend`).set(as('owner')).send({});
        expect(resent.status).toBe(200);
        fits(resent.body, '/organization_invitation/{id}/resend', 'post');
        const invitations = await api().get('/organization_invitation/get_all').set(as('owner'));
        expect(invitations.body.data[0].status).toBe('pending');
        fits(invitations.body, '/organization_invitation/get_all', 'get');
        const canceled = await api().delete('/organization_invitation/delete').query({ id: invitationId }).set(as('owner'));
        expect(canceled.status).toBe(200);
        expect(canceled.body.data.status).toBe('canceled');
        fits(canceled.body, '/organization_invitation/delete', 'delete');
    });

    it('the roles of the organization (roles per company) fit the contract', async () => {
        const saved = config.TENANCY.ORG_CUSTOM_ROLES;
        config.TENANCY.ORG_CUSTOM_ROLES = true;
        try {
            const code = `${run}-ct`;
            const made = await api().post('/organization_role/add').set(as('owner')).send({ code, name: 'Contract', level: 20, permissions: ['organization.member_read'] });
            expect(made.status).toBe(200);
            fits(made.body, '/organization_role/add', 'post');
            const list = await api().get('/organization_role/get_all').set(as('owner'));
            expect(list.status).toBe(200);
            expect(list.body.data.some((role: any) => role.code === code && role.kind === 'own')).toBe(true);
            fits(list.body, '/organization_role/get_all', 'get');
            const one = await api().get('/organization_role/get').query({ code }).set(as('owner'));
            expect(one.status).toBe(200);
            expect(one.body.data.permissions).toEqual([{ key: 'organization.member_read', scope: 'all' }]);
            fits(one.body, '/organization_role/get', 'get');
            const edited = await api().put('/organization_role/edit').query({ code }).set(as('owner')).send({ name: 'Contract b' });
            expect(edited.status).toBe(200);
            fits(edited.body, '/organization_role/edit', 'put');
            const refused = await api().post('/organization_role/reset').query({ code }).set(as('owner'));
            expect(refused.status).toBe(409);
            const removed = await api().delete('/organization_role/delete').query({ code }).set(as('owner'));
            expect(removed.status).toBe(200);
            fits(removed.body, '/organization_role/delete', 'delete');
        } finally {
            config.TENANCY.ORG_CUSTOM_ROLES = saved;
        }
    });

    it('the closing answers fit the contract', async () => {
        const preview = await api().get('/organization/close_preview').query({ id: orgId }).set(as('owner'));
        expect(preview.status).toBe(200);
        fits(preview.body, '/organization/close_preview', 'get');
        const closed = await api().delete('/organization/delete').query({ id: orgId }).set(as('owner'));
        expect(closed.status).toBe(200);
        fits(closed.body, '/organization/delete', 'delete');
        // The notices to the members are written in the background: wait for them so the cleanup finds them all
        const ds = await Database.getInstance();
        for (let attempt = 0; attempt < 50; attempt++) {
            const [{ n }] = await ds.query('SELECT COUNT(*) AS n FROM user_notifications WHERE user_receive IN (?)', [Object.values(ids)]);
            if (Number(n) >= 2) break;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
    });
});
