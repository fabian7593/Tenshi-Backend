import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { Express } from 'express';
import { In, Like, MoreThanOrEqual } from 'typeorm';

import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { setFileStorage } from '@TenshiJS/services/FileStorage/FileStorageFactory';
import { routesOf, findRoute } from '@TenshiJS/middlewares/PublicRoutes';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Document } from '@TenshiJS/entity/Document';
import { Notification } from '@TenshiJS/entity/Notification';
import { UnitDynamicCentral } from '@TenshiJS/entity/UnitDynamicCentral';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { requiredConsents } from '../support/consents';
import { useAnalystRole } from '../support/rbac';

/*
    Point 1 of: every route of every module, called with a role that may use it (the expected
    answer), with a role that may not (403), and with the main mistakes (400 missing fields, 404).
    The last test checks that every request of the Postman collection lands on a real route.
*/

const ROOT = path.resolve(__dirname, '../..');
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const config = ConfigManager.getInstance().getConfig();
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const ANALYST = 'd4218228-306b-4aba-a282-6702242c2107';
const STORAGE = path.join(ROOT, '.tmp-test', `storage-review-${run}`);
const emailOf = (who: string) => `${run}-${who}@example.com`;
const MISSING_UUID = '00000000-0000-4000-8000-000000000000';
// Every module, so every request of the Postman collection lands on a route. Before any hook: useAnalystRole() opens the database first,
// and a module that is off then is not loaded (no tables, no routes) on a database where no suite installed it yet
config.MODULES.vector = true; config.MODULES.semantic = true; config.MODULES.oauth = true;
// The routes of the AI credits too (off by default)
config.MODULES.credits = true;
// And the admin of the embeddings (off by default; the tests use the fake provider)
config.MODULES.embeddings = true;
// And the routes of MCP, of the chat for customers and of the contacts of the landing page (off by default)
config.MODULES.mcp = true;
config.MODULES.customer_chat = true;
config.MODULES.leads = true;

describeWithDb('e2e: review of every module route (right role, role without permission, 400, 404)', () => {
    useAnalystRole();
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const sentEmails: any[] = [];

    beforeAll(async () => {
        config.FILE_STORAGE.PROVIDER = 'local';
        config.FILE_STORAGE.LOCAL.PATH = STORAGE;
        setFileStorage(null);
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async (options: any) => { sentEmails.push(options); return true; });
        app = await createApp();

        const ds = await Database.getInstance();
        for (const [who, role] of [['customer', 'CUSTOMER'], ['other', 'CUSTOMER'], ['analyst', ANALYST]]) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who} ${run}`, password: await hashPassword(PASSWORD),
                role_code: role, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
        }
        const login = async (email: string, password: string) =>
            (await api().post('/auth/login').set('x-api-key', apiKey).send({ email, password })).body.data.access_token;
        tokens.admin = await login(config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD);
        for (const who of ['customer', 'other', 'analyst']) tokens[who] = await login(emailOf(who), PASSWORD);
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        const userIds = (await ds.getRepository(User).find({ where: { email: Like(`${run}-%`) }, select: ['id'] })).map(u => String(u.id));
        if (userIds.length) {
            await ds.query('DELETE FROM user_notifications WHERE user_receive IN (?)', [userIds]);
            await ds.getRepository(Document).delete({ user_id: In(userIds) });
        }
        // The ones the tests sent (also to the admin, who is not a user of the run) before their notifications go
        await ds.query('DELETE FROM user_notifications WHERE notification LIKE ?', [`${run}%`]);
        await ds.query('DELETE FROM semantic_notes WHERE title LIKE ?', [`${run}%`]);
        await ds.getRepository(Notification).delete({ code: Like(`${run}%`) });
        await ds.getRepository(UnitDynamicCentral).delete({ code: Like(`${run}-%`) });
        await ds.getRepository(Document).delete({ title: Like(`${run}%`) });
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        // The sessions of the logins of the run
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        // The tokens the run revoked (tenshi_revoked_tokens has no created_date: its column is revoked_at)
        await ds.query('DELETE FROM tenshi_revoked_tokens WHERE revoked_at >= ?', [startedAt]);
        await Database.closeConnection();
        fs.rmSync(STORAGE, { recursive: true, force: true });
        setFileStorage(null);
        jest.restoreAllMocks();
    });

    //*************************************** */
    //   auth (no role module: public or JWT)
    //*************************************** */
    it('auth: the main mistakes of each route', async () => {
        const key = { 'x-api-key': apiKey };
        expect((await api().post('/auth/register').set(key).send({ email: emailOf('x') })).status).toBe(400);
        // A role that is not public cannot register: 403
        expect((await api().post('/auth/register').set(key).send({ first_name: 'A', last_name: 'E', email: emailOf('adm'), password: PASSWORD, role_code: ANALYST, consents: requiredConsents() })).status).toBe(403);
        expect((await api().post('/auth/login').set(key).send({ email: emailOf('customer') })).status).toBe(400);
        expect((await api().post('/auth/logout').set(key)).status).toBe(401);
        expect((await api().post('/auth/logout_all').set(key)).status).toBe(401);
        expect((await api().post('/auth/recover_user').set(key).send({})).status).toBe(400);
        expect((await api().post('/auth/refresh_token').set(key).send({})).status).toBe(400);
        // The 1.x route is off by default (AUTH.LEGACY_GET_REFRESH): it does not exist
        expect((await api().get('/refresh_token/not-a-token').set(key)).status).toBe(404);
        expect((await api().get('/confirmation_register/not-a-token')).status).toBe(401);
        expect((await api().get('/active_user/not-a-token')).status).toBe(401);
        expect((await api().post('/forgot_password').set(key).send({})).status).toBe(400);
        expect((await api().get('/verify_forgot_password/not-a-token')).status).toBe(401);
        expect((await api().post('/reset_password/not-a-token').set(key).send({ password: PASSWORD })).status).toBe(401);
    });

    //*************************************** */
    //   user (USER: only the administrator)
    //*************************************** */
    it('user: the admin gets, lists, adds, edits and deletes; a CUSTOMER gets 403', async () => {
        expect((await api().get('/user/get').query({ id: ids.customer }).set(as('admin'))).status).toBe(200);
        expect((await api().get('/user/get').query({ id: MISSING_UUID }).set(as('admin'))).status).toBe(404);
        expect((await api().get('/user/get').set(as('admin'))).status).toBe(400);
        expect((await api().get('/user/get').query({ id: ids.customer }).set(as('customer'))).status).toBe(403);

        const list = await api().get('/user/get_all').query({ size: 2 }).set(as('admin'));
        expect(list.status).toBe(200);
        expect(JSON.stringify(list.body)).not.toMatch(/password|\$2[aby]\$/);
        expect((await api().get('/user/get_all').set(as('customer'))).status).toBe(403);

        const added = await api().post('/user/add').set(as('admin'))
            .send({ first_name: 'Ana', last_name: 'Ejemplo', email: emailOf('added'), password: PASSWORD, role_code: 'CUSTOMER' });
        expect(added.status).toBe(200);
        expect((await api().post('/user/add').set(as('admin')).send({ first_name: 'Ana' })).status).toBe(400);
        expect((await api().post('/user/add').set(as('admin')).send({ first_name: 'Ana', last_name: 'E', email: emailOf('r'), password: PASSWORD, role_code: 'NOPE' })).status).toBe(400);
        expect((await api().post('/user/add').set(as('customer')).send({ first_name: 'Ana', last_name: 'E', email: emailOf('y'), password: PASSWORD, role_code: 'CUSTOMER' })).status).toBe(403);

        expect((await api().put('/user/edit').query({ id: added.body.data.id }).set(as('admin')).send({ bio: 'Texto de ejemplo' })).status).toBe(200);
        expect((await api().put('/user/edit').query({ id: MISSING_UUID }).set(as('admin')).send({ bio: 'x' })).status).toBe(404);
        expect((await api().put('/user/edit').query({ id: added.body.data.id }).set(as('customer')).send({ bio: 'x' })).status).toBe(403);

        expect((await api().delete('/user/delete').query({ id: added.body.data.id }).set(as('customer'))).status).toBe(403);
        expect((await api().delete('/user/delete').query({ id: added.body.data.id }).set(as('admin'))).status).toBe(200);
        expect((await api().delete('/user/delete').query({ id: added.body.data.id }).set(as('admin'))).status).toBe(404);
        expect((await api().delete('/user/delete').set(as('admin'))).status).toBe(400);
    });

    it('role: only the admin lists the roles', async () => {
        const roles = await api().get('/role/get_all').set(as('admin'));
        expect(roles.status).toBe(200);
        expect(roles.body.data.map((r: any) => r.code)).toContain('CUSTOMER');
        expect((await api().get('/role/get_all').set(as('customer'))).status).toBe(403);
    });

    //*************************************** */
    //   udc (UNIT_DYNAMIC_CENTRAL: admin, analyst)
    //*************************************** */
    it('udc: the types come from the modules and UDC.TYPES (checked on create and edit), metadata is a JSON object', async () => {
        const types = await api().get('/udc/types').set(as('analyst'));
        expect(types.status).toBe(200);
        expect(types.body.data).toEqual(expect.arrayContaining(['CATEGORY', 'REGION', 'REASON', 'REFUND_REASON']));
        expect((await api().get('/udc/types').set(as('customer'))).status).toBe(403);

        // The fixed list of another project is gone: any type that no module declares is refused
        const unknown = await api().post('/udc/add').set(as('analyst')).send({ code: `${run}-t1`, name: 'x', value1: 'v', type: 'EVENT_TYPES' });
        expect(unknown.status).toBe(400);
        expect(unknown.body.info).toMatch(/Unknown UDC type/);
        const withMetadata = await api().post('/udc/add').set(as('analyst'))
            .send({ code: `${run}-t2`, name: 'refund reason', value1: 'v', type: 'REFUND_REASON', metadata: { color: 'red', order: 2 } });
        expect(withMetadata.status).toBe(200);
        expect(withMetadata.body.data).toEqual(expect.objectContaining({ type: 'REFUND_REASON', metadata: { color: 'red', order: 2 } }));
        const id = withMetadata.body.data.id;
        expect((await api().get('/udc/get').query({ id }).set(as('admin'))).body.data.metadata).toEqual({ color: 'red', order: 2 });
        expect((await api().put('/udc/edit').query({ id }).set(as('admin')).send({ type: 'NOPE' })).status).toBe(400);
        expect((await api().put('/udc/edit').query({ id }).set(as('admin')).send({ metadata: ['not', 'an object'] })).status).toBe(400);
        expect((await api().put('/udc/edit').query({ id }).set(as('admin')).send({ type: 'REGION', metadata: null })).body.data)
            .toEqual(expect.objectContaining({ type: 'REGION', metadata: null }));
        // The bulk routes are checked too: one wrong type stops the whole request
        expect((await api().post('/udc/add_multiple').set(as('admin')).send([
            { code: `${run}-t3`, name: 'a', value1: 'v', type: 'CATEGORY' }, { code: `${run}-t4`, name: 'b', value1: 'v', type: 'NOPE' }])).status).toBe(400);
        expect((await api().patch('/udc/edit_multiple_by_ids').set(as('admin')).send({ ids: [id], type: 'NOPE' })).status).toBe(400);
        expect((await api().get('/udc/get_all').query({ code: `${run}-t3` }).set(as('admin'))).body.data).toEqual([]);

        // A type of a module that is off is not offered (the rows that have it stay)
        config.MODULES.payments = false;
        try {
            expect((await api().get('/udc/types').set(as('admin'))).body.data).not.toContain('REFUND_REASON');
            expect((await api().post('/udc/add').set(as('admin')).send({ code: `${run}-t5`, name: 'x', value1: 'v', type: 'REFUND_REASON' })).status).toBe(400);
        } finally {
            config.MODULES.payments = true;
        }
    });

    it('udc: admin and analyst use every route; a CUSTOMER gets 403; mistakes are 400/404', async () => {
        const add = await api().post('/udc/add').set(as('analyst')).send({ code: `${run}-u1`, name: 'unit', value1: 'v', type: 'CATEGORY' });
        expect(add.status).toBe(200);
        const id = add.body.data.id;
        expect((await api().post('/udc/add').set(as('analyst')).send({ code: `${run}-u0` })).status).toBe(400);
        expect((await api().post('/udc/add').set(as('customer')).send({ code: `${run}-c`, name: 'x', value1: 'v' })).status).toBe(403);

        expect((await api().get('/udc/get').query({ id }).set(as('admin'))).status).toBe(200);
        expect((await api().get('/udc/get').query({ id: 999999999 }).set(as('admin'))).status).toBe(404);
        expect((await api().get('/udc/get').query({ id }).set(as('customer'))).status).toBe(403);
        const filtered = await api().get('/udc/get_all').query({ code: `${run}-u1`, type: 'CATEGORY' }).set(as('analyst'));
        expect(filtered.body.data.map((u: any) => u.id)).toEqual([id]);
        expect((await api().get('/udc/get_all').set(as('customer'))).status).toBe(403);

        expect((await api().put('/udc/edit').query({ id }).set(as('admin')).send({ name: 'unit 2' })).body.data.name).toBe('unit 2');
        expect((await api().put('/udc/edit').query({ id: 999999999 }).set(as('admin')).send({ name: 'x' })).status).toBe(404);
        expect((await api().put('/udc/edit').set(as('admin')).send({ name: 'x' })).status).toBe(400);
        expect((await api().put('/udc/edit').query({ id }).set(as('customer')).send({ name: 'x' })).status).toBe(403);

        const bulk = await api().post('/udc/add_multiple').set(as('admin')).send([
            { code: `${run}-u2`, name: 'b', value1: 'x' }, { code: `${run}-u3`, name: 'c', value1: 'y' }, 'not an object']);
        expect(bulk.body.data.success).toHaveLength(2);
        expect(bulk.body.data.errors).toHaveLength(1);
        const bulkIds = bulk.body.data.success.map((u: any) => u.id);
        expect((await api().post('/udc/add_multiple').set(as('admin')).send({ not: 'an array' })).status).toBe(400);
        expect((await api().post('/udc/add_multiple').set(as('customer')).send([])).status).toBe(403);

        const edited = await api().patch('/udc/edit_multiple').set(as('admin')).send([{ id: bulkIds[0], name: 'b2' }, { name: 'no id' }]);
        expect(edited.body.data.success).toHaveLength(1);
        expect((await api().patch('/udc/edit_multiple').set(as('admin')).send({})).status).toBe(400);
        expect((await api().patch('/udc/edit_multiple').set(as('customer')).send([])).status).toBe(403);

        const byIds = await api().patch('/udc/edit_multiple_by_ids').set(as('admin')).send({ ids: [...bulkIds, 999999999], value2: 'p' });
        expect(byIds.body.data.success).toHaveLength(2);
        expect(byIds.body.data.errors).toEqual([{ index: 2, error: "Entry doesn't exists" }]);
        expect((await api().patch('/udc/edit_multiple_by_ids').set(as('admin')).send({ value2: 'p' })).status).toBe(400);
        expect((await api().patch('/udc/edit_multiple_by_ids').set(as('customer')).send({ ids: bulkIds })).status).toBe(403);

        // The analyst only deletes the units it created (dynamic role by user_id)
        expect((await api().delete('/udc/delete').query({ id: bulkIds[0] }).set(as('analyst'))).status).toBe(403);
        expect((await api().delete('/udc/delete').query({ id }).set(as('analyst'))).status).toBe(200);
        expect((await api().delete('/udc/delete').query({ id }).set(as('analyst'))).status).toBe(404);
        expect((await api().delete('/udc/delete').query({ id: bulkIds[0] }).set(as('customer'))).status).toBe(403);
        // A deleted unit cannot be edited any more
        expect((await api().put('/udc/edit').query({ id }).set(as('admin')).send({ name: 'ghost' })).status).toBe(404);

        expect((await api().post('/udc/delete_multiple').set(as('admin')).send({ ids: bulkIds })).body.data.success).toHaveLength(2);
        expect((await api().post('/udc/delete_multiple').set(as('admin')).send({})).status).toBe(400);
        expect((await api().post('/udc/delete_multiple').set(as('customer')).send({ ids: bulkIds })).status).toBe(403);
    });

    //*************************************** */
    //   notification and user notification
    //*************************************** */
    it('notification: the admin manages them (an edit keeps the fields not sent); a CUSTOMER gets 403', async () => {
        const code = `${run}N1`;
        const add = await api().post('/notification/add').set(as('admin')).send({ code, subject: 'Hola', email_message: 'Mensaje', required_send_email: true });
        expect(add.status).toBe(200);
        const id = add.body.data.id;
        expect((await api().post('/notification/add').set(as('admin')).send({ code: `${run}N2` })).status).toBe(400);
        expect((await api().post('/notification/add').set(as('customer')).send({ code: `${run}N3`, subject: 's', email_message: 'm' })).status).toBe(403);

        expect((await api().get('/notification/get').query({ id }).set(as('admin'))).status).toBe(200);
        expect((await api().get('/notification/get').query({ id: 999999999 }).set(as('admin'))).status).toBe(404);
        expect((await api().get('/notification/get').query({ id }).set(as('customer'))).status).toBe(403);
        expect((await api().get('/notification/get_by_code').query({ code }).set(as('admin'))).body.data.subject).toBe('Hola');
        expect((await api().get('/notification/get_by_code').query({ code: 'NOPE-NOPE' }).set(as('admin'))).status).toBe(404);
        expect((await api().get('/notification/get_by_code').set(as('admin'))).status).toBe(400);
        expect((await api().get('/notification/get_all').set(as('admin'))).status).toBe(200);
        expect((await api().get('/notification/get_all').set(as('customer'))).status).toBe(403);

        const edited = await api().put('/notification/edit').query({ id }).set(as('admin')).send({ subject: 'Hola 2' });
        expect(edited.status).toBe(200);
        // Before 2.0 this edit reset required_send_email to 0 and broke on the NOT NULL texts
        expect(edited.body.data).toEqual(expect.objectContaining({ subject: 'Hola 2', email_message: 'Mensaje' }));
        expect(Boolean(edited.body.data.required_send_email)).toBe(true);
        expect((await api().put('/notification/edit').query({ id: 999999999 }).set(as('admin')).send({ subject: 'x' })).status).toBe(404);
        expect((await api().put('/notification/edit').query({ id }).set(as('customer')).send({ subject: 'x' })).status).toBe(403);
        expect((await api().delete('/notification/delete').query({ id }).set(as('customer'))).status).toBe(403);
    });

    it('usernotification: the admin sends; each CUSTOMER reads, marks and deletes only its own (403 for the others)', async () => {
        const code = `${run}N1`;
        const sent = await api().post('/usernotification/add').set(as('admin')).send({ user_receive_id: ids.customer, notification_code: code });
        expect(sent.status).toBe(200);
        // The texts come from the notification, the users only as ids (never their rows)
        expect(sent.body.data).toEqual(expect.objectContaining({ user_receive: ids.customer, notification: code, subject: 'Hola 2' }));
        const id = sent.body.data.id;
        expect((await api().post('/usernotification/add').set(as('admin')).send({ user_receive_id: ids.customer })).status).toBe(400);
        expect((await api().post('/usernotification/add').set(as('admin')).send({ user_receive_id: ids.customer, notification_code: 'NOPE-NOPE' })).status).toBe(404);
        expect((await api().post('/usernotification/add').set(as('customer')).send({ user_receive_id: ids.other, notification_code: code })).status).toBe(403);

        const own = await api().get('/usernotification/get').query({ id }).set(as('customer'));
        expect(own.status).toBe(200);
        expect(JSON.stringify(own.body)).not.toMatch(/password|\$2[aby]\$/);
        expect((await api().get('/usernotification/get').query({ id }).set(as('other'))).status).toBe(403);
        expect((await api().get('/usernotification/get').query({ id: 999999999 }).set(as('customer'))).status).toBe(404);
        expect((await api().get('/usernotification/get').query({ id }).set(as('analyst'))).status).toBe(403);

        expect((await api().get('/usernotification/get_all').set(as('customer'))).body.data.map((n: any) => n.id)).toContain(id);
        expect((await api().get('/usernotification/get_all').set(as('other'))).body.data.map((n: any) => n.id)).not.toContain(id);

        expect((await api().put('/usernotification/is_read').query({ id }).set(as('other'))).status).toBe(403);
        const read = await api().put('/usernotification/is_read').query({ id }).set(as('customer'));
        expect(read.status).toBe(200);
        expect(read.body.data).toEqual(expect.objectContaining({ is_read: true, code, subject: 'Hola 2' }));
        expect((await api().put('/usernotification/is_read').set(as('customer'))).status).toBe(400);

        expect((await api().delete('/usernotification/delete').query({ id }).set(as('other'))).status).toBe(403);
        expect((await api().delete('/usernotification/delete').query({ id }).set(as('customer'))).status).toBe(200);
        expect((await api().delete('/usernotification/delete').query({ id }).set(as('customer'))).status).toBe(404);
    });

    it('notification 2.1: types from the configuration, fixed code, system notifications, send_test, capabilities', async () => {
        const code = `${run}T1`;
        const body = { code, subject: 'Tipo', email_message: 'Mensaje' };
        // A type that is not in NOTIFICATIONS.TYPES is refused, with the reason and the field
        const bad = await api().post('/notification/add').set(as('admin')).send({ ...body, type: 'APPOINTMENT' });
        expect(bad.status).toBe(400);
        expect(bad.body.data).toEqual({ reason: 'invalid_type', field: 'type' });
        const added = await api().post('/notification/add').set(as('admin')).send({ ...body, type: 'SECURITY' });
        expect(added.status).toBe(200);
        expect(added.body.data).toEqual(expect.objectContaining({ type: 'SECURITY', is_system: false }));
        const id = added.body.data.id;
        // Edit: a bad type, a different code (refused) and the same code (fine)
        const badEdit = await api().put('/notification/edit').query({ id }).set(as('admin')).send({ type: 'NOPE' });
        expect(badEdit.body.data).toEqual({ reason: 'invalid_type', field: 'type' });
        const renamed = await api().put('/notification/edit').query({ id }).set(as('admin')).send({ code: `${code}X` });
        expect(renamed.status).toBe(400);
        expect(renamed.body.data).toEqual({ reason: 'code_immutable', field: 'code' });
        expect((await api().put('/notification/edit').query({ id }).set(as('admin')).send({ code, type: 'BILLING' })).body.data.type).toBe('BILLING');

        // A notification of the system: its texts can change, it cannot be deleted
        const ds = await Database.getInstance();
        await ds.query('UPDATE notifications SET is_system = 1 WHERE code = ?', [code]);
        expect((await api().put('/notification/edit').query({ id }).set(as('admin')).send({ subject: 'Nuevo' })).status).toBe(200);
        const refused = await api().delete('/notification/delete').query({ id }).set(as('admin'));
        expect(refused.status).toBe(400);
        expect(refused.body.data).toEqual({ reason: 'system_notification' });
        await ds.query('UPDATE notifications SET is_system = 0 WHERE code = ?', [code]);

        // "Send me a test": to the user who calls, and it says the channels
        const test = await api().post('/notification/send_test').set(as('admin')).send({ code });
        expect(test.status).toBe(200);
        expect(test.body.data).toEqual({ code, language: 'en', channels: ['in_app'] });
        expect((await api().post('/notification/send_test').set(as('admin')).send({ code: 'NOPE-NOPE' })).status).toBe(404);
        expect((await api().post('/notification/send_test').set(as('admin')).send({})).status).toBe(400);
        expect((await api().post('/notification/send_test').set(as('customer')).send({ code })).status).toBe(403);
        // The limit of frequency: after a few calls the endpoint answers 429
        const statuses: number[] = [];
        for (let i = 0; i < config.NOTIFICATIONS.TEST_RATE_LIMIT.MAX_REQUESTS + 2; i++) {
            statuses.push((await api().post('/notification/send_test').set(as('admin')).send({ code })).status);
        }
        expect(statuses).toContain(429);

        // The delete of a normal notification works
        expect((await api().delete('/notification/delete').query({ id }).set(as('admin'))).status).toBe(200);

        // The lists of the front end
        const capabilities = await api().get('/app/capabilities').set('x-api-key', apiKey);
        expect(capabilities.body.data.notifications.types).toEqual(config.NOTIFICATIONS.TYPES);
        expect(capabilities.body.data.notifications.email_templates).toEqual(expect.arrayContaining(['notificationEmail']));
        expect(capabilities.body.data.notifications.languages).toEqual(expect.arrayContaining(['en']));
        await ds.query('DELETE FROM user_notifications WHERE user_receive IN (?)', [[ids.admin].filter(Boolean)]).catch(() => undefined);
    });

    it('usernotification 2.1: the bell lists, counts and marks only the notifications of who calls', async () => {
        const code = `${run}B1`;
        expect((await api().post('/notification/add').set(as('admin')).send({ code, subject: 'Campana', email_message: 'm', notification_message: 'Hola campana', type: 'GENERAL' })).status).toBe(200);
        const first = await api().post('/usernotification/add').set(as('admin')).send({ user_receive_id: ids.customer, notification_code: code });
        const second = await api().post('/usernotification/add').set(as('admin')).send({ user_receive_id: ids.customer, notification_code: code });
        const foreign = await api().post('/usernotification/add').set(as('admin')).send({ user_receive_id: ids.other, notification_code: code });
        expect([first.status, second.status, foreign.status]).toEqual([200, 200, 200]);

        // Newest first, only the caller's, with the texts of the bell
        const mine = await api().get('/usernotification/mine').set(as('customer'));
        expect(mine.status).toBe(200);
        expect(mine.body.data.map((n: any) => n.id)).toEqual([second.body.data.id, first.body.data.id]);
        expect(mine.body.data[0]).toEqual(expect.objectContaining({ notification_code: code, type: 'GENERAL', notification_message: 'Hola campana', is_read: false }));
        expect(mine.body.pagination.total).toBe(2);
        expect((await api().get('/usernotification/mine').query({ page: 1, size: 1 }).set(as('customer'))).body.data).toHaveLength(1);
        expect((await api().get('/usernotification/mine').set(as('other'))).body.data.map((n: any) => n.id)).toEqual([foreign.body.data.id]);
        // The admin sees only its own too (the ones it sent to others are not in its bell)
        expect((await api().get('/usernotification/mine').set(as('admin'))).body.data.map((n: any) => n.id)).not.toContain(first.body.data.id);

        expect((await api().get('/usernotification/unread_count').set(as('customer'))).body.data).toEqual({ unread: 2 });
        // Nobody marks the notification of another user (404, as if it did not exist)
        expect((await api().put('/usernotification/mark_read').query({ id: first.body.data.id }).set(as('other'))).status).toBe(404);
        expect((await api().put('/usernotification/mark_read').query({ id: first.body.data.id }).set(as('admin'))).status).toBe(404);
        expect((await api().get('/usernotification/unread_count').set(as('customer'))).body.data).toEqual({ unread: 2 });
        const marked = await api().put('/usernotification/mark_read').query({ id: first.body.data.id }).set(as('customer'));
        expect(marked.status).toBe(200);
        expect(marked.body.data.is_read).toBe(true);
        expect((await api().put('/usernotification/mark_read').set(as('customer'))).status).toBe(400);
        expect((await api().get('/usernotification/unread_count').set(as('customer'))).body.data).toEqual({ unread: 1 });

        // Mark all: only the caller's
        expect((await api().put('/usernotification/read_all').set(as('customer'))).body.data).toEqual({ marked: 1 });
        expect((await api().get('/usernotification/unread_count').set(as('customer'))).body.data).toEqual({ unread: 0 });
        expect((await api().get('/usernotification/unread_count').set(as('other'))).body.data).toEqual({ unread: 1 });
        expect((await api().get('/usernotification/mine').set('x-api-key', apiKey)).status).toBeGreaterThanOrEqual(400);
    });

    //*************************************** */
    //   log and email (admin)
    //*************************************** */
    it('log: the admin adds and filters (the filters are applied now); a CUSTOMER gets 403', async () => {
        const environment = `${run}-env`;
        expect((await api().post('/log/add').set(as('admin')).send({ method: 'm', class: 'c', message: 'from the front end', environment })).status).toBe(200);
        expect((await api().post('/log/add').set(as('admin')).send({ method: 'm' })).status).toBe(400);
        expect((await api().post('/log/add').set(as('customer')).send({ method: 'm', class: 'c', message: 'x' })).status).toBe(403);

        const filtered = await api().get('/log/get_by_filters').query({ environment, size: 10, page: 1 }).set(as('admin'));
        expect(filtered.status).toBe(200);
        const rows = filtered.body.data.flat();
        expect(rows.length).toBeGreaterThanOrEqual(1);
        expect(rows.every((row: any) => row.environment === environment)).toBe(true);
        // A repeated filter is a list, not a text: it does not filter, and it is never a fault of the server
        expect((await api().get('/log/get_by_filters?type=a&type=b&size=1&page=1').set(as('admin'))).status).toBe(200);
        expect((await api().get('/log/get_by_filters').set(as('customer'))).status).toBe(403);
    });

    it('email: send_email and send_email_all_users (filters by real columns, only active users); a CUSTOMER gets 403', async () => {
        sentEmails.length = 0;
        expect((await api().post('/email/send_email').set(as('admin')).send({ email: emailOf('customer'), subject: 'Asunto', body_message: 'Cuerpo' })).status).toBe(200);
        expect(sentEmails.map(e => e.toMail)).toEqual([emailOf('customer')]);
        expect((await api().post('/email/send_email').set(as('admin')).send({ email: emailOf('nobody'), subject: 's', body_message: 'b' })).status).toBe(404);
        expect((await api().post('/email/send_email').set(as('admin')).send({ subject: 's' })).status).toBe(400);
        expect((await api().post('/email/send_email').set(as('customer')).send({ email: emailOf('other'), subject: 's', body_message: 'b' })).status).toBe(403);

        sentEmails.length = 0;
        const all = await api().post('/email/send_email_all_users').query({ last_name: `Ejemplo other ${run}`, role: 'CUSTOMER' }).set(as('admin'))
            .send({ subject: 'Para todos', body_message: 'Cuerpo' });
        expect(all.status).toBe(200);
        expect(all.body.data).toEqual({ recipients: 1, sent: 1 });
        expect(sentEmails.map(e => e.toMail)).toEqual([emailOf('other')]);
        expect((await api().post('/email/send_email_all_users').query({ last_name: 'Nadie' }).set(as('admin')).send({ subject: 's', body_message: 'b' })).status).toBe(404);
        expect((await api().post('/email/send_email_all_users').set(as('admin')).send({ subject: 's' })).status).toBe(400);
        expect((await api().post('/email/send_email_all_users').set(as('customer')).send({ subject: 's', body_message: 'b' })).status).toBe(403);
    });

    //*************************************** */
    //   document
    //*************************************** */
    it('document: upload, read by code and by filters, download, edit (admin) and delete; other users get 403', async () => {
        const upload = (who: string) => api().post('/document/add').set(as(who))
            .field('fields', JSON.stringify({ name: `${run} doc ${who}`, type: 'DOC', table: 'USER' }))
            .attach('file', Buffer.from(`content of ${who}`), 'file.txt');
        const mine = await upload('customer');
        expect(mine.status).toBe(200);
        const { id, code } = mine.body.data;
        expect((await api().post('/document/add').set(as('customer')).field('fields', '{}')).status).toBe(400);

        expect((await api().get('/document/get_by_code').query({ code }).set(as('customer'))).status).toBe(200);
        expect((await api().get('/document/get_by_code').query({ code }).set(as('other'))).status).toBe(403);
        expect((await api().get('/document/get_by_code').query({ code: 'NOPE' }).set(as('customer'))).status).toBe(404);
        // ?name= filters by the title (before 2.0 it was an unknown column and the query failed)
        const byName = await api().get('/document/get_by_filters').query({ name: `${run} doc customer` }).set(as('customer'));
        expect(byName.status).toBe(200);
        expect(byName.body.data.map((d: any) => d.id)).toEqual([id]);
        expect((await api().get('/document/get_by_filters').query({ name: `${run} doc customer` }).set(as('other'))).body.data).toEqual([]);
        expect((await api().get('/document/get_all').set(as('other'))).body.data.map((d: any) => d.id)).not.toContain(id);

        const file = await api().get('/document/file').query({ id }).set(as('customer'));
        expect(file.status).toBe(200);
        expect(file.text).toBe('content of customer');
        expect((await api().get('/document/file').query({ id }).set(as('other'))).status).toBe(403);
        expect((await api().get('/document/file').query({ id: 999999999 }).set(as('customer'))).status).toBe(404);

        // CUSTOMER has no UPDATE of DOCUMENT; the admin does
        expect((await api().put('/document/edit').query({ id }).set(as('customer')).field('fields', '{}').attach('file', Buffer.from('x'), 'x.txt')).status).toBe(403);
        const edited = await api().put('/document/edit').query({ id }).set(as('admin'))
            .field('fields', JSON.stringify({ name: `${run} doc edited`, type: 'DOC', table: 'USER' })).attach('file', Buffer.from('v2'), 'v2.txt');
        expect(edited.status).toBe(200);
        expect(edited.body.data.user_id).toBe(ids.customer);
        expect((await api().put('/document/edit').query({ id: 999999999 }).set(as('admin')).field('fields', '{}').attach('file', Buffer.from('x'), 'x.txt')).status).toBe(404);

        expect((await api().delete('/document/delete').query({ id }).set(as('other'))).status).toBe(403);
        expect((await api().delete('/document/delete').query({ id }).set(as('customer'))).status).toBe(200);
        expect((await api().delete('/document/delete').query({ id }).set(as('customer'))).status).toBe(404);
    });

    //*************************************** */
    //   semantic (MODULES.semantic) and AI
    //*************************************** */
    it('semantic_note: a CUSTOMER adds and lists its notes; a role without the module gets 403; mistakes are 400', async () => {
        const embedding = Array.from({ length: config.VECTOR.DIMENSIONS }, (_, i) => (i === 3 ? 1 : 0));
        expect((await api().post('/semantic_note/add').set(as('customer')).send({ title: `${run} note`, content: 'c', embedding })).status).toBe(200);
        expect((await api().post('/semantic_note/add').set(as('customer')).send({ title: `${run} note` })).status).toBe(400);
        expect((await api().post('/semantic_note/add').set(as('analyst')).send({ title: `${run} note`, content: 'c', embedding })).status).toBe(403);
        expect((await api().get('/semantic_note/get_all').set(as('customer'))).status).toBe(200);
        expect((await api().get('/semantic_note/get_all').set(as('analyst'))).status).toBe(403);
        expect((await api().post('/semantic_note/search').set(as('customer')).send({ vector: embedding, limit: 1 })).status).toBe(200);
        expect((await api().post('/semantic_note/search').set(as('customer')).send({ vector: [1, 2] })).status).toBe(400);
        // CUSTOMER has CREATE and GET_ALL only: search needs GET_ALL, so the analyst (no module) gets 403
        expect((await api().post('/semantic_note/search').set(as('analyst')).send({ vector: embedding })).status).toBe(403);
    });

    it('ai and rag: a role without the AI or the RAG module gets 403 on every route', async () => {
        // POST /ai/agents/run became POST /ai/runs (the runs of agents are jobs of the queue)
        // /ai/rag/ingest and /ai/rag/ask became the module rag (/rag/documents, /rag/search, /rag/ask)
        for (const [method, route] of [['post', '/ai/chat'], ['post', '/ai/structured'], ['post', '/ai/embed'], ['post', '/ai/runs'], ['get', '/ai/runs'],
                                       ['get', '/ai/runs/x'], ['get', '/ai/runs/x/events'], ['post', '/ai/runs/x/continue'], ['post', '/ai/runs/x/close'],
                                       ['post', '/ai/runs/x/cancel'], ['get', '/ai/conversations/x'], ['get', '/ai/usage'],
                                       ['post', '/rag/documents'], ['get', '/rag/documents'], ['get', '/rag/documents/1'], ['delete', '/rag/documents/1'],
                                       ['post', '/rag/search'], ['post', '/rag/ask']]) {
            const res = await (api() as any)[method](route).set(as('analyst')).send({ message: 'x', text: 'x', texts: ['x'], source: 's', question: 'q', query: 'q', agent: 'a' });
            expect([route, res.status]).toEqual([route, 403]);
        }
    });

    //*************************************** */
    //   Postman
    //*************************************** */
    it('every request of the Postman collection lands on a real route, uses only {{variables}} and no real data', () => {
        const collection = JSON.parse(fs.readFileSync(path.join(ROOT, 'Tenshi.postman_collection.json'), 'utf8'));
        const routes = routesOf(app);
        expect(routes).not.toBeNull();
        const requests: Array<{ name: string; method: string; url: string }> = [];
        const walk = (items: any[]) => items.forEach(item => item.item ? walk(item.item) : requests.push({
            name: item.name, method: item.request.method, url: typeof item.request.url === 'string' ? item.request.url : item.request.url.raw,
        }));
        walk(collection.item);
        expect(requests.length).toBeGreaterThan(60);

        const missing = requests.filter(({ method, url }) => {
            const pathOnly = url.replace('{{host}}', '').split('?')[0].replace(/\{\{[^}]+\}\}/g, 'value');
            return findRoute(routes!, pathOnly, method) === null;
        });
        expect(missing).toEqual([]);

        const text = JSON.stringify(collection);
        expect(text).not.toMatch(/eyJ[\w-]{10,}\.[\w-]{10,}\./);
        expect(text).not.toMatch(/@(gmail|hotmail|outlook|yahoo)\./i);
        // Hard-coded ids are variables now
        expect(requests.filter(r => /[?&]id=\d/.test(r.url))).toEqual([]);
    });
});
