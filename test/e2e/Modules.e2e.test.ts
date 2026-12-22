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
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { createApp } from '@TenshiJS/app/App';
import { APP_MODULES } from '@index/appModules';
import { describeWithDb, newRunId } from '../support/testEnv';
import { responseProblems } from '../support/schemaCheck';

/*
    GET /app/modules end to end (spec 130 of the web, step 1): the super admin sees every module with its state, read
    only; a client gets 403, and a request without a token 401 (refused before the route, as everywhere). It only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const clientEmail = `${run}-client@example.com`;

describeWithDb('e2e: the modules of the application, read only', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        app = await createApp();
        const ds = await Database.getInstance();
        await ds.getRepository(User).save(Object.assign(new User(), {
            email: clientEmail, first_name: 'Client', last_name: 'Example', password: await hashPassword(PASSWORD),
            role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
        }));
        const login = async (email: string, password: string) =>
            (await api().post('/auth/login').set('x-api-key', apiKey).send({ email, password })).body.data.access_token;
        tokens.admin = await login(config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD);
        tokens.client = await login(clientEmail, PASSWORD);
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        resetRateLimitForTests();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    it('the super admin sees every module with its state; core ones are on', async () => {
        const res = await api().get('/app/modules').set(as('admin'));
        expect(res.status).toBe(200);
        expect(responseProblems(res.body, '/app/modules', 'get')).toEqual([]);
        const modules: Array<{ name: string; core: boolean; state: string }> = res.body.data.modules;
        expect(modules.map(module => module.name).sort()).toEqual(APP_MODULES.map(module => module.name).sort());
        for (const module of modules.filter(item => item.core)) expect(module.state).toBe('on');
        const named = (name: string) => modules.find(module => module.name === name);
        expect(named('config')).toMatchObject({ core: true, state: 'on' });
        // Whatever the configuration of the test says, the answer matches it
        const expected = (name: string) => (config.MODULES as Record<string, boolean>)[name];
        for (const name of ['webhooks', 'mcp', 'billing']) {
            if (expected(name) === false) expect(named(name)?.state).toBe('off');
        }
    });

    it('a client cannot see it, and a request without a token is refused before the route', async () => {
        expect((await api().get('/app/modules').set(as('client'))).status).toBe(403);
        expect((await api().get('/app/modules').set('x-api-key', apiKey)).status).toBe(401);
    });
});
