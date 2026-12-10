import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { Express } from 'express';
import { Like, MoreThanOrEqual } from 'typeorm';

import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { responseProblems } from '../support/schemaCheck';

/*
    2.1r: the contract says which lists are paged. Every GET of openapi.json that needs nothing in its path or query is called as the
    super admin: the answer has the pagination block if and only if its schema has it (describe({ paged: true }), or a generic getAll).
    A list that forgets it would leave a generated client without page, size and the total.
*/

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const config = ConfigManager.getInstance().getConfig();
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const email = `${run}-reader@example.com`;
const contract = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../openapi.json'), 'utf8'));

/** The lists that answered the pagination block without the contract saying so (the web found them). */
const FIXED = ['/jobs', '/me/sessions', '/roles', '/uploads', '/imports', '/extractions', '/subscriptions', '/usernotification/mine', '/webhooks/endpoints',
               '/plan/get_all', '/coupon/get_all', '/me/payments', '/payments', '/me/receipts', '/ai/usage'];

describeWithDb('e2e: the contract says which lists are paged, as each one answers', () => {
    let app: Express;
    const api = () => request(app);
    let token = '';
    let userId = '';
    const as = () => ({ authorization: `Bearer ${token}`, 'x-api-key': apiKey });
    const saysPaged = (route: string) =>
        contract.paths[route].get.responses['200'].content['application/json'].schema.properties?.pagination !== undefined;

    beforeAll(async () => {
        app = await createApp();
        const ds = await Database.getInstance();
        const user = await ds.getRepository(User).save(Object.assign(new User(), {
            email, first_name: 'Ana', last_name: 'Ejemplo', password: await hashPassword(PASSWORD),
            role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
        }));
        userId = String(user.id);
        const login = await api().post('/auth/login').set('x-api-key', apiKey).send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD });
        expect(login.status).toBe(200);
        token = login.body.data.access_token;
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await Database.closeConnection();
    });

    it('every GET without a path parameter answers the pagination block exactly when its schema has it', async () => {
        const routes = Object.entries<any>(contract.paths).filter(([route, methods]) => {
            const get = methods.get;
            return get !== undefined && !route.includes('{') && get.responses['200']?.content?.['application/json'] !== undefined &&
                !(get.parameters ?? []).some((parameter: any) => parameter.in === 'query' && parameter.required === true);
        }).map(([route]) => route);
        const wrong: string[] = [];
        const answered = new Set<string>();
        for (const route of routes) {
            const answer = await api().get(route).set(as());
            // A module that is off (404), a route that needs a query of its own (400): there is no list to compare
            if (answer.status !== 200 || typeof answer.body !== 'object') continue;
            answered.add(route);
            const paged = answer.body.pagination !== undefined;
            if (paged !== saysPaged(route)) wrong.push(`GET ${route} answers ${paged ? 'a' : 'no'} pagination block and the contract says ${saysPaged(route) ? 'it does' : 'it does not'}`);
        }
        expect(wrong).toEqual([]);
        for (const route of FIXED) expect([route, answered.has(route), saysPaged(route)]).toEqual([route, true, true]);
    });

    it('the lists of one user: GET /users/{id}/sessions, and page and size work on the lists the contract now names', async () => {
        const sessions = await api().get(`/users/${userId}/sessions`).set(as());
        expect(sessions.status).toBe(200);
        expect(responseProblems(sessions.body, '/users/{id}/sessions', 'get')).toEqual([]);
        expect(sessions.body.pagination).toMatchObject({ page: 1, total: 0 });
        const mine = await api().get('/me/sessions').query({ page: 1, size: 1 }).set(as());
        expect(mine.body.data).toHaveLength(1);
        expect(mine.body.pagination).toMatchObject({ page: 1, size: 1 });
        for (const route of ['/me/sessions', '/jobs', '/subscriptions', '/usernotification/mine', '/plan/get_all', '/webhooks/endpoints/{id}/deliveries', '/reports/logins']) {
            expect(contract.paths[route].get.parameters.map((parameter: any) => parameter.name)).toEqual(expect.arrayContaining(['page', 'size']));
        }
    });
});
