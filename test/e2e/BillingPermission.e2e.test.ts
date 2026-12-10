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

/*
    B10: the permission organization.billing. The super admin has it, the roles screen (GET /permissions) shows it with a
    clear name and description in English and Spanish, it can be given to any role (also one made for the organization)
    and it arrives in /me/permissions and /me/context. It only removes the rows it created.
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
const KEY = 'organization.billing';
const CUSTOM = `${run}_billing_clerk`.replace(/-/g, '_').toLowerCase().slice(0, 40);

describeWithDb('e2e B10: the permission organization.billing', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    let orgId = '';
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });

    async function switchTo(who: string, organizationId: string) {
        const res = await api().post('/me/organization').set(as(who)).send({ organization_id: organizationId });
        expect(res.status).toBe(200);
        tokens[who] = res.body.data.access_token;
    }

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        app = await createApp();
        const ds = await Database.getInstance();
        for (const who of ['owner', 'plain', 'clerk']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
        tokens.root = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD })).body.data.access_token;
        const created = await api().post('/organization/add').set(as('owner')).send({ name: `Org ${run}` });
        expect(created.status).toBe(200);
        orgId = created.body.data.id;
        await switchTo('owner', orgId);
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        await ds.query('DELETE FROM organization_members WHERE organization_id = ?', [orgId]);
        await ds.query('DELETE FROM organizations WHERE id = ?', [orgId]);
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.query('UPDATE users SET role_code = ? WHERE role_code = ?', [config.ROLES.CLIENT_ROLE, CUSTOM]);
        await ds.query('DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE code = ?)', [CUSTOM]);
        await ds.query('DELETE FROM roles WHERE code = ?', [CUSTOM]);
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    it('the super admin has it in /me/permissions and /me/context', async () => {
        const mine = await api().get('/me/permissions').set(as('root'));
        expect(mine.body.data.permissions.map((p: any) => p.key)).toContain(KEY);
        const context = await api().get('/me/context').set(as('root'));
        expect(context.body.data.permissions.map((p: any) => p.key)).toContain(KEY);
    });

    it('the owner has it in /me/context; a plain member does not', async () => {
        expect((await api().get('/me/context').set(as('owner'))).body.data.permissions.map((p: any) => p.key)).toContain(KEY);
        expect((await api().post('/organization_member/add').set(as('owner')).send({ user_id: ids.plain })).status).toBe(200);
        await switchTo('plain', orgId);
        expect((await api().get('/me/context').set(as('plain'))).body.data.permissions.map((p: any) => p.key)).not.toContain(KEY);
        const denied = await api().post('/me/coupons/redeem').set(as('plain')).set('Idempotency-Key', `${run}-k1`).send({ code: 'NOPE' });
        expect(denied.status).toBe(403);
    });

    it('GET /permissions shows it with a name and description in English and Spanish', async () => {
        const find = (body: any) => body.data.find((p: any) => p.key === KEY);
        const english = await api().get('/permissions').set(as('root'));
        expect(english.status).toBe(200);
        expect(find(english.body)).toEqual(expect.objectContaining({
            key: KEY, name: 'Manage billing', scope: 'organization', is_ui: false,
            texts: expect.objectContaining({ en: expect.objectContaining({ name: 'Manage billing' }), es: expect.objectContaining({ name: 'Gestionar los cobros' }) }),
        }));
        // 2.1s: one entry per active language
        expect(Object.keys(find(english.body).texts).sort()).toEqual(['en', 'es', 'ja', 'pt-BR', 'zh-CN']);
        expect(find(english.body).description.length).toBeGreaterThan(20);
        const spanish = await api().get('/permissions').set(as('root')).set('Accept-Language', 'es-CR,es;q=0.9');
        expect(find(spanish.body).name).toBe('Gestionar los cobros');
        expect(find(spanish.body).description).toMatch(/cobros|plan|cupones/i);
    });

    it('it can be given to a role made for the organization, and the member with that role can pay', async () => {
        const made = await api().post('/roles').set(as('root')).send({ code: CUSTOM, name: 'Billing clerk', level: 5, is_org_assignable: true });
        expect(made.status).toBe(200);
        const set = await api().put(`/roles/${CUSTOM}/permissions`).set(as('root')).send({ permissions: [KEY] });
        expect(set.status).toBe(200);
        expect(set.body.data.permissions.map((p: any) => p.key)).toContain(KEY);
        expect((await api().post('/organization_member/add').set(as('owner')).send({ user_id: ids.clerk, role_code: CUSTOM })).status).toBe(200);
        await switchTo('clerk', orgId);
        expect((await api().get('/me/context').set(as('clerk'))).body.data.permissions.map((p: any) => p.key)).toContain(KEY);
        // Past the permission: an unknown coupon is a 4xx that is not 403
        const reached = await api().post('/me/coupons/redeem').set(as('clerk')).set('Idempotency-Key', `${run}-k2`).send({ code: 'NOPE' });
        expect(reached.status).not.toBe(403);
        expect(reached.status).toBeGreaterThanOrEqual(400);
    });
});
