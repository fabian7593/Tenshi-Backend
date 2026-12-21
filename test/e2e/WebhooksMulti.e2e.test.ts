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
import { isModuleActive } from '@TenshiJS/modules/ModuleRegistry';
import { verifyWebhookSignature } from '@TenshiJS/webhooks/WebhookSignature';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { useDirectAdd } from '../support/directAdd';
import { deleteNoticesOf } from '../support/billing';

/*
    Phase 4, the webhooks of a SaaS with companies: the destinations belong to the company (its owner and admins manage them), the ones
    of the platform (the super admin) receive the events of every company, and NOTHING OF ONE COMPANY EVER REACHES ANOTHER COMPANY (the
    required test of the brief). Also: the limit per company, a destination that keeps failing pauses by itself and its admins are told,
    and the plans decide (the feature "webhooks"). It only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the app starts: this process runs as multi-tenant
config.TENANCY.MODE = 'multi';
useDirectAdd();
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const webhooksBackup = JSON.parse(JSON.stringify(config.WEBHOOKS));

describeWithDb('e2e phase 4 multi-tenant: webhook destinations of a company, of the platform, pause after failures, plans', () => {
    let app: Express;
    let receiver: http.Server;
    let base: string;
    const received: Array<{ path: string; headers: http.IncomingHttpHeaders; body: string }> = [];
    const api = () => request(app);
    const jwts: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const endpoints: Record<string, number> = {};
    const secrets: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${jwts[who]}`, 'x-api-key': apiKey });
    const worker = new JobWorker({ settings: () => ({ ...config.QUEUE, CONCURRENCY: 4, BACKOFF_BASE_MS: 10, BACKOFF_MAX_MS: 20 }) });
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
    /** What arrived for the destination signed with the secret of [who], after [from]. */
    const arrivedFor = (who: string, from: number) => received.slice(from)
        .filter(item => verifyWebhookSignature(item.body, item.headers['tenshi-signature'] as string, secrets[who]))
        .map(item => JSON.parse(item.body));
    const create = (who: string, body: Record<string, unknown>, query = '') => api().post(`/webhooks/endpoints${query}`).set(as(who)).send(body);

    async function switchTo(who: string, organizationId: string) {
        const res = await api().post('/me/organization').set(as(who)).send({ organization_id: organizationId });
        expect(res.status).toBe(200);
        jwts[who] = res.body.data.access_token;
    }

    beforeAll(async () => {
        receiver = http.createServer((req, res) => {
            let body = '';
            req.on('data', chunk => { body += chunk; });
            req.on('end', () => {
                received.push({ path: req.url ?? '', headers: req.headers, body });
                const failing = req.url?.startsWith('/fail');
                res.writeHead(failing ? 500 : 200, { 'Content-Type': 'text/plain' });
                res.end(failing ? 'broken' : 'ok');
            });
        });
        await new Promise<void>(resolve => receiver.listen(0, '127.0.0.1', () => resolve()));
        base = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}`;
        Object.assign(config.WEBHOOKS, { BLOCK_PRIVATE_NETWORKS: true, ALLOWED_HOSTS: ['127.0.0.1'], MAX_ATTEMPTS: 2, PAUSE_AFTER_FAILURES: 2,
                                         MAX_ENDPOINTS_PER_ORGANIZATION: 10, BY_PLAN: false });
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        app = await createApp();
        const ds = await Database.getInstance();
        for (const who of ['ownerA', 'ownerB', 'adminA', 'member']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            jwts[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
        jwts.admin = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD })).body.data.access_token;
        ids.admin = String((await ds.getRepository(User).findOneByOrFail({ email: config.SUPER_ADMIN.USER_EMAIL })).id);
        for (const [who, org] of [['ownerA', 'A'], ['ownerB', 'B']]) {
            const created = await api().post('/organization/add').set(as(who)).send({ name: `Org ${org} ${run}` });
            expect(created.status).toBe(200);
            orgs[org] = created.body.data.id;
            await switchTo(who, orgs[org]);
        }
        expect((await api().post('/organization_member/add').set(as('ownerA')).send({ user_id: ids.member })).status).toBe(200);
        // The admin of A is added by the super admin (a database made in single mode keeps the admin role above an owner), who then leaves A
        await switchTo('admin', orgs.A);
        expect((await api().post('/organization_member/add').set(as('admin')).send({ user_id: ids.adminA, role_code: config.ROLES.ADMIN_ROLE })).status).toBe(200);
        const left = await api().post('/me/organization').set(as('admin')).send({ organization_id: null });
        expect(left.status).toBe(200);
        jwts.admin = left.body.data.access_token;
        await switchTo('adminA', orgs.A);
        await switchTo('member', orgs.A);
    });

    afterAll(async () => {
        await worker.stop(2000);
        Object.assign(config.WEBHOOKS, webhooksBackup);
        const ds = await Database.getInstance();
        const orgIds = Object.values(orgs);
        const rows = await ds.query('SELECT id FROM webhook_endpoints WHERE user_id IN (?) OR organization_id IN (?)', [Object.values(ids), orgIds.length > 0 ? orgIds : ['-']]);
        const endpointIds = rows.map((row: any) => Number(row.id));
        if (endpointIds.length > 0) {
            await ds.getRepository(WebhookDelivery).delete({ endpoint_id: In(endpointIds) });
            await ds.getRepository(WebhookEndpoint).delete({ id: In(endpointIds) });
        }
        await ds.getRepository(Job).delete({ type: 'webhook.deliver', created_date: MoreThanOrEqual(startedAt) });
        await deleteNoticesOf(ds, run, startedAt, config.SUPER_ADMIN.USER_EMAIL);
        if (orgIds.length > 0) {
            await ds.query('DELETE FROM organization_members WHERE organization_id IN (?)', [orgIds]);
            await ds.query('DELETE FROM organizations WHERE id IN (?)', [orgIds]);
        }
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        receiver.closeAllConnections?.();
        await new Promise(resolve => receiver.close(resolve));
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    it('the owner and the admins of a company manage its destinations; a member does not; the catalog says whose they are', async () => {
        expect((await api().get('/webhooks/endpoints').set(as('member'))).status).toBe(403);
        const catalog = await api().get('/webhooks/events').set(as('ownerA')).set('Accept-Language', 'es');
        expect(catalog.status).toBe(200);
        expect(catalog.body.data).toEqual(expect.objectContaining({ space: 'organization', state: 'on', limits: expect.objectContaining({ max_endpoints: 10, used: 0, pause_after_failures: 2 }) }));
        const joined = catalog.body.data.events.find((event: any) => event.name === 'organization.member_added');
        expect(joined).toEqual(expect.objectContaining({ group: 'team', title: 'Alguien entró al equipo', version: 1 }));
        expect(joined.texts.en.title).toBe('Someone joined the team');
        expect(joined.example).toEqual(expect.objectContaining({ type: 'organization.member_added', data: expect.objectContaining({ organizationId: expect.any(String) }) }));
        expect(catalog.body.data.groups.map((group: any) => group.key)).toEqual(expect.arrayContaining(['payments', 'team']));

        const ofA = await create('ownerA', { url: `${base}/a`, events: ['*'], description: 'Sheet of A' });
        expect(ofA.status).toBe(200);
        expect(ofA.body.data).toEqual(expect.objectContaining({ organization_id: orgs.A, user_id: ids.ownerA, state: 'working' }));
        endpoints.A = ofA.body.data.id;
        secrets.A = ofA.body.data.secret;
        const ofB = await create('ownerB', { url: `${base}/b`, events: ['*'] });
        endpoints.B = ofB.body.data.id;
        secrets.B = ofB.body.data.secret;
        expect(ofB.body.data.organization_id).toBe(orgs.B);
        // The super admin, with no company chosen: the destinations of the platform
        expect((await api().get('/webhooks/events').set(as('admin'))).body.data.space).toBe('platform');
        const platform = await create('admin', { url: `${base}/platform`, events: ['*'] });
        expect(platform.body.data.organization_id).toBeNull();
        endpoints.platform = platform.body.data.id;
        secrets.platform = platform.body.data.secret;
        // Only the super admin asks for the ones of the platform
        expect((await api().get('/webhooks/endpoints?space=platform').set(as('ownerA'))).status).toBe(403);

        // An admin of A sees and edits the destination of A, made by the owner
        expect((await api().get('/webhooks/endpoints').set(as('adminA'))).body.data.map((row: any) => row.id)).toEqual([endpoints.A]);
        expect((await api().put(`/webhooks/endpoints/${endpoints.A}`).set(as('adminA')).send({ description: 'Sheet of A (sales)' })).status).toBe(200);
    });

    it('REQUIRED: a destination of company A never receives an event of company B (and the API never shows it)', async () => {
        const from = received.length;
        const payment = { paymentId: 1, reference: 'PAY-A', amount: 700, currency: 'USD', provider: 'fake', flow: 'direct', purpose: 'subscription', planCode: 'pro' };
        // An event of A that names a person of B, and one of B that names a person of A: the company decides, never the person
        await eventBus.publish('payment.succeeded', { ...payment, userId: ids.ownerB, organizationId: orgs.A, context: systemContext() });
        await eventBus.publish('subscription.renewed', { subscriptionId: 9, userId: ids.ownerA, planCode: 'pro', priceId: 1, organizationId: orgs.B, context: systemContext() } as any);
        // An event of no company never reaches a company
        await eventBus.publish('payment.failed', { ...payment, reason: 'card_declined', userId: ids.ownerA, context: systemContext() } as any);
        // A real one: B adds a member
        expect((await api().post('/organization_member/add').set(as('ownerB')).send({ user_id: ids.member })).status).toBe(200);
        await deliverAll();

        const forA = arrivedFor('A', from);
        const forB = arrivedFor('B', from);
        const forPlatform = arrivedFor('platform', from);
        expect(forA.map(body => body.type)).toEqual(['payment.succeeded']);
        expect(forA.every(body => body.data.organizationId === orgs.A)).toBe(true);
        expect(forB.map(body => body.type).sort()).toEqual(['organization.member_added', 'subscription.renewed']);
        expect(forB.every(body => body.data.organizationId === orgs.B)).toBe(true);
        expect(forB.find(body => body.type === 'organization.member_added').data).toEqual(expect.objectContaining({ userId: ids.member, organizationId: orgs.B }));
        // The platform gets everything, of every company
        expect(forPlatform.map(body => body.type).sort()).toEqual(['organization.member_added', 'payment.failed', 'payment.succeeded', 'subscription.renewed']);
        // Nothing addressed to A arrived at the address of B, and the other way round
        expect(received.slice(from).filter(item => item.path === '/a').every(item => JSON.parse(item.body).data.organizationId === orgs.A)).toBe(true);
        expect(received.slice(from).filter(item => item.path === '/b').every(item => JSON.parse(item.body).data.organizationId === orgs.B)).toBe(true);

        // The API of B never shows A: 404, as if it did not exist
        const deliveryOfA = (await api().get(`/webhooks/endpoints/${endpoints.A}/deliveries`).set(as('ownerA'))).body.data[0];
        expect(deliveryOfA).toEqual(expect.objectContaining({ event: 'payment.succeeded', status: 'succeeded', reason: null }));
        expect((await api().get('/webhooks/endpoints').set(as('ownerB'))).body.data.map((row: any) => row.id)).toEqual([endpoints.B]);
        for (const [method, path] of [['get', `/webhooks/endpoints/${endpoints.A}`], ['put', `/webhooks/endpoints/${endpoints.A}`], ['delete', `/webhooks/endpoints/${endpoints.A}`],
                                      ['post', `/webhooks/endpoints/${endpoints.A}/ping`], ['post', `/webhooks/endpoints/${endpoints.A}/rotate_secret`],
                                      ['get', `/webhooks/endpoints/${endpoints.A}/deliveries`], ['get', `/webhooks/deliveries/${deliveryOfA.id}`],
                                      ['post', `/webhooks/deliveries/${deliveryOfA.id}/redeliver`]] as const) {
            const res = await (api() as any)[method](path).set(as('ownerB')).send({ description: 'taken' });
            expect([method, path, res.status]).toEqual([method, path, 404]);
        }
        // The platform does not see the destinations of the companies through the API either (they are theirs)
        expect((await api().get(`/webhooks/endpoints/${endpoints.A}`).set(as('admin'))).status).toBe(404);
        const stored = await (await Database.getInstance()).getRepository(WebhookEndpoint).findOneByOrFail({ id: endpoints.A });
        expect(stored).toEqual(expect.objectContaining({ organization_id: orgs.A, description: 'Sheet of A (sales)', is_active: true }));
    });

    it('the limit is per company', async () => {
        config.WEBHOOKS.MAX_ENDPOINTS_PER_ORGANIZATION = 2;
        try {
            const second = await create('ownerA', { url: `${base}/a2`, events: ['payment.failed'] });
            expect(second.status).toBe(200);
            expect((await create('ownerA', { url: `${base}/a3`, events: ['payment.failed'] })).status).toBe(409);
            expect((await api().get('/webhooks/events').set(as('ownerA'))).body.data.limits).toEqual(expect.objectContaining({ max_endpoints: 2, used: 2 }));
            // B still has room
            const ofB = await create('ownerB', { url: `${base}/b2`, events: ['payment.failed'] });
            expect(ofB.status).toBe(200);
            expect((await api().delete(`/webhooks/endpoints/${second.body.data.id}`).set(as('ownerA'))).status).toBe(200);
            expect((await api().delete(`/webhooks/endpoints/${ofB.body.data.id}`).set(as('ownerB'))).status).toBe(200);
        } finally {
            config.WEBHOOKS.MAX_ENDPOINTS_PER_ORGANIZATION = 10;
        }
    });

    it('a destination that keeps failing pauses by itself after PAUSE_AFTER_FAILURES deliveries and its admins are told', async () => {
        const failing = await create('ownerA', { url: `${base}/fail`, events: ['payment.failed'], description: 'Old server' });
        const id = failing.body.data.id;
        const failed = (n: number) => eventBus.publish('payment.failed', { paymentId: 100 + n, reference: `PAY-F${n}`, userId: ids.ownerA, amount: 700, currency: 'USD',
                                                                         provider: 'fake', flow: 'direct', purpose: 'subscription', planCode: 'pro', reason: 'x',
                                                                         organizationId: orgs.A, context: systemContext() } as any);
        await failed(1);
        await deliverAll();
        const first = (await api().get(`/webhooks/endpoints/${id}`).set(as('ownerA'))).body.data;
        expect(first).toEqual(expect.objectContaining({ state: 'failing', is_active: true, consecutive_failures: 1, failing_since: expect.any(String) }));

        await failed(2);
        await deliverAll();
        const paused = (await api().get(`/webhooks/endpoints/${id}`).set(as('ownerA'))).body.data;
        expect(paused).toEqual(expect.objectContaining({ state: 'paused_by_itself', is_active: false, off_reason: 'failures', consecutive_failures: 2 }));
        const ds = await Database.getInstance();
        const notices = await ds.query("SELECT user_receive, subject FROM user_notifications WHERE notification = 'WEBHOOK_PAUSED' AND user_receive IN (?)", [[ids.ownerA, ids.adminA, ids.member, ids.ownerB]]);
        // The owner and the admin of A; never the member, never B
        expect(notices.map((row: any) => String(row.user_receive)).sort()).toEqual([ids.adminA, ids.ownerA].sort());
        expect(notices[0].subject).not.toContain(base);

        // While paused, nothing new is sent to it, a delivery cannot be sent again, but a test can
        const before = await ds.getRepository(WebhookDelivery).count({ where: { endpoint_id: id } });
        await failed(3);
        await deliverAll();
        expect(await ds.getRepository(WebhookDelivery).count({ where: { endpoint_id: id } })).toBe(before);
        const last = (await api().get(`/webhooks/endpoints/${id}/deliveries`).set(as('ownerA'))).body.data[0];
        expect(last).toEqual(expect.objectContaining({ status: 'failed', attempts: 2, reason: 'answered_error' }));
        const again = await api().post(`/webhooks/deliveries/${last.id}/redeliver`).set(as('ownerA'));
        expect(again.status).toBe(409);
        expect(again.body.data).toEqual(expect.objectContaining({ reason: 'paused' }));
        const test = await api().post(`/webhooks/endpoints/${id}/ping`).set(as('ownerA'));
        expect(test.status).toBe(200);
        await deliverAll();
        expect((await api().get(`/webhooks/deliveries/${test.body.data.id}`).set(as('ownerA'))).body.data).toEqual(expect.objectContaining({ status: 'failed', attempts: 1, reason: 'answered_error' }));

        // Resumed: it starts again with a clean slate
        const resumed = await api().put(`/webhooks/endpoints/${id}`).set(as('ownerA')).send({ is_active: true });
        expect(resumed.body.data).toEqual(expect.objectContaining({ state: 'working', is_active: true, off_reason: null, consecutive_failures: 0, failing_since: null }));
        expect((await api().delete(`/webhooks/endpoints/${id}`).set(as('ownerA'))).status).toBe(200);
    });

    it('the plans decide: a company whose plan does not include webhooks sees "not in plan" and gets nothing', async () => {
        expect(isModuleActive('billing')).toBe(true);
        const ownerPlan = require('@TenshiJS/billing/OwnerPlan');
        const plans = require('@TenshiJS/billing/Plans');
        const realOwnerPlan = ownerPlan.ownerPlanOf;
        const realGetPlan = plans.getPlan;
        jest.spyOn(ownerPlan, 'ownerPlanOf').mockImplementation(async (...args: any[]) => {
            const [ownerId] = args;
            if (ownerId === orgs.A) return { code: `wh-basic-${run}`, quantity: null, perSeat: false, limits: {} };
            if (ownerId === orgs.B) return { code: `wh-pro-${run}`, quantity: null, perSeat: false, limits: {} };
            return realOwnerPlan(...args);
        });
        jest.spyOn(plans, 'getPlan').mockImplementation(async (...args: any[]) => {
            const [code] = args;
            if (code === `wh-basic-${run}`) return { code, features: ['branding'] };
            if (code === `wh-pro-${run}`) return { code, features: ['webhooks'] };
            return realGetPlan(...args);
        });
        config.WEBHOOKS.BY_PLAN = true;
        try {
            expect((await api().get('/webhooks/events').set(as('ownerA'))).body.data.state).toBe('not_in_plan');
            expect((await api().get('/webhooks/events').set(as('ownerB'))).body.data.state).toBe('on');
            const refused = await create('ownerA', { url: `${base}/a4`, events: ['payment.failed'] });
            expect(refused.status).toBe(403);
            expect(refused.body.data).toEqual(expect.objectContaining({ reason: 'not_in_plan', feature: 'webhooks' }));
            expect((await api().post(`/webhooks/endpoints/${endpoints.A}/ping`).set(as('ownerA'))).status).toBe(403);
            // What exists can still be seen and deleted
            expect((await api().get('/webhooks/endpoints').set(as('ownerA'))).status).toBe(200);

            const from = received.length;
            await eventBus.publish('payment.succeeded', { paymentId: 7, reference: 'PAY-PLAN', userId: ids.ownerA, amount: 700, currency: 'USD', provider: 'fake',
                                                          flow: 'direct', purpose: 'subscription', planCode: 'basic', organizationId: orgs.A, context: systemContext() });
            await eventBus.publish('payment.succeeded', { paymentId: 8, reference: 'PAY-PLAN-B', userId: ids.ownerB, amount: 900, currency: 'USD', provider: 'fake',
                                                          flow: 'direct', purpose: 'subscription', planCode: 'pro', organizationId: orgs.B, context: systemContext() });
            await deliverAll();
            expect(arrivedFor('A', from)).toHaveLength(0);
            expect(arrivedFor('B', from).map(body => body.data.reference)).toEqual(['PAY-PLAN-B']);
            // The platform always may
            expect(arrivedFor('platform', from).map(body => body.data.reference).sort()).toEqual(['PAY-PLAN', 'PAY-PLAN-B']);
        } finally {
            config.WEBHOOKS.BY_PLAN = false;
            (ownerPlan.ownerPlanOf as jest.Mock).mockRestore();
            (plans.getPlan as jest.Mock).mockRestore();
        }
    });
});
