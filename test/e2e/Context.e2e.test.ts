import request from 'supertest';
import { Express } from 'express';
import { Like, MoreThanOrEqual } from 'typeorm';

import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { createApp } from '@TenshiJS/app/App';
import { factoryRoleText } from '@TenshiJS/rbac/RoleTexts';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    end to end, single mode: GET /me/context answers the user, the role, the permissions, the "ui.*" keys, the modules
    that are on, the tenancy mode and the preferences in one answer, for any signed-in user.
*/

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const config = ConfigManager.getInstance().getConfig();
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;

describeWithDb('e2e: GET /me/context in single mode', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        app = await createApp();
        const ds = await Database.getInstance();
        for (const [who, role] of [['client', 'CUSTOMER'], ['admin', config.ROLES.ADMIN_ROLE]]) {
            await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Contexto ${who}`, password: await hashPassword(PASSWORD),
                role_code: role, account_status: 'active', is_active_from_email: true,
            }));
            const res = await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD });
            tokens[who] = res.body.data.access_token;
        }
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        await ds.query('DELETE FROM user_preferences WHERE user_id IN (SELECT id FROM users WHERE email LIKE ?)', [`${run}-%`]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.query('DELETE FROM tenshi_revoked_tokens WHERE revoked_at >= ?', [startedAt]);
        await ds.query('DELETE FROM auth_tickets WHERE created_date >= ?', [startedAt]);
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    it('answers the user, the role, the permissions and the "ui.*" keys of a client, without an organization', async () => {
        const res = await api().get('/me/context').set(as('client'));
        expect(res.status).toBe(200);
        const context = res.body.data;
        expect(context.user).toEqual({ id: expect.any(String), email: emailOf('client'), name: `Ana Contexto client` });
        expect(context.role).toEqual(expect.objectContaining({ code: 'CUSTOMER', level: 10, system_key: 'client' }));
        expect(context.organization).toBeNull();
        expect(context.tenancy).toBe('single');
        expect(context.permissions).toEqual(expect.arrayContaining([{ key: 'document.get_all', scope: expect.any(String) }]));
        expect(context.permissions.every((permission: any) => !permission.key.startsWith('ui.'))).toBe(true);
        expect(context.ui).toContain('ui.organizations');
        expect(context.modules).toEqual(expect.arrayContaining(['auth', 'users', 'roles', 'preferences']));
        expect(context.modules).toEqual([...context.modules].sort());
    });

    it('is the same permissions as GET /me/permissions (one source)', async () => {
        const context = (await api().get('/me/context').set(as('admin'))).body.data;
        const permissions = (await api().get('/me/permissions').set(as('admin'))).body.data;
        expect(context.role).toEqual(permissions.role);
        expect(context.permissions).toEqual(permissions.permissions);
        expect(context.ui).toEqual(permissions.ui);
    });

    it('single mode: nothing changes for the admin (level 80, the routes of the platform answer 200); a client gets 403', async () => {
        const context = (await api().get('/me/context').set(as('admin'))).body.data;
        expect(context.role).toEqual(expect.objectContaining({ code: config.ROLES.ADMIN_ROLE, level: 80, system_key: 'admin' }));
        expect(context.organization).toBeNull();
        expect(context.permissions.map((permission: any) => permission.key)).toEqual(expect.arrayContaining(['user.get_all', 'audit.get_all']));
        expect((await api().get('/User/get_all').set(as('admin'))).status).toBe(200);
        expect((await api().get('/audit').set(as('admin'))).status).toBe(200);
        expect((await api().get('/User/get_all').set(as('client'))).status).toBe(403);
        // The routes of the organizations only exist in multi mode
        expect((await api().get('/organization/get_all').set(as('admin'))).status).toBe(404);
    });

    it('2.1x: the role carries its description, in the language of Accept-Language for a role Tenshi ships', async () => {
        for (const language of ['en', 'es'] as const) {
            const role = (await api().get('/me/context').set(as('admin')).set('Accept-Language', language)).body.data.role;
            expect(role.description).toBe(factoryRoleText('admin', language, 'single').description);
            expect(role.name).toBe(factoryRoleText('admin', language, 'single').name);
        }
    });

    it('the preferences are the stored ones, or the defaults', async () => {
        const before = (await api().get('/me/context').set(as('client'))).body.data.preferences;
        expect(before).toEqual({ locale: config.SERVER.DEFAULT_LANGUAGE, theme: expect.any(String) });
        const saved = await api().put('/me/preferences').set(as('client')).send({ theme: 'dark' });
        expect(saved.status).toBe(200);
        expect((await api().get('/me/context').set(as('client'))).body.data.preferences.theme).toBe('dark');
    });

    it('needs a token', async () => {
        // Without the Authorization header the request is refused before the route (the same as /me/permissions)
        expect([400, 401]).toContain((await api().get('/me/context').set('x-api-key', apiKey)).status);
        expect((await api().get('/me/context').set({ authorization: 'Bearer not-a-token', 'x-api-key': apiKey })).status).toBe(401);
    });
});
