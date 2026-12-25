import fs from 'fs';
import path from 'path';
import request from 'supertest';
import jsonwebtoken from 'jsonwebtoken';
import { Express } from 'express';
import { In, Like, MoreThanOrEqual } from 'typeorm';

import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { setFileStorage } from '@TenshiJS/services/FileStorage/FileStorageFactory';
import { eventBus } from '@TenshiJS/events/EventBus';
import { base32Decode } from '@TenshiJS/security/Base32';
import { totp } from '@TenshiJS/security/Totp';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Consent } from '@TenshiJS/entity/Consent';
import { OAuthIdentity } from '@TenshiJS/entity/OAuthIdentity';
import { AuthTicket } from '@TenshiJS/entity/AuthTicket';
import { TwoFactorRecoveryCode } from '@TenshiJS/entity/TwoFactorRecoveryCode';
import { Document } from '@TenshiJS/entity/Document';
import { UserNotification } from '@TenshiJS/entity/UserNotification';
import { UnitDynamicCentral } from '@TenshiJS/entity/UnitDynamicCentral';
import { createApp } from '@TenshiJS/app/App';
import { renderEmail } from '@TenshiJS/services/EmailServices/EmailCatalog';
import { WELCOME_NOTIFICATION_CODE } from '@TenshiJS/builtin/notification/subscribers/WelcomeNotificationSubscriber';
import { describeWithDb, newRunId } from '../support/testEnv';
import { useAnalystRole } from '../support/rbac';

const ROOT = path.resolve(__dirname, '../..');
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const config = ConfigManager.getInstance().getConfig();
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const STORAGE = path.join(ROOT, '.tmp-test', `storage-privacy-${run}`);
const emailOf = (who: string) => `${run}-${who}@example.com`;

describeWithDb('e2e: audit trail, events between modules, consents, data export and account deletion', () => {
    // Every module of the privacy export, also the social login (its identities are erased with the account). Before the first
    // connection, which useAnalystRole opens: the entities of a module that is off and not installed are not loaded
    beforeAll(() => { config.MODULES.oauth = true; });
    useAnalystRole();
    let app: Express;
    let adminToken = '';
    const api = () => request(app);
    const bearer = (token: string) => ({ authorization: `Bearer ${token}`, 'x-api-key': apiKey });
    const sentEmails: any[] = [];

    beforeAll(async () => {
        config.FILE_STORAGE.PROVIDER = 'local';
        config.FILE_STORAGE.LOCAL.PATH = STORAGE;
        setFileStorage(null);
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async (options: any) => { sentEmails.push(options); return true; });
        app = await createApp();
        adminToken = (await api().post('/auth/login').set('x-api-key', apiKey)
            .send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD })).body.data.access_token;
    });

    afterAll(async () => {
        await eventBus.drain();
        const ds = await Database.getInstance();
        const ids = (await ds.getRepository(User).find({ where: { email: Like(`${run}-%`) }, select: ['id'] })).map(u => String(u.id));
        if (ids.length > 0) {
            await ds.query('DELETE FROM user_notifications WHERE user_receive IN (?)', [ids]);
            for (const repository of [Consent, OAuthIdentity, AuthTicket, TwoFactorRecoveryCode]) {
                await ds.getRepository(repository as any).delete({ user_id: In(ids) });
            }
            await ds.getRepository(Document).delete({ user_id: In(ids) });
        }
        config.NOTIFICATIONS.WELCOME_ENABLED = false;
        await ds.getRepository(UnitDynamicCentral).delete({ code: Like(`${run}-%`) });
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: Like('deleted-%@deleted.invalid'), created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        // The sessions of the logins of the run
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        // The tokens the run revoked (a deleted account closes its tokens under its anonymous id; the table has no created_date, its column is revoked_at)
        await ds.query('DELETE FROM tenshi_revoked_tokens WHERE revoked_at >= ?', [startedAt]);
        await Database.closeConnection();
        fs.rmSync(STORAGE, { recursive: true, force: true });
        setFileStorage(null);
        jest.restoreAllMocks();
    });

    async function createUser(who: string, extra: Partial<User> = {}): Promise<User> {
        return (await Database.getInstance()).getRepository(User).save(Object.assign(new User(), {
            email: emailOf(who), first_name: 'Ana', last_name: 'Ejemplo', password: await hashPassword(PASSWORD),
            role_code: 'CUSTOMER', account_status: 'active', is_active_from_email: true, ...extra,
        }));
    }
    const loginToken = async (who: string) =>
        (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
    const auditRows = async (where: Record<string, unknown>) => (await Database.getInstance()).getRepository(AuditLog).find({ where, order: { id: 'ASC' } });

    //*************************************** */
    //   Audit
    //*************************************** */
    it('GenericService publishes entity.created/updated/deleted; the audit keeps who, what, from where and the request id', async () => {
        const created = await api().post('/udc/add').set(bearer(adminToken)).set('X-Request-Id', `${run}-request-1`)
            .send({ code: `${run}-u1`, name: 'unit', value1: 'v' });
        expect(created.status).toBe(200);
        expect(created.headers['x-request-id']).toBe(`${run}-request-1`);
        const id = String(created.body.data.id);
        await api().put('/udc/edit').query({ id }).set(bearer(adminToken)).send({ name: 'unit 2' });
        await api().delete('/udc/delete').query({ id }).set(bearer(adminToken));

        const rows = await auditRows({ entity: 'UnitDynamicCentral', entity_id: id });
        expect(rows.map(row => row.action)).toEqual(['entity.created', 'entity.updated', 'entity.deleted']);
        const adminId = String((jsonwebtoken.decode(adminToken) as any).id);
        expect(rows[0]).toEqual(expect.objectContaining({ actor_id: adminId, actor_role: config.SERVER.SUPER_ADMIN_ROLE, request_id: `${run}-request-1` }));
        expect(rows[0].ip_address).toBeTruthy();
        expect(JSON.parse(String(rows[1].changes)).name).toEqual({ from: 'unit', to: 'unit 2' });
        expect(JSON.parse(String(rows[2].changes))).toEqual({ logical: true });
        // A request without X-Request-Id gets one
        expect((await api().get('/health')).headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('the sensitive fields never reach the audit, and the old token of a user whose role changed stops working', async () => {
        const user = await createUser('rolechange');
        const oldToken = await loginToken('rolechange');
        await new Promise(resolve => setTimeout(resolve, 1100));
        const edited = await api().put('/user/edit').query({ id: String(user.id) }).set(bearer(adminToken))
            .send({ role_code: 'd4218228-306b-4aba-a282-6702242c2107', password: 'Other#Pass2' });
        expect(edited.status).toBe(200);
        // The JWT carries the role: a token signed before the change is refused (closed in the same transaction)
        expect((await api().get('/document/get_all').set(bearer(oldToken))).status).toBe(401);

        const rows = await auditRows({ entity_id: String(user.id) });
        const updated = rows.find(row => row.action === 'entity.updated');
        const changes = JSON.parse(String(updated?.changes));
        expect(changes.password).toBe('***');
        expect(changes.role_code).toEqual({ from: 'CUSTOMER', to: 'd4218228-306b-4aba-a282-6702242c2107' });
        expect(rows.map(row => row.action)).toEqual(expect.arrayContaining(['user.role_changed', 'user.password_changed']));
        expect(JSON.stringify(rows)).not.toMatch(/\$2[aby]\$/);

        const unknownRole = await api().put('/user/edit').query({ id: String(user.id) }).set(bearer(adminToken)).send({ role_code: 'NOPE' });
        expect(unknownRole.status).toBe(400);
        expect(unknownRole.body.info).toMatch(/GET \/roles/);
    });

    it('a failed login is audited with its reason (without any password)', async () => {
        await createUser('failed');
        await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf('failed'), password: 'Wrong#Pass9' });
        const user = await (await Database.getInstance()).getRepository(User).findOne({ where: { email: emailOf('failed') } });
        const failed = (await auditRows({ entity_id: String(user!.id), action: 'user.login_failed' }))[0];
        expect(JSON.parse(String(failed.changes))).toEqual({ reason: 'wrong_password' });
        expect(String(failed.changes)).not.toContain('Wrong#Pass9');
    });

    it('GET /audit: only the admin, with filters and pages; an invalid date is a 400', async () => {
        const list = await api().get('/audit').query({ action: 'entity.created', entity: 'UnitDynamicCentral', size: 1, page: 1 }).set(bearer(adminToken));
        expect(list.status).toBe(200);
        expect(list.body.data).toHaveLength(1);
        expect(list.body.pagination).toEqual(expect.objectContaining({ page: 1, size: 1 }));
        expect(list.body.data[0]).toEqual(expect.objectContaining({ action: 'entity.created', changes: expect.any(Object) }));

        const byRequest = await api().get('/audit').query({ request_id: `${run}-request-1`, from: '2020-01-01', to: '2999-01-01' }).set(bearer(adminToken));
        expect(byRequest.body.data.length).toBeGreaterThanOrEqual(1);
        const fromOnly = await api().get('/audit').query({ from: new Date(Date.now() + 3600_000).toISOString() }).set(bearer(adminToken));
        expect(fromOnly.body.data).toEqual([]);
        expect((await api().get('/audit').query({ to: '2000-01-01' }).set(bearer(adminToken))).body.data).toEqual([]);

        const customer = await createUser('auditor');
        expect(customer).toBeTruthy();
        expect((await api().get('/audit').set(bearer(await loginToken('auditor')))).status).toBe(403);
        const invalid = await api().get('/audit').query({ from: 'yesterday' }).set(bearer(adminToken));
        expect(invalid.status).toBe(400);
        expect(invalid.body.info).toMatch(/ISO 8601/);
    });

    //*************************************** */
    //   Events between endpoints
    //*************************************** */
    it('user.registered: the notification module sends the welcome notification by itself (async subscriber)', async () => {
        // The migration seeds WELCOME (is_system); the suites turn the welcome off, this one turns it on
        config.NOTIFICATIONS.WELCOME_ENABLED = true;
        const hasWelcome = (await api().get('/notification/get_by_code').query({ code: WELCOME_NOTIFICATION_CODE }).set(bearer(adminToken))).status === 200;
        if (!hasWelcome) {
            const created = await api().post('/notification/add').set(bearer(adminToken))
                .send({ code: WELCOME_NOTIFICATION_CODE, subject: 'Welcome', email_message: 'Hello from the sample' });
            expect(created.status).toBe(200);
        }

        const registered = await api().post('/auth/register').set('x-api-key', apiKey)
            .send({ first_name: 'Ana', last_name: 'Ejemplo', email: emailOf('welcome'), password: PASSWORD, role_code: 'CUSTOMER',
                    consents: [{ type: 'terms', version: '2026-01' }, { type: 'privacy', version: '2026-01' }] });
        expect(registered.status).toBe(200);
        await eventBus.drain();

        const ds = await Database.getInstance();
        const user = await ds.getRepository(User).findOne({ where: { email: emailOf('welcome') } });
        const notifications = await ds.getRepository(UserNotification).find({ where: { user_receive: { id: String(user!.id) } } as any, relations: { notification: true } });
        expect(notifications).toHaveLength(1);
        expect(notifications[0].notification.code).toBe(WELCOME_NOTIFICATION_CODE);
        // The consents of the registration were saved with the account (one transaction)
        expect((await ds.getRepository(Consent).find({ where: { user_id: String(user!.id) } })).map(c => c.type).sort()).toEqual(['privacy', 'terms']);
    });

    it('a registration with an unknown consent type is refused and creates nothing', async () => {
        const res = await api().post('/auth/register').set('x-api-key', apiKey)
            .send({ first_name: 'Ana', last_name: 'Ejemplo', email: emailOf('badconsent'), password: PASSWORD, role_code: 'CUSTOMER',
                    consents: [{ type: 'sell-my-data', version: '1' }] });
        expect(res.status).toBe(400);
        expect(res.body.info).toMatch(/PRIVACY\.CONSENT_TYPES/);
        expect(await (await Database.getInstance()).getRepository(User).count({ where: { email: emailOf('badconsent') } })).toBe(0);
    });

    //*************************************** */
    //   Consents
    //*************************************** */
    it('consents: grant, list (history), revoke; unknown types and missing fields are 400', async () => {
        await createUser('consents');
        const token = await loginToken('consents');
        expect((await api().post('/privacy/consents').set(bearer(token)).send({ type: 'marketing', version: 'v1' })).status).toBe(200);
        expect((await api().post('/privacy/consents').set(bearer(token)).send({ type: 'marketing', version: 'v1' })).status).toBe(200);
        expect((await api().post('/privacy/consents').set(bearer(token)).send({ type: 'other', version: 'v1' })).status).toBe(400);
        expect((await api().post('/privacy/consents').set(bearer(token)).send({ type: 'terms' })).status).toBe(400);

        const revoked = await api().delete('/privacy/consents/marketing').set(bearer(token));
        expect(revoked.body.data).toEqual({ type: 'marketing', revoked: 1 });
        expect((await api().delete('/privacy/consents/unknown').set(bearer(token))).status).toBe(400);

        const list = await api().get('/privacy/consents').set(bearer(token));
        expect(list.body.data).toEqual([expect.objectContaining({ type: 'marketing', version: 'v1', active: false })]);
        expect((await api().get('/privacy/consents').set('x-api-key', apiKey)).status).toBe(401);
    });

    //*************************************** */
    //   Export and deletion
    //*************************************** */
    it('export: every module adds its section; never the password hash, the tokens or the 2FA secret', async () => {
        const user = await createUser('export');
        const token = await loginToken('export');
        await api().post('/privacy/consents').set(bearer(token)).send({ type: 'terms', version: '1' });
        const upload = await api().post('/document/add').set(bearer(token))
            .field('fields', JSON.stringify({ name: `${run} contract`, type: 'DOC', table: 'USER', is_public: 0 }))
            .attach('file', Buffer.from('personal file'), 'contract.txt');
        expect(upload.status).toBe(200);

        const res = await api().get('/privacy/export').set(bearer(token));
        expect(res.status).toBe(200);
        expect(res.headers['content-disposition']).toMatch(/attachment; filename="personal-data-/);
        const data = res.body.data;
        expect(data.user_id).toBe(String(user.id));
        expect(Object.keys(data.sections)).toEqual(expect.arrayContaining(['profile', 'login_methods', 'notifications', 'documents', 'ai', 'consents', 'login_history']));
        expect(data.sections.profile.email).toBe(emailOf('export'));
        expect(data.sections.documents[0]).toEqual(expect.objectContaining({ title: `${run} contract`, download: expect.stringContaining('/document/file?id=') }));
        expect(data.sections.consents).toEqual([expect.objectContaining({ type: 'terms', version: '1' })]);
        // The sessions are exported too ("method": "password" is how it logged in, never a credential)
        expect(data.sections.sessions).toEqual([expect.objectContaining({ method: 'password', ip_address: expect.any(String) })]);
        expect(JSON.stringify(data)).not.toMatch(/\$2[aby]\$|"password"\s*:|two_factor_secret|forgot_password_token/);
    });

    it('delete account: reauthentication, then the data is erased in one transaction, files removed, sessions closed; logs and audit kept anonymized', async () => {
        const ds = await Database.getInstance();
        const user = await ds.getRepository(User).findOne({ where: { email: emailOf('export') } });
        const userId = String(user!.id);
        const token = await loginToken('export');
        const documents = await ds.getRepository(Document).find({ where: { user_id: userId } });
        const storedFile = path.join(STORAGE, documents[0].file_name);
        expect(fs.existsSync(storedFile)).toBe(true);
        expect((await ds.getRepository(Log).count({ where: { user_id: userId } }))).toBeGreaterThan(0);

        expect((await api().delete('/privacy/account').set(bearer(token)).send({})).status).toBe(401);
        const wrong = await api().delete('/privacy/account').set(bearer(token)).send({ password: 'Wrong#Pass9' });
        expect(wrong.status).toBe(401);
        expect(wrong.body.info).toMatch(/Confirm it is you/);

        const deleted = await api().delete('/privacy/account').set(bearer(token)).send({ password: PASSWORD });
        expect(deleted.status).toBe(200);
        // The last email goes to the address the account had (it is gone from the database now)
        const goodbye = sentEmails.filter(mail => mail.toMail === emailOf('export') && mail.subject === renderEmail('accountDeletedEmail', null, {}).subject);
        expect(goodbye).toHaveLength(1);

        const row = await ds.getRepository(User).findOne({ where: { id: userId } });
        expect(row).toEqual(expect.objectContaining({ first_name: 'Deleted', last_name: 'User', account_status: 'closed', phone_number: null }));
        expect(row?.email).toMatch(/^deleted-[\w-]+@deleted\.invalid$/);
        expect(Boolean(row?.is_deleted)).toBe(true);
        expect(await ds.getRepository(Document).count({ where: { user_id: userId } })).toBe(0);
        expect(fs.existsSync(storedFile)).toBe(false);
        expect(await ds.getRepository(Consent).count({ where: { user_id: userId } })).toBe(0);
        // Logs and audit: kept, without the user id or the IP
        expect(await ds.getRepository(Log).count({ where: { user_id: userId } })).toBe(0);
        expect(await ds.getRepository(AuditLog).count({ where: { actor_id: userId } })).toBe(0);
        expect(await ds.getRepository(AuditLog).count({ where: { entity_id: userId } })).toBe(0);
        const [{ mentions }] = await ds.query('SELECT COUNT(*) AS mentions FROM audit_logs WHERE changes LIKE ?', [`%${userId}%`]);
        expect(Number(mentions)).toBe(0);
        const anonymous = String(row?.email).split('@')[0];
        expect(await ds.getRepository(Log).count({ where: { user_id: anonymous } })).toBeGreaterThan(0);
        expect((await auditRows({ action: 'privacy.account_deleted', entity_id: anonymous }))).toHaveLength(1);

        // The token of the request, and any other session, stop working; the login too
        expect((await api().get('/privacy/consents').set(bearer(token))).status).toBe(401);
        expect((await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf('export'), password: PASSWORD })).status).toBe(401);
    });

    it('delete account with 2FA on asks for a code; a social-only account needs a recent login', async () => {
        await createUser('twofa-delete');
        const token = await loginToken('twofa-delete');
        const setup = await api().post('/auth/2fa/setup').set(bearer(token));
        const secret = base32Decode(setup.body.data.secret);
        await api().post('/auth/2fa/confirm').set(bearer(token)).send({ code: totp(secret) });
        // The password is not enough when 2FA is on
        expect((await api().delete('/privacy/account').set(bearer(token)).send({ password: PASSWORD })).status).toBe(401);
        expect((await api().delete('/privacy/account').set(bearer(token)).send({ code: totp(secret, Date.now() / 1000 + 30) })).status).toBe(200);

        const social = await createUser('social-delete', { has_password: false });
        const sign = (secondsAgo: number) => jsonwebtoken.sign(
            { id: String(social.id), email: social.email, role: 'CUSTOMER', iat: Math.floor(Date.now() / 1000) - secondsAgo },
            config.JWT.MAIN_TOKEN.SECRET_KEY, { algorithm: 'HS256', expiresIn: '2h' });
        expect((await api().delete('/privacy/account').set(bearer(sign(3600))).send({})).status).toBe(401);
        expect((await api().delete('/privacy/account').set(bearer(sign(5))).send({})).status).toBe(200);
    });
});
