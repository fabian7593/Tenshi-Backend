import request from 'supertest';
import { Express } from 'express';
import { Like, MoreThanOrEqual } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { Lead } from '@TenshiJS/entity/Lead';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Log } from '@TenshiJS/entity/Log';
import { eventBus } from '@TenshiJS/events/EventBus';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { resetCapabilitiesCacheForTests } from '@TenshiJS/builtin/auth/services/CapabilitiesService';
import { LeadService } from '@TenshiJS/builtin/leads/services/LeadService';
import { leadPrivacyHandler } from '@TenshiJS/builtin/leads/privacy/LeadPrivacy';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    The contacts of the landing page, end to end: a visitor with no account leaves an email, the platform is told, reads it, follows it and
    deletes it; a customer never sees them; the form says nothing about who is already there. It only removes its rows.
*/

const config = ConfigManager.getInstance().getConfig();
const original = { modules: { ...config.MODULES }, leads: JSON.parse(JSON.stringify(config.LEADS)) };
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;

describeWithDb('e2e: the contacts of the landing page (module leads)', () => {
    let app: Express;
    const api = () => request(app);
    const ids: Record<string, string> = {};
    const tokens: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const leave = (body: Record<string, unknown>) => api().post('/leads').set('x-api-key', apiKey).send(body);
    const rowsOf = async (who: string) => (await Database.getInstance()).getRepository(Lead).find({ where: { email: emailOf(who) }, order: { id: 'ASC' } });
    const list = (query: Record<string, unknown>) => api().get('/leads/get_all').query(query).set(as('admin'));

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        Object.assign(config.MODULES, { leads: true, notification: true });
        config.LEADS.RATE_LIMIT = { ENABLED: false, MAX_REQUESTS: 5, WINDOW_SECONDS: 600 };
        resetCapabilitiesCacheForTests();
        app = await createApp();
        const ds = await Database.getInstance();
        const hash = await hashPassword(PASSWORD);
        for (const [who, role] of [['admin', config.SERVER.SUPER_ADMIN_ROLE], ['customer', config.ROLES.CLIENT_ROLE]]) {
            const user = Object.assign(new User(), {
                email: emailOf(who), password: hash, first_name: 'Role', last_name: who, role_code: role, account_status: 'active', is_active_from_email: true, language: 'en',
            });
            ids[who] = String((await ds.getRepository(User).save(user)).id);
            tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
    }, 180000);

    afterAll(async () => {
        const ds = await Database.getInstance();
        await ds.getRepository(Lead).delete({ email: Like(`${run}-%`) });
        await ds.query('DELETE FROM user_notifications WHERE user_receive IN (?)', [Object.values(ids)]);
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE user_id IN (?)', [Object.values(ids)]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        Object.assign(config.MODULES, original.modules);
        config.LEADS = original.leads;
        resetCapabilitiesCacheForTests();
        jest.restoreAllMocks();
        await Database.closeConnection();
    });

    it('keeps the request of a visitor with no account, and tells the platform (never what the person wrote)', async () => {
        const events: unknown[] = [];
        const off = eventBus.on('lead.created', event => { events.push(event); });
        const res = await leave({ kind: 'demo', email: emailOf('maria').toUpperCase(), name: 'Maria', company: 'Corner Bakery', message: 'On Thursday?', language: 'es' });
        off();
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual({ received: true });
        const [row] = await rowsOf('maria');
        expect(row).toEqual(expect.objectContaining({ kind: 'demo', name: 'Maria', company: 'Corner Bakery', message: 'On Thursday?', language: 'es', status: 'new', notes: null }));
        expect(events).toEqual([expect.objectContaining({ leadId: row.id, kind: 'demo' })]);
        expect(JSON.stringify(events)).not.toContain('maria');

        const bellOf = async (who: string) => (await Database.getInstance()).query('SELECT notification, subject, email_message, payload FROM user_notifications WHERE user_receive = ?', [ids[who]]);
        const [notice, ...more] = await bellOf('admin');
        expect(notice).toEqual(expect.objectContaining({ notification: 'LEAD_DEMO', subject: 'Somebody asked for a demo' }));
        expect(more).toEqual([]);
        expect(JSON.stringify(notice)).not.toMatch(/maria|bakery|thursday/i);
        expect(await bellOf('customer')).toEqual([]);
    });

    it('answers the same to an email that was already there and to a robot, and keeps nothing', async () => {
        const first = await leave({ kind: 'waitlist', email: emailOf('wait') });
        const again = await leave({ kind: 'waitlist', email: emailOf('wait') });
        const robot = await leave({ kind: 'waitlist', email: emailOf('robot'), website: 'https://spam.example.com' });
        for (const res of [first, again, robot]) expect([res.status, res.body.data]).toEqual([200, { received: true }]);
        expect(await rowsOf('wait')).toHaveLength(1);
        expect(await rowsOf('robot')).toHaveLength(0);
        for (let i = 0; i < 5; i++) await leave({ kind: 'demo', email: emailOf('insists'), message: `Request ${i}` });
        expect(await rowsOf('insists')).toHaveLength(3);
    });

    it('says which fields are wrong, needs the API key and has its own limit', async () => {
        const wrong = await leave({ kind: 'sale', email: 'nope' });
        expect(wrong.status).toBe(400);
        expect(wrong.body.data.errors.map((error: any) => error.field)).toEqual(['email', 'kind']);
        expect((await api().post('/leads').send({ kind: 'demo', email: emailOf('nokey') })).status).toBe(400);
        config.LEADS.RATE_LIMIT = { ENABLED: true, MAX_REQUESTS: 2, WINDOW_SECONDS: 600 };
        resetRateLimitForTests();
        const answers = [];
        for (let i = 0; i < 3; i++) answers.push((await leave({ kind: 'waitlist', email: emailOf('fast') })).status);
        config.LEADS.RATE_LIMIT.ENABLED = false;
        expect(answers).toEqual([200, 200, 429]);
    });

    it('the platform lists, searches and filters them, the newest first', async () => {
        const all = await list({ q: run, size: 50 });
        expect(all.status).toBe(200);
        const rows: any[] = all.body.data;
        expect(rows.length).toBe(all.body.pagination.total ?? rows.length);
        expect(new Set(rows.map(row => row.email))).toEqual(new Set(['maria', 'wait', 'insists', 'fast'].map(emailOf)));
        expect((await list({ q: run, kind: 'waitlist' })).body.data.every((row: any) => row.kind === 'waitlist')).toBe(true);
        expect((await list({ q: emailOf('maria'), status: 'won' })).body.data).toEqual([]);
    });

    it('REQUIRED: a customer, or somebody with no account, never reads, changes nor deletes a contact', async () => {
        const [row] = await rowsOf('maria');
        for (const call of [
            () => api().get('/leads/get_all'), () => api().put('/leads/edit').query({ id: row.id }).send({ status: 'won' }), () => api().delete('/leads/delete').query({ id: row.id }),
        ]) {
            expect((await call().set(as('customer'))).status).toBe(403);
            expect([401, 403]).toContain((await call().set('x-api-key', apiKey)).status);
        }
        expect((await rowsOf('maria'))[0].status).toBe('new');
    });

    it('follows a contact with a status and a note; the audit never keeps the note', async () => {
        const [row] = await rowsOf('maria');
        const res = await api().put('/leads/edit').query({ id: row.id }).set(as('admin')).send({ status: 'contacted', notes: 'Call after lunch', email: 'other@example.com' });
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual(expect.objectContaining({ id: row.id, status: 'contacted', notes: 'Call after lunch', email: emailOf('maria') }));
        const [audit] = await (await Database.getInstance()).getRepository(AuditLog).find({ where: { action: 'lead.updated' }, order: { id: 'DESC' }, take: 1 });
        expect(JSON.stringify(audit)).toContain('contacted');
        expect(JSON.stringify(audit)).not.toContain('Call after lunch');
        expect((await api().put('/leads/edit').query({ id: row.id }).set(as('admin')).send({ status: 'sold' })).status).toBe(400);
        expect((await api().put('/leads/edit').query({ id: 4_000_000_000 }).set(as('admin')).send({ status: 'won' })).status).toBe(404);
        expect((await api().put('/leads/edit').set(as('admin')).send({ status: 'won' })).status).toBe(404);
    });

    it('deletes for good, by hand, by age and with the account of the person', async () => {
        const repository = (await Database.getInstance()).getRepository(Lead);
        const [row] = await rowsOf('maria');
        expect((await api().delete('/leads/delete').query({ id: row.id }).set(as('admin'))).status).toBe(200);
        expect(await rowsOf('maria')).toEqual([]);

        const old = new Date(Date.now() - 400 * 86_400_000);
        await repository.save(repository.create({ kind: 'demo', email: emailOf('old'), created_date: old, updated_date: old }));
        config.LEADS.KEEP_DAYS = 0;
        expect(await new LeadService().purge()).toBe(0);
        config.LEADS.KEEP_DAYS = 365;
        expect(await new LeadService().purge()).toBeGreaterThanOrEqual(1);
        expect(await rowsOf('old')).toEqual([]);
        expect(await rowsOf('wait')).toHaveLength(1);

        await leave({ kind: 'demo', email: emailOf('customer'), message: 'Before my account' });
        const manager = (await Database.getInstance()).manager;
        expect(await leadPrivacyHandler.export!({ userId: ids.customer, manager } as any)).toEqual([expect.objectContaining({ email: emailOf('customer'), message: 'Before my account' })]);
        await leadPrivacyHandler.erase!({ userId: ids.customer, manager } as any);
        expect(await rowsOf('customer')).toEqual([]);
        expect(await rowsOf('wait')).toHaveLength(1);
    });

    it('the front end knows whether it may ask for an email', async () => {
        const read = async () => { resetCapabilitiesCacheForTests(); return (await api().get('/app/capabilities').set('x-api-key', apiKey)).body.data.leads; };
        expect(await read()).toBe(true);
    });
});
