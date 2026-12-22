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
import { deleteNoticesOf } from '../support/billing';

/*
    end to end, in multi-tenant mode (2.1r.2): the name and the description of the roles Tenshi ships come in the language of the request in
    every answer that shows a role; one a person renamed (the platform's or a company's copy) comes as they wrote it in every language. It
    only removes the rows it created: the system roles of the database are read, never changed.
*/

const config = ConfigManager.getInstance().getConfig();
config.TENANCY.MODE = 'multi';

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const OWNER = config.TENANCY.OWNER_ROLE;
const CLIENT = config.ROLES.CLIENT_ROLE;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
/** A template of the platform with the texts of the client role: the real one is never touched, and its database may have renamed it. */
const TEAM = `${run}-team`;

describeWithDb('e2e: the texts of the roles', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const saved = { roles: config.TENANCY.ORG_CUSTOM_ROLES };
    const as = (who: string, language?: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey, ...(language ? { 'accept-language': language } : {}) });
    const read = async (path: string, who: string, language: string) => {
        const res = await api().get(path).set(as(who, language));
        expect({ path, status: res.status }).toEqual({ path, status: 200 });
        expect(String(res.headers.vary)).toMatch(/Accept-Language/i);
        return res.body.data;
    };
    const textOf = (role: any) => ({ name: role.name, description: role.description });

    beforeAll(async () => {
        config.TENANCY.ORG_CUSTOM_ROLES = true;
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        app = await createApp({ entities: [], routes: [] });
        const ds = await Database.getInstance();
        await ds.query("INSERT INTO roles (code, name, description, texts_key, level, is_org_assignable, org_editable) VALUES (?, 'Client', 'The role of the accounts that register.', 'client', 10, 1, 1)", [TEAM]);
        await bumpStamp('permissions');
        getPermissionService().invalidate();
        for (const [who, role] of [['root', config.SERVER.SUPER_ADMIN_ROLE], ['owner', CLIENT]] as Array<[string, string]>) {
            await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: role, account_status: 'active', is_active_from_email: true,
            }));
            const login = await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD });
            expect(login.status).toBe(200);
            tokens[who] = login.body.data.access_token;
        }
        const company = await api().post('/organization/add').set(as('owner')).send({ name: `${run} A` });
        expect(company.status).toBe(200);
        const entered = await api().post('/me/organization').set(as('owner')).send({ organization_id: company.body.data.id });
        tokens.owner = entered.body.data.access_token;
    });

    afterAll(async () => {
        config.TENANCY.ORG_CUSTOM_ROLES = saved.roles;
        const ds = await Database.getInstance();
        const organizations = (await ds.query('SELECT id FROM organizations WHERE name LIKE ?', [`${run}%`])).map((row: any) => row.id);
        if (organizations.length > 0) {
            await ds.query('DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE organization_id IN (?))', [organizations]);
            await ds.query('DELETE FROM roles WHERE organization_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organization_members WHERE organization_id IN (?)', [organizations]);
            await ds.query('DELETE FROM organizations WHERE id IN (?)', [organizations]);
        }
        await ds.query('DELETE FROM roles WHERE code LIKE ? AND organization_id IS NULL', [`${run}-%`]);
        // The owner role, only when this run seeded it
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
        getPermissionService().invalidate();
        await Database.closeConnection();
        setTenancyModeForTests(null);
        jest.restoreAllMocks();
    });

    it('a role of Tenshi comes in the language of the request, in the list, in the detail and in the old list', async () => {
        expect(textOf(await read(`/roles/${TEAM}`, 'root', 'pt-BR'))).toEqual({ name: 'Membro', description: 'Usa o aplicativo dentro de uma empresa, sem gerenciá-la. Também é a função de toda conta que se cadastra.' });
        const byLanguage = async (language: string) => (await read('/roles?size=100', 'root', language)).find((role: any) => role.code === TEAM).name;
        expect([await byLanguage('ja'), await byLanguage('zh-CN'), await byLanguage('en')]).toEqual(['メンバー', '成员', 'Member']);
        expect((await read('/role/get_all?size=100', 'root', 'ja')).find((role: any) => role.code === TEAM).name).toBe('メンバー');
    });

    it('the person reads the name of their own role in their language: the session, the permissions, their companies and the console', async () => {
        expect((await read('/me/context', 'owner', 'ja')).role.name).toBe('会社のオーナー');
        expect((await read('/me/permissions', 'owner', 'es')).role.name).toBe('Dueño de la empresa');
        const [company] = await read('/me/organizations', 'owner', 'pt-BR');
        expect(company.role_name).toBe('Proprietário da empresa');
        expect((await read(`/organization/console/${company.organization_id}/members`, 'root', 'zh-CN'))[0].role_name).toBe('公司所有者');
        expect(textOf(await read(`/organization_role/get?code=${OWNER}`, 'owner', 'en')).name).toBe('Company owner');
    });

    it('the copy of a company keeps the texts of Tenshi until the company writes one, and reset brings them back', async () => {
        const edit = (language: string, body: object) => api().put(`/organization_role/edit?code=${TEAM}`).set(as('owner', language)).send(body);
        const teamIn = async (language: string) => (await read('/organization_role/get_all', 'owner', language)).find((role: any) => role.code === TEAM);

        // The form sends back the name it showed: only the permissions change
        const copy = await edit('es', { name: 'Miembro', permissions: ['organization.member_read'] });
        expect(copy.body.data).toEqual(expect.objectContaining({ kind: 'customized', name: 'Miembro', permission_count: 1 }));
        expect((await teamIn('ja')).name).toBe('メンバー');

        expect((await edit('es', { name: 'Alumno' })).body.data.name).toBe('Alumno');
        for (const language of ['ja', 'en', 'es']) {
            expect(textOf(await teamIn(language))).toEqual({ name: 'Alumno', description: 'Usa la aplicación dentro de una empresa, sin administrarla. También es el rol de toda cuenta que se registra.' });
        }
        const reset = await api().post(`/organization_role/reset?code=${TEAM}`).set(as('owner', 'pt-BR'));
        expect(reset.body.data).toEqual(expect.objectContaining({ kind: 'template', name: 'Membro' }));
        expect((await teamIn('zh-CN')).name).toBe('成员');
    });

    it('a role the platform renames comes as it was written in every language, for every company', async () => {
        const put = (body: object) => api().put(`/roles/${TEAM}`).set(as('root', 'en')).send(body);
        // The same text (or the one of another language) is not a change, whatever else the form sends
        expect((await put({ name: 'メンバー', level: 11 })).body.data).toEqual(expect.objectContaining({ name: 'Member', level: 11 }));
        expect((await read(`/roles/${TEAM}`, 'root', 'es')).name).toBe('Miembro');

        expect((await put({ name: 'Student', description: 'Who takes a course' })).status).toBe(200);
        for (const language of ['pt-BR', 'ja']) {
            expect(textOf(await read(`/roles/${TEAM}`, 'root', language))).toEqual({ name: 'Student', description: 'Who takes a course' });
            expect((await read(`/organization_role/get?code=${TEAM}`, 'owner', language)).name).toBe('Student');
        }
    });
});
