import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { Express } from 'express';
import { Like, MoreThanOrEqual } from 'typeorm';

import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { setFileStorage } from '@TenshiJS/services/FileStorage/FileStorageFactory';
import { resetRateLimitForTests, RATE_LIMIT_TABLE } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { clearTokenCacheForTests } from '@TenshiJS/utils/nodeCacheUtils';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { Document } from '@TenshiJS/entity/Document';
import { UnitDynamicCentral } from '@TenshiJS/entity/UnitDynamicCentral';
import { createApp, Shutdown } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { requiredConsents } from '../support/consents';

const ROOT = path.resolve(__dirname, '../..');
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const config = ConfigManager.getInstance().getConfig();
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const STORAGE = path.join(ROOT, '.tmp-test', `storage-e2e-${run}`);

const sentEmails: Array<{ toMail: string; subject: string; message: string }> = [];
const emailOf = (who: string) => `${run}-${who}@example.com`;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Deterministic vectors of VECTOR.DIMENSIONS numbers around one axis. */
function vectorNear(axis: number, noise: number): number[] {
    return Array.from({ length: config.VECTOR.DIMENSIONS }, (_, i) => (i === axis ? 1 : 0) + ((i * 7 + axis * 3) % 11) * noise);
}

describeWithDb('e2e: readiness, cluster-safe sessions, lockout, uniform register, pagination, files, vectors', () => {
    let app: Express;
    const tokens: Record<string, { access: string; refresh: string }> = {};
    const api = () => request(app);
    const auth = (who: string) => ({ authorization: `Bearer ${tokens[who].access}`, 'x-api-key': apiKey });

    beforeAll(async () => {
        // Optional features of this suite: the local storage in a folder of the run, the vector sample
        config.FILE_STORAGE.PROVIDER = 'local';
        config.FILE_STORAGE.LOCAL.PATH = STORAGE;
        setFileStorage(null);
        config.MODULES.vector = true; config.MODULES.semantic = true;

        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async (options: any) => {
            sentEmails.push(options);
            return true;
        });
        app = await createApp();
    });

    afterAll(async () => {
        const ds = await Database.getInstance().catch(() => null);
        if (ds && ds.isInitialized) {
            await ds.getRepository(Document).delete({ user_id: Like('%') , title: Like(`${run}%`) });
            await ds.getRepository(UnitDynamicCentral).delete({ code: Like(`${run}-%`) });
            await ds.query('DELETE FROM semantic_notes WHERE title LIKE ?', [`${run}%`]);
            await ds.query('DELETE FROM tenshi_revoked_tokens WHERE user_id IN (SELECT id FROM users WHERE email LIKE ?)', [`${run}-%`]);
            await ds.query(`DELETE FROM \`${RATE_LIMIT_TABLE}\` WHERE \`key\` LIKE ?`, ['tenshi:%']);
            await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
            await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
            await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
            // The sessions of the logins of the run
            await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
            // The audit rows and the login tickets of the run (logins, CRUD, social login states)
            await ds.query('DELETE FROM audit_logs WHERE created_date >= ?', [startedAt]);
            await ds.query('DELETE FROM auth_tickets WHERE created_date >= ?', [startedAt]);
        }
        await Database.closeConnection();
        fs.rmSync(STORAGE, { recursive: true, force: true });
        setFileStorage(null);
        jest.restoreAllMocks();
    });

    // The emails lead to the front end (EMAIL.LINKS): the page of /confirm/{token} calls GET /confirmation_register/:token
    const FRONT_PATH: Record<string, string> = { confirmation_register: 'confirm', verify_forgot_password: 'reset-password' };
    function linkToken(kind: string, toMail: string): string {
        const email = [...sentEmails].reverse().find(e => e.toMail === toMail && e.message.includes(`/${FRONT_PATH[kind] ?? kind}/`));
        const match = email?.message.match(new RegExp(`/${FRONT_PATH[kind] ?? kind}/([A-Za-z0-9._-]+)`));
        if (!match) throw new Error(`no ${kind} link was sent to ${toMail}`);
        return match[1];
    }

    async function register(who: string, password: string = PASSWORD) {
        return api().post('/auth/register').set('x-api-key', apiKey).send({
            first_name: 'E2E', last_name: who, email: emailOf(who), password, role_code: 'CUSTOMER', consents: requiredConsents()
        });
    }

    async function login(email: string, password: string = PASSWORD) {
        return api().post('/auth/login').set('x-api-key', apiKey).send({ email, password });
    }

    async function registerAndLogin(who: string) {
        expect((await register(who)).status).toBe(200);
        expect((await api().get(`/confirmation_register/${linkToken('confirmation_register', emailOf(who))}`)).status).toBe(200);
        const res = await login(emailOf(who));
        expect(res.status).toBe(200);
        tokens[who] = { access: res.body.data.access_token, refresh: res.body.data.refresh_token };
    }

    //*************************************** */
    //   Health and readiness
    //*************************************** */
    it('GET /health (liveness, no database) and GET /ready (database ping) need no JWT nor API key', async () => {
        expect((await api().get('/health')).body).toEqual({ status: 'ok' });
        const ready = await api().get('/ready');
        expect(ready.status).toBe(200);
        expect(ready.body).toEqual({ status: 'ready', checks: { database: 'up' } });
    });

    //*************************************** */
    //   Registration does not reveal accounts
    //*************************************** */
    it('answers the same to a new email and to one that already has an account (the owner gets a notice)', async () => {
        await registerAndLogin('ana');
        const first = sentEmails.length;

        const again = await register('ana', 'Other#Pass2');
        const fresh = await register('newcomer');
        expect(again.status).toBe(200);
        expect(fresh.status).toBe(200);
        expect(again.body.info).toBe(fresh.body.info);
        expect(Object.keys(again.body.data)).toEqual(['email']);
        expect(Object.keys(fresh.body.data)).toEqual(['email']);
        expect(again.body.data.email).toBe(emailOf('ana'));

        const notice = sentEmails.slice(first).find(e => e.toMail === emailOf('ana'));
        expect(notice?.message).toContain('You already have an account');
        expect(notice?.message).not.toContain('/confirm/');
        // The existing account did not change: the old password still works
        expect((await login(emailOf('ana'))).status).toBe(200);
    });

    //*************************************** */
    //   Lockout with automatic unlock
    //*************************************** */
    it('locks the account after FAIL_LOGIN_MAX_NUMBER wrong passwords and unlocks it by itself later', async () => {
        await registerAndLogin('lock');
        for (let i = 0; i < config.SERVER.FAIL_LOGIN_MAX_NUMBER; i++) {
            expect((await login(emailOf('lock'), 'Wrong#Pass9')).status).toBe(401);
        }
        const locked = await login(emailOf('lock'));
        expect(locked.status).toBe(401);
        expect(locked.body.info).toMatch(/locked/);
        expect(Number(locked.headers['retry-after'])).toBeGreaterThan(0);

        const ds = await Database.getInstance();
        const row = await ds.getRepository(User).findOne({ where: { email: emailOf('lock') } });
        expect(row?.locked_until).toBeTruthy();

        // The lock time passed (SERVER.FAIL_LOGIN_LOCK_MINUTES): the right password works again
        await ds.getRepository(User).update({ email: emailOf('lock') }, { locked_until: new Date(Date.now() - 1000) });
        expect((await login(emailOf('lock'))).status).toBe(200);
        const unlocked = await ds.getRepository(User).findOne({ where: { email: emailOf('lock') } });
        expect(unlocked?.fail_login_number).toBe(0);
        expect(unlocked?.locked_until).toBeNull();
    });

    //*************************************** */
    //   Close every session (shared by every process)
    //*************************************** */
    it('POST /auth/logout_all closes every session of the account, also for the other processes', async () => {
        await registerAndLogin('multi');
        const phone = tokens.multi;
        await sleep(1100);
        const laptopLogin = await login(emailOf('multi'));
        const laptop = { access: laptopLogin.body.data.access_token, refresh: laptopLogin.body.data.refresh_token };
        expect(laptop.access).not.toBe(phone.access);
        await sleep(1100);

        expect((await api().get('/document/get_all').set({ authorization: `Bearer ${phone.access}`, 'x-api-key': apiKey })).status).toBe(200);
        const closed = await api().post('/auth/logout_all').set({ authorization: `Bearer ${laptop.access}`, 'x-api-key': apiKey });
        expect(closed.status).toBe(200);

        // Another process has its own (empty) cache: the database says it
        clearTokenCacheForTests();
        for (const access of [phone.access, laptop.access]) {
            expect((await api().post('/auth/logout').set({ authorization: `Bearer ${access}`, 'x-api-key': apiKey })).status).toBe(401);
        }
        for (const refresh of [phone.refresh, laptop.refresh]) {
            expect((await api().post('/auth/refresh_token').set('x-api-key', apiKey).send({ refresh_token: refresh })).status).toBe(401);
        }
        // A new login works
        await sleep(1100);
        expect((await login(emailOf('multi'))).status).toBe(200);
    });

    it('a logout is seen by the other processes too (tenshi_revoked_tokens)', async () => {
        await registerAndLogin('single');
        expect((await api().post('/auth/logout').set(auth('single'))).status).toBe(200);
        clearTokenCacheForTests();
        expect((await api().post('/auth/logout').set(auth('single'))).status).toBe(401);
    });

    //*************************************** */
    //   Pagination
    //*************************************** */
    it('counts in the database and caps the page size (SERVER.MAX_PAGE_SIZE)', async () => {
        const admin = await login(config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD);
        expect(admin.status).toBe(200);
        tokens.admin = { access: admin.body.data.access_token, refresh: admin.body.data.refresh_token };
        for (let i = 0; i < 5; i++) {
            expect((await api().post('/udc/add').set(auth('admin')).send({ code: `${run}-p${i}`, name: `page ${i}`, value1: 'v' })).status).toBe(200);
        }
        const ds = await Database.getInstance();
        const total = await ds.getRepository(UnitDynamicCentral).count({ where: { is_deleted: false } });

        const page = await api().get('/udc/get_all').query({ page: 1, size: 2 }).set(auth('admin'));
        expect(page.status).toBe(200);
        expect(page.body.data).toHaveLength(2);
        expect(page.body.pagination).toEqual({ total, page: 1, size: 2, total_pages: Math.ceil(total / 2) });

        const huge = await api().get('/udc/get_all').query({ size: 1000000 }).set(auth('admin'));
        expect(huge.body.pagination.size).toBe(config.SERVER.MAX_PAGE_SIZE);
    });

    //*************************************** */
    //   Files: local storage, served only through an authorized route
    //*************************************** */
    it('uploads to the local storage and serves the file only to its owner (and the admin)', async () => {
        await registerAndLogin('owner');
        await registerAndLogin('other');
        const upload = await api().post('/document/add').set(auth('owner'))
            .field('fields', JSON.stringify({ name: `${run} ../../evil name`, type: 'DOC', user_id: 'someone-else' }))
            .attach('file', Buffer.from('hello file'), 'notes.txt');
        expect(upload.status).toBe(200);
        const doc = upload.body.data;
        expect(doc.url).toBe(`${config.COMPANY.BACKEND_HOST.replace(/\/+$/, '')}/document/file?id=${doc.id}`);
        // The owner is the user of the token, and the key never leaves the storage folder
        expect(doc.user_id).not.toBe('someone-else');
        expect(doc.file_name).toMatch(/^[A-Za-z0-9._-]+$/);
        expect(fs.existsSync(path.join(STORAGE, doc.file_name))).toBe(true);

        const own = await api().get('/document/file').query({ id: doc.id }).set(auth('owner'));
        expect(own.status).toBe(200);
        expect(own.headers['content-type']).toMatch(/text\/plain/);
        expect(own.headers['content-disposition']).toMatch(/^attachment; filename="[A-Za-z0-9._-]+"$/);
        expect(own.text).toBe('hello file');

        expect((await api().get('/document/file').query({ id: doc.id }).set(auth('other'))).status).not.toBe(200);
        expect((await api().get('/document/file').query({ id: doc.id }).set('x-api-key', apiKey)).status).toBe(400);
        expect((await api().get('/document/file').query({ id: doc.id }).set(auth('admin'))).text).toBe('hello file');
    });

    //*************************************** */
    //   Vectors: the optional semantic search sample
    //*************************************** */
    it('semantic search sample: stores embeddings and finds the nearest notes of the user', async () => {
        const add = (who: string, title: string, embedding: number[]) => api().post('/semantic_note/add').set(auth(who))
            .send({ title: `${run} ${title}`, content: `about ${title}`, embedding });
        const cats = vectorNear(1, 0.01);
        // Half way between cats and another axis: the second nearest
        const dogs = vectorNear(1, 0.01).map((v, i) => (i === 2 ? 1 : v));
        for (const [title, embedding] of [['cats', cats], ['dogs', dogs], ['taxes', vectorNear(50, 0.01)]] as Array<[string, number[]]>) {
            expect((await add('owner', title, embedding)).status).toBe(200);
        }
        expect((await add('other', 'cats of other', cats)).status).toBe(200);

        const search = await api().post('/semantic_note/search').set(auth('owner')).send({ vector: vectorNear(1, 0.012), limit: 2 });
        expect(search.status).toBe(200);
        expect(search.body.data.map((n: any) => n.title)).toEqual([`${run} cats`, `${run} dogs`]);
        expect(search.body.data[0].distance).toBeLessThan(search.body.data[1].distance);
        expect(JSON.stringify(search.body)).not.toContain('embedding');

        const wrong = await api().post('/semantic_note/search').set(auth('owner')).send({ vector: [1, 2, 3] });
        expect(wrong.status).toBe(400);
        expect(wrong.body.info).toMatch(/dimensions/);
        const tooMany = await api().post('/semantic_note/search').set(auth('owner')).send({ vector: vectorNear(1, 0), limit: 100000 });
        expect(tooMany.status).toBe(400);
    });

    //*************************************** */
    //   Rate limit shared through the database
    //*************************************** */
    it('SERVER.RATE_LIMIT.STORE = "database" limits with counters in tenshi_rate_limits', async () => {
        const original = { ...config.SERVER.RATE_LIMIT };
        Object.assign(config.SERVER.RATE_LIMIT, { ENABLED: true, STORE: 'database', MAX_REQUESTS: 3, WINDOW_SECONDS: 60, SKIP_PRIVATE_IPS: false });
        resetRateLimitForTests();
        try {
            const statuses: number[] = [];
            for (let i = 0; i < 4; i++) statuses.push((await api().get('/role/get_all').set(auth('admin'))).status);
            expect(statuses.slice(0, 3)).toEqual([200, 200, 200]);
            expect(statuses[3]).toBe(429);
            const ds = await Database.getInstance();
            expect(Number((await ds.query(`SELECT COUNT(*) AS n FROM \`${RATE_LIMIT_TABLE}\``))[0].n)).toBeGreaterThan(0);
        } finally {
            Object.assign(config.SERVER.RATE_LIMIT, original);
            resetRateLimitForTests();
        }
    });

    //*************************************** */
    //   Graceful shutdown
    //*************************************** */
    it('while shutting down /ready answers 503 and the pool is closed at the end', async () => {
        // Rows of the run removed now: afterAll reconnects only to clean up
        await Shutdown();
        const ready = await api().get('/ready');
        expect(ready.status).toBe(503);
        expect(ready.body.status).toBe('shutting_down');
        expect(Database.isConnected()).toBe(false);
    });
});
