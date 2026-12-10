import request from 'supertest';
import { Express } from 'express';
import { Like, MoreThanOrEqual } from 'typeorm';

import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Notification } from '@TenshiJS/entity/Notification';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { responseProblems } from '../support/schemaCheck';

/*
    Real answers against the schemas of openapi.json. The TINYINT columns that an entity declares
    as boolean must come out as true / false (never 0 / 1), as the contract says.
*/

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const config = ConfigManager.getInstance().getConfig();
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const email = `${run}-customer@example.com`;

describeWithDb('e2e: the answers keep the contract of openapi.json (booleans are booleans)', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const code = `${run}CONTRACT`;
    let customerId = '';

    beforeAll(async () => {
        app = await createApp();
        const ds = await Database.getInstance();
        const user = await ds.getRepository(User).save(Object.assign(new User(), {
            email, first_name: 'Ana', last_name: 'Contrato', password: await hashPassword(PASSWORD),
            role_code: 'CUSTOMER', account_status: 'active', is_active_from_email: true,
        }));
        customerId = String(user.id);
        const login = async (mail: string, password: string) =>
            (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: mail, password })).body.data.access_token;
        tokens.admin = await login(config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD);
        tokens.customer = await login(email, PASSWORD);
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        await ds.query('DELETE FROM user_notifications WHERE user_receive = ? OR notification LIKE ?', [customerId, `${run}%`]);
        await ds.getRepository(Notification).delete({ code: Like(`${run}%`) });
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.destroy();
    });

    it('Notification get and get_all: the flags are booleans and the body fits the schema', async () => {
        const add = await api().post('/notification/add').set(as('admin')).send({ code, subject: 'Hola', email_message: 'Mensaje', required_send_email: true });
        expect(add.status).toBe(200);
        const id = add.body.data.id;

        const one = await api().get('/notification/get').query({ id }).set(as('admin'));
        expect(one.status).toBe(200);
        expect(one.body.data.required_send_email).toBe(true);
        expect(one.body.data.text_from_email_message_json).toBe(false);
        expect(responseProblems(one.body, '/Notification/get', 'get')).toEqual([]);

        // The system notices have a version per language, so the new one is not on the first page
        const all = await api().get('/notification/get_all?sort=id&order=desc').set(as('admin'));
        expect(all.status).toBe(200);
        const mine = all.body.data.find((row: any) => row.code === code);
        expect(typeof mine.required_send_email).toBe('boolean');
        expect(typeof mine.is_system).toBe('boolean');
        expect(responseProblems(all.body, '/Notification/get_all', 'get')).toEqual([]);
    });

    it('/usernotification: get_all and mine of the receiver have boolean flags', async () => {
        const sent = await api().post('/usernotification/add').set(as('admin')).send({ user_receive_id: customerId, notification_code: code });
        expect(sent.status).toBe(200);

        const list = await api().get('/usernotification/get_all').set(as('customer'));
        expect(list.status).toBe(200);
        expect(list.body.data.length).toBeGreaterThan(0);
        for (const row of list.body.data) expect(typeof row.is_read).toBe('boolean');
        expect(responseProblems(list.body, '/usernotification/get_all', 'get')).toEqual([]);

        const mine = await api().get('/usernotification/mine').set(as('customer'));
        expect(mine.status).toBe(200);
        const rows = Array.isArray(mine.body.data) ? mine.body.data : mine.body.data?.items ?? [];
        expect(rows.length).toBeGreaterThan(0);
        for (const row of rows) expect(typeof row.is_read).toBe('boolean');
        expect(responseProblems(mine.body, '/usernotification/mine', 'get')).toEqual([]);
    });

    it('/me/context and /User/get_all: the user flags are booleans', async () => {
        const context = await api().get('/me/context').set(as('customer'));
        expect(context.status).toBe(200);
        expect(responseProblems(context.body, '/me/context', 'get')).toEqual([]);

        const users = await api().get('/User/get_all').set(as('admin'));
        expect(users.status).toBe(200);
        for (const row of users.body.data) {
            if ('is_active_from_email' in row) expect(typeof row.is_active_from_email).toBe('boolean');
        }
        expect(responseProblems(users.body, '/User/get_all', 'get')).toEqual([]);
    });

    it('/role/get_all: another entity with booleans (is_public, is_default) fits the schema', async () => {
        const roles = await api().get('/role/get_all').set(as('admin'));
        expect(roles.status).toBe(200);
        expect(roles.body.data.length).toBeGreaterThan(0);
        expect(responseProblems(roles.body, '/role/get_all', 'get')).toEqual([]);
    });
});
