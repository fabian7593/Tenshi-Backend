import request from 'supertest';
import { Express } from 'express';
import { In, Like, MoreThanOrEqual } from 'typeorm';

import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Job } from '@TenshiJS/entity/Job';
import { Payment } from '@TenshiJS/entity/Payment';
import { Subscription } from '@TenshiJS/entity/Subscription';
import { UsageCounter } from '@TenshiJS/entity/UsageCounter';
import { UserPreference } from '@TenshiJS/entity/UserPreference';
import { WebhookEndpoint } from '@TenshiJS/entity/WebhookEndpoint';
import { Consent } from '@TenshiJS/entity/Consent';
import { jobQueue } from '@TenshiJS/queue/JobQueue';
import { JobWorker } from '@TenshiJS/queue/JobWorker';
import { FAKE_TOKENS } from '@TenshiJS/payments/providers/FakeProvider';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { deleteBillingRecordsOf, useSamplePlanQuota } from '../support/billing';
import { getPlanCatalog } from '@TenshiJS/billing/PlanCatalog';

/*
    The other pieces of 2c-2 end to end: the admin routes of the queue, the preferences of each user,
    the feature flags of GET /features (roles, users, percentage, plans) and the privacy routes with the
    new data (export and account deletion).
*/

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const config = ConfigManager.getInstance().getConfig();
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const flagsBackup = JSON.parse(JSON.stringify(config.FEATURE_FLAGS));
const TYPE = `${run}.admin-job`;

describeWithDb('e2e: queue admin, preferences, feature flags, and the privacy of the new data', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    let undoSampleQuota: (() => Promise<void>) | null = null;

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        app = await createApp();
        const ds = await Database.getInstance();
        undoSampleQuota = await useSamplePlanQuota(ds);
        getPlanCatalog().invalidate();
        for (const who of ['customer', 'leaving']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: 'CUSTOMER', account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
        }
        const login = async (email: string, password: string) =>
            (await api().post('/auth/login').set('x-api-key', apiKey).send({ email, password })).body.data.access_token;
        tokens.admin = await login(config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD);
        for (const who of Object.keys(ids)) tokens[who] = await login(emailOf(who), PASSWORD);
    });

    afterAll(async () => {
        config.FEATURE_FLAGS = flagsBackup;
        jobQueue.unregister(TYPE);
        const ds = await Database.getInstance();
        await ds.getRepository(Job).delete({ type: TYPE });
        await ds.getRepository(UserPreference).delete({ user_id: In(Object.values(ids)) });
        await ds.getRepository(Payment).delete({ user_id: Like(`${run}%`) });
        await ds.getRepository(Payment).delete({ user_id: In(Object.values(ids)) });
        await deleteBillingRecordsOf(ds, Object.values(ids));
        await ds.getRepository(Subscription).delete({ user_id: In(Object.values(ids)) });
        await ds.getRepository(UsageCounter).delete({ owner_id: In(Object.values(ids)) });
        await ds.getRepository(Consent).delete({ user_id: In(Object.values(ids)) });
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        // The sessions of the logins of the run
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        // The tokens the run revoked (the deleted account closes its tokens under its anonymous id; the table has no created_date, its column is revoked_at)
        await ds.query('DELETE FROM tenshi_revoked_tokens WHERE revoked_at >= ?', [startedAt]);
        // The deleted account keeps anonymized rows: payments and subscriptions of its anonymous id
        await ds.query("DELETE FROM payments WHERE user_id LIKE 'deleted-%' AND created_date >= ?", [startedAt]);
        // The periods of those subscriptions (the rows of billing that hang from them)
        await ds.query("DELETE FROM subscription_periods WHERE subscription_id IN (SELECT id FROM subscriptions WHERE user_id LIKE 'deleted-%' AND created_date >= ?)", [startedAt]);
        await ds.query("DELETE FROM subscriptions WHERE user_id LIKE 'deleted-%' AND created_date >= ?", [startedAt]);
        await ds.getRepository(Job).delete({ created_date: MoreThanOrEqual(startedAt), type: In(['payments.process_event', 'webhook.deliver']) });
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ id: In(Object.values(ids)) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        await undoSampleQuota?.();
        getPlanCatalog().invalidate();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    it('the queue for the admin: list with filters, read, retry a dead job, cancel a pending one; 403 for a customer', async () => {
        jobQueue.register(TYPE, async () => { throw new Error('the service is down'); }, { maxAttempts: 1 });
        const dead = await jobQueue.enqueue(TYPE, { email: 'person@example.com', password: 'never shown' });
        const pending = await jobQueue.enqueue(TYPE, { n: 2 }, { delayMs: 3_600_000 });
        await new JobWorker().runUntilIdle();

        expect((await api().get('/jobs').set(as('customer'))).status).toBe(403);
        const list = await api().get(`/jobs?type=${encodeURIComponent(TYPE)}&status=dead`).set(as('admin'));
        expect(list.status).toBe(200);
        expect(list.body.data.map((job: any) => job.id)).toEqual([dead.id]);
        expect(list.body.data[0]).toEqual(expect.objectContaining({ status: 'dead', attempts: 1, last_error: 'the service is down' }));
        // The payload is shown with the sensitive fields masked
        expect(list.body.data[0].payload).toEqual({ email: 'person@example.com', password: '***' });
        expect((await api().get('/jobs?status=nonsense').set(as('admin'))).status).toBe(400);
        expect((await api().get('/jobs?from=yesterday').set(as('admin'))).status).toBe(400);
        expect((await api().get(`/jobs/${pending.id}`).set(as('admin'))).body.data.status).toBe('pending');
        expect((await api().get('/jobs/999999999').set(as('admin'))).status).toBe(404);
        expect((await api().get('/jobs/abc').set(as('admin'))).status).toBe(400);
        expect((await api().get(`/jobs/${pending.id}`).set(as('customer'))).status).toBe(403);

        expect((await api().post(`/jobs/${pending.id}/retry`).set(as('admin'))).status).toBe(409);
        const retried = await api().post(`/jobs/${dead.id}/retry`).set(as('admin'));
        expect(retried.body.data).toEqual(expect.objectContaining({ status: 'pending', attempts: 0 }));
        const canceled = await api().post(`/jobs/${pending.id}/cancel`).set(as('admin'));
        expect(canceled.body.data.status).toBe('canceled');
        expect((await api().post(`/jobs/${pending.id}/cancel`).set(as('admin'))).status).toBe(409);
        expect((await api().post(`/jobs/${pending.id}/cancel`).set(as('customer'))).status).toBe(403);
        await api().post(`/jobs/${dead.id}/cancel`).set(as('admin'));
    });

    it('preferences: the defaults, a change checked key by key (all or nothing), null back to the default', async () => {
        const initial = await api().get('/me/preferences').set(as('customer'));
        expect(initial.body.data.preferences).toEqual({ language: 'en', theme: 'system', notification_channels: {} });
        expect(initial.body.data.definitions.map((item: any) => item.key)).toEqual(expect.arrayContaining(['language', 'theme', 'notification_channels']));

        const saved = await api().put('/me/preferences').set(as('customer')).send({ theme: 'dark', language: 'es', notification_channels: { WELCOME: ['in_app'] } });
        expect(saved.status).toBe(200);
        expect(saved.body.data.preferences).toEqual({ language: 'es', theme: 'dark', notification_channels: { WELCOME: ['in_app'] } });
        const unknown = await api().put('/me/preferences').set(as('customer')).send({ theme: 'light', favourite_color: 'blue' });
        expect(unknown.status).toBe(400);
        const invalid = await api().put('/me/preferences').set(as('customer')).send({ theme: 'light', language: 'klingon' });
        expect(invalid.status).toBe(400);
        expect(invalid.body.info).toMatch(/language: must be one of en, es/);
        expect((await api().put('/me/preferences').set(as('customer')).send([])).status).toBe(400);
        // Nothing of the refused requests was saved
        expect((await api().get('/me/preferences').set(as('customer'))).body.data.preferences.theme).toBe('dark');
        const reset = await api().put('/me/preferences').set(as('customer')).send({ theme: null });
        expect(reset.body.data.preferences.theme).toBe('system');
        expect((await api().get('/me/preferences')).status).toBe(401);
        expect((await api().get('/me/preferences').set('x-api-key', apiKey)).status).toBe(401);
    });

    it('GET /features: the flags of the user (roles, users, percentage) and the features of its plan', async () => {
        config.FEATURE_FLAGS = {
            for_admins: { ENABLED: true, ROLES: [config.SERVER.SUPER_ADMIN_ROLE], USERS: [], PERCENTAGE: null },
            for_me: { ENABLED: true, ROLES: [], USERS: [ids.customer], PERCENTAGE: null },
            everybody: { ENABLED: true, ROLES: [], USERS: [], PERCENTAGE: null },
            nobody: { ENABLED: false, ROLES: [], USERS: [], PERCENTAGE: null },
            branding: { ENABLED: true, ROLES: [], USERS: [], PERCENTAGE: 0 },
        } as any;
        expect((await api().get('/features').set(as('customer'))).body.data).toEqual({ features: ['everybody', 'for_me'], plan: 'free' });
        expect((await api().get('/features').set(as('admin'))).body.data.features).toEqual(['everybody', 'for_admins']);
        // The sample plan pro includes branding
        await api().post('/me/subscription').set(as('customer')).set('Idempotency-Key', `${run}-customer-pro`)
            .send({ plan_code: 'pro', provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        const withPro = (await api().get('/features').set(as('customer'))).body.data;
        expect(withPro.plan).toBe('pro');
        expect(withPro.features).toEqual(expect.arrayContaining(['branding', 'everybody', 'for_me']));
        expect(withPro.features).not.toEqual(expect.arrayContaining(['nobody']));
        expect(withPro.features).not.toEqual(expect.arrayContaining(['for_admins']));
    });

    it('privacy: the export has the preferences and the billing; the deletion erases them and keeps the payments anonymized', async () => {
        await api().put('/me/preferences').set(as('leaving')).send({ theme: 'dark' });
        await api().post('/me/subscription').set(as('leaving')).set('Idempotency-Key', `${run}-leaving-pro`)
            .send({ plan_code: 'pro', provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        await api().post('/examples/quota/export').set(as('leaving'));
        const exported = await api().get('/privacy/export').set(as('leaving'));
        expect(exported.status).toBe(200);
        const data = exported.body.data;
        const section = (name: string) => data[name] ?? data.sections?.[name] ?? data.data?.[name];
        expect(section('preferences')).toEqual({ theme: 'dark' });
        expect(section('billing').subscriptions[0]).toEqual(expect.objectContaining({ plan_code: 'pro', status: 'active' }));
        expect(section('billing').payments[0]).toEqual(expect.objectContaining({ amount: 700, status: 'succeeded' }));
        expect(section('billing').payments[0]).not.toHaveProperty('next_action');
        expect(section('billing').usage[0]).toEqual(expect.objectContaining({ metric: 'exports_per_month', count: 1 }));
        expect(section('webhooks')).toEqual([]);

        const deleted = await api().delete('/privacy/account').set(as('leaving')).send({ password: PASSWORD });
        expect(deleted.status).toBe(200);
        const ds = await Database.getInstance();
        expect(await ds.getRepository(UserPreference).count({ where: { user_id: ids.leaving } })).toBe(0);
        expect(await ds.getRepository(UsageCounter).count({ where: { owner_id: ids.leaving } })).toBe(0);
        expect(await ds.getRepository(Payment).count({ where: { user_id: ids.leaving } })).toBe(0);
        expect(await ds.getRepository(Subscription).count({ where: { user_id: ids.leaving } })).toBe(0);
        expect(await ds.getRepository(WebhookEndpoint).count({ where: { user_id: ids.leaving } })).toBe(0);
        const anonymized = await ds.query("SELECT status, user_id FROM subscriptions WHERE user_id LIKE 'deleted-%' AND created_date >= ?", [startedAt]);
        expect(anonymized.length).toBeGreaterThanOrEqual(1);
        expect(anonymized.every((row: any) => row.status !== 'active')).toBe(true);
    });
});
