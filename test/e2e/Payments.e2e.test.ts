import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { Express } from 'express';
import { In, Like, MoreThanOrEqual } from 'typeorm';

import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { setFileStorage } from '@TenshiJS/services/FileStorage/FileStorageFactory';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Job } from '@TenshiJS/entity/Job';
import { Payment } from '@TenshiJS/entity/Payment';
import { PaymentEvent } from '@TenshiJS/entity/PaymentEvent';
import { PaymentProof } from '@TenshiJS/entity/PaymentProof';
import { Refund } from '@TenshiJS/entity/Refund';
import { Subscription } from '@TenshiJS/entity/Subscription';
import { UsageCounter } from '@TenshiJS/entity/UsageCounter';
import { JobWorker } from '@TenshiJS/queue/JobWorker';
import { FakeProvider, FAKE_TOKENS } from '@TenshiJS/payments/providers/FakeProvider';
import { eventBus } from '@TenshiJS/events/EventBus';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { deleteBillingRecordsOf, deleteNoticesOf, useSamplePlanQuota } from '../support/billing';
import { getPlanCatalog } from '@TenshiJS/billing/PlanCatalog';

/*
    Payments end to end with the fake provider: the four flows (direct with and without 3-D Secure,
    redirect, embedded, manual with a receipt and an admin), their webhooks (signed, stored once,
    processed by the queue), the subscription they start, the quota of the plan, refunds, the state
    machine refusing what does not fit, and the admin routes.
*/

const ROOT = path.resolve(__dirname, '../..');
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const config = ConfigManager.getInstance().getConfig();
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const STORAGE = path.join(ROOT, '.tmp-test', `storage-payments-${run}`);
const emailOf = (who: string) => `${run}-${who}@example.com`;
const SECRET = String(config.PAYMENTS.PROVIDERS.FAKE.WEBHOOK_SECRET);
/** A tiny valid PNG (1x1) as the receipt. */
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');

describeWithDb('e2e: payments with the fake provider (4 flows, webhooks once, subscriptions, quotas, refunds, admin)', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const worker = new JobWorker({ settings: () => ({ ...config.QUEUE, CONCURRENCY: 4, BACKOFF_BASE_MS: 10, BACKOFF_MAX_MS: 20 }) });
    const published: Array<{ name: string; payload: any }> = [];
    let undoSampleQuota: (() => Promise<void>) | null = null;

    beforeAll(async () => {
        config.FILE_STORAGE.PROVIDER = 'local';
        config.FILE_STORAGE.LOCAL.PATH = STORAGE;
        setFileStorage(null);
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        app = await createApp();
        for (const name of ['payment.succeeded', 'payment.failed', 'payment.refunded', 'subscription.activated', 'subscription.canceled'] as const) {
            eventBus.on(name, (payload: any) => { if (Object.values(ids).includes(payload.userId)) published.push({ name, payload }); }, { name: `test:${name}` });
        }
        const ds = await Database.getInstance();
        undoSampleQuota = await useSamplePlanQuota(ds);
        getPlanCatalog().invalidate();
        for (const who of ['direct', 'tds', 'redirect', 'embedded', 'manual', 'free', 'other', 'parallel', 'lost']) {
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
        await worker.stop(2000);
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        const paymentIds = (await ds.getRepository(Payment).find({ where: { user_id: In(userIds) }, select: ['id'] })).map(p => p.id);
        if (paymentIds.length > 0) {
            await ds.getRepository(PaymentEvent).delete({ payment_id: In(paymentIds) });
            await ds.getRepository(Refund).delete({ payment_id: In(paymentIds) });
            await ds.getRepository(PaymentProof).delete({ payment_id: In(paymentIds) });
        }
        await ds.getRepository(PaymentEvent).delete({ provider_event_id: Like(`${run}%`) });
        await ds.getRepository(Payment).delete({ user_id: In(userIds) });
        await deleteBillingRecordsOf(ds, userIds);
        await ds.getRepository(Subscription).delete({ user_id: In(userIds) });
        await ds.getRepository(UsageCounter).delete({ owner_id: In(userIds) });
        await ds.getRepository(Job).delete({ created_date: MoreThanOrEqual(startedAt), type: In(['payments.process_event', 'billing.charge_renewal', 'webhook.deliver']) });
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        // The sessions of the logins of the run
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await deleteNoticesOf(ds, run, startedAt, config.SUPER_ADMIN.USER_EMAIL);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        await undoSampleQuota?.();
        getPlanCatalog().invalidate();
        for (const name of ['payment.succeeded', 'payment.failed', 'payment.refunded', 'subscription.activated', 'subscription.canceled'] as const) {
            eventBus.off(name, `test:${name}`);
        }
        fs.rmSync(STORAGE, { recursive: true, force: true });
        setFileStorage(null);
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    /** A new Idempotency-Key (one per operation, as a front end does) */
    let keySequence = 0;
    const newKey = () => `${run}-key-${++keySequence}`;
    const subscribe = (who: string, body: Record<string, unknown>, key: string | null = newKey()) => {
        const call = api().post('/me/subscription').set(as(who));
        if (key) call.set('Idempotency-Key', key);
        return call.send({ plan_code: 'pro', provider: 'fake', ...body });
    };
    const refund = (id: number, who: string, body: Record<string, unknown> = {}, key: string | null = newKey()) => {
        const call = api().post(`/payments/${id}/refund`).set(as(who));
        if (key) call.set('Idempotency-Key', key);
        return call.send(body);
    };
    /** A webhook of the fake provider, signed with the configured secret (or [secret]). */
    const webhook = (event: { id: string; type: string; data: Record<string, unknown> }, secret: string = SECRET) => {
        const { body, headers } = FakeProvider.signedWebhook(secret, event);
        return api().post('/payments/webhooks/fake').set(headers).send(body);
    };
    const mySubscription = async (who: string) => (await api().get('/me/subscription').set(as(who))).body.data;

    it('GET /plans is public and lists the plans and the providers with their flows', async () => {
        const plans = await api().get('/plans').set('x-api-key', apiKey);
        expect(plans.status).toBe(200);
        expect(plans.body.data.plans.map((plan: any) => plan.code)).toEqual(['free', 'pro']);
        expect(plans.body.data.plans[1]).toEqual(expect.objectContaining({ price: 700, currency: 'USD', price_display: '7.00', interval: 'month' }));
        expect(plans.body.data.payment_providers).toEqual(expect.arrayContaining([
            { name: 'fake', flows: ['direct', 'redirect', 'embedded', 'manual'], renews_automatically: true, saves_card_for_trial: true, public_config: null },
            { name: 'manual', flows: ['manual'], renews_automatically: false, saves_card_for_trial: false, public_config: null }]));
        // Never the ids of the prices at the providers
        expect(JSON.stringify(plans.body)).not.toMatch(/PROVIDER_PRICE_IDS|STRIPE/);
        // Public means without JWT: the API key is still asked, like on every route
        expect((await api().get('/plans')).status).toBe(400);
    });

    it('flow 1, direct: the token of the front end pays at once; the plan starts and its quota grows', async () => {
        const answer = await subscribe('direct', { flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect(answer.status).toBe(200);
        expect(answer.body.data.payment).toEqual(expect.objectContaining({ status: 'succeeded', amount: 700, flow: 'direct', provider: 'fake' }));
        expect(answer.body.data.next_action).toEqual({ type: 'none' });
        expect(answer.body.data.subscription).toEqual(expect.objectContaining({ plan_code: 'pro', status: 'active', has_saved_payment_method: true }));
        expect((await mySubscription('direct')).plan.code).toBe('pro');
        const usage = await api().get('/me/usage').set(as('direct'));
        // Single mode: there is no company, so there are no seats to count
        expect(usage.body.data).toEqual({ plan: 'pro', seats: null, metrics: expect.arrayContaining([expect.objectContaining({ metric: 'exports_per_month', limit: 100, used: 0 })]) });
        expect(published.map(event => event.name)).toEqual(expect.arrayContaining(['payment.succeeded', 'subscription.activated']));
        // The amount always comes from the plan: an amount in the body changes nothing
        const ignored = await subscribe('other', { flow: 'direct', payment_method_token: FAKE_TOKENS.DECLINE, amount: 1 });
        expect(ignored.body.data.payment).toEqual(expect.objectContaining({ amount: 700, status: 'failed', failure_reason: 'card_declined' }));
        expect((await mySubscription('other')).subscription).toBeNull();
    });

    it('flow 1 with 3-D Secure: requires_action with the data for the front end, then the signed webhook finishes it (processed once)', async () => {
        const answer = await subscribe('tds', { flow: 'direct', payment_method_token: FAKE_TOKENS.THREE_DS }, `${run}-tds`);
        expect(answer.body.data.payment.status).toBe('requires_action');
        expect(answer.body.data.next_action).toEqual(expect.objectContaining({ type: 'authenticate', provider: 'fake', client_secret: expect.stringContaining('_secret_fake') }));
        // The same Idempotency-Key answers the same payment
        const again = await subscribe('tds', { flow: 'direct', payment_method_token: FAKE_TOKENS.THREE_DS }, `${run}-tds`);
        expect(again.body.data.payment.id).toBe(answer.body.data.payment.id);

        const payment = await (await Database.getInstance()).getRepository(Payment).findOneByOrFail({ id: answer.body.data.payment.id });
        const event = { id: `${run}-evt-tds`, type: 'payment.succeeded', data: { payment_id: payment.provider_payment_id, amount: 700, currency: 'USD' } };
        const first = await webhook(event);
        expect(first.status).toBe(200);
        expect(first.body.data).toEqual({ received: 1, duplicates: 0 });
        const repeated = await webhook(event);
        expect(repeated.body.data).toEqual({ received: 0, duplicates: 1 });
        expect(repeated.body.info).toMatch(/only once/);
        await worker.runUntilIdle();
        const ds = await Database.getInstance();
        expect(await ds.getRepository(PaymentEvent).count({ where: { provider: 'fake', provider_event_id: `${run}-evt-tds` } })).toBe(1);
        expect((await ds.getRepository(PaymentEvent).findOneByOrFail({ provider_event_id: `${run}-evt-tds` })).status).toBe('processed');
        expect((await api().get(`/me/payments/${payment.id}`).set(as('tds'))).body.data).toEqual(expect.objectContaining({ status: 'succeeded', next_action: { type: 'none' } }));
        expect((await mySubscription('tds')).subscription.status).toBe('active');
    });

    it('flow 2, redirect: next_action redirect, the webhook confirms it and the subscription starts', async () => {
        const answer = await subscribe('redirect', { flow: 'redirect' });
        expect(answer.body.data.payment.status).toBe('pending');
        expect(answer.body.data.next_action).toEqual({ type: 'redirect', url: expect.stringMatching(/\/payments\/fake\/checkout\?payment=fake_pay_/) });
        expect((await mySubscription('redirect')).subscription).toBeNull();
        // Coming back before the webhook: confirm reads the provider (still pending)
        const confirm = await api().post(`/me/payments/${answer.body.data.payment.id}/confirm`).set(as('redirect'));
        expect(confirm.body.data.status).toBe('pending');
        const payment = await (await Database.getInstance()).getRepository(Payment).findOneByOrFail({ id: answer.body.data.payment.id });
        await webhook({ id: `${run}-evt-redirect`, type: 'payment.succeeded', data: { payment_id: payment.provider_payment_id, reference: payment.reference } });
        await worker.runUntilIdle();
        expect((await mySubscription('redirect')).subscription).toEqual(expect.objectContaining({ plan_code: 'pro', status: 'active' }));
        expect((await api().post(`/me/payments/${payment.id}/confirm`).set(as('redirect'))).body.data.status).toBe('succeeded');
    });

    it('flow 3, embedded: the client secret for the widget; a webhook confirms it', async () => {
        const answer = await subscribe('embedded', { flow: 'embedded' });
        expect(answer.body.data.next_action).toEqual(expect.objectContaining({ type: 'embedded', provider: 'fake', client_secret: expect.any(String),
                                                                              iframe_url: expect.stringContaining('/embedded?payment=') }));
        const payment = await (await Database.getInstance()).getRepository(Payment).findOneByOrFail({ id: answer.body.data.payment.id });
        await webhook({ id: `${run}-evt-embedded`, type: 'payment.succeeded', data: { reference: payment.reference } });
        await worker.runUntilIdle();
        expect((await mySubscription('embedded')).subscription.status).toBe('active');
    });

    it('flow 4, manual (SINPE Movil): instructions with the reference, a receipt, and the admin approves; another one is rejected', async () => {
        const answer = await subscribe('manual', { provider: 'manual', manual_method: 'SINPE_MOVIL' });
        expect(answer.body.data.payment).toEqual(expect.objectContaining({ status: 'pending', flow: 'manual', provider: 'manual' }));
        const action = answer.body.data.next_action;
        expect(action).toEqual(expect.objectContaining({ type: 'manual_instructions', method: 'SINPE_MOVIL', amount: 700, amount_display: '7.00 USD',
            reference: answer.body.data.payment.reference, upload_url: `/me/payments/${answer.body.data.payment.id}/proof` }));
        expect(action.instructions).toEqual(expect.objectContaining({ phone: '8888-0000', account_name: 'Empresa Ejemplo S.A.' }));
        const id = answer.body.data.payment.id;

        // Nothing to approve before... an invalid receipt and a receipt of somebody else are refused
        expect((await api().post(`/me/payments/${id}/proof`).set(as('manual')).attach('file', Buffer.from('not an image'), { filename: 'x.txt', contentType: 'text/plain' })).status).toBe(400);
        expect((await api().post(`/me/payments/${id}/proof`).set(as('manual'))).status).toBe(400);
        expect((await api().post(`/me/payments/${id}/proof`).set(as('other')).attach('file', PNG, { filename: 'r.png', contentType: 'image/png' })).status).toBe(404);
        const proof = await api().post(`/me/payments/${id}/proof`).set(as('manual')).attach('file', PNG, { filename: 'comprobante sinpe.png', contentType: 'image/png' });
        expect(proof.status).toBe(200);
        expect(proof.body.data).toEqual(expect.objectContaining({ status: 'submitted', file_name: 'comprobante_sinpe.png', size: PNG.length }));
        const file = await api().get(`/me/payments/${id}/proofs/${proof.body.data.id}/file`).set(as('manual')).buffer(true).parse((res, cb) => {
            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => chunks.push(chunk));
            res.on('end', () => cb(null, Buffer.concat(chunks)));
        });
        expect(file.status).toBe(200);
        expect(Buffer.compare(file.body, PNG)).toBe(0);
        expect((await api().get(`/payments/${id}/proofs/${proof.body.data.id}/file`).set(as('admin'))).status).toBe(200);
        expect((await api().get(`/me/payments/${id}/proofs/999999/file`).set(as('manual'))).status).toBe(404);

        // A customer cannot approve; the admin can
        expect((await api().post(`/payments/${id}/approve`).set(as('manual'))).status).toBe(403);
        const approved = await api().post(`/payments/${id}/approve`).set(as('admin')).send({ note: 'received in the bank statement' });
        expect(approved.status).toBe(200);
        expect(approved.body.data.status).toBe('succeeded');
        expect((await mySubscription('manual')).subscription.status).toBe('active');
        expect((await api().post(`/payments/${id}/approve`).set(as('admin'))).status).toBe(409);
        expect((await api().post(`/me/payments/${id}/proof`).set(as('manual')).attach('file', PNG, { filename: 'r.png', contentType: 'image/png' })).status).toBe(409);

        const second = await subscribe('other', { provider: 'manual', manual_method: 'BANK_TRANSFER' });
        expect(second.body.data.next_action.instructions).toEqual(expect.objectContaining({ iban: 'CR00000000000000000000' }));
        const rejected = await api().post(`/payments/${second.body.data.payment.id}/reject`).set(as('admin')).send({ reason: 'no transfer arrived' });
        expect(rejected.body.data).toEqual(expect.objectContaining({ status: 'failed', failure_reason: 'rejected: no transfer arrived' }));
        // Approving a payment that is not manual is refused
        const direct = (await api().get('/me/payments').set(as('direct'))).body.data[0];
        expect((await api().post(`/payments/${direct.id}/approve`).set(as('admin'))).status).toBe(400);
        expect((await subscribe('manual', { provider: 'manual', manual_method: 'CASH' })).status).toBe(400);

        // The manual confirmations are always audited, as security events (who approved and the note)
        const audit = await (await Database.getInstance()).getRepository(AuditLog).find({ where: { entity: 'Payment', entity_id: In([String(id), String(second.body.data.payment.id)]) } });
        const approval = audit.find(row => row.action === 'payment.manual_approved');
        expect(approval).toEqual(expect.objectContaining({ entity_id: String(id) }));
        expect(Number(approval?.is_security)).toBe(1);
        expect(JSON.parse(String(approval?.changes))).toEqual({ note: 'received in the bank statement' });
        expect(audit.map(row => row.action)).toContain('payment.manual_rejected');
    });

    it('webhooks: a wrong signature, an unknown or disabled provider and a body without id are refused', async () => {
        expect((await webhook({ id: `${run}-x`, type: 'payment.succeeded', data: {} }, 'wrong secret')).status).toBe(400);
        expect((await api().post('/payments/webhooks/fake').send('{}')).status).toBe(400);
        expect((await api().post('/payments/webhooks/unknown').send('{}')).status).toBe(404);
        // Stripe is off in the development configuration
        expect((await api().post('/payments/webhooks/stripe').send('{}')).status).toBe(404);
        expect((await api().post('/payments/webhooks/manual').send('{}')).status).toBe(404);
        expect((await webhook({ id: '', type: 'payment.succeeded', data: {} })).status).toBe(400);
        // An event for no payment is stored and ignored
        await webhook({ id: `${run}-evt-nobody`, type: 'payment.succeeded', data: { payment_id: 'fake_pay_nobody' } });
        await webhook({ id: `${run}-evt-other-type`, type: 'customer.created', data: {} });
        await worker.runUntilIdle();
        const ds = await Database.getInstance();
        expect((await ds.getRepository(PaymentEvent).findOneByOrFail({ provider_event_id: `${run}-evt-nobody` })).status).toBe('ignored');
        expect((await ds.getRepository(PaymentEvent).findOneByOrFail({ provider_event_id: `${run}-evt-other-type` })).status).toBe('ignored');
    });

    it('the state machine refuses what does not fit: a late failure after success, a refund of a pending payment, a cancel of a paid one', async () => {
        const ds = await Database.getInstance();
        const paid = await ds.getRepository(Payment).findOneByOrFail({ user_id: ids.redirect, status: 'succeeded' });
        await webhook({ id: `${run}-evt-late`, type: 'payment.failed', data: { payment_id: paid.provider_payment_id, reason: 'card_declined' } });
        await worker.runUntilIdle();
        expect((await ds.getRepository(Payment).findOneByOrFail({ id: paid.id })).status).toBe('succeeded');
        expect((await ds.getRepository(PaymentEvent).findOneByOrFail({ provider_event_id: `${run}-evt-late` }))).toEqual(
            expect.objectContaining({ status: 'ignored', error: 'A payment cannot go from succeeded to failed' }));
        expect((await api().post(`/me/payments/${paid.id}/cancel`).set(as('redirect'))).status).toBe(409);

        const pending = await subscribe('free', { flow: 'redirect' });
        expect((await refund(pending.body.data.payment.id, 'admin')).status).toBe(409);
        const canceled = await api().post(`/me/payments/${pending.body.data.payment.id}/cancel`).set(as('free'));
        expect(canceled.body.data).toEqual(expect.objectContaining({ status: 'canceled', failure_reason: 'canceled_by_user' }));
        // A payment of another user does not exist for this one
        expect((await api().get(`/me/payments/${paid.id}`).set(as('free'))).status).toBe(404);
        expect((await api().get('/me/payments/abc').set(as('free'))).status).toBe(400);
    });

    it('refunds: partial, then the rest; more than what is left is refused; payment.refunded is published', async () => {
        const ds = await Database.getInstance();
        const paid = await ds.getRepository(Payment).findOneByOrFail({ user_id: ids.embedded, status: 'succeeded' });
        expect((await refund(paid.id, 'embedded', { amount: 100 })).status).toBe(403);
        const partial = await refund(paid.id, 'admin', { amount: 200, reason: 'goodwill' });
        expect(partial.status).toBe(200);
        expect(partial.body.data.payment).toEqual(expect.objectContaining({ status: 'partially_refunded', amount_refunded: 200 }));
        expect((await refund(paid.id, 'admin', { amount: 600 })).status).toBe(400);
        expect((await refund(paid.id, 'admin', { amount: 1.5 })).status).toBe(400);
        const rest = await refund(paid.id, 'admin', {});
        expect(rest.body.data.payment).toEqual(expect.objectContaining({ status: 'refunded', amount_refunded: 700 }));
        expect(published.filter(event => event.name === 'payment.refunded').map(event => event.payload.full)).toEqual([false, true]);
        // A refund made at the provider's dashboard arrives by webhook and is registered once
        const other = await ds.getRepository(Payment).findOneByOrFail({ user_id: ids.tds, status: 'succeeded' });
        await webhook({ id: `${run}-evt-refund`, type: 'refund.succeeded', data: { payment_id: other.provider_payment_id, refund_amount: 300, refund_id: 're_1' } });
        await worker.runUntilIdle();
        expect((await ds.getRepository(Payment).findOneByOrFail({ id: other.id }))).toEqual(expect.objectContaining({ status: 'partially_refunded', amount_refunded: 300 }));

        const detail = await api().get(`/payments/${paid.id}`).set(as('admin'));
        expect(detail.body.data.refunds.map((refund: any) => refund.amount)).toEqual([200, 500]);
        expect(detail.body.data).not.toHaveProperty('next_action');
        const detailOther = await api().get(`/payments/${other.id}`).set(as('admin'));
        expect(detailOther.body.data.events.map((event: any) => event.status)).toEqual(expect.arrayContaining(['processed']));
    });

    it('A1, no double charges: without Idempotency-Key nothing is created (400); the same key with another request is 422', async () => {
        const ds = await Database.getInstance();
        const before = await ds.getRepository(Payment).count({ where: { user_id: ids.parallel } });
        const missing = await subscribe('parallel', { flow: 'redirect' }, null);
        expect(missing.status).toBe(400);
        expect(missing.body.info).toMatch(/Idempotency-Key/);
        const key = `${run}-same-key`;
        expect((await subscribe('parallel', { flow: 'redirect' }, key)).status).toBe(200);
        const otherBody = await subscribe('parallel', { flow: 'embedded' }, key);
        expect(otherBody.status).toBe(422);
        expect(otherBody.body.info).toMatch(/already used with a different request/);
        expect(await ds.getRepository(Payment).count({ where: { user_id: ids.parallel } })).toBe(before + 1);
        // The pending payment of this test is canceled (the next tests start from a clean state)
        const pending = await ds.getRepository(Payment).findOneByOrFail({ user_id: ids.parallel, status: 'pending' });
        expect((await api().post(`/me/payments/${pending.id}/cancel`).set(as('parallel'))).status).toBe(200);
    });

    it('A1, a payment with no clear answer stays unknown, and another payment is refused with 409 reason payment_being_verified (do not pay again)', async () => {
        const lost = await subscribe('lost', { flow: 'direct', payment_method_token: FAKE_TOKENS.TIMEOUT });
        expect(lost.status).toBe(200);
        expect(lost.body.data.payment).toEqual(expect.objectContaining({ status: 'unknown' }));
        const again = await subscribe('lost', { flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect(again.status).toBe(409);
        expect(again.body.data).toEqual(expect.objectContaining({ reason: 'payment_being_verified' }));
    });

    it('A1, no double charges: 10 identical requests at the same time give 1 payment, and 10 identical refunds give 1 refund', async () => {
        const ds = await Database.getInstance();
        const key = `${run}-parallel-direct`;
        const before = await ds.getRepository(Payment).count({ where: { user_id: ids.parallel } });
        const answers = await Promise.all(Array.from({ length: 10 }, () =>
            subscribe('parallel', { flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS }, key)));
        expect(answers.map(answer => answer.status)).toEqual(Array(10).fill(200));
        const paymentIds = new Set(answers.map(answer => answer.body.data.payment.id));
        expect(paymentIds.size).toBe(1);
        expect(await ds.getRepository(Payment).count({ where: { user_id: ids.parallel } })).toBe(before + 1);
        const [paymentId] = [...paymentIds];
        expect(await ds.getRepository(Payment).findOneByOrFail({ id: paymentId })).toEqual(expect.objectContaining({ status: 'succeeded' }));

        const refundKey = `${run}-parallel-refund`;
        const refunds = await Promise.all(Array.from({ length: 10 }, () => refund(paymentId, 'admin', { reason: 'double click' }, refundKey)));
        expect(refunds.map(answer => answer.status)).toEqual(Array(10).fill(200));
        expect(new Set(refunds.map(answer => answer.body.data.refund.id)).size).toBe(1);
        expect(await ds.getRepository(Refund).count({ where: { payment_id: paymentId } })).toBe(1);
        expect(await ds.getRepository(Payment).findOneByOrFail({ id: paymentId })).toEqual(expect.objectContaining({ status: 'refunded', amount_refunded: 700 }));
        expect(published.filter(event => event.name === 'payment.refunded' && event.payload.paymentId === paymentId)).toHaveLength(1);
        // The same key for another amount is refused; without a key nothing is refunded
        expect((await refund(paymentId, 'admin', { amount: 100 }, refundKey)).status).toBe(422);
        expect((await refund(paymentId, 'admin', {}, null)).status).toBe(400);
    });

    it('A1, no double refunds: 10 refunds of everything with different keys at the same time refund it once', async () => {
        const ds = await Database.getInstance();
        const paid = await subscribe('parallel', { flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        const paymentId = paid.body.data.payment.id;
        expect(paid.body.data.payment.status).toBe('succeeded');
        const answers = await Promise.all(Array.from({ length: 10 }, () => refund(paymentId, 'admin')));
        const statuses = answers.map(answer => answer.status);
        expect(statuses.filter(status => status === 200)).toHaveLength(1);
        // The others find nothing left (the first one counts while it waits for the provider) or a refunded payment
        expect(statuses.filter(status => status !== 200).every(status => status === 400 || status === 409)).toBe(true);
        expect(await ds.getRepository(Refund).count({ where: { payment_id: paymentId } })).toBe(1);
        expect(await ds.getRepository(Payment).findOneByOrFail({ id: paymentId })).toEqual(expect.objectContaining({ status: 'refunded', amount_refunded: 700 }));
    });

    it('A1, a manual payment approved by 5 admins at the same time succeeds once and starts the plan once', async () => {
        const answer = await subscribe('parallel', { provider: 'manual', manual_method: 'SINPE_MOVIL' });
        const id = answer.body.data.payment.id;
        // A failure of this step must say why (the answer has the reference of the log), never only "expected 200"
        const uploaded = await api().post(`/me/payments/${id}/proof`).set(as('parallel')).attach('file', PNG, { filename: 'r.png', contentType: 'image/png' });
        if (uploaded.status !== 200) throw new Error(`the receipt was not accepted: ${uploaded.status} ${JSON.stringify(uploaded.body)}`);
        const activatedBefore = published.filter(event => event.name === 'subscription.activated' && event.payload.userId === ids.parallel).length;
        const approvals = await Promise.all(Array.from({ length: 5 }, () => api().post(`/payments/${id}/approve`).set(as('admin')).send({ note: 'seen' })));
        const statuses = approvals.map(approval => approval.status).sort();
        expect(statuses).toEqual([200, 409, 409, 409, 409]);
        const succeeded = published.filter(event => event.name === 'payment.succeeded' && event.payload.paymentId === id);
        expect(succeeded).toHaveLength(1);
        const activated = published.filter(event => event.name === 'subscription.activated' && event.payload.userId === ids.parallel).length;
        expect(activated - activatedBefore).toBeLessThanOrEqual(1);
        const detail = await api().get(`/payments/${id}`).set(as('admin'));
        expect(detail.body.data.proofs.map((proof: any) => proof.status)).toEqual(['approved']);
    });

    it('the admin lists payments and subscriptions with filters, assigns and changes a plan; a customer gets 403', async () => {
        const list = await api().get(`/payments?user_id=${ids.direct}&status=succeeded&provider=fake&flow=direct`).set(as('admin'));
        expect(list.status).toBe(200);
        expect(list.body.data).toHaveLength(1);
        expect(list.body.pagination).toEqual(expect.objectContaining({ total: 1 }));
        // 2.1w: who paid it. In single mode the payment is of the person, with no company
        expect(list.body.data[0]).toEqual(expect.objectContaining({ organization: null, payer: expect.objectContaining({ id: ids.direct, email: expect.any(String) }) }));
        expect(list.body.data[0].plan_name).toBe('Pro');
        // Who paid is found by a part of the email, never by a code; a % is a letter, not "everything"
        const email = String(list.body.data[0].payer.email);
        const found = await api().get(`/payments?payer=${encodeURIComponent(email.slice(0, email.indexOf('@')))}&provider=fake&flow=direct`).set(as('admin'));
        expect(found.body.data.map((row: any) => row.user_id)).toContain(ids.direct);
        expect((await api().get('/payments?payer=%25%25%25').set(as('admin'))).body.data).toEqual([]);
        expect((await api().get('/payments?status=nonsense').set(as('admin'))).status).toBe(400);
        expect((await api().get('/payments').set(as('direct'))).status).toBe(403);
        expect((await api().get('/payments/999999999').set(as('admin'))).status).toBe(404);

        const subscriptions = await api().get(`/subscriptions?user_id=${ids.direct}&status=active&plan_code=pro`).set(as('admin'));
        expect(subscriptions.body.data).toHaveLength(1);
        expect((await api().get('/subscriptions').set(as('direct'))).status).toBe(403);
        const id = subscriptions.body.data[0].id;
        const extended = await api().put(`/subscriptions/${id}`).set(as('admin')).send({ current_period_end: '2030-01-01T00:00:00Z', cancel_at_period_end: true });
        expect(extended.body.data).toEqual(expect.objectContaining({ cancel_at_period_end: true, current_period_end: '2030-01-01T00:00:00.000Z' }));
        expect((await api().put(`/subscriptions/${id}`).set(as('admin')).send({ plan_code: 'nope' })).status).toBe(400);
        // It is paid: its plan goes with what is charged (2.1r; the complimentary ones: SubscriptionComplimentary.e2e.test.ts)
        expect((await api().put(`/subscriptions/${id}`).set(as('admin')).send({ plan_code: 'free' })).body.data).toEqual(expect.objectContaining({ reason: 'paid_subscription' }));
        expect((await api().put(`/subscriptions/${id}`).set(as('admin')).send({ status: 'active' })).status).toBe(400);
        expect((await api().put(`/subscriptions/${id}`).set(as('admin')).send({ current_period_end: 'not a date' })).status).toBe(400);
        expect((await api().put(`/subscriptions/${id}`).set(as('admin')).send({ cancel_at_period_end: 'yes' })).status).toBe(400);
        expect((await api().put('/subscriptions/999999999').set(as('admin')).send({})).status).toBe(404);
        const ended = await api().put(`/subscriptions/${id}`).set(as('admin')).send({ status: 'canceled' });
        expect(ended.body.data).toEqual(expect.objectContaining({ status: 'canceled' }));
        expect((await api().put(`/subscriptions/${id}`).set(as('admin')).send({ status: 'expired' })).status).toBe(400);
        expect((await mySubscription('direct')).plan.code).toBe('free');

        const assigned = await api().post('/subscriptions').set(as('admin')).send({ user_id: ids.direct, plan_code: 'pro', current_period_end: '2031-01-01T00:00:00Z' });
        expect(assigned.body.data).toEqual(expect.objectContaining({ plan_code: 'pro', status: 'active', provider: null }));
        expect((await api().post('/subscriptions').set(as('admin')).send({ user_id: ids.direct, plan_code: 'nope' })).status).toBe(400);
        expect((await api().post('/subscriptions').set(as('admin')).send({ plan_code: 'pro' })).status).toBe(400);
        expect((await api().post('/subscriptions').set(as('admin')).send({ user_id: '00000000-0000-4000-8000-000000000000', plan_code: 'pro' })).status).toBe(400);
        expect((await api().post('/subscriptions').set(as('direct')).send({ user_id: ids.direct, plan_code: 'pro' })).status).toBe(403);
    });

    it('a quota of the plan: the free plan allows 5 exports a month, then 402 with the headers; the user cancels its plan', async () => {
        const call = () => api().post('/examples/quota/export').set(as('free'));
        const first = await call();
        expect(first.status).toBe(200);
        expect(first.headers['x-quota-limit']).toBe('5');
        expect(first.headers['x-quota-remaining']).toBe('4');
        expect(new Date(first.headers['x-quota-reset']).getUTCDate()).toBe(1);
        for (let left = 3; left >= 0; left--) expect((await call()).headers['x-quota-remaining']).toBe(String(left));
        const refused = await call();
        expect(refused.status).toBe(402);
        expect(refused.body.info).toMatch(/upgrade your plan/);
        expect(refused.body.data).toEqual({ reason: 'quota_exceeded', metric: 'exports_per_month', limit: 5, resets_at: first.headers['x-quota-reset'] });
        const exports = (await api().get('/me/usage').set(as('free'))).body.data.metrics.find((metric: any) => metric.metric === 'exports_per_month');
        expect(exports).toEqual(expect.objectContaining({ used: 5, remaining: 0 }));
        // A pro user has room (100)
        expect((await api().post('/examples/quota/export').set(as('redirect'))).headers['x-quota-limit']).toBe('100');

        const canceled = await api().post('/me/subscription/cancel').set(as('redirect'));
        expect(canceled.body.data).toEqual(expect.objectContaining({ cancel_at_period_end: true, status: 'active' }));
        expect((await api().post('/me/subscription/cancel').set(as('redirect'))).status).toBe(409);
        expect((await api().post('/me/subscription/cancel').set(as('free'))).status).toBe(404);
        expect(published.some(event => event.name === 'subscription.canceled' && event.payload.atPeriodEnd === true)).toBe(true);
        // The plans that cannot be bought
        expect((await subscribe('free', { plan_code: 'free' })).status).toBe(400);
        expect((await subscribe('free', { plan_code: 'nope' })).status).toBe(400);
        expect((await subscribe('free', { flow: 'telepathy' })).status).toBe(400);
        expect((await subscribe('free', { provider: 'stripe' })).status).toBe(404);
        expect((await subscribe('free', { flow: 'direct', payment_method_token: 'a card number' })).status).toBe(400);
        expect((await api().get('/me/payments').set(as('free'))).body.pagination.total).toBeGreaterThanOrEqual(1);
    });

    it('MODULES.payments false: the payment routes answer 404 with a message (no restart)', async () => {
        config.MODULES.payments = false;
        try {
            const off = await api().get('/me/payments').set(as('free'));
            expect(off.status).toBe(404);
            expect(off.body.info).toMatch(/MODULES.payments/);
            expect((await api().post('/payments/webhooks/fake').send('{}')).status).toBe(404);
            expect((await subscribe('free', { flow: 'redirect' })).status).toBe(404);
            expect((await api().get('/plans').set('x-api-key', apiKey)).body.data.payment_providers).toEqual([]);
        } finally {
            config.MODULES.payments = true;
        }
    });
});
