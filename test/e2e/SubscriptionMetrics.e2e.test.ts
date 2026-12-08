import request from 'supertest';
import { Express } from 'express';
import { In, Like, MoreThanOrEqual } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Log } from '@TenshiJS/entity/Log';
import { Payment } from '@TenshiJS/entity/Payment';
import { Subscription } from '@TenshiJS/entity/Subscription';
import { FAKE_TOKENS } from '@TenshiJS/payments/providers/FakeProvider';
import { SubscriptionRepository } from '@TenshiJS/billing/SubscriptionRepository';
import { SubscriptionService } from '@TenshiJS/billing/SubscriptionService';
import { CANCEL_REASONS } from '@TenshiJS/events/TenshiEvents';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { deleteBillingRecordsOf } from '../support/billing';

/*
    end to end (single mode), phase 2.1o: the reason of a cancel is kept in the subscription (and cleared by a resume), the platform reads the
    business metrics (a customer gets a 403, a bad range a 400), a cancel with a reason shows in churned_by_reason, and the form of the cancel
    gets its list from GET /app/capabilities. The company admin of multi-tenant mode is in BillingMulti.e2e.test.ts. It only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const PEOPLE = ['leaver', 'resumer', 'quiet'];

describeWithDb('e2e: the reason of a cancel and the business metrics (2.1o)', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    let keySequence = 0;
    const newKey = () => `${run}-key-${++keySequence}`;
    let ticks = 0;
    // The answer may be kept 60 seconds (module cache): each ask has its own "to", a second later than the one before
    const metrics = async (who: string = 'admin', extra: string = '') =>
        api().get(`/subscriptions/metrics?from=${encodeURIComponent(new Date(startedAt.getTime() - 3_600_000).toISOString())}&to=${encodeURIComponent(new Date(Date.now() + 3_600_000 + (++ticks) * 1000).toISOString())}${extra}`).set(as(who));
    const row = async (who: string) => (await (await Database.getInstance()).getRepository(Subscription).find({ where: { user_id: ids[who] }, order: { id: 'DESC' } }))[0];
    const buy = async (who: string) => {
        const bought = await api().post('/me/subscription').set(as(who)).set('Idempotency-Key', newKey())
            .send({ plan_code: 'pro', provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect(bought.status).toBe(200);
    };

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        app = await createApp();
        const ds = await Database.getInstance();
        for (const who of PEOPLE) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
        }
        const login = async (email: string, password: string) =>
            (await api().post('/auth/login').set('x-api-key', apiKey).send({ email, password })).body.data.access_token;
        tokens.admin = await login(config.SUPER_ADMIN.USER_EMAIL, config.SUPER_ADMIN.PASSWORD);
        for (const who of PEOPLE) tokens[who] = await login(emailOf(who), PASSWORD);
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        await deleteBillingRecordsOf(ds, userIds);
        await ds.query('DELETE FROM refunds WHERE payment_id IN (SELECT id FROM payments WHERE user_id IN (?))', [userIds]);
        await ds.getRepository(Payment).delete({ user_id: In(userIds) });
        await ds.getRepository(Subscription).delete({ user_id: In(userIds) });
        await ds.query('DELETE FROM jobs WHERE created_date >= ? AND type IN (?)', [startedAt, ['payments.process_event', 'billing.charge_renewal', 'webhook.deliver']]);
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    it('the metrics are the platform\'s: a customer gets a 403, without a token it is refused, and the super admin the typed answer', async () => {
        expect((await metrics('quiet')).status).toBe(403);
        expect((await api().get('/subscriptions/metrics').set('x-api-key', apiKey)).status).toBeGreaterThanOrEqual(400);
        expect((await api().get('/subscriptions/metrics').set('x-api-key', apiKey)).status).toBeLessThan(500);
        const answer = await metrics();
        expect(answer.status).toBe(200);
        expect(answer.body.data).toEqual(expect.objectContaining({
            tenancy: 'single', counted_by: 'user', mrr_past_due: 'include',
            counts: expect.objectContaining({ active: expect.any(Number), trialing: expect.any(Number), past_due: expect.any(Number), cancel_scheduled: expect.any(Number), paused: expect.any(Number) }),
        }));
        expect(answer.body.data.series).toHaveLength(12);
        expect(Object.keys(answer.body.data.churned_by_reason)).toEqual(expect.arrayContaining([...CANCEL_REASONS, 'unknown', 'expired_unpaid', 'organization_closed', 'admin']));
        // Every amount is by currency: an object of whole numbers, never a number
        for (const money of [answer.body.data.mrr, answer.body.data.arr, answer.body.data.revenue]) {
            expect(typeof money).toBe('object');
            for (const value of Object.values(money)) expect(Number.isInteger(value)).toBe(true);
        }
    });

    it('a bad from, to or mrr_past_due is a 400 that names the field, and a range of more than 366 days too', async () => {
        const bad = async (query: string) => (await api().get(`/subscriptions/metrics?${query}`).set(as('admin')));
        const from = await bad('from=yesterday');
        expect(from.status).toBe(400);
        expect(JSON.stringify(from.body)).toContain('from');
        expect((await bad('to=tomorrow')).status).toBe(400);
        expect((await bad('from=2026-12-31&to=2026-12-01')).status).toBe(400);
        expect((await bad('from=2020-01-01&to=2026-12-01')).status).toBe(400);
        expect((await bad('mrr_past_due=maybe')).status).toBe(400);
        expect((await bad('from=2026-12-01&to=2026-12-07&mrr_past_due=exclude')).status).toBe(200);
    });

    it('cancel with a reason and a comment: they are kept in the subscription, and the metrics count it by reason when it ends', async () => {
        await buy('leaver');
        const before = (await metrics()).body.data;
        expect((await api().post('/me/subscription/cancel').set(as('leaver')).send({ reason: 'nonsense' })).status).toBe(400);
        expect((await row('leaver')).cancel_reason).toBeNull();
        expect((await api().post('/me/subscription/cancel').set(as('leaver')).send({ reason: 'switching', comment: `  ${'y'.repeat(600)}  ` })).status).toBe(200);
        const canceled = await row('leaver');
        expect(canceled.cancel_reason).toBe('switching');
        expect(canceled.cancel_comment).toHaveLength(500);

        // It is scheduled, not ended: the cancel counts as cancel_scheduled now and as churn when the period ends
        const scheduled = (await metrics()).body.data;
        expect(scheduled.counts.cancel_scheduled - before.counts.cancel_scheduled).toBe(1);
        expect(scheduled.churned_by_reason.switching - before.churned_by_reason.switching).toBe(0);

        const ds = await Database.getInstance();
        await ds.query('UPDATE subscriptions SET current_period_end = ? WHERE id = ?', [new Date(Date.now() - 60_000), canceled.id]);
        const maintenance = await new SubscriptionService(new SubscriptionRepository()).runMaintenance();
        await maintenance.events.publish();
        const ended = await row('leaver');
        expect(ended).toEqual(expect.objectContaining({ status: 'canceled', cancel_reason: 'switching' }));

        const after = (await metrics()).body.data;
        expect(after.churned_by_reason.switching - before.churned_by_reason.switching).toBe(1);
        expect(after.churned - before.churned).toBe(1);
        expect(after.counts.cancel_scheduled - before.counts.cancel_scheduled).toBe(0);
    });

    it('a cancel with no body has no reason (unknown); a resume clears the reason and the comment of the row, and the audit keeps them', async () => {
        await buy('resumer');
        expect((await api().post('/me/subscription/cancel').set(as('resumer')).send({ reason: 'too_expensive', comment: 'Too much' })).status).toBe(200);
        expect(await row('resumer')).toEqual(expect.objectContaining({ cancel_at_period_end: true, cancel_reason: 'too_expensive', cancel_comment: 'Too much' }));
        const resumed = await api().post('/me/subscription/resume').set(as('resumer'));
        expect(resumed.status).toBe(200);
        expect(await row('resumer')).toEqual(expect.objectContaining({ cancel_at_period_end: false, canceled_at: null, cancel_reason: null, cancel_comment: null }));

        // Canceled again with no body: no reason at all
        expect((await api().post('/me/subscription/cancel').set(as('resumer'))).status).toBe(200);
        expect(await row('resumer')).toEqual(expect.objectContaining({ cancel_at_period_end: true, cancel_reason: null, cancel_comment: null }));
        // The platform ending it now says why (admin), and a reason the owner gave is never replaced
        const ds = await Database.getInstance();
        const ended = await api().put(`/subscriptions/${(await row('resumer')).id}`).set(as('admin')).send({ status: 'canceled' });
        expect(ended.status).toBe(200);
        expect(await row('resumer')).toEqual(expect.objectContaining({ status: 'canceled', cancel_reason: 'admin' }));

        const audited = (await ds.getRepository(AuditLog).find({ where: { action: 'subscription.canceled' } }))
            .map(entry => JSON.parse(String(entry.changes))).filter(changes => changes.reason === 'too_expensive');
        expect(audited.length).toBeGreaterThanOrEqual(1);
    });

    it('GET /app/capabilities gives the form of the cancel its reasons: the one list of the backend', async () => {
        const capabilities = await api().get('/app/capabilities').set('x-api-key', apiKey);
        expect(capabilities.status).toBe(200);
        expect(capabilities.body.data.billing.cancel_reasons).toEqual([...CANCEL_REASONS]);
        // The same names the cancel validates: the last of the list is accepted (the others were in the tests above and in BillingPlans)
        await buy('quiet');
        const reasons: string[] = capabilities.body.data.billing.cancel_reasons;
        expect((await api().post('/me/subscription/cancel').set(as('quiet')).send({ reason: reasons[reasons.length - 1] })).status).toBe(200);
        expect((await row('quiet')).cancel_reason).toBe('other');
    });
});
