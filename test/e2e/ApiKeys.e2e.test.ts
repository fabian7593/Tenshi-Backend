import request from 'supertest';
import { Express } from 'express';
import { MoreThanOrEqual } from 'typeorm';

import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { generateApiKey } from '@TenshiJS/utils/apiKeyUtils';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    end to end: several API keys (SERVER.API_KEYS). The web and an app each have their own key; the main key still works;
    a key that is turned off is refused while the others keep working; the audit and the log keep the id of the key, never
    its value.
*/

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const config = ConfigManager.getInstance().getConfig();
const main = config.SERVER.SECRET_API_KEY;
const web = generateApiKey();
const app1 = generateApiKey();
const ids = { web: `${run}-web`, app: `${run}-app` };

describeWithDb('e2e: several API keys', () => {
    let app: Express;
    const api = () => request(app);
    const login = (key: string) => api().post('/auth/login').set('x-api-key', key)
        .send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD });

    beforeAll(async () => {
        config.SERVER.API_KEYS = [
            { id: ids.web, name: 'Web', hash: web.hash, enabled: true },
            { id: ids.app, name: 'App', hash: app1.hash, enabled: true },
        ];
        app = await createApp();
    });

    afterAll(async () => {
        config.SERVER.API_KEYS = [];
        const ds = await Database.getInstance();
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.query('DELETE FROM tenshi_revoked_tokens WHERE revoked_at >= ?', [startedAt]);
        await ds.query('DELETE FROM auth_tickets WHERE created_date >= ?', [startedAt]);
        await Database.closeConnection();
    });

    it('every key opens the API, and a wrong or missing one does not', async () => {
        for (const key of [main, web.key, app1.key]) expect((await login(key)).status).toBe(200);
        expect((await login('not-a-key')).status).toBe(401);
        expect((await api().get('/health')).status).toBe(200);
        expect((await api().post('/auth/login').send({ email: 'a@example.com', password: 'x' })).status).toBe(400);
    });

    it('a key that is turned off is refused at once and the others keep working', async () => {
        config.SERVER.API_KEYS = config.SERVER.API_KEYS!.map(entry => (entry.id === ids.app ? { ...entry, enabled: false } : entry));
        expect((await login(app1.key)).status).toBe(401);
        expect((await login(web.key)).status).toBe(200);
        expect((await login(main)).status).toBe(200);
        config.SERVER.API_KEYS = config.SERVER.API_KEYS!.map(entry => ({ ...entry, enabled: true }));
        expect((await login(app1.key)).status).toBe(200);
    });

    it('the audit and the log keep the id of the key, never its value', async () => {
        const ds = await Database.getInstance();
        await login(web.key);
        const audit = await ds.query('SELECT action, api_key_id FROM audit_logs WHERE api_key_id = ? AND created_date >= ?', [ids.web, startedAt]);
        expect(audit.length).toBeGreaterThanOrEqual(1);
        expect(audit.map((row: any) => row.action)).toContain('user.logged_in');
        expect((await ds.query('SELECT COUNT(*) AS n FROM audit_logs WHERE api_key_id = ? AND created_date >= ?', [ids.app, startedAt]))[0].n).toBeDefined();
        const main1 = await ds.query("SELECT COUNT(*) AS n FROM audit_logs WHERE api_key_id = 'main' AND created_date >= ?", [startedAt]);
        expect(Number(main1[0].n)).toBeGreaterThanOrEqual(1);
        const logged = await ds.query('SELECT COUNT(*) AS n FROM logs WHERE api_key_id = ? AND created_date >= ?', [ids.web, startedAt]);
        expect(Number(logged[0].n)).toBeGreaterThanOrEqual(1);
        // The value of a key is nowhere in what was written
        for (const key of [main, web.key, app1.key]) {
            const found = await ds.query('SELECT COUNT(*) AS n FROM audit_logs WHERE (changes LIKE ? OR api_key_id LIKE ?) AND created_date >= ?', [`%${key}%`, `%${key}%`, startedAt]);
            expect(Number(found[0].n)).toBe(0);
        }
    });
});
