import http from 'http';
import { AddressInfo } from 'net';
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
import { WebhookEndpoint } from '@TenshiJS/entity/WebhookEndpoint';
import { WebhookDelivery } from '@TenshiJS/entity/WebhookDelivery';
import { JobWorker } from '@TenshiJS/queue/JobWorker';
import { eventBus } from '@TenshiJS/events/EventBus';
import { systemContext } from '@TenshiJS/events/EventContext';
import { verifyWebhookSignature } from '@TenshiJS/webhooks/WebhookSignature';
import { purgeOldWebhookDeliveries } from '@TenshiJS/webhooks';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { grantForTest, useAnalystRole } from '../support/rbac';

/*
    Outgoing webhooks end to end, against an HTTP receiver of the test: the endpoints of each user,
    the signature the receiver checks, who receives which event, retries until the delivery fails,
    the re-delivery, the secret rotation and the SSRF protection (when saving and when connecting).
    A SaaS without companies: each person has their own destinations, the super admin the ones of the platform (phase 4; with
    companies see WebhooksMulti.e2e.test.ts). The plans do not decide here (WEBHOOKS.BY_PLAN false).
*/

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const config = ConfigManager.getInstance().getConfig();
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const ANALYST = 'd4218228-306b-4aba-a282-6702242c2107';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const webhooksBackup = JSON.parse(JSON.stringify(config.WEBHOOKS));

describeWithDb('e2e: outgoing webhooks (signed deliveries through the queue, owners, retries, SSRF)', () => {
    useAnalystRole();
    let app: Express;
    let receiver: http.Server;
    let base: string;
    const received: Array<{ path: string; headers: http.IncomingHttpHeaders; body: string }> = [];
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const worker = new JobWorker({ settings: () => ({ ...config.QUEUE, CONCURRENCY: 4, BACKOFF_BASE_MS: 10, BACKOFF_MAX_MS: 20 }) });
    let revokeManage: () => Promise<void> = async () => undefined;
    /** Runs the queue until every delivery of this suite is finished (retries wait their backoff). */
    const deliverAll = async () => {
        const ds = await Database.getInstance();
        const deadline = Date.now() + 15000;
        do {
            await worker.runUntilIdle();
            const open = await ds.query("SELECT COUNT(*) AS n FROM jobs WHERE type = 'webhook.deliver' AND status IN ('pending', 'failed', 'running') AND created_date >= ?", [startedAt]);
            if (Number(open[0].n) === 0) return;
            await new Promise(resolve => setTimeout(resolve, 30));
        } while (Date.now() < deadline);
    };

    beforeAll(async () => {
        receiver = http.createServer((req, res) => {
            let body = '';
            req.on('data', chunk => { body += chunk; });
            req.on('end', () => {
                received.push({ path: req.url ?? '', headers: req.headers, body });
                res.writeHead(req.url?.startsWith('/fail') ? 500 : 200, { 'Content-Type': 'text/plain' });
                res.end(req.url?.startsWith('/fail') ? 'broken' : 'ok');
            });
        });
        await new Promise<void>(resolve => receiver.listen(0, '127.0.0.1', () => resolve()));
        base = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}`;

        Object.assign(config.WEBHOOKS, { ENABLED: true, BLOCK_PRIVATE_NETWORKS: true, ALLOWED_HOSTS: ['127.0.0.1'], MAX_ATTEMPTS: 3, MAX_ENDPOINTS_PER_USER: 3, BY_PLAN: false });
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        app = await createApp();
        // A database whose sample "Analyst" role is older than phase 4 does not have the permission of the webhooks yet
        revokeManage = await grantForTest(ANALYST, ['webhook.manage']);
        const ds = await Database.getInstance();
        for (const [who, role] of [['analyst', ANALYST], ['analyst2', ANALYST], ['customer', 'CUSTOMER']]) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: role, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
        }
        const login = async (email: string, password: string) =>
            (await api().post('/auth/login').set('x-api-key', apiKey).send({ email, password })).body.data.access_token;
        tokens.admin = await login(config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD);
        ids.admin = String((await ds.getRepository(User).findOneByOrFail({ email: config.SUPER_ADMIN.USER_EMAIL })).id);
        for (const who of ['analyst', 'analyst2', 'customer']) tokens[who] = await login(emailOf(who), PASSWORD);
    });

    afterAll(async () => {
        await worker.stop(2000);
        await revokeManage();
        Object.assign(config.WEBHOOKS, webhooksBackup);
        const ds = await Database.getInstance();
        const endpointIds = (await ds.getRepository(WebhookEndpoint).find({ where: { user_id: In(Object.values(ids)) }, select: ['id'] })).map(e => e.id);
        if (endpointIds.length > 0) await ds.getRepository(WebhookDelivery).delete({ endpoint_id: In(endpointIds) });
        await ds.getRepository(WebhookEndpoint).delete({ user_id: In(Object.values(ids)) });
        await ds.getRepository(Job).delete({ type: 'webhook.deliver', created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        // The sessions of the logins of the run
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        receiver.closeAllConnections?.();
        await new Promise(resolve => receiver.close(resolve));
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    const create = (who: string, body: Record<string, unknown>) => api().post('/webhooks/endpoints').set(as(who)).send(body);
    const secrets: Record<string, string> = {};
    const endpoints: Record<string, number> = {};

    it('a role without the module gets 403; the URL, the events and the limit are checked; the secret is shown once', async () => {
        expect((await api().get('/webhooks/endpoints').set(as('customer'))).status).toBe(403);
        const catalog = (await api().get('/webhooks/events').set(as('analyst'))).body.data;
        expect(catalog).toEqual(expect.objectContaining({ space: 'personal', state: 'on', limits: expect.objectContaining({ max_endpoints: 3, used: 0 }) }));
        const names = catalog.events.map((event: any) => event.name);
        expect(names).toEqual(expect.arrayContaining(['payment.succeeded', 'payment.failed', 'subscription.renewed']));
        // Without companies the events of a team are not offered
        expect(names).not.toContain('organization.member_added');
        expect(names.every((name: string) => config.WEBHOOKS.EVENTS.includes(name))).toBe(true);
        const privateUrl = await create('analyst', { url: 'http://10.0.0.5/hooks', events: ['payment.succeeded'] });
        expect(privateUrl.status).toBe(400);
        expect(privateUrl.body.info).toMatch(/private or local address/);
        // The screen says why in words: a private address is not a mistyped one
        expect(privateUrl.body.data).toEqual(expect.objectContaining({ reason: 'invalid_url', problem: 'private' }));
        expect((await create('analyst', { url: 'https://user:pw@example.com/h', events: ['payment.succeeded'] })).body.data?.problem).toBe('credentials');
        expect((await create('analyst', { url: 'ftp://example.com', events: ['payment.succeeded'] })).status).toBe(400);
        expect((await create('analyst', { url: `${base}/ok`, events: ['user.password_changed'] })).body.info).toMatch(/Unknown events/);
        expect((await create('analyst', { url: `${base}/ok`, events: [] })).status).toBe(400);
        expect((await create('analyst', { url: `${base}/ok`, events: ['payment.succeeded'], description: 'x'.repeat(251) })).status).toBe(400);

        const created = await create('analyst', { url: `${base}/ok`, events: ['payment.succeeded', 'payment.succeeded'], description: 'Mi CRM' });
        expect(created.status).toBe(200);
        expect(created.body.data).toEqual(expect.objectContaining({ user_id: ids.analyst, events: ['payment.succeeded'], is_active: true, description: 'Mi CRM' }));
        expect(created.body.data.secret).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
        secrets.analyst = created.body.data.secret;
        endpoints.analyst = created.body.data.id;
        const admin = await create('admin', { url: `${base}/ok?who=admin`, events: ['*'] });
        endpoints.admin = admin.body.data.id;
        secrets.admin = admin.body.data.secret;
        expect(admin.body.data.events).toEqual(['*']);
        const second = await create('analyst2', { url: `${base}/ok?who=analyst2`, events: ['payment.succeeded', 'payment.failed'] });
        endpoints.analyst2 = second.body.data.id;

        const stored = await (await Database.getInstance()).getRepository(WebhookEndpoint).findOneByOrFail({ id: endpoints.analyst });
        expect(stored.secret_encrypted).toMatch(/^v1\./);
        expect(stored.secret_encrypted).not.toContain(secrets.analyst);
        const read = await api().get(`/webhooks/endpoints/${endpoints.analyst}`).set(as('analyst'));
        expect(read.body.data).not.toHaveProperty('secret');
        expect(JSON.stringify(read.body)).not.toContain('v1.');
    });

    it('each user sees its own endpoints (another one answers 404); the super admin sees the ones of the platform', async () => {
        const own = await api().get('/webhooks/endpoints').set(as('analyst'));
        expect(own.body.data.map((endpoint: any) => endpoint.id)).toEqual([endpoints.analyst]);
        expect(own.body.data[0]).toEqual(expect.objectContaining({ organization_id: null, state: 'working', consecutive_failures: 0, failing_since: null }));
        expect((await api().get(`/webhooks/endpoints/${endpoints.analyst}`).set(as('analyst2'))).status).toBe(404);
        expect((await api().put(`/webhooks/endpoints/${endpoints.analyst}`).set(as('analyst2')).send({ description: 'mine now' })).status).toBe(404);
        const platform = await api().get('/webhooks/endpoints').set(as('admin'));
        expect(platform.body.data.map((endpoint: any) => endpoint.id)).toContain(endpoints.admin);
        expect(platform.body.data.map((endpoint: any) => endpoint.id)).not.toContain(endpoints.analyst);
        expect((await api().get(`/webhooks/endpoints/${endpoints.analyst}`).set(as('admin'))).status).toBe(404);
        expect((await api().get('/webhooks/events').set(as('admin'))).body.data.space).toBe('platform');
        // ?space=platform is only for the super admin
        expect((await api().get('/webhooks/endpoints?space=platform').set(as('analyst'))).status).toBe(403);
        expect((await api().get('/webhooks/endpoints/abc').set(as('admin'))).status).toBe(400);
        const updated = await api().put(`/webhooks/endpoints/${endpoints.analyst2}`).set(as('analyst2')).send({ description: 'Ventas', events: ['payment.succeeded'] });
        expect(updated.body.data).toEqual(expect.objectContaining({ description: 'Ventas', events: ['payment.succeeded'] }));
        expect((await api().put(`/webhooks/endpoints/${endpoints.analyst2}`).set(as('analyst2')).send({ is_active: 'no' })).status).toBe(400);
        expect((await api().put(`/webhooks/endpoints/${endpoints.analyst2}`).set(as('analyst2')).send({ url: 'http://192.168.1.10/' })).status).toBe(400);
    });

    it('a ping is signed with the secret of the endpoint; the receiver verifies it', async () => {
        const ping = await api().post(`/webhooks/endpoints/${endpoints.analyst}/ping`).set(as('analyst'));
        expect(ping.status).toBe(200);
        expect(ping.body.data).toEqual(expect.objectContaining({ event: 'webhook.ping', status: 'pending' }));
        await deliverAll();
        const arrived = received.find(item => item.headers['tenshi-delivery'] === String(ping.body.data.id))!;
        expect(arrived.headers['tenshi-event']).toBe('webhook.ping');
        expect(arrived.headers['user-agent']).toBe('Tenshi-Webhooks/2.0');
        expect(verifyWebhookSignature(arrived.body, arrived.headers['tenshi-signature'] as string, secrets.analyst)).toBe(true);
        expect(verifyWebhookSignature(arrived.body, arrived.headers['tenshi-signature'] as string, secrets.admin)).toBe(false);
        expect(JSON.parse(arrived.body)).toEqual(expect.objectContaining({ type: 'webhook.ping', id: expect.stringMatching(/^evt_/), data: expect.objectContaining({ endpointId: endpoints.analyst }) }));
        const log = await api().get(`/webhooks/endpoints/${endpoints.analyst}/deliveries`).set(as('analyst'));
        expect(log.body.data[0]).toEqual(expect.objectContaining({ status: 'succeeded', response_code: 200, attempts: 1, response_body: 'ok' }));
        // The list says that the last thing sent arrived; the endpoint nobody tested says that nothing was sent
        const listed = await api().get('/webhooks/endpoints').set(as('analyst'));
        expect(listed.body.data.find((row: any) => row.id === endpoints.analyst).last_delivery).toEqual({ arrived: true, is_test: true, date: expect.any(String) });
        expect((await api().get('/webhooks/endpoints').set(as('admin'))).body.data.find((row: any) => row.id === endpoints.admin).last_delivery).toBeNull();
    });

    it('an event goes to the endpoints that want it: the owner of the payment and the admin, never another user', async () => {
        const before = received.length;
        const payload = { paymentId: 1, reference: 'PAY-TEST', userId: ids.analyst, amount: 700, currency: 'USD', provider: 'fake', flow: 'direct',
                          purpose: 'subscription', planCode: 'pro', context: { ...systemContext(), ipAddress: '203.0.113.9' } };
        await eventBus.publish('payment.succeeded', payload);
        await eventBus.publish('payment.succeeded', { ...payload, userId: 'somebody-else' });
        await eventBus.publish('payment.failed', { ...payload, reason: 'x' });
        await deliverAll();
        const arrivals = received.slice(before);
        const forAnalyst = arrivals.filter(item => verifyWebhookSignature(item.body, item.headers['tenshi-signature'] as string, secrets.analyst));
        const forAdmin = arrivals.filter(item => verifyWebhookSignature(item.body, item.headers['tenshi-signature'] as string, secrets.admin));
        expect(forAnalyst).toHaveLength(1);
        expect(forAdmin).toHaveLength(3);
        expect(arrivals.filter(item => item.path.includes('analyst2'))).toHaveLength(0);
        const body = JSON.parse(forAnalyst[0].body);
        expect(body).toEqual(expect.objectContaining({ type: 'payment.succeeded', data: expect.objectContaining({ userId: ids.analyst, amount: 700 }) }));
        // The context of the event (IP, request id) never leaves the server
        expect(forAnalyst[0].body).not.toContain('203.0.113.9');
        // The same event has the same id for every endpoint
        const adminCopy = forAdmin.map(item => JSON.parse(item.body)).find(item => item.type === 'payment.succeeded' && item.data.userId === ids.analyst);
        expect(adminCopy.id).toBe(body.id);
    });

    it('a receiver that fails is retried until the last attempt; the delivery fails and can be sent again', async () => {
        const failing = await create('analyst2', { url: `${base}/fail`, events: ['payment.succeeded'] });
        expect(failing.body.data.last_delivery).toBeNull();
        // A test is tried once, so the screen can say at once whether it arrived
        const ping = await api().post(`/webhooks/endpoints/${failing.body.data.id}/ping`).set(as('analyst2'));
        await deliverAll();
        const ds = await Database.getInstance();
        const tested = await api().get(`/webhooks/deliveries/${ping.body.data.id}`).set(as('analyst2'));
        expect(tested.body.data).toEqual(expect.objectContaining({ status: 'failed', attempts: 1, response_code: 500, reason: 'answered_error' }));
        expect((await api().get(`/webhooks/deliveries/${ping.body.data.id}`).set(as('analyst'))).status).toBe(404);
        // A failed test does not count as a failure, but the endpoint never reads as one that works
        expect((await api().get(`/webhooks/endpoints/${failing.body.data.id}`).set(as('analyst2'))).body.data)
            .toEqual(expect.objectContaining({ state: 'working', consecutive_failures: 0, last_delivery: { arrived: false, is_test: true, date: expect.any(String) } }));
        // A real event is retried until the last attempt
        await eventBus.publish('payment.succeeded', { paymentId: 2, reference: 'PAY-FAIL', userId: ids.analyst2, amount: 700, currency: 'USD', provider: 'fake',
                                                      flow: 'direct', purpose: 'subscription', planCode: 'pro', context: systemContext() });
        await deliverAll();
        const delivery = await ds.getRepository(WebhookDelivery).findOneByOrFail({ endpoint_id: failing.body.data.id, event: 'payment.succeeded' });
        expect(delivery).toEqual(expect.objectContaining({ status: 'failed', attempts: 3, response_code: 500, response_body: 'broken' }));
        const job = await ds.getRepository(Job).findOneByOrFail({ idempotency_key: `webhook-delivery:${delivery.id}` });
        expect(job).toEqual(expect.objectContaining({ status: 'dead', attempts: 3 }));
        expect(received.filter(item => item.headers['tenshi-delivery'] === String(delivery.id))).toHaveLength(3);
        // It fails since the first attempt that failed, and one delivery failed in a row
        const read = await api().get(`/webhooks/endpoints/${failing.body.data.id}`).set(as('analyst2'));
        expect(read.body.data).toEqual(expect.objectContaining({ state: 'failing', consecutive_failures: 1, failing_since: expect.any(String) }));

        const again = await api().post(`/webhooks/deliveries/${delivery.id}/redeliver`).set(as('analyst2'));
        expect(again.body.data).toEqual(expect.objectContaining({ event_id: delivery.event_id, status: 'pending' }));
        expect((await api().post(`/webhooks/deliveries/${delivery.id}/redeliver`).set(as('analyst'))).status).toBe(404);
        expect((await api().post('/webhooks/deliveries/999999999/redeliver').set(as('analyst2'))).status).toBe(404);
        // Third endpoint of analyst2... the limit (3 here) refuses a fourth
        await create('analyst2', { url: `${base}/ok?n=3`, events: ['payment.failed'] });
        expect((await create('analyst2', { url: `${base}/ok?n=4`, events: ['payment.failed'] })).status).toBe(409);
        // The endpoint is paused by its owner: its pending delivery is canceled, and it cannot be sent again until it is resumed
        const paused = await api().put(`/webhooks/endpoints/${failing.body.data.id}`).set(as('analyst2')).send({ is_active: false });
        expect(paused.body.data).toEqual(expect.objectContaining({ is_active: false, state: 'paused', off_reason: null }));
        await deliverAll();
        expect((await ds.getRepository(WebhookDelivery).findOneByOrFail({ id: again.body.data.id })).status).toBe('canceled');
        const refused = await api().post(`/webhooks/deliveries/${delivery.id}/redeliver`).set(as('analyst2'));
        expect(refused.status).toBe(409);
        expect(refused.body.data).toEqual(expect.objectContaining({ reason: 'paused' }));
        const resumed = await api().put(`/webhooks/endpoints/${failing.body.data.id}`).set(as('analyst2')).send({ is_active: true });
        expect(resumed.body.data).toEqual(expect.objectContaining({ is_active: true, state: 'working', consecutive_failures: 0, failing_since: null }));
    });

    it('rotating the secret: the old one stops verifying', async () => {
        const rotated = await api().post(`/webhooks/endpoints/${endpoints.analyst}/rotate_secret`).set(as('analyst'));
        expect(rotated.body.data.secret).not.toBe(secrets.analyst);
        const ping = await api().post(`/webhooks/endpoints/${endpoints.analyst}/ping`).set(as('analyst'));
        await deliverAll();
        const arrived = received.find(item => item.headers['tenshi-delivery'] === String(ping.body.data.id))!;
        expect(verifyWebhookSignature(arrived.body, arrived.headers['tenshi-signature'] as string, rotated.body.data.secret)).toBe(true);
        expect(verifyWebhookSignature(arrived.body, arrived.headers['tenshi-signature'] as string, secrets.analyst)).toBe(false);
    });

    it('SSRF at the moment of the connection: an address that became private is refused without retries', async () => {
        config.WEBHOOKS.BLOCK_PRIVATE_NETWORKS = false;
        const local = await create('admin', { url: `http://localhost:${(receiver.address() as AddressInfo).port}/ok?ssrf=1`, events: ['payment.refunded'] });
        expect(local.status).toBe(200);
        config.WEBHOOKS.BLOCK_PRIVATE_NETWORKS = true;
        config.WEBHOOKS.ALLOWED_HOSTS = [];
        const ping = await api().post(`/webhooks/endpoints/${local.body.data.id}/ping`).set(as('admin'));
        await deliverAll();
        config.WEBHOOKS.ALLOWED_HOSTS = ['127.0.0.1'];
        const delivery = await (await Database.getInstance()).getRepository(WebhookDelivery).findOneByOrFail({ id: ping.body.data.id });
        expect(delivery).toEqual(expect.objectContaining({ status: 'failed', attempts: 1, response_code: null }));
        expect(delivery.last_error).toMatch(/SSRF protection/);
        expect(received.some(item => item.path.includes('ssrf=1'))).toBe(false);
        expect((await api().delete(`/webhooks/endpoints/${local.body.data.id}`).set(as('admin'))).status).toBe(200);
        expect((await api().get(`/webhooks/endpoints/${local.body.data.id}`).set(as('admin'))).status).toBe(404);
        expect(await (await Database.getInstance()).getRepository(WebhookDelivery).count({ where: { endpoint_id: local.body.data.id } })).toBe(0);
    });

    it('MODULES.webhooks false answers 404; without WEBHOOKS.ENCRYPTION_KEY the endpoints cannot be created (503)', async () => {
        config.MODULES.webhooks = false;
        expect((await api().get('/webhooks/endpoints').set(as('admin'))).status).toBe(404);
        config.MODULES.webhooks = true;
        const key = config.WEBHOOKS.ENCRYPTION_KEY;
        config.WEBHOOKS.ENCRYPTION_KEY = '';
        try {
            expect((await create('analyst', { url: `${base}/ok?n=5`, events: ['payment.failed'] })).status).toBe(503);
        } finally {
            config.WEBHOOKS.ENCRYPTION_KEY = key;
        }
        expect(await purgeOldWebhookDeliveries(new Date(Date.now() - 365 * 86_400_000))).toBe(0);
    });
});
