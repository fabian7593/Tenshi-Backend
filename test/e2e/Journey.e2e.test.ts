import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { Express } from 'express';
import { In, Like, MoreThanOrEqual } from 'typeorm';

import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { setFileStorage } from '@TenshiJS/services/FileStorage/FileStorageFactory';
import { base32Decode } from '@TenshiJS/security/Base32';
import { totp } from '@TenshiJS/security/Totp';
import { User } from '@TenshiJS/entity/User';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Payment } from '@TenshiJS/entity/Payment';
import { AIProviderFactory } from '@TenshiJS/ai/AIProviderFactory';
import { resetAI } from '@TenshiJS/ai/AI';
import { FakeProvider as FakeAI } from '@TenshiJS/ai/providers/FakeProvider';
import { FAKE_TOKENS } from '@TenshiJS/payments/providers/FakeProvider';
import { JobWorker } from '@TenshiJS/queue/JobWorker';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { requiredConsents } from '../support/consents';
import { eraseJourney } from '../support/journey';

/*
    The journey of one customer through the whole product, in single mode (one tenant), over HTTP:
    register, activate by the emailed link, login, two-factor on (and the login that now asks for the
    code), a plan paid with the fake provider and an Idempotency-Key, the credits the plan gives, a chat
    with the fake AI (it spends credits), a file upload, a RAG question that cites its source, the export of
    the personal data and the audit with the key events. Nothing leaves the machine: the emails are
    captured and the payment and the AI are fakes. It removes only the rows it created.
*/

const ROOT = path.resolve(__dirname, '../..');
const config = ConfigManager.getInstance().getConfig();
// Before the app starts: the credits module is on in this process
config.MODULES.credits = true;
config.MODULES.ai = true;
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const STORAGE = path.join(ROOT, '.tmp-test', `storage-journey-${run}`);
const email = `${run}-ana@example.com`;
const sentEmails: Array<{ toMail: string; message: string }> = [];

describeWithDb('e2e journey (single): register to export, with the fake payment and the fake AI', () => {
    let app: Express;
    const api = () => request(app);
    const worker = new JobWorker({ settings: () => ({ ...config.QUEUE, CONCURRENCY: 2, BACKOFF_BASE_MS: 10, BACKOFF_MAX_MS: 20 }) });
    const state: { token: string; adminToken: string; userId: string; secret: Buffer; planId: number; planCode: string; priceId: number; paymentId: number } =
        { token: '', adminToken: '', userId: '', secret: Buffer.alloc(0), planId: 0, planCode: `journey-${run}`, priceId: 0, paymentId: 0 };
    const bearer = (token: string) => ({ authorization: `Bearer ${token}`, 'x-api-key': apiKey });
    const me = () => bearer(state.token);
    const credits = async () => (await api().get('/me/credits').set(me())).body.data;
    // The emails lead to the front end (EMAIL.LINKS): the page of /confirm/{token} calls GET /confirmation_register/:token
    const FRONT_PATH: Record<string, string> = { confirmation_register: 'confirm', verify_forgot_password: 'reset-password' };
    const linkToken = (kind: string) => {
        const mail = [...sentEmails].reverse().find(item => item.toMail === email && item.message.includes(`/${FRONT_PATH[kind] ?? kind}/`));
        const match = mail?.message.match(new RegExp(`/${FRONT_PATH[kind] ?? kind}/([A-Za-z0-9._-]+)`));
        if (!match) throw new Error(`no ${kind} link was sent to ${email}`);
        return match[1];
    };

    beforeAll(async () => {
        config.FILE_STORAGE.PROVIDER = 'local';
        config.FILE_STORAGE.LOCAL.PATH = STORAGE;
        setFileStorage(null);
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async (options: any) => { sentEmails.push(options); return true; });
        resetAI();
        // The fake AI answers a question grounded in sources with a citation of the first one
        AIProviderFactory.useProvider(new FakeAI({ handler: (aiRequest) => (aiRequest.system?.includes('numbered sources') ? 'The refund window is 30 days [1].' : null) }));
        app = await createApp();
        state.adminToken = (await api().post('/auth/login').set('x-api-key', apiKey)
            .send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD })).body.data.access_token;
    });

    afterAll(async () => {
        await worker.stop(2000);
        const ds = await Database.getInstance();
        const userIds = (await ds.getRepository(User).find({ where: { email: Like(`${run}-%`) }, select: ['id'] })).map(user => String(user.id));
        if (state.planId > 0) {
            for (const table of ['plan_credits', 'plan_prices', 'plan_limits', 'plan_features']) {
                await ds.query(`DELETE FROM ${table} WHERE plan_id = ?`, [state.planId]);
            }
            await ds.query('DELETE FROM plans WHERE id = ?', [state.planId]);
        }
        await eraseJourney(ds, userIds, run, startedAt);
        // The super admin the first login created, when this run created it
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        resetAI();
        resetRateLimitForTests();
        fs.rmSync(STORAGE, { recursive: true, force: true });
        setFileStorage(null);
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    it('1. registers, stays pending until the emailed link, activates and logs in', async () => {
        const registered = await api().post('/auth/register').set('x-api-key', apiKey)
            .send({ first_name: 'Ana', last_name: 'Journey', email, password: PASSWORD, role_code: 'CUSTOMER', consents: requiredConsents() });
        expect(registered.status).toBe(200);
        expect((await api().post('/auth/login').set('x-api-key', apiKey).send({ email, password: PASSWORD })).status).not.toBe(200);

        expect((await api().get(`/confirmation_register/${linkToken('confirmation_register')}`)).status).toBe(200);
        const login = await api().post('/auth/login').set('x-api-key', apiKey).send({ email, password: PASSWORD });
        expect(login.status).toBe(200);
        state.token = login.body.data.access_token;
        state.userId = String((await (await Database.getInstance()).getRepository(User).findOneByOrFail({ email })).id);
        expect((await api().get('/me/permissions').set(me())).status).toBe(200);
    });

    it('2. turns two-factor on: the next login asks for the code and the code opens it', async () => {
        const setup = await api().post('/auth/2fa/setup').set(me());
        expect(setup.status).toBe(200);
        state.secret = base32Decode(setup.body.data.secret);
        expect((await api().post('/auth/2fa/confirm').set(me()).send({ code: totp(state.secret) })).status).toBe(200);

        const first = await api().post('/auth/login').set('x-api-key', apiKey).send({ email, password: PASSWORD });
        expect(first.body.data).toEqual(expect.objectContaining({ two_factor_required: true, challenge: expect.any(String) }));
        expect(first.body.data.access_token).toBeUndefined();
        // The code of the next 30 seconds: the one of the confirmation cannot be used twice
        const verified = await api().post('/auth/2fa/verify').set('x-api-key', apiKey)
            .send({ challenge: first.body.data.challenge, code: totp(state.secret, Date.now() / 1000 + 30) });
        expect(verified.status).toBe(200);
        state.token = verified.body.data.access_token;
        expect((await api().get('/me/permissions').set(me())).status).toBe(200);
    });

    it('3. without credits the AI answers 402; the admin sets up a plan with credits', async () => {
        expect((await api().post('/ai/chat').set(me()).send({ message: 'Hello' })).status).toBe(402);
        const plan = await api().post('/plan/add').set(bearer(state.adminToken)).send({ code: state.planCode, name: 'Journey plan', credits: { ai: 300 } });
        expect(plan.status).toBe(200);
        state.planId = plan.body.data.id;
        const price = await api().post('/plan_price/add').set(bearer(state.adminToken)).send({ plan_id: state.planId, amount: 900, currency: 'USD', interval: 'month' });
        expect(price.status).toBe(200);
        state.priceId = price.body.data.id;
    });

    it('4. pays the plan with the fake provider: the Idempotency-Key is required and a repeat answers the same payment', async () => {
        const subscribe = (key: string | null) => {
            const call = api().post('/me/subscription').set(me());
            if (key) call.set('Idempotency-Key', key);
            return call.send({ plan_code: state.planCode, price_id: state.priceId, provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        };
        expect((await subscribe(null)).status).toBe(400);
        const paid = await subscribe(`${run}-subscribe`);
        expect(paid.status).toBe(200);
        expect(paid.body.data.payment).toEqual(expect.objectContaining({ status: 'succeeded', amount: 900, provider: 'fake', flow: 'direct' }));
        expect(paid.body.data.subscription).toEqual(expect.objectContaining({ plan_code: state.planCode, status: 'active' }));
        state.paymentId = paid.body.data.payment.id;

        const again = await subscribe(`${run}-subscribe`);
        expect(again.body.data.payment.id).toBe(state.paymentId);
        expect(await (await Database.getInstance()).getRepository(Payment).count({ where: { user_id: state.userId } })).toBe(1);
        expect((await api().get('/me/subscription').set(me())).body.data.plan.code).toBe(state.planCode);
        expect((await api().get('/me/payments').set(me())).body.data.map((payment: any) => payment.id)).toContain(state.paymentId);
    });

    it('5. the period of the plan gives its credits once (by the queue), and a chat with the fake AI spends some', async () => {
        await worker.runUntilIdle();
        await worker.runUntilIdle();
        expect(await credits()).toEqual(expect.objectContaining({ balance: 300, available: 300 }));

        const chat = await api().post('/ai/chat').set(me()).send({ message: 'Hello' });
        expect(chat.status).toBe(200);
        expect(chat.body.data).toEqual(expect.objectContaining({ provider: 'fake', finish_reason: 'stop', conversation_id: expect.any(String) }));
        const after = await credits();
        expect(after.available).toBeLessThan(300);
        expect(after.reserved).toBe(0);
        expect((await api().get('/me/credits/history').set(me())).body.data.rows.map((row: any) => row.type)).toEqual(expect.arrayContaining(['grant', 'consume']));
    });

    it('6. uploads a file and indexes a text; the RAG answer cites its source', async () => {
        const upload = await api().post('/document/add').set(me())
            .field('fields', JSON.stringify({ name: `${run} contract`, type: 'DOC', table: 'USER', is_public: 0 }))
            .attach('file', Buffer.from('the contract of the journey'), 'contract.txt');
        expect(upload.status).toBe(200);

        const queued = await api().post('/rag/documents').set(me())
            .send({ source: 'refunds.md', text: 'Refund policy. You can ask for a refund within 30 days of the purchase.', collection: 'journey' });
        expect(queued.status).toBe(200);
        expect(queued.body.data.status).toBe('queued');
        await worker.runUntilIdle();
        expect((await api().get(`/rag/documents/${queued.body.data.id}`).set(me())).body.data).toEqual(expect.objectContaining({ status: 'indexed', chunk_count: 1 }));

        const ask = await api().post('/rag/ask').set(me()).send({ question: 'How many days do I have for a refund?', collection: 'journey' });
        expect(ask.status).toBe(200);
        expect(ask.body.data).toEqual(expect.objectContaining({ answer: 'The refund window is 30 days [1].', grounded: true }));
        expect(ask.body.data.citations).toEqual([expect.objectContaining({ n: 1, source: 'refunds.md' })]);
    });

    it('7. exports the personal data (no secrets in it) and the audit has the key events', async () => {
        expect((await api().post('/privacy/consents').set(me()).send({ type: 'terms', version: '1' })).status).toBe(200);
        const exported = await api().get('/privacy/export').set(me());
        expect(exported.status).toBe(200);
        const data = exported.body.data;
        expect(data.user_id).toBe(state.userId);
        expect(Object.keys(data.sections)).toEqual(expect.arrayContaining(['profile', 'documents', 'ai', 'consents', 'login_history']));
        expect(data.sections.profile.email).toBe(email);
        expect(data.sections.documents).toEqual([expect.objectContaining({ title: `${run} contract` })]);
        expect(JSON.stringify(data)).not.toMatch(/\$2[aby]\$|"password"\s*:|two_factor_secret|forgot_password_token/);

        const rows = await (await Database.getInstance()).getRepository(AuditLog).find({ where: { actor_id: In([state.userId]) } });
        const actions = rows.map(row => row.action);
        expect(actions).toEqual(expect.arrayContaining(['user.logged_in', 'user.two_factor_enabled', 'privacy.data_exported', 'rag_document.ingested']));
        // The payment and its subscription are audited by the entity they belong to
        const related = await (await Database.getInstance()).getRepository(AuditLog).find({ where: { action: In(['payment.succeeded', 'subscription.activated']) } });
        expect(related.map(row => row.action)).toEqual(expect.arrayContaining(['payment.succeeded', 'subscription.activated']));
        // The admin reads the same trail over HTTP
        const listed = await api().get('/audit').query({ action: 'privacy.data_exported', size: 5, page: 1 }).set(bearer(state.adminToken));
        expect(listed.status).toBe(200);
        expect(JSON.stringify(listed.body.data)).not.toContain('"password"');
    });
});
