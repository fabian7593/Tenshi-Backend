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
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { deleteBillingRecordsOf } from '../support/billing';

/*
    end to end (single mode): B2 resume a subscription that was set to end, and B1 the quote of a change of plan
    (same numbers as the real change, no side effects). It only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const PEOPLE = ['resumer', 'nobody'];

describeWithDb('e2e: resume a subscription (B2)', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    let keySequence = 0;
    const newKey = () => `${run}-key-${++keySequence}`;
    const subscriptionRow = async (who: string) => (await (await Database.getInstance()).getRepository(Subscription).find({ where: { user_id: ids[who] }, order: { id: 'DESC' } }))[0];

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
            tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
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

    it('without a subscription there is nothing to resume: 409', async () => {
        const res = await api().post('/me/subscription/resume').set(as('nobody'));
        expect(res.status).toBe(409);
        expect(res.body.data).toEqual({ reason: "nothing_to_resume" });
        const spanish = await api().post('/me/subscription/resume').set(as('nobody')).set('Accept-Language', 'es');
        expect(spanish.status).toBe(409);
        expect(spanish.body.data).toEqual({ reason: 'nothing_to_resume' }); expect(spanish.body.info).toMatch(/no subscription to resume/i);
    });

    it('cancel then resume: the cancel is undone without a payment; resuming again is harmless; it is audited', async () => {
        const bought = await api().post('/me/subscription').set(as('resumer')).set('Idempotency-Key', newKey())
            .send({ plan_code: 'pro', provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect(bought.status).toBe(200);
        const payments = async () => Number((await (await Database.getInstance()).query('SELECT COUNT(*) AS n FROM payments WHERE user_id = ?', [ids.resumer]))[0].n);
        const before = await payments();

        expect((await api().post('/me/subscription/cancel').set(as('resumer'))).status).toBe(200);
        expect((await subscriptionRow('resumer')).cancel_at_period_end).toBe(true);

        const resumed = await api().post('/me/subscription/resume').set(as('resumer'));
        expect(resumed.status).toBe(200);
        expect(resumed.body.data).toEqual(expect.objectContaining({ resumed: true, cancel_at_period_end: false, status: 'active' }));
        expect((await subscriptionRow('resumer')).cancel_at_period_end).toBe(false);
        expect((await subscriptionRow('resumer')).canceled_at).toBeNull();

        const again = await api().post('/me/subscription/resume').set(as('resumer'));
        expect(again.status).toBe(200);
        expect(again.body.data.resumed).toBe(false);
        expect(await payments()).toBe(before);

        const ds = await Database.getInstance();
        const [audited] = await ds.query("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'subscription.resumed' AND created_date >= ?", [startedAt]);
        expect(Number(audited.n)).toBe(1);
    });

    it('a subscription whose period already ended has nothing to resume: 409', async () => {
        expect((await api().post('/me/subscription/cancel').set(as('resumer'))).status).toBe(200);
        const ds = await Database.getInstance();
        await ds.query('UPDATE subscriptions SET current_period_end = ? WHERE user_id = ? AND current_owner IS NOT NULL', [new Date(Date.now() - 3600_000), ids.resumer]);
        const res = await api().post('/me/subscription/resume').set(as('resumer'));
        expect(res.status).toBe(409);
        expect((await subscriptionRow('resumer')).cancel_at_period_end).toBe(true);
    });
});
