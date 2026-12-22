import request from 'supertest';
import { Express } from 'express';
import { Like, MoreThanOrEqual } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { IEmailOptions } from '@TenshiJS/services/EmailServices/Interfaces/IEmailOptions';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    Phase 4, steps 6 and 7, in a SaaS without companies: the Email screen of the super admin (whether email works, a test email to
    their own address, the preview of an announcement that leaves out who unsubscribed), the search of the logs (dates, level,
    text, person) and the feature flags described. A client reads none of it. It only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const FLAG = `${run}_flag`;

describeWithDb('e2e phase 4: email, logs and feature flags of the platform', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const sentNow: IEmailOptions[] = [];

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        jest.spyOn(EmailService.prototype, 'sendNow').mockImplementation(async (options: IEmailOptions) => { sentNow.push(options); return true; });
        config.FEATURE_FLAGS[FLAG] = { ENABLED: true, ROLES: [], USERS: ['someone'], PERCENTAGE: 20, DESCRIPTION: 'The new reports' };
        app = await createApp();
        const ds = await Database.getInstance();
        for (const [who, language, status] of [['client', 'en', 'ok'], ['reader', 'es', 'ok'], ['quiet', 'en', 'unsubscribed']]) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true, language, email_status: status,
            }));
            ids[who] = String(user.id);
        }
        const login = async (email: string, password: string) =>
            (await api().post('/auth/login').set('x-api-key', apiKey).send({ email, password })).body.data.access_token;
        tokens.admin = await login(config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD);
        tokens.client = await login(emailOf('client'), PASSWORD);
        // Three lines of the log about the client: an error, a refusal and a success
        const logs = ds.getRepository(Log);
        await logs.save([
            Object.assign(new Log(), { method: 'charge', class: 'Billing', message: `${run} the charge failed`, type: 'ERROR', https: 500, user_id: ids.client }),
            Object.assign(new Log(), { method: 'login', message: `${run} incorrect password`, type: 'UNAUTHORIZED', https: 401, user_id: ids.client }),
            Object.assign(new Log(), { method: 'login', message: `${run} signed in`, type: 'SUCCESS', https: 200, user_id: ids.reader }),
        ]);
    });

    afterAll(async () => {
        delete config.FEATURE_FLAGS[FLAG];
        const ds = await Database.getInstance();
        await ds.getRepository(Log).delete({ message: Like(`${run}%`) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ? AND user_id IN (?)', [startedAt, Object.values(ids)]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        resetRateLimitForTests();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    const texts = { en: { subject: 'What is new', body: 'Reports by week.' }, es: { subject: 'Novedades', body: 'Reportes por semana.' } };

    it('a client reads none of the screens of the platform', async () => {
        for (const [method, path] of [['get', '/email/settings'], ['post', '/email/test'], ['get', '/email/announcements'], ['get', '/email/announcements/audiences'],
            ['post', '/email/announcements/preview'], ['post', '/email/announcements/send'], ['get', '/logs'], ['get', '/features/flags']] as const) {
            const res = await (api() as any)[method](path).set(as('client')).send({ audience: { kind: 'everyone' }, texts });
            expect({ path, status: res.status }).toEqual({ path, status: 403 });
        }
        expect(sentNow).toEqual([]);
    });

    it('the super admin sees whether email works, in words and numbers, never a secret', async () => {
        const res = await api().get('/email/settings').set(as('admin'));
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual(expect.objectContaining({
            provider: expect.any(String), state: expect.stringMatching(/^(connected|not_configured|log|outbox)$/), queue: expect.any(Boolean),
            since_start: expect.objectContaining({ sent: expect.any(Number) }),
        }));
        expect(res.body.data.people.unsubscribed).toBeGreaterThanOrEqual(1);
        const text = JSON.stringify(res.body.data);
        for (const secret of [config.EMAIL.AUTH_PASSWORD, config.EMAIL.RESEND_API_KEY, config.EMAIL.BREVO_API_KEY].filter(Boolean)) {
            expect(text).not.toContain(secret);
        }
    });

    it('the test email goes to the address of who asks, now', async () => {
        const res = await api().post('/email/test').set(as('admin'));
        expect(res.status).toBe(200);
        expect(res.body.data).toMatchObject({ sent: true, to: config.SUPER_ADMIN.USER_EMAIL });
        expect(sentNow.map(options => options.toMail)).toEqual([config.SUPER_ADMIN.USER_EMAIL]);
        expect(sentNow[0].category).toBe('transactional');
    });

    it('the preview counts who gets an announcement, leaves out who unsubscribed and shows each language', async () => {
        const res = await api().post('/email/announcements/preview').set(as('admin')).send({ audience: { kind: 'everyone' }, texts });
        expect(res.status).toBe(200);
        const data = res.body.data;
        expect(data.recipients).toBeGreaterThanOrEqual(2);
        expect(data.unsubscribed).toBeGreaterThanOrEqual(1);
        expect(data.recipients + data.unsubscribed + data.without_consent).toBe(data.matching);
        expect(data.by_language.reduce((sum: number, item: any) => sum + item.people, 0)).toBe(data.recipients);
        expect(data.previews.map((preview: any) => [preview.language, preview.subject])).toEqual([['en', 'What is new'], ['es', 'Novedades']]);
        expect(data.previews[1].text).toContain('Reportes por semana.');
        // Nothing was sent
        expect(sentNow).toHaveLength(1);
    });

    it('with EMAIL.ANNOUNCEMENT_CONSENT only who gave that consent counts', async () => {
        config.EMAIL.ANNOUNCEMENT_CONSENT = 'marketing';
        try {
            const ds = await Database.getInstance();
            await ds.query('INSERT INTO consents (user_id, type, version) VALUES (?, ?, ?)', [ids.reader, 'marketing', '1']);
            const res = await api().post('/email/announcements/preview').set(as('admin')).send({ audience: { kind: 'everyone' }, texts });
            expect(res.status).toBe(200);
            expect(res.body.data.recipients).toBeGreaterThanOrEqual(1);
            expect(res.body.data.without_consent).toBeGreaterThanOrEqual(1);
            expect(res.body.data.recipients + res.body.data.unsubscribed + res.body.data.without_consent).toBe(res.body.data.matching);
        } finally {
            config.EMAIL.ANNOUNCEMENT_CONSENT = '';
            await (await Database.getInstance()).query('DELETE FROM consents WHERE user_id IN (?)', [Object.values(ids)]);
        }
    });

    it('refuses an announcement without texts, in a language that is off, or to companies in a SaaS without them', async () => {
        const answer = (body: object) => api().post('/email/announcements/preview').set(as('admin')).send(body);
        expect((await answer({ audience: { kind: 'everyone' }, texts: {} })).body.data).toEqual({ reason: 'invalid_texts' });
        expect((await answer({ audience: { kind: 'everyone' }, texts: { xx: { subject: 'a', body: 'b' } } })).status).toBe(400);
        const companies = await answer({ audience: { kind: 'companies', ids: ['x'] }, texts });
        expect(companies.status).toBe(400);
        expect(companies.body.data).toEqual({ reason: 'invalid_audience' });
        const audiences = await api().get('/email/announcements/audiences').set(as('admin'));
        expect(audiences.status).toBe(200);
        expect(audiences.body.data.kinds).toContain('everyone');
        expect(audiences.body.data.kinds).not.toContain('companies');
    });

    it('searches the logs by text, level, person and dates, the person in words and the details apart', async () => {
        const search = async (query: Record<string, string>) => {
            const res = await api().get('/logs').query({ q: run, ...query }).set(as('admin'));
            expect(res.status).toBe(200);
            return res.body;
        };
        const all = await search({});
        expect(all.data.map((row: any) => row.message)).toEqual([`${run} signed in`, `${run} incorrect password`, `${run} the charge failed`]);
        expect(all.pagination).toMatchObject({ total: 3 });
        expect(all.data[2]).toMatchObject({
            level: 'error',
            person: { id: ids.client, name: 'Ana Ejemplo client', email: emailOf('client') },
            details: expect.objectContaining({ method: 'charge', class: 'Billing', status: 500, type: 'ERROR' }),
        });
        expect((await search({ level: 'warning' })).data.map((row: any) => row.message)).toEqual([`${run} incorrect password`]);
        expect((await search({ level: 'info' })).data.map((row: any) => row.message)).toEqual([`${run} signed in`]);
        expect((await search({ person: emailOf('reader') })).data.map((row: any) => row.message)).toEqual([`${run} signed in`]);
        expect((await search({ person: ids.client })).data).toHaveLength(2);
        // A screen that says "signed in" in other words sends how that message begins
        expect((await search({ q: 'entró a su cuenta', starts: `${run} signed\n${run} incorrect` })).data.map((row: any) => row.message))
            .toEqual([`${run} signed in`, `${run} incorrect password`]);
        // By name too, and the automatic tasks that ended well only when they are asked for
        expect((await search({ person: 'Ana Ejemplo client' })).data).toHaveLength(2);
        const task = (message: string, type: string, https: number) => Object.assign(new Log(), { method: 'runJob', class: 'JobScheduler', message: `${run} ${message}`, type, https });
        await (await Database.getInstance()).getRepository(Log).save([task('Job done', 'JOB', 200), task('Job failed', 'ERROR', 500)]);
        expect((await search({ q: `${run} Job` })).data.map((row: any) => row.message)).toEqual([`${run} Job failed`]);
        expect((await search({ q: `${run} Job`, routine: 'true' })).data).toHaveLength(2);
        const day = 24 * 3600 * 1000;
        expect((await search({ from: new Date(Date.now() - day).toISOString(), to: new Date(Date.now() + day).toISOString() })).data).toHaveLength(4);
        expect((await search({ to: '2000-01-01' })).data).toHaveLength(0);
        const wrong = await api().get('/logs').query({ level: 'debug' }).set(as('admin'));
        expect(wrong.status).toBe(400);
        expect(wrong.body.data).toEqual({ reason: 'invalid_level' });
    });

    it('describes each feature flag in words, without the ids of the people', async () => {
        const res = await api().get('/features/flags').set(as('admin'));
        expect(res.status).toBe(200);
        const flag = res.body.data.flags.find((item: any) => item.name === FLAG);
        expect(flag).toEqual({ name: FLAG, label: null, description: 'The new reports', reach: 'some', roles: [], people: 1, percentage: 20, plans: [] });
        expect(JSON.stringify(res.body.data)).not.toContain('someone');
    });
});
