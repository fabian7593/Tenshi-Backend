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
import { Plan } from '@TenshiJS/entity/Plan';
import { PlanPrice } from '@TenshiJS/entity/PlanPrice';
import { PlanIntent } from '@TenshiJS/entity/PlanIntent';
import { Consent } from '@TenshiJS/entity/Consent';
import { FAKE_TOKENS } from '@TenshiJS/payments/providers/FakeProvider';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { deleteBillingRecordsOf, deleteNoticesOf } from '../support/billing';
import { requiredConsents } from '../support/consents';
import { responseProblems } from '../support/schemaCheck';

/*
    end to end (single mode): the account and the registration for the web.
      - the plan a person chose before paying (plan_intent): in the registration (valid, invalid, the price of another plan, an
        archived price, an archived or private plan), PUT and DELETE /me/plan_intent, GET /me/context with its time to live, and
        it is removed when a subscription is born or the person picks another plan;
      - the consents the project requires (PRIVACY.REQUIRED_CONSENTS): GET /app/capabilities, the registration with them missing,
        with an old version and complete, consents_missing before and after accepting and after a new version of a text, and
        POST /privacy/consents/batch;
      - POST /me/subscription with trial: true never becomes a payment.
    It only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const DAY = 24 * 60 * 60 * 1000;

describeWithDb('e2e: plan chosen before paying, required consents and the free trial that is never a payment', () => {
    let app: Express;
    const api = () => request(app);
    const sentEmails: Array<{ toMail: string; message: string }> = [];
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const created: { plans: number[] } = { plans: [] };
    const plans: Record<string, { code: string; id: number }> = {};
    const prices: Record<string, number> = {};
    let keySequence = 0;
    const newKey = () => `${run}-key-${++keySequence}`;

    const login = async (who: string) => {
        const res = await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD });
        expect(res.status).toBe(200);
        tokens[who] = res.body.data.access_token;
    };
    const contextOf = async (who: string) => (await api().get('/me/context').set(as(who))).body.data;

    /** POST /auth/register with the required consents (and [extra]); the account is confirmed and logged in when it is accepted. */
    async function register(who: string, extra: Record<string, unknown> = {}) {
        const res = await api().post('/auth/register').set('x-api-key', apiKey)
            .send({ first_name: 'Ana', last_name: who, email: emailOf(who), password: PASSWORD, consents: requiredConsents(), ...extra });
        if (res.status === 200) {
            const mail = [...sentEmails].reverse().find(item => item.toMail === emailOf(who));
            const token = mail!.message.match(/\/confirm\/([A-Za-z0-9._-]+)/)![1];
            expect((await api().get(`/confirmation_register/${token}`)).status).toBe(200);
            await login(who);
            ids[who] = (await contextOf(who)).user.id;
        }
        return res;
    }

    /** An account made by the database (as a social login leaves it: no consents) */
    async function directAccount(who: string) {
        const ds = await Database.getInstance();
        const user = await ds.getRepository(User).save(Object.assign(new User(), {
            email: emailOf(who), first_name: 'Ana', last_name: who, password: await hashPassword(PASSWORD),
            role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
        }));
        ids[who] = String(user.id);
        await login(who);
    }

    const newPlan = async (key: string, body: Record<string, unknown> = {}) => {
        const res = await api().post('/plan/add').set(as('admin')).send({ code: `${key}-${run}`.slice(0, 50), name: `Plan ${key}`, ...body });
        expect(res.status).toBe(200);
        plans[key] = { code: res.body.data.code, id: res.body.data.id };
        created.plans.push(res.body.data.id);
    };
    const newPrice = async (key: string, plan: string, body: Record<string, unknown>) => {
        const res = await api().post('/plan_price/add').set(as('admin')).send({ plan_id: plans[plan].id, currency: 'USD', interval: 'month', ...body });
        expect(res.status).toBe(200);
        prices[key] = res.body.data.id;
    };

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async (options: any) => {
            sentEmails.push({ toMail: options.toMail, message: String(options.message ?? '') });
            return true;
        });
        app = await createApp();
        tokens.admin = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD })).body.data.access_token;

        // A plan with a free trial, a plan with a monthly and a yearly price (no trial), a private plan and an archived plan
        await newPlan('trial');
        await newPrice('trialMonthly', 'trial', { amount: 500, trial_days: 7 });
        await newPrice('trialOld', 'trial', { amount: 400, interval: 'year' });
        expect((await api().post(`/plan_price/archive?id=${prices.trialOld}`).set(as('admin')).send({})).status).toBe(200);
        await newPlan('plain');
        await newPrice('plainMonthly', 'plain', { amount: 1000 });
        await newPrice('plainYearly', 'plain', { amount: 10000, interval: 'year' });
        await newPlan('private', { is_public: false });
        await newPrice('privateMonthly', 'private', { amount: 700 });
        await newPlan('old');
        await newPrice('oldMonthly', 'old', { amount: 300 });
        expect((await api().post(`/plan/archive?id=${plans.old.id}`).set(as('admin')).send({})).status).toBe(200);
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        await deleteBillingRecordsOf(ds, `${run}-%`).catch(() => undefined);
        await deleteBillingRecordsOf(ds, userIds);
        await ds.getRepository(PlanIntent).delete({ user_id: In(userIds.length > 0 ? userIds : ['']) });
        await ds.getRepository(Consent).delete({ user_id: In(userIds.length > 0 ? userIds : ['']) });
        await ds.query('DELETE FROM refunds WHERE payment_id IN (SELECT id FROM payments WHERE user_id IN (?))', [userIds.length > 0 ? userIds : ['']]);
        await ds.getRepository(Payment).delete({ user_id: In(userIds.length > 0 ? userIds : ['']) });
        await ds.getRepository(Subscription).delete({ user_id: In(userIds.length > 0 ? userIds : ['']) });
        if (created.plans.length > 0) {
            await ds.query('DELETE FROM plan_limits WHERE plan_id IN (?)', [created.plans]);
            await ds.query('DELETE FROM plan_features WHERE plan_id IN (?)', [created.plans]);
            await ds.query('DELETE FROM plan_credits WHERE plan_id IN (?)', [created.plans]);
            await ds.getRepository(PlanPrice).delete({ plan_id: In(created.plans) });
            await ds.getRepository(Plan).delete({ id: In(created.plans) });
        }
        await ds.query('DELETE FROM jobs WHERE created_date >= ? AND type IN (?)', [startedAt, ['payments.process_event', 'billing.charge_renewal', 'webhook.deliver']]);
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await deleteNoticesOf(ds, run, startedAt, config.SUPER_ADMIN.USER_EMAIL);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    //*************************************** */
    //   Required consents
    //*************************************** */

    it('GET /app/capabilities shows the consents the sign-up form must ask, each with its version (public)', async () => {
        const res = await api().get('/app/capabilities').set('x-api-key', apiKey);
        expect(res.status).toBe(200);
        expect(res.body.data.required_consents).toEqual([{ type: 'terms', version: '2026-01' }, { type: 'privacy', version: '2026-01' }]);
        expect(responseProblems(res.body, '/app/capabilities', 'get')).toEqual([]);
    });

    it('the registration refuses a body without the required consents, or with an old version, and creates nothing; complete, it goes through', async () => {
        const ds = await Database.getInstance();
        const none = await api().post('/auth/register').set('x-api-key', apiKey).send({ first_name: 'Ana', last_name: 'None', email: emailOf('none'), password: PASSWORD });
        expect(none.status).toBe(400);
        expect(none.body.data).toEqual({ reason: 'consents_required', missing: [{ type: 'terms', version: '2026-01' }, { type: 'privacy', version: '2026-01' }] });

        const old = await api().post('/auth/register').set('x-api-key', apiKey).send({
            first_name: 'Ana', last_name: 'Old', email: emailOf('old'), password: PASSWORD,
            consents: [{ type: 'terms', version: '2025-06' }, { type: 'privacy', version: '2026-01' }, { type: 'marketing', version: '1' }],
        });
        expect(old.status).toBe(400);
        expect(old.body.data).toEqual({ reason: 'consents_required', missing: [{ type: 'terms', version: '2026-01' }] });
        expect(await ds.getRepository(User).count({ where: { email: In([emailOf('none'), emailOf('old')]) } })).toBe(0);

        // An unknown type is still its own error
        const unknown = await api().post('/auth/register').set('x-api-key', apiKey).send({
            first_name: 'Ana', last_name: 'Odd', email: emailOf('odd'), password: PASSWORD, consents: [{ type: 'sell-my-data', version: '1' }],
        });
        expect(unknown.status).toBe(400);
        expect(unknown.body.data ?? null).toBeNull();

        expect((await register('complete')).status).toBe(200);
        const saved = await ds.getRepository(Consent).find({ where: { user_id: ids.complete } });
        expect(saved.map(row => `${row.type}:${row.version}`).sort()).toEqual(['privacy:2026-01', 'terms:2026-01']);
    });

    it('without a list in the configuration the registration is as it always was, and capabilities answers []', async () => {
        const previous = config.PRIVACY.REQUIRED_CONSENTS;
        config.PRIVACY.REQUIRED_CONSENTS = [];
        try {
            await new Promise(resolve => setTimeout(resolve, 5100));
            expect((await api().get('/app/capabilities').set('x-api-key', apiKey)).body.data.required_consents).toEqual([]);
            const res = await api().post('/auth/register').set('x-api-key', apiKey).send({ first_name: 'Ana', last_name: 'Free', email: emailOf('free'), password: PASSWORD });
            expect(res.status).toBe(200);
            const mail = [...sentEmails].reverse().find(item => item.toMail === emailOf('free'));
            expect((await api().get(`/confirmation_register/${mail!.message.match(/\/confirm\/([A-Za-z0-9._-]+)/)![1]}`)).status).toBe(200);
            await login('free');
            ids.free = (await contextOf('free')).user.id;
            expect((await contextOf('free')).consents_missing).toEqual([]);
        } finally {
            config.PRIVACY.REQUIRED_CONSENTS = previous;
        }
    });

    it('the super admin, who writes the terms, is never asked to accept them', async () => {
        expect((await contextOf('admin')).consents_missing).toEqual([]);
    });

    it('consents_missing: a social login brings none; accepting one by one or all at once empties it; a new version of a text asks again', async () => {
        await directAccount('social');
        expect((await contextOf('social')).consents_missing).toEqual([{ type: 'terms', version: '2026-01' }, { type: 'privacy', version: '2026-01' }]);
        expect((await api().post('/privacy/consents').set(as('social')).send({ type: 'terms', version: '2026-01' })).status).toBe(200);
        expect((await contextOf('social')).consents_missing).toEqual([{ type: 'privacy', version: '2026-01' }]);
        // A consent that was revoked does not count as accepted
        expect((await api().delete('/privacy/consents/terms').set(as('social'))).status).toBe(200);
        expect((await contextOf('social')).consents_missing).toEqual([{ type: 'terms', version: '2026-01' }, { type: 'privacy', version: '2026-01' }]);

        // All at once; one that is not valid refuses the whole list (nothing is saved); an empty list too
        const refused = await api().post('/privacy/consents/batch').set(as('social')).send({ consents: [{ type: 'terms', version: '2026-01' }, { type: 'sell-my-data', version: '1' }] });
        expect(refused.status).toBe(400);
        expect((await contextOf('social')).consents_missing).toHaveLength(2);
        expect((await api().post('/privacy/consents/batch').set(as('social')).send({ consents: [] })).status).toBe(400);
        const batch = await api().post('/privacy/consents/batch').set(as('social')).send({ consents: requiredConsents() });
        expect(batch.status).toBe(200);
        expect(batch.body.data.map((item: any) => `${item.type}:${item.version}:${item.active}`)).toEqual(['terms:2026-01:true', 'privacy:2026-01:true']);
        expect((await contextOf('social')).consents_missing).toEqual([]);

        // The project publishes a new version of the terms: everybody has to accept it again, and the form asks for it
        const previous = config.PRIVACY.REQUIRED_CONSENTS;
        config.PRIVACY.REQUIRED_CONSENTS = [{ type: 'terms', version: '2026-02' }, { type: 'privacy', version: '2026-01' }];
        try {
            expect((await contextOf('social')).consents_missing).toEqual([{ type: 'terms', version: '2026-02' }]);
            expect((await api().post('/privacy/consents').set(as('social')).send({ type: 'terms', version: '2026-02' })).status).toBe(200);
            expect((await contextOf('social')).consents_missing).toEqual([]);
        } finally {
            config.PRIVACY.REQUIRED_CONSENTS = previous;
        }
    });

    //*************************************** */
    //   The plan chosen before paying
    //*************************************** */

    it('the registration keeps a valid plan_intent for the account (GET /me/context), with its price', async () => {
        const res = await register('intent', { plan_intent: { plan_code: plans.plain.code, price_id: prices.plainYearly } });
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual({ email: emailOf('intent') });
        expect((await contextOf('intent')).plan_intent).toEqual({
            plan_code: plans.plain.code, price_id: prices.plainYearly, quantity: null, plan_name: 'Plan plain', created_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
            has_plan: false,
        });
        // Only the plan, no price
        await register('intentPlan', { plan_intent: { plan_code: plans.trial.code } });
        const context = await api().get('/me/context').set(as('intent'));
        expect(responseProblems(context.body, '/me/context', 'get')).toEqual([]);
        expect((await contextOf('intentPlan')).plan_intent).toEqual(expect.objectContaining({ plan_code: plans.trial.code, price_id: null }));
        // Without plan_intent: null
        expect((await contextOf('complete')).plan_intent).toBeNull();
    });

    it('a plan_intent that is not valid never breaks the registration: it is ignored and the visitor is told nothing', async () => {
        const invalid: Record<string, unknown> = {
            unknownPlan: { plan_code: `nope-${run}` },
            privatePlan: { plan_code: plans.private.code, price_id: prices.privateMonthly },
            archivedPlan: { plan_code: plans.old.code },
            otherPlansPrice: { plan_code: plans.plain.code, price_id: prices.trialMonthly },
            archivedPrice: { plan_code: plans.trial.code, price_id: prices.trialOld },
            textPrice: { plan_code: plans.plain.code, price_id: 'cheap' },
            seatsOfAPlanWithoutThem: { plan_code: plans.plain.code, price_id: prices.plainMonthly, quantity: 5 },
            notAnObject: 'pro',
        };
        for (const [who, body] of Object.entries(invalid)) {
            const res = await register(`bad${who}`, { plan_intent: body });
            expect(res.status).toBe(200);
            expect(res.body.data).toEqual({ email: emailOf(`bad${who}`) });
            expect((await contextOf(`bad${who}`)).plan_intent).toBeNull();
        }
    });

    it('PUT /me/plan_intent puts and replaces it (400 with the field when it is not valid), DELETE removes it and never fails', async () => {
        await directAccount('putter');
        await api().post('/privacy/consents/batch').set(as('putter')).send({ consents: requiredConsents() });
        const put = await api().put('/me/plan_intent').set(as('putter')).send({ plan_code: plans.trial.code, price_id: prices.trialMonthly });
        expect(put.status).toBe(200);
        expect(responseProblems(put.body, '/me/plan_intent', 'put')).toEqual([]);
        expect(put.body.data).toEqual({ plan_code: plans.trial.code, price_id: prices.trialMonthly, quantity: null, plan_name: 'Plan trial', created_date: expect.any(String) });
        // A second one replaces the first: one row per person
        const replaced = await api().put('/me/plan_intent').set(as('putter')).send({ plan_code: plans.plain.code });
        expect(replaced.status).toBe(200);
        expect((await contextOf('putter')).plan_intent).toEqual(expect.objectContaining({ plan_code: plans.plain.code, price_id: null }));
        expect(await (await Database.getInstance()).getRepository(PlanIntent).count({ where: { user_id: ids.putter } })).toBe(1);

        const bad = async (body: unknown) => api().put('/me/plan_intent').set(as('putter')).send(body as object);
        const fields = (res: any) => res.body.data.errors.map((error: any) => `${error.field}:${error.code}`);
        expect(fields(await bad({}))).toEqual(['plan_code:required']);
        expect(fields(await bad({ plan_code: 'nope' }))).toEqual(['plan_code:not_found']);
        expect(fields(await bad({ plan_code: plans.private.code }))).toEqual(['plan_code:not_found']);
        expect(fields(await bad({ plan_code: plans.old.code }))).toEqual(['plan_code:not_found']);
        expect(fields(await bad({ plan_code: plans.plain.code, price_id: prices.trialMonthly }))).toEqual(['price_id:not_found']);
        expect(fields(await bad({ plan_code: plans.trial.code, price_id: prices.trialOld }))).toEqual(['price_id:not_found']);
        expect(fields(await bad({ plan_code: plans.plain.code, price_id: '1' }))).toEqual(['price_id:invalid']);
        // Only a per-seat price has seats (2.1r; with one: SeatBilling.e2e.test.ts)
        expect(fields(await bad({ plan_code: plans.plain.code, price_id: prices.plainMonthly, quantity: 5 }))).toEqual(['quantity:invalid']);
        // The refused ones left the choice as it was
        expect((await contextOf('putter')).plan_intent).toEqual(expect.objectContaining({ plan_code: plans.plain.code }));
        expect((await api().put('/me/plan_intent').set({ 'x-api-key': apiKey }).send({ plan_code: plans.plain.code })).status).not.toBe(200);

        const removed = await api().delete('/me/plan_intent').set(as('putter'));
        expect(removed.status).toBe(200);
        expect(removed.body.data).toEqual({ removed: true });
        expect(responseProblems(removed.body, '/me/plan_intent', 'delete')).toEqual([]);
        expect((await contextOf('putter')).plan_intent).toBeNull();
        const again = await api().delete('/me/plan_intent').set(as('putter'));
        expect(again.status).toBe(200);
        expect(again.body.data).toEqual({ removed: false });
    });

    it('the choice expires after PLANS.INTENT_TTL_DAYS days: the context answers null and the row is deleted; a new one starts the time again', async () => {
        const ds = await Database.getInstance();
        expect(config.PLANS.INTENT_TTL_DAYS).toBe(7);
        await directAccount('expiring');
        await directAccount('stale');
        await api().put('/me/plan_intent').set(as('expiring')).send({ plan_code: plans.plain.code });
        await api().put('/me/plan_intent').set(as('stale')).send({ plan_code: plans.plain.code });
        // Six days old: still there. Eight days old: gone
        await ds.query('UPDATE plan_intents SET created_date = ? WHERE user_id = ?', [new Date(Date.now() - 6 * DAY), ids.expiring]);
        expect((await contextOf('expiring')).plan_intent).toEqual(expect.objectContaining({ plan_code: plans.plain.code }));
        await ds.query('UPDATE plan_intents SET created_date = ? WHERE user_id IN (?)', [new Date(Date.now() - 8 * DAY), [ids.expiring, ids.stale]]);
        expect((await contextOf('expiring')).plan_intent).toBeNull();
        expect(await ds.getRepository(PlanIntent).count({ where: { user_id: ids.expiring } })).toBe(0);
        // Another person's write cleans the expired rows of everybody
        expect(await ds.getRepository(PlanIntent).count({ where: { user_id: ids.stale } })).toBe(1);
        await api().put('/me/plan_intent').set(as('expiring')).send({ plan_code: plans.trial.code });
        expect(await ds.getRepository(PlanIntent).count({ where: { user_id: ids.stale } })).toBe(0);
        // A shorter time to live applies at once
        config.PLANS.INTENT_TTL_DAYS = 1;
        try {
            await ds.query('UPDATE plan_intents SET created_date = ? WHERE user_id = ?', [new Date(Date.now() - 2 * DAY), ids.expiring]);
            expect((await contextOf('expiring')).plan_intent).toBeNull();
        } finally {
            config.PLANS.INTENT_TTL_DAYS = 7;
        }
    });

    it('it is removed when a subscription of the person is born (a free trial), and when the person picks another plan', async () => {
        await directAccount('born');
        await api().post('/privacy/consents/batch').set(as('born')).send({ consents: requiredConsents() });
        await api().put('/me/plan_intent').set(as('born')).send({ plan_code: plans.trial.code, price_id: prices.trialMonthly });
        expect((await contextOf('born')).plan_intent).not.toBeNull();
        const started = await api().post('/me/subscription').set(as('born')).set('Idempotency-Key', newKey()).send({ plan_code: plans.trial.code, price_id: prices.trialMonthly, trial: true });
        expect(started.status).toBe(200);
        expect(started.body.data.subscription).toEqual(expect.objectContaining({ status: 'trialing' }));
        expect((await contextOf('born')).plan_intent).toBeNull();

        // A payment: the plan is bought (a subscription is born), the choice goes; a new choice after it goes when the person changes plan
        await directAccount('payer');
        await api().put('/me/plan_intent').set(as('payer')).send({ plan_code: plans.plain.code, price_id: prices.plainMonthly });
        const bought = await api().post('/me/subscription').set(as('payer')).set('Idempotency-Key', newKey())
            .send({ plan_code: plans.plain.code, price_id: prices.plainMonthly, provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect(bought.status).toBe(200);
        expect((await contextOf('payer')).plan_intent).toBeNull();
        await api().put('/me/plan_intent').set(as('payer')).send({ plan_code: plans.trial.code });
        // This person pays a plan already: the web does not send them to choose again
        expect((await contextOf('payer')).plan_intent).toEqual(expect.objectContaining({ plan_code: plans.trial.code, has_plan: true }));
        const changed = await api().post('/me/subscription/change').set(as('payer')).set('Idempotency-Key', newKey())
            .send({ price_id: prices.plainYearly, provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect(changed.status).toBe(200);
        expect((await contextOf('payer')).plan_intent).toBeNull();
        // The yearly price costs less per month, so the change waits for the end of the period: subscription.price is still the price
        // it is on (what a renewal charges now) and scheduled_change the one it moves to
        const mine = (await api().get('/me/subscription').set(as('payer'))).body.data;
        expect(mine.subscription.price).toEqual({ price_id: prices.plainMonthly, amount: 1000, amount_display: '10.00', currency: 'USD', per_seat: false,
                                                  total: 1000, total_display: '10.00', type: 'recurring', interval: 'month', interval_count: 1 });
        expect(mine.subscription.scheduled_change).toEqual(expect.objectContaining({ price_id: prices.plainYearly, amount: 10000, interval: 'year' }));

        // Bought on the yearly price: "plan" shows the first price the plan sells (monthly), subscription.price the yearly one a renewal charges
        await directAccount('yearly');
        const yearly = await api().post('/me/subscription').set(as('yearly')).set('Idempotency-Key', newKey())
            .send({ plan_code: plans.plain.code, price_id: prices.plainYearly, provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect(yearly.status).toBe(200);
        const onYearly = (await api().get('/me/subscription').set(as('yearly'))).body.data;
        expect(onYearly.plan).toEqual(expect.objectContaining({ price: 1000, interval: 'month' }));
        expect(onYearly.subscription.price).toEqual({ price_id: prices.plainYearly, amount: 10000, amount_display: '100.00', currency: 'USD', per_seat: false,
                                                      total: 10000, total_display: '100.00', type: 'recurring', interval: 'year', interval_count: 1 });
    });

    //*************************************** */
    //   trial: true never becomes a payment
    //*************************************** */

    it('trial: true starts the trial when there is one, answers 409 trial_not_available (no payment, no coupon) when there is none, and the same key again answers the trial', async () => {
        const ds = await Database.getInstance();
        await directAccount('trialer');
        const payments = () => ds.getRepository(Payment).count({ where: { user_id: ids.trialer } });
        const trialBody = { plan_code: plans.trial.code, price_id: prices.trialMonthly, trial: true, provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS };

        // A price with no trial can never be a trial request
        const noTrial = await api().post('/me/subscription').set(as('trialer')).set('Idempotency-Key', newKey())
            .send({ plan_code: plans.plain.code, price_id: prices.plainMonthly, trial: true, provider: 'fake', flow: 'direct', payment_method_token: FAKE_TOKENS.SUCCESS });
        expect(noTrial.status).toBe(409);
        expect(noTrial.body.data).toEqual({ reason: 'trial_not_available' });
        expect(await payments()).toBe(0);

        const key = newKey();
        const first = await api().post('/me/subscription').set(as('trialer')).set('Idempotency-Key', key).send(trialBody);
        expect(first.status).toBe(200);
        expect(responseProblems(first.body, '/me/subscription', 'post')).toEqual([]);
        expect(first.body.data).toEqual(expect.objectContaining({ payment: null, subscription: expect.objectContaining({ status: 'trialing' }) }));
        // The same request again (a double click, a second tab): the trial is answered again, one subscription, no payment
        const repeated = await api().post('/me/subscription').set(as('trialer')).set('Idempotency-Key', key).send(trialBody);
        expect(repeated.status).toBe(200);
        expect(repeated.body.data.subscription.id).toBe(first.body.data.subscription.id);
        expect(await payments()).toBe(0);

        // The trial ended and was used: asking for it again is a 409, never a charge
        await ds.query('UPDATE subscriptions SET status = ?, current_owner = NULL WHERE user_id = ?', ['canceled', ids.trialer]);
        const used = await api().post('/me/subscription').set(as('trialer')).set('Idempotency-Key', newKey()).send(trialBody);
        expect(used.status).toBe(409);
        expect(used.body.data).toEqual({ reason: 'trial_not_available' });
        expect(await payments()).toBe(0);
        expect(await ds.getRepository(Subscription).count({ where: { user_id: ids.trialer, status: 'active' } })).toBe(0);

        // Without trial the request keeps meaning "buy it": the same body is paid
        const { trial: _omitted, ...buy } = trialBody;
        const paid = await api().post('/me/subscription').set(as('trialer')).set('Idempotency-Key', newKey()).send(buy);
        expect(paid.status).toBe(200);
        expect(paid.body.data.payment).not.toBeNull();
        expect(await payments()).toBe(1);
    });
});
